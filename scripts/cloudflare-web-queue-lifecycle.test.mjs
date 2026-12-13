import assert from 'node:assert/strict';
import test from 'node:test';
import { planAdditiveQueues, createProtectedQueueLifecycle } from './cloudflare-web-queue-lifecycle.mjs';
import { TARGETS } from './cloudflare-web-infra-plan.mjs';

const prev='11111111-1111-4111-8111-111111111111',next='22222222-2222-4222-8222-222222222222';
const name='roteiva-task-dev',dlq='roteiva-task-dlq-dev';
const sourceSha='b'.repeat(40);
const input=()=>({target:'dev',sourceSha,controllerSha:'a'.repeat(40),previousWorker:prev,before:{},
 after:{producers:[{binding:'TASK_QUEUE',queue:name}],consumers:[{
  queue:name,dead_letter_queue:dlq,max_batch_size:1,max_batch_timeout:1,max_concurrency:1,max_retries:4
 }]}});
function fixture(opts={}){
 const i=input();
 if(opts.update){
  i.before=structuredClone(i.after);i.after.consumers[0].max_retries=5;
 }
 const p=planAdditiveQueues(i),byName=new Map(),byId=new Map(),writes=[];
 let active=prev,auth=0;
 const make=n=>({queue_name:n,queue_id:(byName.size+1).toString(16).padStart(32,'0'),producers_total_count:0, consumers:[]});
 function add(n){const x=make(n);byName.set(n,x);byId.set(x.queue_id,x);return x;}
 if(opts.existing)add(name);
 if(opts.update){
  const q=add(name);add(dlq);
  q.consumers=[{consumer_id:'f'.repeat(32),type:'worker',script_name:TARGETS.dev.worker,dead_letter_queue:dlq,
   settings:{batch_size:1,max_wait_time_ms:1000,max_concurrency:1,max_retries:4,retry_delay:0}}];
  if(opts.conflict)q.consumers[0].settings.another=17;
 }
 const request=async (raw,{method,body})=>{
  const u=new URL(raw);
  assert.ok(u.pathname.startsWith('/client/v4/accounts/'+TARGETS.dev.account+'/queues'));
  const tail=u.pathname.split('/queues')[1];
  const success=(result,extra={})=>Response.json({result,success:true,...extra});
  if(method==='GET'&&tail===''){
   const row=byName.get(u.searchParams.get('name')),result=row?[row]:[];
   return success(result,{result_info:{page:1,total_pages:1,count:result.length,total_count:byName.size}});
  }
  if(method==='GET'){
   const [,id,method]=tail.split('/'),r=byId.get(id);
   assert.ok(r);
   return success(method==='consumers'?(opts.badReadback&&r.consumers.length?[]:r.consumers):r);
  }
  assert.equal(method,opts.update?'PUT':'POST');const b=JSON.parse(body);writes.push({tail,b,method});
  if(tail===''){
   const made=add(b.queue_name);
   if(opts.uncertain)throw Error('connection aborted after create');
   return success(made);
  }
  const [,id,methodName]=tail.split('/');assert.equal(methodName,'consumers');
  assert.equal(active,next,'consumer before new code');
  const c={...b,consumer_id:'f'.repeat(32)};
  if(opts.update)byId.get(id).consumers=[c];else byId.get(id).consumers.push(c);
  return success(c);
 };
 const lifecycle=createProtectedQueueLifecycle({input:i,approvedDigest:p.digest,token:'fixture',
  request,reauthorize:async()=>{auth++;if(opts.staleAt===auth)throw Error('stale approval');},
  inspectVersion:async id=>({id:active,active:true,worker:TARGETS.dev.worker,account:TARGETS.dev.account,sourceSha:opts.wrongSource?'c'.repeat(40):sourceSha,
   producers:active===next&&!opts.missingBinding?i.after.producers:[]})});
 return {...lifecycle,writes,p,promote(){active=next;}};
}
test('prepares both exact queues before code release and attaches one consumer after',async()=>{
 const f=fixture();assert.equal((await f.prepare()).created,2);
 assert.deepEqual(f.writes.map(w=>w.tail),['','']);
 f.promote();
 assert.equal((await f.activate(next)).activated,1);
 assert.equal(f.writes[2].b.dead_letter_queue,dlq);
 assert.deepEqual(f.writes[2].b.settings,{batch_size:1,max_wait_time_ms:1000,max_concurrency:1,max_retries:4,retry_delay:0});
 await assert.rejects(f.activate(next));
});
test('does not adopt an existing queue or accept wrong target/config revisions',async()=>{
 const f=fixture({existing:true});await assert.rejects(f.prepare(),/preparation stopped/);assert.deepEqual(f.writes,[]);
 for(const mutate of [
  p=>p.after.producers[0].queue='roteiva-task-prod',
  p=>p.after.consumers[0].dead_letter_queue=name,
  p=>p.before.producers=[{binding:'OLD',queue:'roteiva-other-dev'}],
  p=>p.after.consumers[0].newUnknownSetting=true,
 ]){const p=input();mutate(p);assert.throws(()=>planAdditiveQueues(p));}
});
test('never tries a second request after uncertain queue creation',async()=>{
 const f=fixture({uncertain:true});await assert.rejects(f.prepare(),/inspect live state/);
 assert.equal(f.writes.length,1);await assert.rejects(f.prepare());assert.equal(f.writes.length,1);
});
test('won’t attach before release, with missing binding, or with wrong source',async()=>{
 for(const o of [{noPromote:true},{missingBinding:true},{wrongSource:true}]){
  const f=fixture(o);await f.prepare();if(!o.noPromote)f.promote();
  await assert.rejects(f.activate(next),/activation stopped/);
  assert.equal(f.writes.length,2);
 }
});
test('stale authorization blocks remaining queue creation and missing readback stops activation',async()=>{
 const x=fixture({staleAt:3});await assert.rejects(x.prepare());assert.equal(x.writes.length,1);
 const f=fixture({badReadback:true});await f.prepare();f.promote();await assert.rejects(f.activate(next));
 assert.equal(f.writes.length,3);
});

test('edits only the identified existing consumer after promotion, without creating any queue',async()=>{
 const f=fixture({update:true});
 assert.equal((await f.prepare()).created,0);assert.deepEqual(f.writes,[]);
 f.promote();const receipt=await f.activate(next);
 assert.equal(receipt.updated,1);assert.equal(receipt.created,0);assert.equal(f.writes[0].method,'PUT');
 assert.equal(f.writes[0].b.settings.max_retries,5);
 assert.equal(f.writes[0].tail.split('/').at(-1),'f'.repeat(32));
});
test('unknown live consumer settings fail before an update can overwrite them',async()=>{
 const f=fixture({update:true,conflict:true});await assert.rejects(f.prepare(),/preparation stopped/);
 assert.deepEqual(f.writes,[]);
});