import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { verifyDevSourceAdmission } from './verify-dev-source-admission.mjs';
import { TARGETS,SHA,HASH,RUN,UUID,MIGRATION,sha256,sealCloudflareInfraPlan,generatedMigration,verifyCloudflareInfraReceipt } from './cloudflare-web-infra-plan.mjs';
import { cloudflareInfraReads, existingCloudflareView, applyReviewedCloudflareD1Plan } from './cloudflare-web-infra-provider.mjs';

const REPO='EwertonMendes/roteiva-deploy',SOURCE='EwertonMendes/roteiva-web',REPO_ID=1469367994,OWNER=33728924;
const CONTRACT=Object.freeze({
 plan:{path:'.github/workflows/cloudflare-web-infra-plan.yml',blob:'eecc6944cffcf8f8f0bd93b84a3caa7812578832',count:1,
   job:'Plan exact reviewed Cloudflare infrastructure without provider authority',
   step:'Seal immutable additive D1 and existing-resource identity plan', marker:'ROTEIVA_CLOUDFLARE_INFRA_PLAN_V1'},
 apply:{path:'.github/workflows/cloudflare-web-infra-apply.yml',blob:'fdc8029e8dc0ec8cdeb3c035002bc098aa124c52',count:2,
   job:'Apply exact reviewed additive Web D1 infrastructure',prior:'Verify immutable reviewed infrastructure plan before environment review',
   step:'Apply only the source-verified D1 plan and verify actual Cloudflare state after',marker:'ROTEIVA_CLOUDFLARE_INFRA_APPLIED_V1'},
});
export function reviewInfraDispatch(env){
 assert.ok(env.GITHUB_EVENT_NAME==='workflow_dispatch'&&env.GITHUB_REPOSITORY===REPO&&String(env.GITHUB_REPOSITORY_ID)===String(REPO_ID)&&
  env.GITHUB_REF==='refs/heads/master'&&String(env.GITHUB_ACTOR_ID)===String(OWNER)&&env.GITHUB_TRIGGERING_ACTOR==='EwertonMendes',
  'Owner-only current master Cloudflare configuration required');
 const controllerSha=env.GITHUB_SHA,sourceSha=env.INFRA_RELEASE_SHA,sourceCiRun=env.INFRA_SOURCE_CI_RUN,
  target=env.INFRA_RELEASE_TARGET,planId=env.INFRA_PLAN_ID;
 assert.match(controllerSha??'',SHA);assert.match(sourceSha??'',SHA);assert.match(sourceCiRun??'',RUN);
 assert.ok(Object.hasOwn(TARGETS,target));assert.match(planId??'',/^[a-z][a-z0-9-]{2,60}$/);
 return {controllerSha,sourceSha,sourceCiRun,target,planId};
}
function getApi(repo,token){
 assert.ok(token);
 return async path=>{
  const r=await fetch('https://api.github.com/repos/'+repo+path,{redirect:'error',cache:'no-store',signal:AbortSignal.timeout(25000),
   headers:{Authorization:'Bearer '+token,Accept:'application/vnd.github+json','Cache-Control':'no-cache'}});
  assert.ok(r.ok,'Immutable GitHub evidence read failed');return r.json();
 };
}
const scopedLogs=(env,id)=>{
 assert.ok(Number.isSafeInteger(id)&&id>0);
 const r=spawnSync('gh',['api','--allow-escape-sequences','/repos/'+REPO+'/actions/jobs/'+id+'/logs'],{
  env:{PATH:env.PATH,GH_HOST:'github.com',GH_PROMPT_DISABLED:'1',GH_TOKEN:env.GH_TOKEN},encoding:'utf8',
  stdio:['ignore','pipe','pipe'],timeout:25000,maxBuffer:8*1024*1024});
 assert.equal(r.status,0,'Bounded exact workflow log unavailable');return r.stdout;
};
async function reviewedHead(api,sha){
 const r=await api('/git/ref/heads/master');
 assert.equal(r.ref,'refs/heads/master');assert.equal(r.object?.type,'commit');assert.equal(r.object?.sha,sha);
}
async function readBytes(api,path,sha,max){
 const f=await api('/contents/'+path+'?ref='+sha);
 assert.ok(f.path===path&&f.type==='file'&&f.encoding==='base64'&&typeof f.content==='string'&&f.content.length<max*2&&
  SHA.test(f.sha??''));
 const bytes=Buffer.from(f.content,'base64');assert.ok(bytes.length>0&&bytes.length<=max);
 assert.equal(createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex'),f.sha);
 return bytes;
}
export async function verifyInfraEvidence({api,logs,runId,controllerSha,kind}){
 assert.match(runId,RUN);assert.match(controllerSha,SHA);
 assert.ok(Object.hasOwn(CONTRACT,kind));const c=CONTRACT[kind];
 const wf=await api('/actions/workflows/'+c.path.split('/').at(-1));
 assert.ok(wf.path===c.path&&wf.state==='active'&&Number.isSafeInteger(wf.id));
 assert.equal((await api('/contents/'+c.path+'?ref='+controllerSha)).sha,c.blob,'Unreviewed Infra workflow blob');
 const route='/actions/runs/'+runId;
 const check=r=>assert.ok(r.id===Number(runId)&&r.workflow_id===wf.id&&r.head_sha===controllerSha&&r.head_branch==='master'&&
  r.head_repository?.id===REPO_ID&&r.repository?.id===REPO_ID&&r.actor?.id===OWNER&&r.triggering_actor?.id===OWNER&&
  r.event==='workflow_dispatch'&&r.status==='completed'&&r.conclusion==='success'&&Number.isSafeInteger(r.run_attempt)&&r.run_attempt>0);
 const r=await api(route);check(r);
 const results=await api(route+'/attempts/'+r.run_attempt+'/jobs?per_page=100');
 assert.ok(results.total_count===c.count&&results.jobs?.length===c.count);
 const job=name=>{
  const j=results.jobs.filter(x=>x.name===name);
  assert.ok(j.length===1&&j[0].status==='completed'&&j[0].conclusion==='success'&&j[0].head_sha===controllerSha&&
    j[0].run_attempt===r.run_attempt&&Number.isSafeInteger(j[0].id)&&j[0].id>0,'No unverified infra job may authorize writes');
  return j[0];
 };
 if(c.prior)job(c.prior);
 const selected=job(c.job),step=selected.steps?.filter(s=>s.name===c.step);
 assert.ok(step?.length===1&&step[0].status==='completed'&&step[0].conclusion==='success');
 assert.equal((await api(route+'/artifacts?per_page=1')).total_count,0,'Artifact transport is prohibited for infra changes');
 const raw=await logs(selected.id);
 assert.ok(typeof raw==='string'&&Buffer.byteLength(raw)<=8*1024*1024);
 const prefix=c.marker+' ';
 const lines=raw.replace(/\r\n?/g,'\n').split('\n').map(l=>l.replace(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z /,''))
  .filter(l=>l.startsWith(prefix));
 assert.ok(lines.length===1&&lines[0].length<=2500,'Expected one exact successful infrastructure receipt');
 const after=await api(route);check(after);assert.equal(after.run_attempt,r.run_attempt);
 return JSON.parse(lines[0].slice(prefix.length));
}
export function confirmDevInfraBeforeProd(dev,prod,devExpected){
 const expectedKeys=['schema','sourceSha','controllerSha','target','planId','sourceCiRun','planDigest','migrationSet',
  'ledger','version','schemaDigest','resources'];
 assert.deepEqual(Object.keys(dev).sort(),expectedKeys.sort());
 assert.equal(dev.schema,1);assert.equal(dev.target,'dev');
 for(const k of ['sourceSha','controllerSha','sourceCiRun','planId','migrationSet'])assert.equal(dev[k],prod[k]);
 for(const [field,value] of [['planDigest',devExpected.planDigest],['ledger',prod.afterLedger],
   ['resources',devExpected.existingResourcesDigest],['version',devExpected.previousWorker]])assert.equal(dev[field],value);
 assert.match(dev.schemaDigest,HASH);
}
async function trustedPlan(env,scope,api,sourceApi){
 const {controllerSha,sourceSha,sourceCiRun,planId}=scope;
 const repo=await api('');assert.ok(repo.id===REPO_ID&&repo.owner?.id===OWNER&&repo.full_name===REPO&&repo.default_branch==='master');
 await reviewedHead(api,controllerSha);await reviewedHead(sourceApi,sourceSha);
 await verifyDevSourceAdmission({sourceApi,mode:'reviewed-master-dev',sourceSha,expectedMaster:sourceSha,runId:sourceCiRun});
 const [descriptorBytes,config,inventory]=await Promise.all([
  readBytes(api,'infra/approved/cloudflare/'+planId+'.json',controllerSha,64_000),
  readBytes(sourceApi,'api/wrangler.jsonc',sourceSha,256_000),
  sourceApi('/contents/api/migrations?ref='+sourceSha),
 ]);
 assert.ok(Array.isArray(inventory)&&inventory.length>0&&inventory.length<=1000&&inventory.every(x=>
  x.type==='file'&&MIGRATION.test(x.name)&&x.path==='api/migrations/'+x.name&&SHA.test(x.sha)));
 const descriptor=JSON.parse(descriptorBytes);
 assert.ok(Array.isArray(descriptor.migrations)&&descriptor.migrations.length>0&&descriptor.migrations.length<=5);
 const pairs=await Promise.all(descriptor.migrations.map(async m=>{
   assert.match(m.file??'',MIGRATION);return [m.file,await readBytes(sourceApi,'api/migrations/'+m.file,sourceSha,16_384)];
 }));
 const prepared=new Map(pairs),common={descriptor,planId,sourceSha,controllerSha,sourceCiRun,configSha256:sha256(config),
  sourceInventory:inventory.map(x=>x.name),readMigration:name=>prepared.get(name)};
 const plan=sealCloudflareInfraPlan({...common,target:scope.target});
 const configData=JSON.parse(config);
 await reviewedHead(api,controllerSha);await reviewedHead(sourceApi,sourceSha);
 return {plan,config:configData,devPlan:sealCloudflareInfraPlan({...common,target:'dev'})};
}
const TOOL_BLOBS=Object.freeze({'package.json':'86163fca990d9c7a6ffdafb6f62e8dea5ae243b9',
 'package-lock.json':'955278f54da109f5493249110961436c615bf631'});
function applyMigrationsOnly(env,target,plan){
 const t=TARGETS[target];
 assert.equal(process.platform,'linux');assert.ok(process.getuid()>0);
 const dir=fileURLToPath(new URL('../tooling/backoffice-deploy/',import.meta.url));
 for(const [name,wanted] of Object.entries(TOOL_BLOBS)){
  const p=join(dir,name),e=lstatSync(p);assert.ok(e.isFile()&&e.nlink===1);
  const b=readFileSync(p);
  assert.equal(createHash('sha1').update('blob '+b.length+'\0').update(b).digest('hex'),wanted,'Reviewed Wrangler toolchain changed');
 }
 const cli=join(dir,'node_modules','wrangler','bin','wrangler.js');
 assert.ok(lstatSync(cli).isFile());
 const scratch=realpathSync(env.RUNNER_TEMP),tmp=mkdtempSync(join(scratch,'approved-cf-infra-d1-'));
 try{
  mkdirSync(join(tmp,'migrations'),{mode:0o700});
  const config=join(tmp,'wrangler.jsonc');
  const cfg={name:'roteiva-reviewed-existing-d1',account_id:t.account,compatibility_date:'2026-10-17',
    env:{[target]:{account_id:t.account,d1_databases:[{binding:'DB',database_name:t.database,database_id:t.db,
      migrations_table:'d1_migrations',migrations_dir:'migrations'}]}}};
  writeFileSync(config,JSON.stringify(cfg,null,2),{mode:0o600,flag:'wx'});
  for(const {file,operation,sha256:hash} of plan.operations){
   assert.match(file,MIGRATION);const sql=generatedMigration(operation);assert.equal(sha256(sql),hash);
   writeFileSync(join(tmp,'migrations',file),sql,{mode:0o600,flag:'wx'});
  }
  const clean={PATH:env.PATH,HOME:tmp,CI:'true',CLOUDFLARE_API_TOKEN:env.CLOUDFLARE_API_TOKEN,
    CLOUDFLARE_ACCOUNT_ID:t.account,WRANGLER_SEND_METRICS:'false',WRANGLER_WRITE_LOGS:'false'};
  try{
   execFileSync(process.execPath,[cli,'d1','migrations','apply','DB','--remote','--env',target,'--config',config],
    {cwd:tmp,env:clean,stdio:['ignore','pipe','pipe'],timeout:240000,maxBuffer:8*1024*1024});
  }catch{
   throw Error('Pinned migration did not fully confirm; inspect ledger/schema before any recovery. Do not automatically retry.');
  }
 }finally{rmSync(tmp,{recursive:true,force:true});}
}
let phase='exact owner target identity';
async function main(env=process.env){
 const mode=process.argv[2];assert.ok(['plan','preflight','apply'].includes(mode)&&process.argv.length===3);
 const scope=reviewInfraDispatch(env);
 if(mode!=='apply')assert.ok(!env.CLOUDFLARE_API_TOKEN&&!env.ACTIONS_ID_TOKEN_REQUEST_TOKEN,'Planner must not receive provider credentials');
 const api=getApi(REPO,env.GH_TOKEN),sourceApi=getApi(SOURCE,env.SOURCE_READ_TOKEN),logs=id=>scopedLogs(env,id);
 const initial=await trustedPlan(env,scope,api,sourceApi),receipt=initial.plan.receipt;
 if(mode==='plan'){
  if(env.GITHUB_STEP_SUMMARY)appendFileSync(env.GITHUB_STEP_SUMMARY,'Cloudflare infrastructure plan only ('+scope.target+
   '). '+receipt.changes+' exact additive D1 change(s); preserve Worker, queues, triggers and approved bindings. No migration or infrastructure write. Exact plan: '+receipt.planDigest+'\n');
  console.log(CONTRACT.plan.marker+' '+JSON.stringify(receipt));return;
 }
 phase='exact no-write plan and successful DEV requirement';
 const authenticate=async()=>{
  const checked=verifyCloudflareInfraReceipt(await verifyInfraEvidence({api,logs,runId:env.INFRA_PLAN_RUN,controllerSha:scope.controllerSha,kind:'plan'}),scope);
  assert.deepEqual(checked,receipt,'Immutable reviewed plan recomputation differs');
  if(scope.target==='prod'){
   assert.notEqual(env.INFRA_DEV_APPLY_RUN,env.INFRA_PLAN_RUN);
   const dev=await verifyInfraEvidence({api,logs,runId:env.INFRA_DEV_APPLY_RUN,controllerSha:scope.controllerSha,kind:'apply'});
   confirmDevInfraBeforeProd(dev,receipt,initial.devPlan.receipt);
  }else assert.ok(!env.INFRA_DEV_APPLY_RUN);
  await reviewedHead(api,scope.controllerSha);await reviewedHead(sourceApi,scope.sourceSha);
 };
 await authenticate();
 if(env.GITHUB_STEP_SUMMARY)appendFileSync(env.GITHUB_STEP_SUMMARY,'Exact reviewed Cloudflare Infra '+scope.target+
  ' plan '+receipt.planDigest+'. '+receipt.changes+' additive D1 change(s); no deletion, Worker publication or resource reconciliation.\n');
 if(mode==='preflight')return;
 phase='existing Worker, D1 and provider infrastructure pre/postflight';
 const t=TARGETS[scope.target];
 assert.equal(env.CLOUDFLARE_ACCOUNT_ID,t.account);assert.equal(env.CLOUDFLARE_D1_DATABASE_ID,t.db);assert.equal(env.API_BASE_URL,t.origin);
 const provider=cloudflareInfraReads(scope.target,env.CLOUDFLARE_API_TOKEN);
 const health=async()=>{
  const r=await fetch(t.origin+'/health?infra-proof='+Date.now(),{cache:'no-store',redirect:'error',signal:AbortSignal.timeout(10000)});
  assert.equal(r.status,200);return r.json();
 };
 const out=await applyReviewedCloudflareD1Plan({plan:initial.plan,target:scope.target,live:()=>existingCloudflareView(provider,scope.target,receipt.previousWorker,initial.config),
  query:provider.query,health,reauthorize:authenticate,applyOnce:()=>applyMigrationsOnly(env,scope.target,initial.plan)});
 console.log(CONTRACT.apply.marker+' '+JSON.stringify({schema:1,sourceSha:scope.sourceSha,controllerSha:scope.controllerSha,target:scope.target,
  planId:scope.planId,sourceCiRun:scope.sourceCiRun,planDigest:out.planDigest,migrationSet:out.migrationSet,ledger:out.ledger,
  version:out.version,schemaDigest:out.schemaDigest,resources:receipt.existingResourcesDigest}));
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)main().catch(()=>{
 console.error('Cloudflare infrastructure stopped at '+phase+'. No success proof. If the protected apply started, inspect actual ledger before any further action.');
 process.exitCode=1;
});
