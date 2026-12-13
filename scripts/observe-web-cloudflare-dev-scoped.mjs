import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { readCloudflareEnvironment, verifyCloudflareDevConfig, verifyCloudflareVersion } from './publish-web-cloudflare-direct-dev.mjs';
import { verifyScopedDevCloudflarePublication } from './verify-web-cloudflare-dev-scoped-readback.mjs';

const REPO='EwertonMendes/roteiva-deploy',SRC='EwertonMendes/roteiva-web';
const ACCOUNT='71d7d72a003796ba12b6bf23d149916c',WORKER='roteiva-api-dev',DB='4fa31040-0cde-45dc-8140-cd784b5463a0';
const API_ORIGIN='https://roteiva-api-dev.roteiva-dev.workers.dev',HOST='https://api.cloudflare.com',ROOT='/client/v4/accounts/'+ACCOUNT;
const CF=ROOT+'/workers/scripts/'+WORKER,D1=ROOT+'/d1/database/'+DB+'/query';
const UUID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const MIGRATION=/^\d{4}_[A-Za-z0-9_-]+\.sql$/;
const SHA=/^[a-f0-9]{40}$/,ID=/^[1-9][0-9]{0,14}$/;
const roleIds=val=>val?.map(v=>({version_id:v.version_id,percentage:v.percentage}));
// No Cloudflare write method here. D1's API requires POST even for the one fixed SELECT.
export function scopedObserverReads(token,request=fetch){
 assert.ok(token&&!/\s/.test(token));
 return async key=>{
   const url=new URL(key,HOST),p=url.pathname;
   assert.equal(url.origin,HOST);assert.equal(url.hash,'');
   const d1=key===D1;
   const known=d1||[CF+'/deployments',CF+'/subdomain',CF+'/schedules'].includes(key)||
     (key.startsWith(CF+'/versions/')&&UUID.test(key.slice((CF+'/versions/').length)))||
     key===ROOT+'/workers/domains?service='+WORKER||
     (p===ROOT+'/queues'&&/^\?name=[a-zA-Z0-9_-]{1,128}$/.test(url.search))||
     (p.startsWith(ROOT+'/queues/')&&/^\/[a-f0-9]{32}\/consumers$/.test(p.slice((ROOT+'/queues').length))&&url.search==='');
   assert.ok(known,'Unexpected Cloudflare read target');
   const headers={Authorization:'Bearer '+token,Accept:'application/json','Cache-Control':'no-cache'};
   if(d1)headers['Content-Type']='application/json';
   const r=await request(url,{method:d1?'POST':'GET',headers,redirect:'error',cache:'no-store',signal:AbortSignal.timeout(15000),
     ...(d1?{body:JSON.stringify({sql:'SELECT name FROM d1_migrations ORDER BY name LIMIT 1001',params:[]})}:{})});
   assert.ok(r.ok,'Canonical provider read failed');
   const j=await r.json();assert.equal(j.success,true);
   if(d1){assert.ok(j.result?.length===1&&j.result[0].success===true&&Array.isArray(j.result[0].results));return j.result[0].results;}
   return j.result;
 };
}
async function exactLedger(read,expected){
 assert.ok(expected.length>0&&expected.length<=1000&&expected.every(x=>MIGRATION.test(x)));
 assert.equal(new Set(expected).size,expected.length);
 const rows=await read(D1);assert.ok(Array.isArray(rows)&&rows.every(r=>MIGRATION.test(r.name)));
 assert.deepEqual(rows.map(r=>r.name).sort(),[...expected].sort(),'Existing DEV D1 ledger differs from reviewed source');
}
function verifyLiveVersion(version,{id,expected,annotation,baseline}){
 assert.equal(version.id,id);assert.equal(version.annotations?.['workers/message'],annotation);
 verifyCloudflareVersion({version,expected});
 const byName=v=>[...v.resources.bindings].sort((a,b)=>a.name.localeCompare(b.name));
 assert.deepEqual(byName(version),byName(baseline),'Previously reviewed DEV bindings changed');
 assert.deepEqual(version.resources.script_runtime,baseline.resources.script_runtime,'Previously reviewed DEV compatibility changed');
}
export async function observeScopedDevLive({read,expected,published,migrations,health,readActive=readCloudflareEnvironment}){
 assert.match(published.version,UUID);assert.match(published.rollback,UUID);assert.notEqual(published.version,published.rollback);
 const previous=await read(CF+'/versions/'+published.rollback);assert.equal(previous.id,published.rollback);
 verifyCloudflareVersion({version:previous,expected});
 const expectation={id:published.version,expected,annotation:'roteiva-web-dev '+published.sourceSha+' '+published.aggregateCore,baseline:previous};
 const inspect=async()=>{
   assert.equal(await readActive(read,expected),published.version,'Live DEV Worker differs from its reviewed scoped release');
   const {deployments:[active,predecessor]}=await read(CF+'/deployments');
   assert.match(active?.id??'',UUID);assert.match(predecessor?.id??'',UUID);assert.notEqual(active.id,predecessor.id);
   assert.equal(active.strategy,'percentage');assert.equal(active.source,'api');
   assert.deepEqual(roleIds(active.versions),[{version_id:published.version,percentage:100}]);
   assert.deepEqual(roleIds(predecessor.versions),[{version_id:published.rollback,percentage:100}]);
   verifyLiveVersion(await read(CF+'/versions/'+published.version),expectation);
   await exactLedger(read,migrations);
   return active.id;
 };
 const first=await inspect();
 assert.deepEqual(await health(),{status:'ok',environment:'dev'},'Canonical public Cloudflare DEV health unavailable');
 assert.equal(await inspect(),first,'Scoped DEV deployment changed during observation');
 return createHash('sha256').update(JSON.stringify([...migrations].sort())).digest('hex');
}

