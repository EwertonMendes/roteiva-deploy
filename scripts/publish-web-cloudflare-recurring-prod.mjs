import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ACCOUNT, APP, observeProd, readVersionUpload, UUID, verifyProdVersion, verifyStagedProdConfig } from './verify-web-prod-preservation.mjs';
import { prodObserveClient, reportLedger, DB as OBSERVED_DB } from './observe-web-cloudflare-prod.mjs';
import { inspectRecurringStage } from './prepare-web-prod-current-master-repro.mjs';
import { releasePartitionFromFullStage } from './verify-web-provider-partition.mjs';
import { verifyRecurringCfProdAuthority } from './verify-web-cloudflare-recurring-prod-authority.mjs';
import { promoteRecurringProdVersion, recurringProdMessage, exactSingleVersion, sequenceRecurringCloudflareProd, credentialedAppConfig } from './web-cloudflare-recurring-prod.mjs';

import { reviewedQueueRelease,openReviewedQueueLifecycle } from './web-cloudflare-queue-release.mjs';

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


let phase='approved provenance';
async function run(){
 const e=process.env;
 const token=e.CLOUDFLARE_API_TOKEN;assert.ok(token&&!/\s/.test(token));
 const reauthorize=()=>verifyRecurringCfProdAuthority(e);
 const review=await reauthorize();
 const requestIntent={sourceSha:e.SOURCE_SHA,controllerSha:e.GITHUB_SHA,sourceCiRunId:e.SOURCE_CI_RUN_ID,
  reproRunId:e.REPRO_RUN_ID,previous:e.PREVIOUS_PROD_WORKER};
 const scratch=realpathSync(e.RUNNER_TEMP),stage=e.STAGE;
 assert.equal(realpathSync(stage),stage);
 assert.ok(stage.startsWith(scratch+'/web-recurring-prod-publish-')&&stage.endsWith('/source-a/release-output/package'));
 const verifySealedStage=async expected=>{
  const check=inspectRecurringStage(stage,expected.sourceSha);
  assert.equal(check.manifestSha256,review.manifestSha256);
  const {receipt}=releasePartitionFromFullStage(stage,{target:'prod',profile:'active-mcp-candidate',
   sourceSha:expected.sourceSha,reviewedAggregate:expected.aggregateCore});
  assert.deepEqual(receipt,review.partition);
  assertProdTools(stage);
  return {partitionRoot:receipt.root,aggregateCore:receipt.aggregateCore, manifestSha256:check.manifestSha256};
 };
 phase='sealed production payload';
 await verifySealedStage(review.prod);
 const cfgBytes=regular(join(stage,'api','wrangler.jsonc'));
 const original=()=>JSON.parse(cfgBytes);
 const dst=verifyStagedProdConfig(original(),e);
 const uploadConfig=credentialedAppConfig(original());
 const api=cloudflareRead(token);
 const reviewedQueues=reviewedQueueRelease(e,{cfgBytes,target:'prod',sourceSha:review.prod.sourceSha,previousWorker:e.PREVIOUS_PROD_WORKER});
 const preConfig=reviewedQueues?{...dst,queues:reviewedQueues.priorConfig.queues,triggers:reviewedQueues.priorConfig.triggers}:dst;
 const queueFlow=openReviewedQueueLifecycle(reviewedQueues,{token,read:api,script:apiRoot+'/workers/scripts/'+APP,
  annotation:recurringProdMessage(review.prod.sourceSha,review.prod.aggregateCore),target:'prod',
  reauthorize:async()=>{assert.deepEqual(await reauthorize(),review);await verifySealedStage(review.prod);}});
 let queueReceipt=null;
 const owned=mkdtempSync(join(scratch,'web-prod-current-worker-only-'));
 let retainedDeployment;
 try{
  const workerDir=join(owned,'api');
  const tooling=fileURLToPath(new URL('../tooling/backoffice-deploy/node_modules',import.meta.url));
  const wrangler=join(tooling,'wrangler','bin','wrangler.js');
  assert.ok(lstatSync(wrangler).isFile(),'Reviewed Wrangler is not installed');
  for(const dir of ['api','api/scripts','api/migrations','scripts','shared'])mkdirSync(join(owned,dir),{mode:0o700});
  const migrations=readdirSync(join(stage,'api','migrations'));
  assert.ok(migrations.length>0&&migrations.every(n=>/^\d{4}_[a-zA-Z0-9_-]+\.sql$/.test(n)));
  const copied=['api/worker.js','api/wrangler.jsonc',...Object.keys(CONTROLS),...migrations.map(n=>'api/migrations/'+n)];
  for(const rel of copied)writeFileSync(join(owned,rel),regular(join(stage,rel)),{mode:0o600,flag:'wx'});
  const configPath=join(workerDir,'wrangler-upload.json');
  writeFileSync(configPath,JSON.stringify(uploadConfig)+'\n',{mode:0o600,flag:'wx'});
  symlinkSync(tooling,join(workerDir,'node_modules'),'dir');
  assertProdTools(owned);
  const billing=json(join(stage,'release-manifest.json')).billing;
  const flags=['PRODUCTION_BILLING_ENABLED','PRODUCTION_BILLING_CHECKOUT_ENABLED','PRODUCTION_BILLING_PIX_ENABLED','PRODUCTION_BILLING_PUBLIC_ROLLOUT_ENABLED'];
  assert.deepEqual(Object.keys(billing).sort(),[...flags].sort());
  for(const flag of flags)assert.ok(['true','false'].includes(billing[flag]));
  const env={PATH:e.PATH,HOME:owned,CI:'true',CLOUDFLARE_API_TOKEN:token,CLOUDFLARE_ACCOUNT_ID:ACCOUNT,
   CLOUDFLARE_D1_DATABASE_ID:DB,API_BASE_URL:API_BASE,WRANGLER_SEND_METRICS:'false',WRANGLER_WRITE_LOGS:'false',...billing};
  const guard=(name,args=[])=>cli(['scripts/'+name+'.mjs','prod',...args],workerDir,env);
  const ledgerPath=apiRoot+'/d1/database/'+DB+'/query';
  const readLedger=async version=>reportLedger(migrations.map(name=>({name,type:'file'})),await prodObserveClient(token,version)(ledgerPath));
  phase='exact production baseline and D1 ledger';
  guard('guard-environment',['--before-migrations']);guard('guard-token-scope');guard('guard-secrets');
  const migration=JSON.parse(guard('guard-migrations').split('\n').at(-1));
  assert.ok(migration.environment==='prod'&&migration.guard==='passed');
  assert.deepEqual(migration.pendingMigrations,[]);
  guard('guard-environment');
  await checkPublicMcp();
  const before=await observeProd(api,preConfig,{appVersion:e.PREVIOUS_PROD_WORKER});
  const versionPathSet=apiRoot+'/workers/scripts/'+APP+'/deployments';
  retainedDeployment=exactSingleVersion((await api(versionPathSet)).deployments?.[0],e.PREVIOUS_PROD_WORKER);
  const mcpSmoke=async candidate=>{
   const found=await api(versionPath+candidate);assert.equal(found.id,candidate);
   assert.equal(found.annotations?.['workers/message'],recurringProdMessage(review.prod.sourceSha,review.prod.aggregateCore));
   verifyProdVersion(found,dst,{previousSecrets:before.secrets});
   guard('guard-environment');guard('guard-secrets');
   cli(['scripts/smoke-environment.mjs','prod'],owned,{PATH:e.PATH,HOME:owned,...billing});
   await checkPublicMcp();
  };
  const result=await sequenceRecurringCloudflareProd({
   requestIntent, reauthorize,
   readBaseline:version=>observeProd(api,version===e.PREVIOUS_PROD_WORKER?preConfig:dst,{appVersion:version,previousSecrets:before.secrets}),
   verifySealedStage:async expected=>{
    const result=await verifySealedStage(expected);
    for(const path of copied)assert.deepEqual(regular(join(owned,path)),regular(join(stage,path)));
    assert.deepEqual(regular(join(stage,'api','wrangler.jsonc')),cfgBytes);
    assert.deepEqual(json(configPath),credentialedAppConfig(original()));
    return result;
   },
   readLedger,
   upload:async message=>{
    if(queueFlow){phase='prepare reviewed PROD queues without moving traffic';await queueFlow.prepare();}
    phase='exact version-only Worker upload';
    const out=join(owned,'wrangler-new-version.ndjson');
    cli([wrangler,'versions','upload','worker.js','--name',APP,'--no-bundle','--env','prod','--config','wrangler-upload.json',
     '--message',message],workerDir,{...env,WRANGLER_OUTPUT_FILE_PATH:out});
    return readVersionUpload(out);
   },
   inspectUploaded:async(candidate,baseline)=>{
    const found=await api(versionPath+candidate);assert.equal(found.id,candidate);
    assert.equal(found.annotations?.['workers/message'],recurringProdMessage(review.prod.sourceSha,review.prod.aggregateCore));
    verifyProdVersion(found,dst,{previousSecrets:baseline.secrets});
   },
   promote:async({version,previous})=>{
    phase='single app traffic promotion';
    assert.equal(exactSingleVersion((await api(versionPathSet)).deployments?.[0],previous),retainedDeployment);
    return promoteRecurringProdVersion({token,version,previous});
   },
   activateInfrastructure:async candidate=>{
    if(queueFlow){phase='attach reviewed PROD consumers to the exact live version';queueReceipt=await queueFlow.activate(candidate);}
   },
   smoke:async candidate=>{phase='canonical app health, ledger and active MCP';await mcpSmoke(candidate);},
   checkRollback:async ({traffic,candidate,previous})=>{
    const [latest,rollback]=(await api(versionPathSet)).deployments;
    assert.equal(exactSingleVersion(latest,candidate),traffic.published);
    assert.equal(exactSingleVersion(rollback,previous),retainedDeployment);
    assert.equal(traffic.prior,retainedDeployment);
   },
  });
  assert.match(result.workerVersion,UUID);
  if(queueReceipt)console.log('ROTEIVA_WEB_QUEUE_LIFECYCLE_PROD_V1',JSON.stringify(queueReceipt));
  console.log('ROTEIVA_WEB_CLOUDFLARE_RECURRING_PROD_V1 '+JSON.stringify(result));
 }finally{rmSync(owned,{recursive:true,force:true});}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)run().catch(()=>{
 console.error('Cloudflare stopped at '+phase+'; no recurring production success receipt. Inspect live state before any approved action.');
 process.exitCode=1;
});
