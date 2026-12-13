import assert from 'node:assert/strict';
import { TARGETS, SHA, UUID, digest } from './cloudflare-web-infra-plan.mjs';

const ID=/^[a-f0-9]{32}$/;
const BINDING=/^[A-Z][A-Z0-9_]{1,79}$/;
const PROVIDER='https://api.cloudflare.com/client/v4';
const rows=(v,label)=>{assert.ok(Array.isArray(v)&&v.length<=100,'Invalid '+label+' inventory');return v;};
const keys=(v,k)=>assert.deepEqual(Object.keys(v).sort(),k.sort(),'Unreviewed queue configuration field');
const requireName=(name,target)=>{
 assert.match(name??'',new RegExp('^roteiva-[a-z0-9]+(?:-[a-z0-9]+)*-'+target+'$'));
 assert.ok(name.length<=63);return name;
};
const int=(x,min,max)=>{
 assert.ok(Number.isSafeInteger(x)&&x>=min&&x<=max,'Unsafe queue configuration value');return x;
};
const index=(a,project,label)=>{
 const r=new Map(a.map(x=>[project(x),x]));
 assert.equal(r.size,a.length,'Duplicate '+label);return r;
};
function queueConfig(config,target){
 const map=(v,label)=>rows(v??[],label);
 const producers=index(map(config?.producers,'producer').map(p=>{
  keys(p,['binding','queue']);assert.match(p.binding,BINDING);
  return {binding:p.binding,queue:requireName(p.queue,target)};
 }),p=>p.binding,'producer binding');
 const consumers=index(map(config?.consumers,'consumer').map(c=>{
  assert.ok(Object.keys(c).every(k=>['queue','dead_letter_queue','max_batch_size','max_batch_timeout',
   'max_concurrency','max_retries','retry_delay'].includes(k)));
  const name=requireName(c.queue,target),deadLetter=requireName(c.dead_letter_queue,target);
  assert.notEqual(name,deadLetter,'Queue cannot use itself as its dead-letter queue');
  return {name,deadLetter,settings:{batch_size:int(c.max_batch_size,1,100),max_wait_time_ms:int(c.max_batch_timeout,0,60)*1000,
   max_concurrency:c.max_concurrency==null?null:int(c.max_concurrency,1,250),
   max_retries:int(c.max_retries,0,100),retry_delay:int(c.retry_delay??0,0,43200)}};
 }),c=>c.name,'consumer queue');
 return {producers,consumers,names:new Set([...producers.values()].map(p=>p.queue)
  .concat([...consumers.values()].flatMap(c=>[c.name,c.deadLetter])))};
}
export function planAdditiveQueues({target,sourceSha,controllerSha,previousWorker,before,after}){
 assert.ok(Object.hasOwn(TARGETS,target)); assert.match(sourceSha,SHA);assert.match(controllerSha,SHA);
 assert.match(previousWorker,UUID);
 const old=queueConfig(before,target),want=queueConfig(after,target);
 for(const [b,p] of old.producers)assert.deepEqual(want.producers.get(b),p,'Removal or reassignment of producer is not additive');
 const updates=[];
 for(const [n,c] of old.consumers){
  const changed=want.consumers.get(n);
  assert.ok(changed&&changed.deadLetter===c.deadLetter,'Existing consumer and dead-letter identity may not change');
  if(JSON.stringify(changed.settings)!==JSON.stringify(c.settings))updates.push({before:c,after:changed});
 }
 updates.sort((a,b)=>a.before.name.localeCompare(b.before.name));
 const createNames=[...want.names].filter(n=>!old.names.has(n)).sort();
 const newSet=new Set(createNames);
 const producers=[...want.producers.values()].filter(p=>!old.producers.has(p.binding)).sort((a,b)=>a.binding.localeCompare(b.binding));
 const consumers=[...want.consumers.values()].filter(c=>!old.consumers.has(c.name)).sort((a,b)=>a.name.localeCompare(b.name));
 assert.ok(createNames.length<=8,'One reviewed deployment may create up to eight queues');
 assert.ok(producers.every(p=>newSet.has(p.queue)),'Adding a binding to an existing queue needs separate adoption');
 assert.ok(consumers.every(c=>newSet.has(c.name)&&newSet.has(c.deadLetter)),'New consumers require a newly created queue and dead-letter queue');
 assert.ok(consumers.every(c=>!want.consumers.has(c.deadLetter)&&![...want.producers.values()].some(p=>p.queue===c.deadLetter)),
  'A new dead-letter queue must not be a producer or consumer target');
 const value={schema:1,target,sourceSha,controllerSha,previousWorker,createNames,producers,consumers,updates};
 return {...value,digest:digest(value)};
}

