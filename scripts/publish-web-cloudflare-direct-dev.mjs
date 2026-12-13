import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { appendFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { PILOT, verifyPilotStage } from './prepare-web-dev-direct.mjs';

const ACCOUNT='71d7d72a003796ba12b6bf23d149916c', WORKER='roteiva-api-dev';
const API_BASE='https://roteiva-api-dev.roteiva-dev.workers.dev';
const DB='4fa31040-0cde-45dc-8140-cd784b5463a0';
const UUID=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const HOST='https://api.cloudflare.com';
const ROOT='/client/v4/accounts/'+ACCOUNT;
const SCRIPT=ROOT+'/workers/scripts/'+WORKER;
const GUARDS=['environment','guard-environment','guard-migrations','guard-secrets','guard-token-scope','reviewed-additive-migrations'];
// Independent controller pins of the already-reviewed existing deployment tooling.
const TOOL_BLOBS=Object.freeze({
  'api/scripts/environment.mjs':'7a213a316a15cbf897de07185e15c9d91bb0d2b4',
  'api/scripts/guard-environment.mjs':'4a0f88afd4ce455f4728df1a784fa0ae8cd3beec',
  'api/scripts/guard-migrations.mjs':'52adebd9ba4c6b725e63614db5c3021e676a0ca7',
  'api/scripts/guard-secrets.mjs':'dd4f4d1281ff377fb67d6d20a23fba55a17c8c69',
  'api/scripts/guard-token-scope.mjs':'193e6244782c2663d2b4ded21c9a4c4e33d1de6a',
  'api/scripts/reviewed-additive-migrations.mjs':'4c052fc341b43581e1a7d5c5e6eeaffcadd5968f',
  'scripts/smoke-environment.mjs':'0b8c6201a10d133ef82551cd62849ec0dedd216c',
  'shared/environments.ts':'f895828c1ff67d181cab5c4a703a7181a026fe36',
});
export function verifyPrivilegedTools(stage) {
  for(const [rel,expected] of Object.entries(TOOL_BLOBS)){
    const path=join(stage,rel), st=lstatSync(path);
    assert.ok(st.isFile()&&!st.isSymbolicLink()&&st.nlink===1&&st.size<=1000000,'Invalid trusted guard file');
    const bytes=readFileSync(path);
    const value=createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex');
    assert.equal(value,expected,'Guard or runtime smoke code requires an independent controller review');
  }
}
const expectedMessage=()=> 'roteiva-web-dev '+PILOT.sha+' '+PILOT.core;
const same=(left,right,label)=>assert.deepEqual(left,right,'Unexpected '+label);
const sorted=xs=>[...xs].sort();

export function verifyCloudflareDevConfig(cfg,env) {
  assert.equal(cfg.main,'worker.js');
  const dev=cfg.env?.dev;
  assert.equal(dev?.name,WORKER);
  assert.equal(dev.account_id,ACCOUNT);
  assert.equal(dev.d1_databases.length,1);
  const [db]=dev.d1_databases;
  assert.equal(db.database_id,DB); assert.equal(db.database_name,'roteiva-drive-dev'); assert.equal(db.binding,'DB');
  assert.equal(dev.vars.ENVIRONMENT,'dev'); assert.equal(dev.vars.FIREBASE_PROJECT_ID,'roteiva-web-dev');
  assert.equal(dev.workers_dev,true); assert.equal(dev.preview_urls,false);
  assert.ok(!dev.route && (dev.routes?.length??0)===0,'Unexpected DEV custom route');
  assert.equal(env.CLOUDFLARE_ACCOUNT_ID,ACCOUNT);
  assert.equal(env.CLOUDFLARE_D1_DATABASE_ID,DB);
  assert.equal(env.API_BASE_URL,API_BASE);
  return dev;
}

function bindingMap(bindings){
  assert.ok(Array.isArray(bindings));
  const byName=new Map(bindings.map(b=>[b.name,b]));
  assert.equal(byName.size,bindings.length,'Duplicate Cloudflare version bindings');
  return byName;
}
export function verifyCloudflareVersion({ version, expected, published=false, previous }) {
  assert.match(version.id??'',UUID);
  if(published){
    assert.notEqual(version.id,previous,'Cloudflare still serves the prior Worker');
    assert.equal(version.annotations?.['workers/message'],expectedMessage(),'Worker version is not the approved SHA and digest');
  }
  const binds=bindingMap(version.resources?.bindings);
  const selected=(name,type)=>{
    const b=binds.get(name);
    assert.equal(b?.type,type,'Unexpected Cloudflare binding type');
    return b;
  };
  const desired=new Set(Object.keys(expected.vars));
  for(const [name,value] of Object.entries(expected.vars)){
    const b=selected(name,typeof value==='string'?'plain_text':'json');
    same(typeof value==='string'?b.text:b.json,value,'DEV runtime variable');
  }
  for(const item of expected.d1_databases){
    desired.add(item.binding);assert.equal(selected(item.binding,'d1').id,item.database_id);
  }
  for(const item of expected.kv_namespaces??[]){
    desired.add(item.binding);assert.equal(selected(item.binding,'kv_namespace').namespace_id,item.id);
  }
  for(const item of expected.r2_buckets??[]){
    desired.add(item.binding);assert.equal(selected(item.binding,'r2_bucket').bucket_name,item.bucket_name);
  }
  for(const item of expected.queues?.producers??[]){
    desired.add(item.binding);assert.equal(selected(item.binding,'queue').queue_name,item.queue);
  }
  for(const item of expected.ratelimits??[]){
    desired.add(item.name);
    const actual=selected(item.name,'ratelimit');
    same(actual.namespace_id,item.namespace_id,'rate limit namespace');
    same(actual.simple,item.simple,'rate limit policy');
  }
  for(const [name,found] of binds){
    assert.ok(desired.has(name)||found.type==='secret_text','Unexpected unreviewed Worker binding');
  }
}

const uuid=id=>{assert.match(id??'',UUID,'Unexpected Cloudflare version identity');return id;};
export function verifyQueueConsumerWorker(consumers) {
  assert.ok(Array.isArray(consumers)&&consumers.length===1,'Expected exactly one existing queue consumer');
  const consumer=consumers[0];
  const aliases=['script','script_name'].filter(key=>Object.hasOwn(consumer,key));
  assert.ok(aliases.length>0&&aliases.every(key=>consumer[key]===WORKER),
    'Queue consumer differs from approved existing DEV target');
  return consumer;
}
export async function readCloudflareEnvironment(api, expected, {published=false,previous}={}){
  const {deployments}=await api(SCRIPT+'/deployments');
  const [latest]=deployments??[];
  assert.ok(latest?.versions?.length===1 && latest.versions[0].percentage===100,'Expected one fully active DEV Worker');
  const versionId=uuid(latest.versions[0].version_id);
  const version=await api(SCRIPT+'/versions/'+versionId);
  assert.equal(version.id,versionId,'Worker version response mismatch');
  verifyCloudflareVersion({version,expected,published,previous});
  const [subdomain,cron,domains]=await Promise.all([
    api(SCRIPT+'/subdomain'),api(SCRIPT+'/schedules'),api(ROOT+'/workers/domains?service='+WORKER),
  ]);
  assert.equal(subdomain.enabled,true);
  assert.equal(subdomain.previews_enabled,false);
  assert.ok(Array.isArray(cron.schedules));
  same(sorted(cron.schedules.map(item=>item.cron)),sorted(expected.triggers.crons),'existing DEV cron triggers');
  same(domains,[],'existing DEV custom domains');
  for(const wanted of expected.queues?.consumers??[]){
    const queue=await api(ROOT+'/queues?name='+encodeURIComponent(wanted.queue));
    assert.ok(Array.isArray(queue)&&queue.length===1&&queue[0].queue_name===wanted.queue,
      'Expected existing approved DEV queue');
    assert.match(queue[0].queue_id??'',/^[a-f0-9]{32}$/);
    const deadLetter=await api(ROOT+'/queues?name='+encodeURIComponent(wanted.dead_letter_queue));
    assert.ok(Array.isArray(deadLetter)&&deadLetter.length===1&&deadLetter[0].queue_name===wanted.dead_letter_queue,
      'Expected existing approved DEV queue dead-letter destination');
    const consumers=await api(ROOT+'/queues/'+queue[0].queue_id+'/consumers');
    const existing=verifyQueueConsumerWorker(consumers);
    assert.equal(existing.dead_letter_queue,wanted.dead_letter_queue,'Queue dead letter routing drift');
    same(existing.settings?.batch_size,wanted.max_batch_size,'queue batch size');
    same(existing.settings?.max_wait_time_ms,wanted.max_batch_timeout*1000,'queue batch wait');
    same(existing.settings?.max_concurrency,wanted.max_concurrency,'queue concurrency');
    same(existing.settings?.max_retries,wanted.max_retries,'queue retry count');
  }
  return versionId;
}

function apiClient(token){
  assert.ok(token&&!/\s/.test(token),'Expected protected credential');
  return async path=>{
    const url=new URL(path,HOST);
    assert.equal(url.origin,HOST);
    const queuePath=url.pathname.slice((ROOT+'/queues').length);
    assert.ok(url.pathname.startsWith(ROOT+'/workers/')||url.pathname===ROOT+'/queues'||
      (url.pathname.startsWith(ROOT+'/queues/')&&/^\/[0-9a-f]{32}\/consumers$/.test(queuePath)),
      'Unexpected Cloudflare destination');
    const res=await fetch(url,{method:'GET',redirect:'error',signal:AbortSignal.timeout(15000),
      headers:{Authorization:'Bearer '+token,Accept:'application/json'}});
    assert.ok(res.ok,'Cloudflare readback rejected (HTTP '+res.status+')');
    const data=await res.json();
    assert.equal(data.success,true,'Cloudflare readback failed');
    return data.result;
  };
}

function runPrivate(args,cwd,env,step){
  try{return execFileSync(process.execPath,args,{cwd,env,stdio:['ignore','pipe','pipe'],timeout:180000,maxBuffer:8_000_000}).toString().trim();}
  catch{throw Error(step+' failed; protected output suppressed');}
}

const copy=(src,dst)=>{
  const s=lstatSync(src);
  assert.ok(s.isFile()&&!s.isSymbolicLink()&&s.nlink===1&&s.size<=30_000_000,'Invalid sealed Cloudflare file');
  writeFileSync(dst,readFileSync(src),{mode:0o600,flag:'wx'});
};

let preflightPhase='approved release identity';
async function main(){
  const e=process.env;
  assert.equal(e.RELEASE_SHA,PILOT.sha);
  assert.equal(e.EXPECTED_CORE,PILOT.core);assert.equal(e.RELEASE_TARGET,'dev');
  assert.equal(e.CONFIRM_PUBLISH,'PUBLISH EXACT ROTEIVA WEB DEV CLOUDFLARE ONLY');
  preflightPhase='sealed path and core parity';
  const scratch=realpathSync(e.RUNNER_TEMP);
  const stage=e.STAGE;
  assert.equal(realpathSync(stage),stage,'Potentially aliased Web stage');
  assert.ok(stage.startsWith(scratch+'/web-direct-dev-')&&stage.endsWith('/sealed-stage'));
  const state=verifyPilotStage(stage,e.EXPECTED_CORE);
  preflightPhase='independent privileged tooling pins';
  verifyPrivilegedTools(stage);
  preflightPhase='protected DEV account and destination';
  const expected=verifyCloudflareDevConfig(JSON.parse(readFileSync(join(stage,'api','wrangler.jsonc'),'utf8')),e);
  const api=apiClient(e.CLOUDFLARE_API_TOKEN);
  // Pilot is code-only: refuse drift rather than reconcile or provision any new cloud resource.
  preflightPhase='existing Cloudflare DEV resource readback';
  const previous=await readCloudflareEnvironment(api,expected);
  const stepSummary=e.GITHUB_STEP_SUMMARY;
  if(stepSummary)appendFileSync(stepSummary,'Previous Cloudflare DEV Worker version: '+previous+'\n');
  const temp=mkdtempSync(join(scratch,'web-cloudflare-owned-'));
  const base=join(temp,'api');
  const env={PATH:e.PATH,HOME:temp,CI:'true',CLOUDFLARE_API_TOKEN:e.CLOUDFLARE_API_TOKEN,
    CLOUDFLARE_ACCOUNT_ID:ACCOUNT,CLOUDFLARE_D1_DATABASE_ID:DB,API_BASE_URL:API_BASE,
    WRANGLER_SEND_METRICS:'false',WRANGLER_WRITE_LOGS:'false'};
  let stageName='guard and preflight';
  try{
    for(const dir of ['api','api/migrations','api/scripts','shared','scripts'])mkdirSync(join(temp,dir),{mode:0o700});
    const migrations=readdirSync(join(stage,'api','migrations'));
    assert.ok(migrations.length>0&&migrations.every(item=>/^\d{4}_[a-zA-Z0-9_-]+\.sql$/.test(item)),
      'Unexpected D1 migrations path');
    const paths=['api/worker.js','api/wrangler.jsonc','shared/environments.ts','scripts/smoke-environment.mjs',
      ...migrations.map(n=>'api/migrations/'+n),...GUARDS.map(n=>'api/scripts/'+n+'.mjs')];
    for(const file of paths)copy(join(stage,file),join(temp,file));
    const tools=fileURLToPath(new URL('../tooling/backoffice-deploy/node_modules',import.meta.url));
    const wrangler=join(tools,'wrangler','bin','wrangler.js');
    assert.ok(lstatSync(wrangler).isFile(),'Pinned trusted Wrangler not installed');
    symlinkSync(tools,join(base,'node_modules'),'dir');
    const pipe=(file,flags=[])=>runPrivate(['scripts/'+file+'.mjs','dev',...flags],base,env,file);
    pipe('guard-environment',['--before-migrations']);
    pipe('guard-token-scope');pipe('guard-secrets');
    const migrationsGuard=JSON.parse(pipe('guard-migrations').split('\n').at(-1));
    assert.equal(migrationsGuard.environment,'dev');
    assert.equal(migrationsGuard.guard,'passed');
    same(migrationsGuard.pendingMigrations,[],'pending DEV schema migrations');
    // Do not run D1 writes or sealing in this pilot. It must already be on the reviewed schema,
    // so rollback is code/config only. The legacy reviewed migration-only path remains unchanged.
    pipe('guard-environment');
    assert.equal(await readCloudflareEnvironment(api,expected),previous,'Active Cloudflare DEV version changed during staging');
    assert.deepEqual(verifyPilotStage(stage,e.EXPECTED_CORE),state,'Sealed build changed before publication');
    stageName='approved Worker publication';
    runPrivate([wrangler,'deploy','worker.js','--no-bundle','--env','dev','--config','wrangler.jsonc',
      '--message',expectedMessage()],base,env,stageName);
    stageName='Cloudflare DEV readback and smoke';
    const version=await readCloudflareEnvironment(api,expected,{published:true,previous});
    pipe('guard-secrets');
    runPrivate(['scripts/smoke-environment.mjs','dev'],temp,{PATH:e.PATH,HOME:temp},'DEV runtime smoke');
    assert.equal(await readCloudflareEnvironment(api,expected,{published:true,previous}),version);
    if(stepSummary)appendFileSync(stepSummary,'DEV Cloudflare Worker verified: '+version+' for '+PILOT.sha+'\n');
    console.log('ROTEIVA_WEB_CLOUDFLARE_DEV_V1 '+PILOT.sha+' '+PILOT.core+' '+version);
  }catch(error){
    // Prior version is recorded separately. Never attempt automatic D1 or infra rollback.
    console.error('Cloudflare DEV '+stageName+' failed; no successful publication receipt. Check actual state before any retry.');
    process.exitCode=1;
  }finally{rmSync(temp,{recursive:true,force:true});}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)main().catch(()=>{
  console.error('Cloudflare DEV verification failed at '+preflightPhase+'; no follow-on provider authorized.');
  process.exitCode=1;
});
