import test from 'node:test';
import assert from 'node:assert/strict';
import {planReviewedTriggerChanges,executeReviewedTriggerPlan} from './cloudflare-web-trigger-plan.mjs';
import {createTriggerProvider} from './cloudflare-web-trigger-provider.mjs';
const hex=n=>n.repeat(32);
const target='prod',account='836f81609b80e6b75be8e33d80c59dd5',worker='roteiva-api-prod';
const version='12345678-1234-1234-1234-123456789012',zone=hex('a');
const q={name:'roteiva-check-prod',queueId:hex('1'),consumerId:hex('2'),worker,deadLetter:'roteiva-check-dlq-prod',
 deadLetterId:hex('3'),settings:{batch_size:1,max_wait_time_ms:1000,max_concurrency:1,max_retries:4,retry_delay:0}};
const route={zone,id:hex('4'),worker,pattern:'qa.roteiva.com/old/*'};
function fixture({zoneOwner=account,overlap=false,paginate=false,missingWrite=false,queuePages=1}={}){
 const before={worker:version,schedules:['*/15 * * * *','* * * * *'],queues:[q],routes:[route]};
 const input={target,zone,sourceSha:'b'.repeat(40),controllerSha:'c'.repeat(40),before,wanted:structuredClone(before)};
 input.wanted.schedules.push('0 3 * * *');input.wanted.queues[0].settings.max_retries=5;
 input.wanted.routes[0].pattern='qa.roteiva.com/new/*';
 const approvedDigest=planReviewedTriggerChanges(input).digest;
 const calls=[];
 const s=structuredClone(before);
 let rr={id:route.id,pattern:route.pattern,script:worker};
 async function request(url,init){
  assert.equal(new URL(url).origin,'https://api.cloudflare.com');
  assert.equal(init.redirect,'error');
  const {pathname,search}=new URL(url);
  if(init.method==='PUT'){
   assert.ok(init.headers.Authorization.startsWith('Bearer '));
   const body=JSON.parse(init.body);calls.push([pathname,body]);
   if(pathname.endsWith('/schedules')){if(!missingWrite)s.schedules=body.map(x=>x.cron);}
   else if(pathname.endsWith(q.consumerId))s.queues[0].settings=body.settings;
   else if(pathname.endsWith(route.id))rr={...rr,...body};
   else throw Error('Unexpected write');
   return Response.json({success:true,result:null});
  }
  let result,result_info;
  if(pathname.endsWith('/deployments'))result={deployments:[{versions:[{version_id:version,percentage:100}]}]};
  else if(pathname.endsWith('/schedules'))result={schedules:s.schedules.map(cron=>({cron}))};
  else if(pathname.endsWith('/queues')){const isDead=search.includes(q.deadLetter);result=[{queue_name:isDead?q.deadLetter:q.name,queue_id:isDead?q.deadLetterId:q.queueId}];result_info={page:1,per_page:100,count:1,total_count:2,total_pages:queuePages};}
  else if(pathname.endsWith('/consumers'))result=[{consumer_id:q.consumerId,type:'worker',script:worker,dead_letter_queue:q.deadLetter,settings:s.queues[0].settings}];
  else if(pathname.endsWith('/zones/'+zone))result={id:zone,account:{id:zoneOwner},name:'roteiva.com',status:'active'};
  else if(pathname.endsWith('/workers/routes')){
   result=[rr,...(overlap?[{id:hex('9'),pattern:'https://*.roteiva.com/new/*',script:'foreign'}]:[])];
   if(paginate)result_info={total_pages:2,total_count:150};
  }else throw Error('Unexpected read');
  return Response.json({success:true,result,result_info});
 }
 const adapter=createTriggerProvider({input,approvedDigest,request,token:'fixture'});
 const run=()=>executeReviewedTriggerPlan({input,approvedDigest,...adapter,reauthorize:async()=>{},verifyRuntime:async()=>{}});
 return {calls,run};
}
test('provider sends three typed PUT calls to exact configured destinations and verifies all from GET',async()=>{
 const f=fixture();assert.equal((await f.run()).verified,3);assert.equal(f.calls.length,3);
 assert.deepEqual(f.calls[0][1].map(x=>x.cron),['* * * * *','*/15 * * * *','0 3 * * *']);
 assert.deepEqual(f.calls[1][1],{type:'worker',script_name:worker,dead_letter_queue:q.deadLetter,settings:{...q.settings,max_retries:5}});
 assert.deepEqual(f.calls[2][1],{pattern:'qa.roteiva.com/new/*',script:worker});
});
test('zone account mismatch or truncated listing refuses every write',async()=>{
 for(const data of [{zoneOwner:hex('0')},{paginate:true},{queuePages:2}]){
  const f=fixture(data);await assert.rejects(f.run(),/0 verified/);assert.deepEqual(f.calls,[]);
 }
});
test('potential overlapping foreign route is not overwritten',async()=>{
 const f=fixture({overlap:true});await assert.rejects(f.run(),/0 verified/);
 assert.deepEqual(f.calls,[]);
});
test('successful acknowledgement without readback prevents subsequent writes',async()=>{
 const f=fixture({missingWrite:true});await assert.rejects(f.run(),/0 verified/);assert.equal(f.calls.length,1);
});
