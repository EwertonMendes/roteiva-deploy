import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';
const DEV='71d7d72a003796ba12b6bf23d149916c';
const REPO='EwertonMendes/roteiva-deploy';
const HOST='https://api.cloudflare.com/client/v4';
const ID=/^[a-f0-9]{32}$/, SHA=/^[a-f0-9]{40}$/, UUID=/^[a-f0-9-]{36}$/;
const CRON_A='0 4 29 2 *', CRON_B='5 4 29 2 *';
export function validateFixtureDispatch(e) {
 assert.equal(e.GITHUB_REPOSITORY,REPO);assert.equal(e.GITHUB_REPOSITORY_ID,'1469367994');
 assert.equal(e.GITHUB_REF,'refs/heads/master');assert.equal(e.GITHUB_EVENT_NAME,'workflow_dispatch');
 assert.equal(e.GITHUB_ACTOR_ID,'33728924');assert.equal(e.GITHUB_TRIGGERING_ACTOR,'EwertonMendes');
 assert.equal(e.GITHUB_RUN_ATTEMPT,'1');assert.match(e.GITHUB_SHA??'',SHA);
 assert.equal(e.CONFIRMATION,'RUN DISPOSABLE DEV CRON AND QUEUE QA');
 assert.equal(e.CLOUDFLARE_ACCOUNT_ID,DEV);
}
export function fixtureNames(n) {
 assert.match(n??'',ID);
 const base='roteiva-fixture-'+n;
 return {w:base+'-dev', q:base+'-q-dev', dlq:base+'-dlq-dev',tag:'qa-'+n};
}
const identity=(record,name,id,nameKey='name',idKey='id')=>{
 assert.equal(record?.[nameKey],name,'Resource name no longer matches');
 assert.equal(record?.[idKey],id,'Resource ID no longer matches');
};
const ensureNoWorkerRefs=record=>assert.ok(['domains','workers','queues','durable_objects','dispatch_namespace_outbounds'].every(k=>
 (record.references?.[k]?.length??0)===0),'Worker has references outside the fixture');