const json=async res=>{
 assert.ok(res.ok,'Queue provider did not confirm the request (HTTP '+res.status+')');
 const b=await res.json();assert.equal(b.success,true,'Queue provider did not confirm success');return b;
};

// Used only inside a single protected release job. New provider IDs remain in memory.
// No automatic retry, adoption, queue deletion, or fallback to a different account.
export function createProtectedQueueLifecycle({input,approvedDigest,token,reauthorize,inspectVersion,request=fetch}){
 const plan=planAdditiveQueues(input);assert.equal(plan.digest,approvedDigest,'Reviewed queue digest changed');
 assert.ok(typeof token==='string'&&token&&!/\s/.test(token));
 const {account,worker}=TARGETS[plan.target],base='/accounts/'+account,queues=base+'/queues';
 const created=new Map(), attached=new Map(), pinned=new Map();
 let state='fresh';
 async function api(method,path,body){
  const allowedRead=path.startsWith(queues+'?name=')||new RegExp('^'+queues+'/[a-f0-9]{32}(/consumers)?$').test(path);
  const allowedWrite=path===queues||new RegExp('^'+queues+'/[a-f0-9]{32}/consumers$').test(path);
  const allowedUpdate=new RegExp('^'+queues+'/[a-f0-9]{32}/consumers/[a-f0-9]{32}$').test(path);
  assert.ok(method==='GET'?allowedRead:method==='POST'?allowedWrite:method==='PUT'&&allowedUpdate);
  return json(await request(PROVIDER+path,{method,redirect:'error',cache:'no-store',signal:AbortSignal.timeout(15000),
   headers:{Authorization:'Bearer '+token,Accept:'application/json',...(body?{'Content-Type':'application/json'}:{})},
   ...(body?{body:JSON.stringify(body)}:{})}));
 }
 async function queueInventory(name){
  assert.ok(plan.createNames.includes(name)||plan.updates.some(x=>x.before.name===name||x.before.deadLetter===name));
  const r=await api('GET',queues+'?name='+encodeURIComponent(name));
  const result=rows(r.result,'queue');
  if(r.result_info){
   assert.ok((r.result_info.total_pages??1)<=1&&(r.result_info.count??result.length)===result.length,
    'Incomplete filtered queue inventory');
  }
  assert.ok(result.length<=1&&result.every(q=>q.queue_name===name),'Ambiguous filtered queue inventory');
  return result;
 }
 async function consumerRows(id){
  assert.match(id,ID);const r=await api('GET',queues+'/'+id+'/consumers');
  const result=rows(r.result,'consumer');
  if(r.result_info)assert.ok((r.result_info.total_pages??1)<=1&&(r.result_info.total_count??result.length)===result.length);
  return result;
 }
 async function exactQueue(name,id,{expectNoProducer=false}={}){
  const row=(await api('GET',queues+'/'+id)).result;
  assert.equal(row.queue_name,name);assert.equal(row.queue_id,id);
  if(expectNoProducer)assert.equal(row.producers_total_count,0,'Queue unexpectedly has producers before release');
  return row;
 }
 async function assertLive(expected){
  const live=await inspectVersion(expected);assert.equal(live.id,expected);
  assert.equal(live.worker,worker);
  assert.equal(live.account,account);assert.equal(live.active,true);
  return live;
 }
 async function prepare(){
  assert.equal(state,'fresh');state='preparing';
  try{
   await reauthorize(plan.digest);await assertLive(plan.previousWorker);
   for(const {before} of plan.updates){
    const queue=(await queueInventory(before.name))[0],dead=(await queueInventory(before.deadLetter))[0];
    assert.match(queue?.queue_id??'',ID);assert.match(dead?.queue_id??'',ID);
    const rows=await consumerRows(queue.queue_id);
    assert.equal(rows.length,1);assert.match(rows[0]?.consumer_id??'',ID);
    const id=rows[0].consumer_id;
    await verifyConsumer(before,queue.queue_id,id);
    pinned.set(before.name,{queueId:queue.queue_id,deadId:dead.queue_id,consumerId:id});
   }
   for(const name of plan.createNames)assert.deepEqual(await queueInventory(name),[],'Queue name already exists; never adopt');
   for(const name of plan.createNames){
    await reauthorize(plan.digest);await assertLive(plan.previousWorker);
    assert.deepEqual(await queueInventory(name),[],'Queue appeared after preflight');
    const result=(await api('POST',queues,{queue_name:name})).result;
    assert.equal(result.queue_name,name);assert.match(result.queue_id,ID);created.set(name,result.queue_id);
    await exactQueue(name,result.queue_id,{expectNoProducer:true});
    assert.deepEqual(await consumerRows(result.queue_id),[],'New queue unexpectedly has a consumer');
   }
   state='prepared';return {digest:plan.digest,created:created.size};
  }catch(error){
   state='stopped';throw new Error('Queue preparation stopped; inspect live state, do not retry blindly',{cause:error});
  }
 }
 async function activate(candidate){
  assert.equal(state,'prepared');state='activating';
  try{
   assert.match(candidate,UUID);
   if(plan.createNames.length||plan.updates.length)assert.notEqual(candidate,plan.previousWorker,'New consumers require exact new deployed Worker');
   const verifyCandidate=async()=>{
    await reauthorize(plan.digest);const v=await assertLive(candidate);
    assert.equal(v.sourceSha,plan.sourceSha,'Active Worker version is not the approved source');
    const bindings=index(rows(v.producers,'Worker binding'),p=>p.binding,'Worker queue binding');
    for(const p of plan.producers)assert.equal(bindings.get(p.binding)?.queue,p.queue,'Exact new binding missing from active Worker');
   };
   await verifyCandidate();
   for(const {before,after} of plan.updates){
    await verifyCandidate();
    const {queueId,deadId,consumerId}=pinned.get(before.name);
    await exactQueue(before.name,queueId);await exactQueue(before.deadLetter,deadId);
    await verifyConsumer(before,queueId,consumerId);
    await api('PUT',queues+'/'+queueId+'/consumers/'+consumerId,{
     type:'worker',script_name:worker,dead_letter_queue:after.deadLetter,settings:after.settings
    });
    await verifyConsumer(after,queueId,consumerId);
   }
   for(const item of plan.consumers){
    await verifyCandidate();
    const id=created.get(item.name),dead=created.get(item.deadLetter);
    await exactQueue(item.name,id);await exactQueue(item.deadLetter,dead);
    assert.deepEqual(await consumerRows(id),[],'New queue already has a consumer');
    const c=(await api('POST',queues+'/'+id+'/consumers',{type:'worker',script_name:worker,
     dead_letter_queue:item.deadLetter,settings:item.settings})).result;
    assert.match(c.consumer_id,ID);attached.set(item.name,c.consumer_id);
    await verifyConsumer(item,id,c.consumer_id);
   }
   await verifyCandidate();
   for(const [name,id] of created)await exactQueue(name,id);
   for(const item of plan.consumers)await verifyConsumer(item,created.get(item.name),attached.get(item.name));
   for(const {after} of plan.updates){
    const {queueId,consumerId}=pinned.get(after.name);await verifyConsumer(after,queueId,consumerId);
   }
   state='done';return {digest:plan.digest,created:created.size,activated:attached.size,updated:plan.updates.length,workerVersion:candidate};
  }catch(error){
   state='stopped';throw new Error('Queue activation stopped; inspect live state, do not retry blindly',{cause:error});
  }
 }
 async function verifyConsumer(item,id,want){
  const found=await consumerRows(id);assert.equal(found.length,1);
  const r=found[0];assert.equal(r.consumer_id,want);assert.equal(r.type,'worker');
  const fields=['script','script_name'].filter(k=>Object.hasOwn(r,k));
  assert.ok(fields.length&&fields.every(k=>r[k]===worker));
  assert.equal(r.dead_letter_queue,item.deadLetter);
  keys(r.settings,Object.keys(item.settings));
  for(const [k,v] of Object.entries(item.settings))assert.equal(r.settings?.[k],v,'Consumer readback diverged');
 }
 return {prepare,activate};
}
