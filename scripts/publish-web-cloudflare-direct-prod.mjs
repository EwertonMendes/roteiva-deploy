import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { appendFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { verifyProdCandidate } from './prepare-web-prod-direct.mjs';
import { ACCOUNT, APP, PREVIOUS, PROD_CORE, PROD_SHA, observeProd, productionTag, readVersionUpload, UUID,
  verifyProdVersion, verifyStagedProdConfig } from './verify-web-prod-preservation.mjs';

import { prodObserveClient, reportLedger, DB as OBSERVED_DB } from './observe-web-cloudflare-prod.mjs';

const API_BASE='https://api.roteiva.com';
const DB=OBSERVED_DB;
const URL_ROOT='https://api.cloudflare.com';
const apiRoot='/client/v4/accounts/'+ACCOUNT;
const versionPath=apiRoot+'/workers/scripts/'+APP+'/versions/';
const CONTROLS=Object.freeze({
  'api/scripts/environment.mjs':'7a213a316a15cbf897de07185e15c9d91bb0d2b4',
  'api/scripts/guard-environment.mjs':'4a0f88afd4ce455f4728df1a784fa0ae8cd3beec',
  'api/scripts/guard-migrations.mjs':'52adebd9ba4c6b725e63614db5c3021e676a0ca7',
  'api/scripts/guard-secrets.mjs':'dd4f4d1281ff377fb67d6d20a23fba55a17c8c69',
  'api/scripts/guard-token-scope.mjs':'193e6244782c2663d2b4ded21c9a4c4e33d1de6a',
  'api/scripts/reviewed-additive-migrations.mjs':'4c052fc341b43581e1a7d5c5e6eeaffcadd5968f',
  'scripts/smoke-environment.mjs':'0b8c6201a10d133ef82551cd62849ec0dedd216c',
  'shared/environments.ts':'f895828c1ff67d181cab5c4a703a7181a026fe36',
});
export function prodWranglerUpload(){
  return ['versions','upload','worker.js','--name',APP,'--no-bundle','--env','prod',
    '--config','wrangler.jsonc','--message',productionTag()];
}
export async function promoteReviewedProdVersion(token,version,request=fetch){
  assert.ok(token&&!/\s/.test(token));
  assert.match(version??'',UUID);
  assert.notEqual(version,PREVIOUS.app);
  const path=URL_ROOT+apiRoot+'/workers/scripts/'+APP+'/deployments';
  const versions=[{version_id:version,percentage:100}];
  const baselineVersions=[{version_id:PREVIOUS.app,percentage:100}];
  const headers={Authorization:'Bearer '+token,Accept:'application/json'};
  const getDeployments=async()=>{
    const r=await request(path,{method:'GET',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(15000),
      headers:{...headers,'Cache-Control':'no-cache'}});
    assert.ok(r.ok,'Canonical deployment state unreadable');
    const value=await r.json();
    assert.equal(value.success,true);
    assert.ok(Array.isArray(value.result?.deployments)&&value.result.deployments.length>0);
    return value.result.deployments;
  };
  const identities=rows=>{
    assert.ok(Array.isArray(rows));
    return rows.map(v=>({version_id:v.version_id,percentage:v.percentage}));
  };
  const [baseline]=await getDeployments();
  assert.match(baseline.id??'',UUID);
  assert.deepEqual(identities(baseline.versions),baselineVersions,'Production baseline changed; deployment not attempted');
  const body={strategy:'percentage',versions};
  // Only one traffic write. Wrangler versions deploy can PATCH non-versioned settings.
  const r=await request(path,{method:'POST',redirect:'error',signal:AbortSignal.timeout(25000),
    headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify(body)});
  assert.ok(r.ok,'Protected traffic update returned an unexpected status; verify provider state before retry');
  // The acknowledgment is not the authoritative deployment record. No POST response fields
  // are required; subsequent successful state must be independently read at the canonical URL.
  const [active,previous]=await getDeployments();
  assert.match(active.id??'',UUID);assert.notEqual(active.id,baseline.id);
  assert.equal(active.strategy,body.strategy);
  assert.deepEqual(identities(active.versions),versions,'Intended version is not active at 100%; no deploy receipt');
  assert.equal(previous?.id,baseline.id,'Previous deployment changed during guarded promotion');
  assert.deepEqual(identities(previous?.versions),baselineVersions);
}
const regular=path=>{
  const s=lstatSync(path);assert.ok(s.isFile()&&!s.isSymbolicLink()&&s.nlink===1&&s.size<=30_000_000,'Unsafe prepared input');
  return readFileSync(path);
};
const json=path=>JSON.parse(regular(path));
const gitBlob=bytes=>createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex');
function assertProdTools(stage) {
  for(const [rel,want] of Object.entries(CONTROLS))
    assert.equal(gitBlob(regular(join(stage,rel))),want,'Privileged guard code requires independent production review');
}
function cloudflareRead(token) {
  return async path=>{
    const url=new URL(path,URL_ROOT);
    assert.equal(url.origin,URL_ROOT);
    assert.ok(url.pathname.startsWith(apiRoot+'/workers/')||url.pathname===apiRoot+'/queues'||
      (url.pathname.startsWith(apiRoot+'/queues/')&&/^\/[a-f0-9]{32}\/consumers$/.test(url.pathname.slice((apiRoot+'/queues').length))),
      'Unexpected protected provider destination');
    const response=await fetch(url,{headers:{Authorization:'Bearer '+token,Accept:'application/json'},method:'GET',
      redirect:'error',signal:AbortSignal.timeout(15000)});
    assert.ok(response.ok,'Cloudflare production readback unavailable');
    const body=await response.json();
    assert.equal(body.success,true,'Cloudflare production readback did not succeed');
    return body.result;
  };
}
function cli(args,cwd,env){
  try{return execFileSync(process.execPath,args,{cwd,env,stdio:['ignore','pipe','pipe'],timeout:180000,maxBuffer:8_000_000}).toString().trim();}
  catch{throw Error('Protected command failed; raw output suppressed');}
}

async function checkPublicMcp(){
  const url='https://mcp.roteiva.com/.well-known/oauth-protected-resource';
  const r=await fetch(url,{redirect:'error',cache:'no-store',signal:AbortSignal.timeout(12000)});
  assert.equal(r.status,200,'Production MCP public discovery smoke failed');
  const body=await r.json();
  assert.equal(body.resource,'https://mcp.roteiva.com/mcp','Unexpected production MCP resource identity');
}

let phase='approved stage';
async function run(){
  const e=process.env;
  assert.equal(e.RELEASE_SHA,PROD_SHA); assert.equal(e.REVIEWED_PROD_CORE,PROD_CORE);
  assert.equal(e.RELEASE_TARGET,'prod'); assert.equal(e.CONFIRMATION,'PUBLICAR ROTEIVA WEB PROD PRESERVANDO MCP');
  assert.ok(e.CLOUDFLARE_API_TOKEN&&!/\s/.test(e.CLOUDFLARE_API_TOKEN));
  const freshGate=await import('./verify-web-prod-activation-gates.mjs');
  await freshGate.gateProtectedProd();
  const scratch=realpathSync(e.RUNNER_TEMP), stage=e.STAGE;
  assert.equal(realpathSync(stage),stage);
  assert.ok(stage.startsWith(scratch+'/web-direct-prod-rehearsal-')&&stage.endsWith('/sealed-prod-stage'));
  const reviewed=verifyProdCandidate(stage,'active-mcp-candidate',PROD_CORE);
  assert.equal(reviewed.core.sha256,PROD_CORE);
  assertProdTools(stage);
  const dst=verifyStagedProdConfig(json(join(stage,'api','wrangler.jsonc')),e);
  const api=cloudflareRead(e.CLOUDFLARE_API_TOKEN);
  phase='live baseline and existing production resources';
  const before=await observeProd(api,dst);
  await checkPublicMcp();
  if(e.GITHUB_STEP_SUMMARY)appendFileSync(e.GITHUB_STEP_SUMMARY,
    'Recorded prior PROD API version '+before.appVersion+'. MCP endpoints are not written by this job.\n');
  const owned=mkdtempSync(join(scratch,'web-prod-app-only-'));
  const workerDir=join(owned,'api');
  let candidate;
  try {
    const tooling=fileURLToPath(new URL('../tooling/backoffice-deploy/node_modules',import.meta.url));
    const wrangler=join(tooling,'wrangler','bin','wrangler.js');
    assert.ok(lstatSync(wrangler).isFile(),'Reviewed Wrangler is not installed');
    for(const dir of ['api','api/scripts','api/migrations','scripts','shared']) mkdirSync(join(owned,dir),{mode:0o700});
    const migrations=readdirSync(join(stage,'api','migrations'));
    assert.ok(migrations.length>0&&migrations.every(n=>/^\d{4}_[a-zA-Z0-9_-]+\.sql$/.test(n)));
    for(const rel of ['api/worker.js','api/wrangler.jsonc',...Object.keys(CONTROLS),...migrations.map(n=>'api/migrations/'+n)])
      writeFileSync(join(owned,rel),regular(join(stage,rel)),{mode:0o600,flag:'wx'});
    symlinkSync(tooling,join(workerDir,'node_modules'),'dir');
    const billing=json(join(stage,'release-manifest.json')).billing;
    const flags=['PRODUCTION_BILLING_ENABLED','PRODUCTION_BILLING_CHECKOUT_ENABLED',
      'PRODUCTION_BILLING_PIX_ENABLED','PRODUCTION_BILLING_PUBLIC_ROLLOUT_ENABLED'];
    assert.deepEqual(Object.keys(billing).sort(),[...flags].sort());
    for(const flag of flags)assert.ok(['true','false'].includes(billing[flag]));
    const env={PATH:e.PATH,HOME:owned,CI:'true',CLOUDFLARE_API_TOKEN:e.CLOUDFLARE_API_TOKEN,
      CLOUDFLARE_ACCOUNT_ID:ACCOUNT,CLOUDFLARE_D1_DATABASE_ID:DB,API_BASE_URL:API_BASE,
      WRANGLER_SEND_METRICS:'false',WRANGLER_WRITE_LOGS:'false',...billing};
    const guard=(name,args=[])=>cli(['scripts/'+name+'.mjs','prod',...args],workerDir,env);
    phase='approved D1 and protection checks';
    guard('guard-environment',['--before-migrations']);
    guard('guard-token-scope'); guard('guard-secrets');
    const ledger=JSON.parse(guard('guard-migrations').split('\n').at(-1));
    assert.ok(ledger.environment==='prod'&&ledger.guard==='passed');
    assert.deepEqual(ledger.pendingMigrations,[],'Pending production D1 change must use a separately approved lane');
    guard('guard-environment'); // no --seal, migrate, script-generated SQL writes or data mutation.
    assert.deepEqual(await observeProd(api,dst,{previousSecrets:before.secrets}),before);
    assert.deepEqual(verifyProdCandidate(stage,'active-mcp-candidate',PROD_CORE),reviewed);
    const ledgerPath=apiRoot+'/d1/database/'+DB+'/query';
    const readLedger=async version=>reportLedger(migrations.map(name=>({name,type:'file'})),
      await prodObserveClient(e.CLOUDFLARE_API_TOKEN,version)(ledgerPath));
    const exactLedger=await readLedger(PREVIOUS.app);
    const uploads=join(owned,'wrangler-new-version.ndjson');
    phase='sealed app Worker upload without traffic';
    cli([wrangler,...prodWranglerUpload()],workerDir,{...env,WRANGLER_OUTPUT_FILE_PATH:uploads});
    candidate=readVersionUpload(uploads);
    const uploaded=await api(versionPath+candidate);
    assert.equal(uploaded.id,candidate);
    verifyProdVersion(uploaded,dst,{messageRequired:true,previousSecrets:before.secrets});
    // The upload must not change live traffic, bindings, D1, routes, or MCP/retention.
    assert.deepEqual(await observeProd(api,dst,{previousSecrets:before.secrets}),before);
    assert.equal(await readLedger(PREVIOUS.app),exactLedger);
    await freshGate.gateProtectedProd();
    assert.equal(await readLedger(PREVIOUS.app),exactLedger);
    assert.deepEqual(await observeProd(api,dst,{previousSecrets:before.secrets}),before);
    phase='approved single-version app traffic promotion';
    await promoteReviewedProdVersion(e.CLOUDFLARE_API_TOKEN,candidate);
    phase='exact live version, D1 and MCP smoke';
    await observeProd(api,dst,{appVersion:candidate,previousSecrets:before.secrets,messageRequired:true});
    guard('guard-environment'); guard('guard-secrets');
    cli(['scripts/smoke-environment.mjs','prod'],owned,{PATH:e.PATH,HOME:owned,...billing});
    await checkPublicMcp();
    await observeProd(api,dst,{appVersion:candidate,previousSecrets:before.secrets,messageRequired:true});
    assert.equal(await readLedger(candidate),exactLedger);
    console.log('ROTEIVA_WEB_CLOUDFLARE_PROD_V1 '+PROD_SHA+' '+PROD_CORE+' '+candidate);
  }finally{rmSync(owned,{recursive:true,force:true});}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  run().catch(()=>{
    console.error('Cloudflare PROD stopped at '+phase+'; no successful PROD receipt. Check current live state before any separately approved action.');
    process.exitCode=1;
  });
}
