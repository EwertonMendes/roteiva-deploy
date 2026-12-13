import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readCloudflareEnvironment, verifyCloudflareDevConfig, verifyCloudflareVersion, verifyPrivilegedTools } from './publish-web-cloudflare-direct-dev.mjs';
import { assertScopedStage } from './verify-web-provider-partition.mjs';
import { authenticatedScopedDevMaster, cloudflareReadOnlyDev, promoteScopedDevExactly, requireExactDevLedger, ACCOUNT, API_ORIGIN, DB, UUID, WORKER } from './web-cloudflare-dev-scoped-guard.mjs';

import { reviewedQueueRelease,openReviewedQueueLifecycle,onlyApprovedNewQueueBindings } from './web-cloudflare-queue-release.mjs';

const SCRIPT='/client/v4/accounts/'+ACCOUNT+'/workers/scripts/'+WORKER;
const GUARDS=['environment','guard-environment','guard-migrations','guard-secrets','guard-token-scope','reviewed-additive-migrations'];
const roles=version=>{
 const b=version.resources?.bindings;
 assert.ok(Array.isArray(b)&&b.length>0&&new Set(b.map(x=>x.name)).size===b.length);
 return [...b].sort((a,b)=>a.name.localeCompare(b.name));
};
const normalFile=(p,max=30_000_000)=>{
 const st=lstatSync(p);assert.ok(st.isFile()&&st.nlink===1&&st.size<=max,'Invalid scoped staged file');return readFileSync(p);
};
export function verifyUpdatedDevVersion(version,{id,expected,annotation,baseline,queuePlan}){
 assert.equal(version.id,id);
 assert.equal(version.annotations?.['workers/message'],annotation);
 verifyCloudflareVersion({version,expected});
 onlyApprovedNewQueueBindings(roles(version),roles(baseline),queuePlan);
 assert.deepEqual(version.resources.script_runtime,baseline.resources.script_runtime,'Cloudflare DEV compatibility changed');
}
export function readDevScopedUpload(text,previous){
 assert.ok(typeof text==='string'&&Buffer.byteLength(text)<=1_000_000);
 const rows=text.trim().split('\n').map(row=>JSON.parse(row)).filter(x=>x.type==='version-upload');
 assert.ok(rows.length===1&&rows[0].worker_name===WORKER&&UUID.test(rows[0].version_id??'')&&rows[0].version_id!==previous);
 return rows[0].version_id;
}
const cli=(args,cwd,env,name)=>{
 try{return execFileSync(process.execPath,args,{cwd,env,stdio:['ignore','pipe','pipe'],timeout:180000,maxBuffer:8_000_000}).toString().trim();}
 catch{throw Error(name+' failed; protected output suppressed');}
};

