import assert from 'node:assert/strict';
import { TARGETS } from './cloudflare-web-infra-plan.mjs';
import { planReviewedTriggerChanges } from './cloudflare-web-trigger-plan.mjs';

const HOST='https://api.cloudflare.com/client/v4';
const HEX=/^[a-f0-9]{32}$/;
const single=(items,predicate,label)=>{
 assert.ok(Array.isArray(items));
 const found=items.filter(predicate);assert.equal(found.length,1,'Missing or ambiguous '+label);return found[0];
};

// This adapter is callable only by a controller that has separately authenticated
// the plan provenance and obtained protected environment credentials. It deliberately
// does not offer generic HTTP/path access, resource creation, DELETE, or retry.
export function createTriggerProvider({input,approvedDigest,token,request=fetch}){
 const p=planReviewedTriggerChanges(input);
 assert.equal(p.digest,approvedDigest);
 assert.ok(typeof token==='string'&&token.length>0&&!/\s/.test(token));
 const {account,worker}=TARGETS[p.target];
 const base='/accounts/'+account,script=base+'/workers/scripts/'+worker;
 const get=path=>call('GET',path);
 async function call(method,path,value){
  assert.ok(path.startsWith('/accounts/'+account+'/')||p.zone&&path.startsWith('/zones/'+p.zone+'/')||p.zone&&path==='/zones/'+p.zone);
  const res=await request(HOST+path,{method,redirect:'error',cache:'no-store',signal:AbortSignal.timeout(15000),
   headers:{Authorization:'Bearer '+token,Accept:'application/json',...(method==='PUT'?{'Content-Type':'application/json'}:{})},
   ...(method==='PUT'?{body:JSON.stringify(value)}:{})});
  assert.ok(res.ok,'Trigger provider request not confirmed (HTTP '+res.status+')');
  const data=await res.json();assert.equal(data.success,true,'Trigger provider did not acknowledge request');
  if(method==='PUT')return;
  if(Array.isArray(data.result)&&data.result_info){
   const i=data.result_info;assert.ok((i.total_pages??1)<=1&&(i.count??data.result.length)===data.result.length && (path.includes('/queues?name=') || (i.total_count??data.result.length)===data.result.length),
    'Incomplete provider inventory');
  }
  return data.result;
 }
 async function queueIdentity(name,id){
  assert.match(id,HEX);
  const rows=await get(base+'/queues?name='+encodeURIComponent(name));
  const q=single(rows,x=>x.queue_name===name,'queue identity');
  assert.equal(q.queue_id,id,'Queue ID no longer matches reviewed plan');
  return q.queue_id;
 }
 async function readQueue(want){
  const queueId=await queueIdentity(want.name,want.queueId);
  const deadLetterId=await queueIdentity(want.deadLetter,want.deadLetterId);
  const rows=await get(base+'/queues/'+queueId+'/consumers');
  assert.equal(rows.length,1,'Review consumer membership before changing settings');
  const c=single(rows,x=>x.consumer_id===want.consumerId,'queue consumer');
  assert.equal(c.type,'worker');
  const scriptNames=['script','script_name'].filter(x=>Object.hasOwn(c,x));
  assert.ok(scriptNames.length>0&&scriptNames.every(x=>c[x]===worker));
  assert.equal(c.dead_letter_queue,want.deadLetter);
  return {...want,settings:c.settings,deadLetterId};
 }
 async function zoneRoutes(){
  assert.ok(p.zone,'Route needs a reviewed zone');
  const z=await get('/zones/'+p.zone);
  assert.equal(z.account?.id,account,'Zone belongs to a different environment account');
  assert.equal(z.id,p.zone);assert.equal(z.status,'active');
  assert.match(z.name??'',/^[a-z0-9.-]+$/);
  for(const r of [...p.before.routes,...p.wanted.routes]){
   const host=r.pattern.split('/')[0];assert.ok(host===z.name||host.endsWith('.'+z.name),'Route outside reviewed zone');
  }
  return get('/zones/'+p.zone+'/workers/routes');
 }
 function exactRoute(rows,want){
  const r=single(rows,x=>x.id===want.id,'route ID');assert.equal(r.script,worker,'Route Worker changed');
  return {id:r.id,zone:p.zone,worker,pattern:r.pattern};
 }
 async function read(){
  const {deployments}=await get(script+'/deployments');
  const v=deployments?.[0]?.versions;
  assert.ok(v?.length===1&&v[0].percentage===100,'Unexpected active Worker traffic split');
  const schedule=await get(script+'/schedules');assert.ok(Array.isArray(schedule.schedules));
  const queues=await Promise.all(p.before.queues.map(readQueue));
  const routes=p.before.routes.length>0?await zoneRoutes():[];
  for(const op of p.ops.filter(x=>x.kind==='route-pattern')) routeSafe(routes,op);
  return {worker:v[0].version_id,schedules:schedule.schedules.map(x=>x.cron),queues,
   routes:p.before.routes.map(r=>exactRoute(routes,r))};
 }
 const routeSafe=(rows,op)=>{
  const desired=op.after.pattern;
  const prefix=desired.split('*')[0];
  const host=desired.split('/')[0];
  for(const other of rows){
   if(other.id===op.before.id)continue;
   assert.ok(typeof other.pattern==='string'&&other.pattern.length>0&&other.pattern.length<1024,'Unknown route shape');
   const pattern=other.pattern.replace(/^https?:\/\//,'');
   const [otherHost]=pattern.split('/');
   const matchesHost=otherHost.includes('*')?host.endsWith(otherHost.split('*').at(-1)):otherHost===host;
   if(matchesHost){
    const otherPrefix=pattern.split('*')[0];
    // Wildcard domains, patterns on the same prefix and unintelligible host/path combinations require review.
    assert.ok(!otherHost.includes('*')&&!otherPrefix.startsWith(prefix)&&!prefix.startsWith(otherPrefix),
     'Potential route conflict; refusing to replace');
   }
  }
 };
 let next=0;
 async function applyOnce(op,scope){
  assert.deepEqual(scope,{target:p.target,zone:p.zone,workerVersion:p.before.worker});
  assert.deepEqual(op,p.ops[next],'Unexpected or replayed provider operation');
  if(op.kind==='schedules'){
   assert.deepEqual((await get(script+'/schedules')).schedules.map(x=>x.cron).sort(),op.before);
   next++;
   return call('PUT',script+'/schedules',op.after.map(cron=>({cron})));
  }
  if(op.kind==='queue-settings'){
   const current=await readQueue(op.before);assert.deepEqual(current,op.before);
   next++;
   return call('PUT',base+'/queues/'+current.queueId+'/consumers/'+current.consumerId,
    {type:'worker',script_name:worker,dead_letter_queue:current.deadLetter,settings:op.after.settings});
  }
  assert.equal(op.kind,'route-pattern');
  const rows=await zoneRoutes();assert.deepEqual(exactRoute(rows,op.before),op.before);
  routeSafe(rows,op);
  next++;
  return call('PUT','/zones/'+p.zone+'/workers/routes/'+op.before.id,{pattern:op.after.pattern,script:worker});
 }
 return {read,applyOnce};
}
