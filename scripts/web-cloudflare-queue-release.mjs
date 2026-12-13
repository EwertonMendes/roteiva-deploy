import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { lstatSync,readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { planAdditiveQueues,createProtectedQueueLifecycle } from './cloudflare-web-queue-lifecycle.mjs';
import { HASH, TARGETS, digest } from './cloudflare-web-infra-plan.mjs';

const root=new URL('../infra/approved/cloudflare-queue-releases/',import.meta.url);
const exact=(o,keys)=>assert.deepEqual(Object.keys(o).sort(),keys.sort(),'Unexpected queue release descriptor');
export function orderedCronSet(schedules){
 assert.ok(Array.isArray(schedules)&&schedules.length<=5,'Invalid reviewed schedule count');
 for(const cron of schedules)assert.match(cron??'',/^(?:[0-9A-Z*/?,#LW-]+ ){4}[0-9A-Z*/?,#LW-]+$/);
 assert.equal(new Set(schedules).size,schedules.length,'Duplicate cron');
 return [...schedules].sort();
}

export async function applyReviewedCronStage({cron,readActive,reauthorize,read,write}){
 if(!cron||JSON.stringify(cron.before)===JSON.stringify(cron.after))return false;
 await reauthorize();await readActive();
 assert.deepEqual(orderedCronSet(await read()),cron.before,'The actual cron baseline changed');
 await reauthorize();await readActive();
 assert.deepEqual(orderedCronSet(await read()),cron.before,'The actual cron baseline changed immediately before write');
 try{
  await write(cron.after);
  await readActive();assert.deepEqual(orderedCronSet(await read()),cron.after,'Cron readback did not converge');
  await reauthorize();
 }catch(error){throw new Error('Cron update not verified; inspect live state before any new dispatch',{cause:error});}
 return true;
}

export function bindCloudflareQueueRelease({descriptor,cfgBytes,target,sourceSha,controllerSha,previousWorker}){
 const hasCron=Object.hasOwn(descriptor,'beforeCrons');
 exact(descriptor,['schema','target','sourceSha','previousWorker','configSha256','beforeQueues',...(hasCron?['beforeCrons']:[])]);
 assert.equal(descriptor.schema,1);assert.equal(descriptor.target,target);assert.equal(descriptor.sourceSha,sourceSha);
 assert.equal(descriptor.previousWorker,previousWorker);
 assert.equal(descriptor.configSha256,createHash('sha256').update(cfgBytes).digest('hex'));
 const cfg=JSON.parse(cfgBytes),targetCfg=cfg.env?.[target];
 assert.equal(targetCfg?.name,TARGETS[target].worker);
 assert.equal(targetCfg.account_id,TARGETS[target].account);
 const input={target,sourceSha,controllerSha,previousWorker,before:descriptor.beforeQueues,after:targetCfg.queues};
 const plan=planAdditiveQueues(input);
 const cron=hasCron?{before:orderedCronSet(descriptor.beforeCrons),after:orderedCronSet(targetCfg.triggers.crons)}:null;
 const changesCron=cron&&JSON.stringify(cron.before)!==JSON.stringify(cron.after);
 assert.ok(plan.createNames.length>0||plan.updates.length>0||changesCron,'Infrastructure release cannot silently become a no-op');
 if(target==='prod'){
  const dev=cfg.env?.dev?.queues;
  if(plan.createNames.length||plan.updates.length)assert.ok(dev,'The same reviewed source must declare matching DEV queues');
  if(changesCron)assert.deepEqual(orderedCronSet(cfg.env.dev.triggers.crons),cron.after,'PROD crons differ from accepted DEV configuration');
  const equivalent=q=>q.replace(/-prod$/,'-dev');
  for(const p of plan.producers)assert.ok(dev.producers?.some(d=>d.binding===p.binding&&d.queue===equivalent(p.queue)),
   'PROD queue binding has no equivalent in the accepted DEV configuration');
  for(const c of [...plan.consumers,...plan.updates.map(x=>x.after)])assert.ok(dev.consumers?.some(d=>d.queue===equivalent(c.name)&&
   d.dead_letter_queue===equivalent(c.deadLetter)&&d.max_batch_size===c.settings.batch_size&&
   d.max_batch_timeout*1000===c.settings.max_wait_time_ms&&(d.max_concurrency??null)===c.settings.max_concurrency&&
   d.max_retries===c.settings.max_retries&&(d.retry_delay??0)===c.settings.retry_delay),
   'PROD consumer settings differ from accepted DEV configuration');
 }
 return {input,plan,cron,reviewedDigest:cron?digest({queueDigest:plan.digest,cron}):plan.digest,
  priorConfig:{...targetCfg,queues:descriptor.beforeQueues,triggers:cron?{...targetCfg.triggers,crons:cron.before}:targetCfg.triggers}};
}
export function reviewedQueueRelease(env,{cfgBytes,target,sourceSha,previousWorker}){
 const name=env.QUEUE_PLAN_ID??'',wantedDigest=env.QUEUE_PLAN_DIGEST??'';
 if(!name){assert.equal(wantedDigest,'','Queue digest without descriptor');return null;}
 assert.equal(env.QUEUE_WRITES_ENABLED,'true','Queue write lane is disabled');
 assert.equal(env.GITHUB_RUN_ATTEMPT,'1','Queue changes are intentionally not replayable');
 assert.equal(env.GITHUB_REF,'refs/heads/master');assert.equal(env.GITHUB_ACTOR_ID,'33728924');
 assert.equal(env.GITHUB_TRIGGERING_ACTOR,'EwertonMendes');assert.equal(env.GITHUB_REPOSITORY_ID,'1469367994');
 assert.equal(env.GITHUB_EVENT_NAME,'workflow_dispatch');
 assert.ok(Object.hasOwn(TARGETS,target));
 assert.match(name,/^[a-z][a-z0-9-]{2,60}$/);assert.match(wantedDigest,HASH);
 const p=fileURLToPath(new URL(name+'.json',root)),st=lstatSync(p);
 assert.ok(st.isFile()&&!st.isSymbolicLink()&&st.nlink===1&&st.size<=32000,'Unsafe reviewed queue descriptor');
 const r=bindCloudflareQueueRelease({descriptor:JSON.parse(readFileSync(p)),cfgBytes,target,sourceSha,
  controllerSha:env.GITHUB_SHA,previousWorker});
 assert.equal(r.reviewedDigest,wantedDigest,'Approved queue digest changed');
 return r;
}
export function openReviewedQueueLifecycle(r,{token,reauthorize,read,script,annotation,target}){
 if(!r)return null;
 const scope=TARGETS[target];
 const inspectVersion=async expected=>{
   const {deployments}=await read(script+'/deployments');
   const active=deployments?.[0]?.versions;
   assert.ok(active?.length===1&&active[0].percentage===100&&active[0].version_id===expected,
    'Canonical Worker version moved during infrastructure lifecycle');
   const v=await read(script+'/versions/'+expected);assert.equal(v.id,expected);
   assert.ok(Array.isArray(v.resources?.bindings));
   return {id:v.id,worker:scope.worker,account:scope.account,active:true,
    sourceSha:v.annotations?.['workers/message']===annotation?r.input.sourceSha:null,
    producers:v.resources.bindings.filter(b=>b.type==='queue').map(b=>({binding:b.name,queue:b.queue_name}))};
 };
 const queues=createProtectedQueueLifecycle({input:r.input,approvedDigest:r.plan.digest,token,
  reauthorize:async()=>reauthorize(),
  inspectVersion});
 return {
  prepare:queues.prepare,
  activate:async candidate=>{
   const q=await queues.activate(candidate);
   const path=script+'/schedules';
   assert.equal(path,'/client/v4/accounts/'+scope.account+'/workers/scripts/'+scope.worker+'/schedules');
   const cronChanged=await applyReviewedCronStage({
    cron:r.cron, reauthorize,
    readActive:async()=>assert.equal((await inspectVersion(candidate)).sourceSha,r.input.sourceSha),
    read:async()=>(await read(path)).schedules.map(row=>row.cron),
    write:async crons=>{
     const response=await fetch('https://api.cloudflare.com'+path,{method:'PUT',redirect:'error',cache:'no-store',
      headers:{Authorization:'Bearer '+token,Accept:'application/json','Content-Type':'application/json'},
      body:JSON.stringify(crons.map(cron=>({cron}))),signal:AbortSignal.timeout(15000)});
     assert.ok(response.ok,'Cloudflare did not acknowledge cron write');assert.equal((await response.json()).success,true);
    }
   });
   return {...q,digest:r.reviewedDigest,cronChanged};
  },
 };
}
export function onlyApprovedNewQueueBindings(all,previous,plan){
 const clone=[...all];
 for(const p of plan?.producers??[]){
  const found=clone.findIndex(r=>r.type==='queue'&&r.name===p.binding&&r.queue_name===p.queue);
  assert.ok(found!==-1,'Approved new queue binding is missing');
  assert.ok(!previous.some(r=>r.name===p.binding),'Producer binding already exists');
  clone.splice(found,1);
 }
 assert.deepEqual(clone,previous,'Unapproved change to Worker bindings');
}