let phase='exact owner master/CI/split evidence';
export async function publishCloudflareScopedDev(env=process.env){
 const trusted=await authenticatedScopedDevMaster(env);
 const {partition,meta}=trusted;
 assert.equal(env.BUILT_PARTITION_ROOT,partition.root);
 const wanted=env.PREVIOUS_WORKER_VERSION;assert.match(wanted,UUID);
 const scratch=realpathSync(env.RUNNER_TEMP),stage=env.STAGE;
 assert.equal(realpathSync(stage),stage);
 assert.ok(stage.startsWith(scratch+'/roteiva-dev-cf-scoped-')&&stage.endsWith('/scope/cloudflare'));
 phase='host-only scope seal and pinned guards';
 const sealed=()=>assertScopedStage(stage,{provider:'cloudflare',expectedScope:'cloudflare',receipt:partition,meta});
 const pristine=sealed();verifyPrivilegedTools(stage);
 const cfgBytes=normalFile(join(stage,'api','wrangler.jsonc')); const cfg=JSON.parse(cfgBytes);
 const expected=verifyCloudflareDevConfig(cfg,env);
 const read=cloudflareReadOnlyDev(env.CLOUDFLARE_API_TOKEN);
 const reviewedQueues=reviewedQueueRelease(env,{cfgBytes,target:'dev',sourceSha:partition.sourceSha,previousWorker:wanted});
 const preConfig=reviewedQueues?.priorConfig??expected;
 const annotation='roteiva-web-dev '+partition.sourceSha+' '+partition.aggregateCore;
 const queueFlow=openReviewedQueueLifecycle(reviewedQueues,{token:env.CLOUDFLARE_API_TOKEN,read,script:SCRIPT,annotation,target:'dev',
  reauthorize:async()=>{assert.deepEqual(await authenticatedScopedDevMaster(env),trusted);assert.deepEqual(sealed(),pristine);}});
 const previous=async()=>{
  assert.equal(await readCloudflareEnvironment(read,preConfig),wanted,'Prior canonical DEV version moved');
  const v=await read(SCRIPT+'/versions/'+wanted);assert.equal(v.id,wanted);
  verifyCloudflareVersion({version:v,expected:preConfig});return v;
 };
 phase='canonical existing DEV Worker';
 const baseline=await previous();
 if(env.GITHUB_STEP_SUMMARY)appendFileSync(env.GITHUB_STEP_SUMMARY,'Cloudflare DEV rollback Worker: '+wanted+'\n');
 const owned=mkdtempSync(join(scratch,'roteiva-cf-scope-owner-')),api=join(owned,'api');
 try{
  for(const p of ['api','api/migrations','api/scripts','shared','scripts'])mkdirSync(join(owned,p),{mode:0o700});
  const migrations=readdirSync(join(stage,'api','migrations'));
  const paths=['api/worker.js','api/wrangler.jsonc','shared/environments.ts','scripts/smoke-environment.mjs',
    ...migrations.map(x=>'api/migrations/'+x),...GUARDS.map(x=>'api/scripts/'+x+'.mjs')];
  assert.ok(migrations.length>0&&migrations.every(x=>/^\d{4}_[A-Za-z0-9_-]+\.sql$/.test(x)));
  for(const rel of paths)writeFileSync(join(owned,rel),normalFile(join(stage,rel)),{mode:0o600,flag:'wx'});
  verifyPrivilegedTools(owned);
  const tools=fileURLToPath(new URL('../tooling/backoffice-deploy/node_modules',import.meta.url));
  const wrangler=join(tools,'wrangler','bin','wrangler.js');
  assert.ok(lstatSync(wrangler).isFile());symlinkSync(tools,join(api,'node_modules'),'dir');
  const clean={PATH:env.PATH,HOME:owned,CI:'true',CLOUDFLARE_API_TOKEN:env.CLOUDFLARE_API_TOKEN,
    CLOUDFLARE_ACCOUNT_ID:ACCOUNT,CLOUDFLARE_D1_DATABASE_ID:DB,API_BASE_URL:API_ORIGIN,
    WRANGLER_SEND_METRICS:'false',WRANGLER_WRITE_LOGS:'false'};
  const guard=(name,flags=[])=>cli(['scripts/'+name+'.mjs','dev',...flags],api,clean,name);
  phase='existing D1 schema, Worker secret and credential checks';
  guard('guard-environment',['--before-migrations']);guard('guard-token-scope');guard('guard-secrets');
  const ledger=JSON.parse(guard('guard-migrations').split('\n').at(-1));
  assert.equal(ledger.environment,'dev');assert.equal(ledger.guard,'passed');assert.deepEqual(ledger.pendingMigrations,[]);
  guard('guard-environment');await requireExactDevLedger(read,migrations);
  assert.deepEqual(await previous(),baseline);
  assert.deepEqual(await authenticatedScopedDevMaster(env),trusted);
  assert.deepEqual(sealed(),pristine);
  phase='prepare reviewed DEV queues before uploading the new Worker';
  if(queueFlow) await queueFlow.prepare();
  phase='sealed DEV version upload without traffic';
  const output=join(owned,'version.ndjson');
  cli([wrangler,'versions','upload','worker.js','--name',WORKER,'--no-bundle','--env','dev','--config','wrangler.jsonc',
    '--message',annotation],api,{...clean,WRANGLER_OUTPUT_FILE_PATH:output},'nontraffic Worker version upload');
  const candidate=readDevScopedUpload(normalFile(output,1_000_000).toString(),wanted);
  const expectation={id:candidate,expected,annotation,baseline,queuePlan:reviewedQueues?.plan};
  verifyUpdatedDevVersion(await read(SCRIPT+'/versions/'+candidate),expectation);
  phase='immediate owner scope, provider and D1 verification before traffic';
  assert.deepEqual(await authenticatedScopedDevMaster(env),trusted);assert.deepEqual(sealed(),pristine);
  await requireExactDevLedger(read,migrations);
  assert.deepEqual(await previous(),baseline);
  phase='one protected DEV traffic promotion';
  const promoted=await promoteScopedDevExactly({read,token:clean.CLOUDFLARE_API_TOKEN,previous:wanted,candidate});
  phase='activate reviewed DEV consumers on the exact live Worker';
  const queueReceipt=queueFlow?await queueFlow.activate(candidate):null;
  phase='DEV live verification and existing-data smoke';
  assert.equal(await readCloudflareEnvironment(read,expected),candidate);
  verifyUpdatedDevVersion(await read(SCRIPT+'/versions/'+candidate),expectation);
  guard('guard-secrets');await requireExactDevLedger(read,migrations);
  cli(['scripts/smoke-environment.mjs','dev'],owned,{PATH:env.PATH,HOME:owned},'read-only DEV runtime smoke');
  assert.equal(await readCloudflareEnvironment(read,expected),candidate);
  assert.deepEqual(await authenticatedScopedDevMaster(env),trusted);
  if(queueReceipt)console.log('ROTEIVA_WEB_QUEUE_LIFECYCLE_DEV_V1',JSON.stringify(queueReceipt));
  console.log('ROTEIVA_WEB_CLOUDFLARE_SCOPED_DEV_V1',partition.sourceSha,partition.root,partition.aggregateCore,promoted.version,promoted.rollback);
 }finally{rmSync(owned,{recursive:true,force:true});}
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)(async()=>{
 if(process.argv[2]==='verify-only'){
  assert.equal(process.argv.length,3);
  assert.ok(!process.env.CLOUDFLARE_API_TOKEN&&!process.env.FIREBASE_TOKEN&&!process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN);
  const p=await authenticatedScopedDevMaster(process.env);
  console.log('Trusted next-source DEV Cloudflare proof verified without provider authority.',p.partition.root);
  return;
 }
 assert.equal(process.argv.length,2);
 await publishCloudflareScopedDev();
})().catch(()=>{
 console.error('Scoped Cloudflare DEV stopped at '+phase+'; no successful receipt. Verify actual state before any further action.');
 process.exitCode=1;
});
