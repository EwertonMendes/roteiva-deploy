import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { verifyPartitionEnvelope } from './verify-web-provider-partition.mjs';

const OWNER='33728924', REPOSITORY='EwertonMendes/roteiva-deploy';
const SOURCE='EwertonMendes/roteiva-web', RUN=/^[1-9][0-9]{0,14}$/, SHA=/^[0-9a-f]{40}$/;
export const UUID=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
export const ACCOUNT='71d7d72a003796ba12b6bf23d149916c', WORKER='roteiva-api-dev';
export const DB='4fa31040-0cde-45dc-8140-cd784b5463a0';
export const API_ORIGIN='https://roteiva-api-dev.roteiva-dev.workers.dev';
const HOST='https://api.cloudflare.com', ROOT='/client/v4/accounts/'+ACCOUNT;
const SCRIPT=ROOT+'/workers/scripts/'+WORKER, DEPLOY=SCRIPT+'/deployments';
const D1=ROOT+'/d1/database/'+DB+'/query';
const MIGRATION=/^\d{4}_[A-Za-z0-9_-]+\.sql$/;
export function scopedDevMeta(sourceSha){
 assert.match(sourceSha,SHA);return {source:SOURCE,sourceRepositoryId:1422595328,sourceSha,target:'dev',
   projectId:'roteiva-web-dev',workerName:WORKER,d1DatabaseName:'roteiva-drive-dev',billing:null};
}
export function ownerScopedDevInputs(env){
 assert.ok(env.GITHUB_EVENT_NAME==='workflow_dispatch'&&env.GITHUB_REPOSITORY_ID==='1469367994'&&
  env.GITHUB_REPOSITORY===REPOSITORY&&env.GITHUB_REF==='refs/heads/master'&&env.GITHUB_ACTOR_ID===OWNER&&
  env.GITHUB_TRIGGERING_ACTOR==='EwertonMendes','Controller must be same-repository owner-dispatched master');
 assert.equal(env.RELEASE_TARGET,'dev');
 assert.match(env.GITHUB_SHA??'',SHA);assert.match(env.RELEASE_SHA??'',SHA);
 assert.match(env.SOURCE_CI_RUN??'',RUN);assert.match(env.PARTITION_RUN??'',RUN);
 assert.notEqual(env.SOURCE_CI_RUN,env.PARTITION_RUN);
 assert.match(env.PREVIOUS_WORKER_VERSION??'',UUID);
 return {controllerSha:env.GITHUB_SHA,sourceSha:env.RELEASE_SHA,ciRunId:env.SOURCE_CI_RUN,partitionRunId:env.PARTITION_RUN};
}
export function canonicalMasterDevProof(value,inputs){
 const a=value.admission;
 assert.ok(a.mode==='reviewed-master-dev'&&a.gitRef==='refs/heads/master'&&a.target==='dev'&&
  a.sourceSha===inputs.sourceSha&&a.expectedMaster===inputs.sourceSha&&a.prNumber===''&&
  String(a.runId)===inputs.ciRunId&&Number.isSafeInteger(a.attempt)&&a.attempt>0&&
  Number.isSafeInteger(a.sourceJob)&&a.sourceJob>0,'Open PR, stale or different source CI cannot publish');
 assert.equal(value.scopeVerified,true);assert.equal(value.disposition,'verification-only-no-provider-write');
 const part=verifyPartitionEnvelope(value.partition,{sourceSha:inputs.sourceSha,target:'dev',profile:'normal-dev'});
 return {admission:{...a},partition:part,meta:scopedDevMeta(inputs.sourceSha)};
}
export async function authenticatedScopedDevMaster(env,verify){
 const inputs=ownerScopedDevInputs(env);
 assert.ok(env.GH_TOKEN&&env.SOURCE_READ_TOKEN);
 if(!verify)({verifyMasterDevPartitionRelease:verify}=await import('./verify-web-dev-master-partition-receipt.mjs'));
 assert.equal(typeof verify,'function','Reviewed reusable master DEV proof is not installed');
 const get=(repo,tok)=>async path=>{
  const r=await fetch('https://api.github.com/repos/'+repo+path,{redirect:'error',cache:'no-store',
   signal:AbortSignal.timeout(20000),headers:{Authorization:'Bearer '+tok,Accept:'application/vnd.github+json','Cache-Control':'no-cache'}});
  assert.ok(r.ok,'GitHub scoped release evidence unavailable (HTTP '+r.status+')');return r.json();
 };
 const api=get(REPOSITORY,env.GH_TOKEN),sourceApi=get(SOURCE,env.SOURCE_READ_TOKEN);
 const logs=id=>{
  assert.ok(Number.isSafeInteger(id)&&id>0);
  const res=spawnSync('gh',['api','--allow-escape-sequences','/repos/'+REPOSITORY+'/actions/jobs/'+id+'/logs'],{
   env:{PATH:env.PATH,GH_HOST:'github.com',GH_PROMPT_DISABLED:'1',GH_TOKEN:env.GH_TOKEN},encoding:'utf8',
   stdio:['ignore','pipe','pipe'],timeout:25000,maxBuffer:8*1024*1024});
  assert.equal(res.status,0,'Trusted read-only proof unavailable');return res.stdout;
 };
 return canonicalMasterDevProof(await verify({...inputs,api,sourceApi,logs}),inputs);
}
export function cloudflareReadOnlyDev(token,request=fetch){
 assert.ok(token&&!/\s/.test(token));
 return async key=>{
  const url=new URL(key,HOST);
  assert.equal(url.origin,HOST);assert.equal(url.hash,'');
  const s=url.pathname,readD1=s===D1&&url.search==='';
  const permitted=readD1||key===DEPLOY||key===SCRIPT+'/subdomain'||key===SCRIPT+'/schedules'||
   (s===ROOT+'/workers/domains'&&url.search==='?service='+WORKER)||
   (key.startsWith(SCRIPT+'/versions/')&&UUID.test(key.slice((SCRIPT+'/versions/').length)))||
   (s===ROOT+'/queues'&&/^\?name=[a-zA-Z0-9_-]{1,128}$/.test(url.search))||
   (s.startsWith(ROOT+'/queues/')&&/^\/[a-f0-9]{32}\/consumers$/.test(s.slice((ROOT+'/queues').length))&&url.search==='');
  assert.ok(permitted,'Unexpected protected provider read destination');
  const headers={Authorization:'Bearer '+token,Accept:'application/json','Cache-Control':'no-cache'};
  if(readD1)headers['Content-Type']='application/json';
  const args={method:readD1?'POST':'GET',headers,redirect:'error',cache:'no-store',signal:AbortSignal.timeout(15000)};
  if(readD1)args.body=JSON.stringify({sql:'SELECT name FROM d1_migrations ORDER BY name LIMIT 1001',params:[]});
  const r=await request(url,args);assert.ok(r.ok,'Canonical DEV Cloudflare read unavailable (HTTP '+r.status+')');
  const body=await r.json();assert.equal(body.success,true);
  if(readD1){
   assert.ok(body.result?.length===1&&body.result[0].success===true&&Array.isArray(body.result[0].results));
   return body.result[0].results;
  }
  return body.result;
 };
}
export async function requireExactDevLedger(read,expected){
 assert.ok(Array.isArray(expected)&&expected.length>0&&expected.length<=1000&&expected.every(x=>MIGRATION.test(x)));
 assert.equal(new Set(expected).size,expected.length);
 const names=(await read(D1)).map(x=>x.name);
 assert.ok(names.every(n=>MIGRATION.test(n)));
 assert.deepEqual([...names].sort(),[...expected].sort(),'DEV D1 ledger differs; use separately authorized schema lane');
}
const exact=(row,version)=>{
 assert.match(row?.id??'',UUID);assert.match(version,UUID);
 assert.deepEqual(row.versions?.map(v=>({version_id:v.version_id,percentage:v.percentage})),[{version_id:version,percentage:100}]);
};
export async function promoteScopedDevExactly({read,token,previous,candidate,request=fetch}){
 assert.match(previous,UUID);assert.match(candidate,UUID);assert.notEqual(previous,candidate);
 assert.ok(token&&!/\s/.test(token));
 const {deployments:[baseline]}=await read(DEPLOY);exact(baseline,previous);
 const response=await request(HOST+DEPLOY,{method:'POST',redirect:'error',signal:AbortSignal.timeout(25000),
   headers:{Authorization:'Bearer '+token,Accept:'application/json','Content-Type':'application/json'},
   body:JSON.stringify({strategy:'percentage',versions:[{version_id:candidate,percentage:100}]})});
 assert.ok(response.ok,'Traffic update acknowledgment unclear; inspect provider state and do not automatically repeat');
 const {deployments:[active,predecessor]}=await read(DEPLOY);
 exact(active,candidate);exact(predecessor,previous);
 assert.equal(active.strategy,'percentage');assert.equal(predecessor.id,baseline.id);assert.notEqual(active.id,baseline.id);
 return {version:candidate,deploymentId:active.id,rollback:previous};
}