let phase='owner master-only dispatch';
async function main(env=process.env){
 assert.ok(env.GITHUB_EVENT_NAME==='workflow_dispatch'&&env.GITHUB_REPOSITORY===REPO&&env.GITHUB_REPOSITORY_ID==='1469367994'&&
  env.GITHUB_REF==='refs/heads/master'&&env.GITHUB_ACTOR_ID==='33728924'&&env.GITHUB_TRIGGERING_ACTOR==='EwertonMendes');
 const controllerSha=env.GITHUB_SHA,sourceSha=env.RELEASE_SHA,ciRunId=env.SOURCE_CI_RUN,partitionRunId=env.PARTITION_RUN,workerRunId=env.WORKER_RUN;
 assert.match(controllerSha,SHA);assert.match(sourceSha,SHA);
 for(const x of [ciRunId,partitionRunId,workerRunId])assert.match(x,ID);
 assert.ok(env.GH_TOKEN&&env.SOURCE_READ_TOKEN&&env.CLOUDFLARE_API_TOKEN);
 assert.equal(env.CLOUDFLARE_ACCOUNT_ID,ACCOUNT);assert.equal(env.CLOUDFLARE_D1_DATABASE_ID,DB);assert.equal(env.API_BASE_URL,API_ORIGIN);
 const readGit=(repo,token)=>async path=>{
   const res=await fetch('https://api.github.com/repos/'+repo+path,{redirect:'error',cache:'no-store',signal:AbortSignal.timeout(20000),
      headers:{Authorization:'Bearer '+token,Accept:'application/vnd.github+json','Cache-Control':'no-cache'}});
   assert.ok(res.ok,'GitHub approved content read did not succeed');return res.json();
 };
 const api=readGit(REPO,env.GH_TOKEN),sourceApi=readGit(SRC,env.SOURCE_READ_TOKEN);
 const logs=id=>{
   assert.ok(Number.isSafeInteger(id)&&id>0);
   const result=spawnSync('gh',['api','--allow-escape-sequences','/repos/'+REPO+'/actions/jobs/'+id+'/logs'],{
      env:{PATH:env.PATH,GH_HOST:'github.com',GH_PROMPT_DISABLED:'1',GH_TOKEN:env.GH_TOKEN},encoding:'utf8',
      maxBuffer:8*1024*1024,timeout:25000,stdio:['ignore','pipe','pipe']});
   assert.equal(result.status,0,'Trusted reviewed job log unavailable');return result.stdout;
 };
 const args={api,sourceApi,logs,controllerSha,sourceSha,ciRunId,partitionRunId,workerRunId};
 phase='immutable successful scoped publisher and master admission';
 const published=await verifyScopedDevCloudflarePublication(args);
 phase='exact private source schema/config inventory';
 const [cfg,rows]=await Promise.all([sourceApi('/contents/api/wrangler.jsonc?ref='+sourceSha),
   sourceApi('/contents/api/migrations?ref='+sourceSha)]);
 assert.ok(cfg.path==='api/wrangler.jsonc'&&cfg.type==='file'&&cfg.encoding==='base64'&&typeof cfg.content==='string'&&
   cfg.content.length<=512000&&SHA.test(cfg.sha)&&Array.isArray(rows)&&rows.length>0&&rows.length<=1000);
 assert.ok(rows.every(row=>row.type==='file'&&MIGRATION.test(row.name)&&row.path==='api/migrations/'+row.name&&SHA.test(row.sha)));
 const decoded=JSON.parse(Buffer.from(cfg.content,'base64').toString('utf8'));
 const expected=verifyCloudflareDevConfig({...decoded,main:'worker.js'},env);
 const migrations=rows.map(row=>row.name);
 phase='canonical live Worker/D1 and DEV health (no writes)';
 const health=async()=>{
   const r=await fetch(API_ORIGIN+'/health?scoped-dev-observer='+Date.now(),{redirect:'error',cache:'no-store',
      signal:AbortSignal.timeout(10000),headers:{'Cache-Control':'no-cache'}});
   assert.equal(r.status,200);return r.json();
 };
 const ledgerDigest=await observeScopedDevLive({read:scopedObserverReads(env.CLOUDFLARE_API_TOKEN),expected,published,migrations,health});
 phase='final immutable publisher evidence';
 assert.deepEqual(await verifyScopedDevCloudflarePublication(args),published);
 console.log('ROTEIVA_WEB_CLOUDFLARE_SCOPED_DEV_OBSERVED_V1',published.sourceSha,published.partitionRoot,published.aggregateCore,
  published.workerRunId,published.version,ledgerDigest);
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)main().catch(()=>{
 console.error('Scoped Cloudflare DEV observer refused at '+phase+'; no provider write was attempted.');
 process.exitCode=1;
});
