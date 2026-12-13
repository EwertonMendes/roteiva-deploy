import assert from 'node:assert/strict';
import { TARGETS, UUID, SHA, digest } from './cloudflare-web-infra-plan.mjs';

const HEX=/^[a-f0-9]{32}$/;
const KIND=['worker','schedules','queues','routes'];
const unique=(rows,key,label)=>{
 assert.ok(Array.isArray(rows)&&rows.length<=200,'Incomplete or oversized '+label);
 assert.equal(new Set(rows.map(key)).size,rows.length,'Duplicate '+label);
 return [...rows].sort((a,b)=>key(a)<key(b)?-1:key(a)>key(b)?1:0);
};
const keys=(x,k)=>{
 assert.ok(x&&typeof x==='object'&&!Array.isArray(x));
 assert.deepEqual(Object.keys(x).sort(),[...k].sort(),'Unexpected trigger payload fields');
};
const int=(v,min,max)=>{
 assert.ok(Number.isSafeInteger(v)&&v>=min&&v<=max,'Queue setting out of range');
 return v;
};
const settings=s=>{
 keys(s,['batch_size','max_wait_time_ms','max_concurrency','max_retries','retry_delay']);
 return {batch_size:int(s.batch_size,1,100),max_wait_time_ms:int(s.max_wait_time_ms,0,60000),
  max_concurrency:s.max_concurrency===null?null:int(s.max_concurrency,1,250),
  max_retries:int(s.max_retries,0,100),retry_delay:int(s.retry_delay,0,43200)};
};
const queue=(n,target)=>{
 assert.match(n??'',new RegExp('^roteiva-[a-z0-9]+(?:-[a-z0-9]+)*-'+target+'$'));
 assert.ok(n.length<=63,'Queue name too long');return n;
};
const pattern=p=>{
 // Route changes are path-scoped; domains, wildcard hosts and DNS are not enrolled.
 assert.match(p??'',/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+\/[A-Za-z0-9][A-Za-z0-9_/-]*\*?$/);
 assert.ok(!p.includes('//')&&!p.includes('..'));return p;
};
function canon(x,{target,zone}){
 keys(x,KIND);assert.match(x.worker,UUID);
 const schedules=unique(x.schedules.map(s=>{
  assert.match(s??'',/^(?:[0-9A-Z*/?,#LW-]+ ){4}[0-9A-Z*/?,#LW-]+$/);
  return s;
 }),x=>x,'schedules');
 assert.ok(schedules.length<=5,'Unsupported schedule count');
 const queues=unique(x.queues.map(v=>{
  keys(v,['name','queueId','consumerId','worker','deadLetter','deadLetterId','settings']);
  assert.equal(v.worker,TARGETS[target].worker);
  for(const id of [v.queueId,v.consumerId,v.deadLetterId])assert.match(id??'',HEX);
  assert.notEqual(v.deadLetterId,v.queueId);
  const name=queue(v.name,target),deadLetter=queue(v.deadLetter,target);assert.notEqual(name,deadLetter);
  return {name,queueId:v.queueId,consumerId:v.consumerId,worker:v.worker,deadLetter,deadLetterId:v.deadLetterId,settings:settings(v.settings)};
 }),v=>v.name,'managed consumers');
 assert.equal(new Set(queues.map(q=>q.queueId)).size,queues.length);
 const routes=unique(x.routes.map(v=>{
  keys(v,['id','zone','pattern','worker']);
  assert.equal(v.zone,zone);assert.match(v.id??'',HEX);
  assert.equal(v.worker,TARGETS[target].worker);
  return {id:v.id,zone,pattern:pattern(v.pattern),worker:v.worker};
 }),v=>v.id,'managed routes');
 assert.equal(new Set(routes.map(v=>v.pattern)).size,routes.length);
 return {worker:x.worker,schedules,queues,routes};
}

export function planReviewedTriggerChanges(input){
 keys(input,['target','zone','sourceSha','controllerSha','before','wanted']);
 const {target,zone,sourceSha,controllerSha}=input;
 assert.ok(Object.hasOwn(TARGETS,target));
 if(zone===null)assert.ok(input.before.routes?.length===0&&input.wanted.routes?.length===0,'Routes need a reviewed zone');else assert.match(zone??'',HEX);
 assert.match(sourceSha??'',SHA);assert.match(controllerSha??'',SHA);
 const scope={target,zone},before=canon(input.before,scope),wanted=canon(input.wanted,scope);
 assert.equal(before.worker,wanted.worker,'Worker must be deployed separately before applying triggers');
 const ops=[];
 if(JSON.stringify(before.schedules)!==JSON.stringify(wanted.schedules))
  ops.push({kind:'schedules',before:before.schedules,after:wanted.schedules});
 assert.deepEqual(before.queues.map(q=>q.name),wanted.queues.map(q=>q.name),'New or removed queue requires separately reviewed resource lifecycle');
 for(const [i,b] of before.queues.entries()){
  const a=wanted.queues[i],{settings:bs,...bi}=b,{settings:as,...ai}=a;
  assert.deepEqual(ai,bi,'Queue, ownership, consumer and dead-letter identities must be unchanged in an update');
  if(JSON.stringify(bs)!==JSON.stringify(as))ops.push({kind:'queue-settings',before:b,after:a});
 }
 assert.deepEqual(before.routes.map(r=>r.id),wanted.routes.map(r=>r.id),'New or removed route requires separately reviewed route lifecycle');
 for(const [i,b] of before.routes.entries()){
  const a=wanted.routes[i];
  if(b.pattern!==a.pattern){
   assert.equal(a.pattern.split('/')[0],b.pattern.split('/')[0],'Retargeting hostnames requires a separate cutover');
   assert.ok(!before.routes.some(r=>r.id!==b.id&&r.pattern===a.pattern),'Target pattern already in use');
   ops.push({kind:'route-pattern',before:b,after:a});
  }
 }
 const plan={schema:1,...scope,sourceSha,controllerSha,before,wanted,ops};
 return {...plan,digest:digest(plan)};
}

function advance(current,op){
 if(op.kind==='schedules')return {...current,schedules:op.after};
 if(op.kind==='queue-settings')return {...current,queues:current.queues.map(v=>v.name===op.after.name?op.after:v)};
 assert.equal(op.kind,'route-pattern');
 return {...current,routes:current.routes.map(v=>v.id===op.after.id?op.after:v)};
}

// Dependency boundary: the protected release controller must provide canonical account/Worker/route
// readback and typed methods, and must have exclusive write ownership for these managed resources.
// The executor never retries a provider mutation or silently compensates for a partial apply.
export async function executeReviewedTriggerPlan({input,approvedDigest,read,reauthorize,applyOnce,verifyRuntime}){
 const p=planReviewedTriggerChanges(input);
 assert.equal(p.digest,approvedDigest,'Approved trigger plan changed');
 const live=async()=>canon(await read(),p);
 let expected=p.before,verified=0;
 const check=async()=>assert.deepEqual(await live(),expected,'Provider state changed; inspect before trying again');
 try{
  await reauthorize(p.digest);await check();
  for(const op of p.ops){
   await reauthorize(p.digest);
   await check();
   await applyOnce(structuredClone(op),{target:p.target,zone:p.zone,workerVersion:p.before.worker});
   expected=advance(expected,op);
   await check();
   verified++;
  }
  await verifyRuntime(p.target,p.wanted.worker);
  await reauthorize(p.digest);await check();
 }catch(cause){
  throw new Error('Trigger stage stopped; '+verified+' verified change(s). Inspect provider state before any retry.',{cause});
 }
 return {schema:1,digest:p.digest,target:p.target,sourceSha:p.sourceSha,verified,actualDigest:digest(expected)};
}