export function assertEmptyQAQueue(record,name,id){
 identity(record,name,id,'queue_name','queue_id');
 assert.equal(record.producers_total_count,0);
 assert.equal(record.consumers_total_count,0);
}
export function assertFixtureConsumer(rows,id,w,dlq,retries){
 assert.equal(rows.length,1);
 const c=rows[0];assert.equal(c.consumer_id,id);assert.equal(c.type,'worker');
 assert.equal(c.script??c.script_name,w);assert.equal(c.dead_letter_queue,dlq);
 for(const [k,v] of Object.entries({batch_size:1,max_wait_time_ms:1000,max_concurrency:1,max_retries:retries,retry_delay:0}))
  assert.equal(c.settings?.[k],v,'Consumer setting mismatch: '+k);
}
class ApiStatus extends Error { constructor(status){super('Cloudflare HTTP '+status);this.status=status;} }
async function run(e=process.env){
 validateFixtureDispatch(e);
 assert.ok(e.GH_TOKEN&&e.CLOUDFLARE_API_TOKEN&&!/\s/.test(e.CLOUDFLARE_API_TOKEN));
 const {w,q,dlq,tag}=fixtureNames(randomBytes(16).toString('hex'));
 const account='/accounts/'+DEV, queuePath=account+'/queues', workers=account+'/workers/workers', script=account+'/workers/scripts/'+w;
 const checkMaster=async()=>{
  const r=await fetch('https://api.github.com/repos/'+REPO+'/git/ref/heads/master',{redirect:'error',signal:AbortSignal.timeout(12000),
   headers:{Authorization:'Bearer '+e.GH_TOKEN,Accept:'application/vnd.github+json','Cache-Control':'no-cache'}});
  assert.ok(r.ok);assert.equal((await r.json()).object?.sha,e.GITHUB_SHA);
 };
 const req=async(method,path,body)=>{
  if(method!=='GET')assert.ok(path===workers||path===queuePath||path===script||path===script+'/schedules'||
   new RegExp('^'+workers+'/[a-f0-9]{32}$').test(path)||
   new RegExp('^'+queuePath+'/[a-f0-9]{32}(?:/consumers(?:/[a-f0-9]{32})?)?$').test(path),'Unapproved QA write path');
  const json=body!==undefined&&!(body instanceof FormData);
  const r=await fetch(HOST+path,{method,redirect:'error',cache:'no-store',signal:AbortSignal.timeout(15000),
   headers:{Authorization:'Bearer '+e.CLOUDFLARE_API_TOKEN,Accept:'application/json',...(json?{'Content-Type':'application/json'}:{})},
   ...(body===undefined?{}:{body:json?JSON.stringify(body):body})});
  if(!r.ok)throw new ApiStatus(r.status);
  if(r.status===204)return {result:null};
  const data=await r.json();assert.equal(data.success,true,'Unconfirmed Cloudflare result');return data;
 };
 const get=async path=>(await req('GET',path)).result;
 const absent=async name=>{
  const found=await req('GET',queuePath+'?name='+encodeURIComponent(name));
  assert.deepEqual(found.result,[]);assert.ok((found.result_info?.total_pages??1)<=1,'Incomplete queue inventory');
 };
 const web=async()=>{
  const d=(await get(account+'/workers/scripts/roteiva-api-dev/deployments')).deployments?.[0];
  assert.match(d?.id??'',UUID);assert.equal(d.versions?.length,1);assert.equal(d.versions[0].percentage,100);
  assert.match(d.versions[0].version_id??'',UUID);return {deployment:d.id,version:d.versions[0].version_id};
 };
 let phase='Verify exact controller and existing Web read-only',wid=null,cid=null,qs=[];
 const failed=[];
 const start=await web();await checkMaster();
 await Promise.all([absent(q),absent(dlq)]);
 console.log('Disposable DEV QA names: '+[w,q,dlq].join(', '));
 try{
  phase='Create isolated Worker by name';
  const x=(await req('POST',workers,{name:w,logpush:false,observability:{enabled:false},subdomain:{enabled:false,previews_enabled:false},tags:[tag]})).result;
  assert.equal(x.name,w);assert.match(x.id,ID);wid=x.id;
  phase='Confirm exact Worker identity before uploading safe module';
  const initial=await get(workers+'/'+wid);identity(initial,w,wid);assert.ok(initial.tags.includes(tag));
  assert.ok(!initial.deployed_on);ensureNoWorkerRefs(initial);
  const form=new FormData();
  form.append('metadata',new Blob([JSON.stringify({main_module:'fixture.mjs',compatibility_date:'2026-10-17',tags:[tag],annotations:{'workers/message':tag}})],{type:'application/json'}));
  form.append('fixture.mjs',new Blob(['export default {fetch(){return new Response(null,{status:404})},scheduled(){},queue(b){for(const m of b.messages)m.ack()}}'],{type:'application/javascript+module'}),'fixture.mjs');
  await req('PUT',script,form);
  const sub=await get(script+'/subdomain');assert.equal(sub.enabled,false);assert.equal(sub.previews_enabled,false);
  phase='Create and update only fixture schedules, with remote readback';
  const schedules=async()=> (await get(script+'/schedules')).schedules.map(s=>s.cron).sort();
  assert.deepEqual(await schedules(),[]);
  await req('PUT',script+'/schedules',[{cron:CRON_A}]);assert.deepEqual(await schedules(),[CRON_A]);
  await req('PUT',script+'/schedules',[{cron:CRON_B}]);assert.deepEqual(await schedules(),[CRON_B]);
  phase='Create verified disposable queue and dead letter queue';
  for(const name of [q,dlq]){
   const row=(await req('POST',queuePath,{queue_name:name})).result;
   assert.equal(row.queue_name,name);assert.match(row.queue_id,ID);qs.push({name,id:row.queue_id});
   assertEmptyQAQueue(await get(queuePath+'/'+row.queue_id),name,row.queue_id);
  }
  phase='Create and update only fixture consumer, with remote readback';
  const cs=queuePath+'/'+qs[0].id+'/consumers';
  const body=r=>({type:'worker',script_name:w,dead_letter_queue:dlq,settings:{batch_size:1,max_wait_time_ms:1000,max_concurrency:1,max_retries:r,retry_delay:0}});
  const c=(await req('POST',cs,body(2))).result;
  assert.match(c.consumer_id,ID);cid=c.consumer_id;
  assertFixtureConsumer(await get(cs),cid,w,dlq,2);
  await req('PUT',cs+'/'+cid,body(3));assertFixtureConsumer(await get(cs),cid,w,dlq,3);
 }catch(err){failed.push(phase+(err instanceof ApiStatus?' '+err.message:''));}
 const cleanup=async(label,action)=>{
  try{await action();}catch(err){failed.push(label+(err instanceof ApiStatus?' '+err.message:''));}
 };
 if(cid)await cleanup('Consumer cleanup',async()=>{
  const p=queuePath+'/'+qs[0].id+'/consumers';
  const rows=await get(p);assert.equal(rows.length,1);
  assert.equal(rows[0].consumer_id,cid);assert.equal(rows[0].script??rows[0].script_name,w);
  await req('DELETE',p+'/'+cid);assert.deepEqual(await get(p),[]);cid=null;
 });
 if(wid&&!cid)await cleanup('Worker cleanup',async()=>{
  const live=await get(workers+'/'+wid);identity(live,w,wid);assert.ok(live.tags.includes(tag));ensureNoWorkerRefs(live);
  await req('DELETE',workers+'/'+wid);
  await assert.rejects(()=>get(workers+'/'+wid),err=>err instanceof ApiStatus&&err.status===404);wid=null;
 });
 for(const row of [...qs].reverse())await cleanup('Queue cleanup',async()=>{
  assertEmptyQAQueue(await get(queuePath+'/'+row.id),row.name,row.id);
  await req('DELETE',queuePath+'/'+row.id);await absent(row.name);qs=qs.filter(x=>x.id!==row.id);
 });
 if(failed.length)throw Error('Remote fixture incomplete: '+failed.join('; ')+'. Check announced fixture names before retrying.');
 assert.ok(!wid&&!cid&&qs.length===0);await checkMaster();assert.deepEqual(await web(),start,'Real Web DEV Worker moved');
 console.log('ROTEIVA_ISOLATED_DEV_TRIGGER_QA_V1 cron=create+update queue+consumer=create+update cleanup=verified web-worker=unchanged routing=not-tested');
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)run().catch(e=>{console.error(e instanceof ApiStatus||e?.message?.startsWith('Remote fixture incomplete:')?e.message:'Isolated DEV QA stopped at verification. Check any announced fixture names before retrying.');process.exitCode=1;});
