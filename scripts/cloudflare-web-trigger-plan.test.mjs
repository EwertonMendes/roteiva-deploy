import test from 'node:test';
import assert from 'node:assert/strict';
import {executeReviewedTriggerPlan,planReviewedTriggerChanges} from './cloudflare-web-trigger-plan.mjs';

const id=n=>n.repeat(32);
const settings={batch_size:1,max_wait_time_ms:1000,max_concurrency:1,max_retries:4,retry_delay:0};
const make=()=>{
 const target='dev',zone=id('1'),worker='12345678-1234-1234-1234-123456789012';
 const before={worker,schedules:['*/15 * * * *','* * * * *'],queues:[{name:'roteiva-test-dev',queueId:id('2'),
  consumerId:id('3'),worker:'roteiva-api-dev',deadLetter:'roteiva-test-dlq-dev',deadLetterId:id('4'),settings}],
  routes:[{id:id('5'),zone,pattern:'qa.roteiva.com/old/*',worker:'roteiva-api-dev'}]};
 return {target,zone,sourceSha:'b'.repeat(40),controllerSha:'c'.repeat(40),before,wanted:structuredClone(before)};
};
const scenario=(input)=>{
 const approvedDigest=planReviewedTriggerChanges(input).digest;
 const state={writes:[],live:structuredClone(input.before),smokes:0};
 const go=extra=>executeReviewedTriggerPlan({input,approvedDigest,read:async()=>state.live,
  reauthorize:async()=>{},verifyRuntime:async()=>state.smokes++,applyOnce:async op=>{
   state.writes.push(op.kind);
   if(op.kind==='schedules')state.live.schedules=op.after;
   if(op.kind==='queue-settings')state.live.queues=[op.after];
   if(op.kind==='route-pattern')state.live.routes=[op.after];
  },...extra});
 return {go,state};
};
test('unchanged infrastructure is a no-op',async()=>{
 const {go,state}=scenario(make());assert.equal((await go()).verified,0);assert.deepEqual(state.writes,[]);assert.equal(state.smokes,1);
});
test('add one schedule without removing existing and validate each ordered write',async()=>{
 const i=make();i.wanted.schedules.push('0 3 * * *');i.wanted.queues[0].settings.max_retries=5;
 i.wanted.routes[0].pattern='qa.roteiva.com/new/*';
 const {go,state}=scenario(i);assert.equal((await go()).verified,3);
 assert.deepEqual(state.writes,['schedules','queue-settings','route-pattern']);
 assert.ok(state.live.schedules.includes('*/15 * * * *'));assert.equal(state.smokes,1);
});
test('intentional cron reschedule uses the complete reviewed list',()=>{
 const i=make();i.wanted.schedules=['0 3 * * *','* * * * *'];
 const [op]=planReviewedTriggerChanges(i).ops;assert.equal(op.before.length,2);assert.equal(op.after.length,2);
});
test('new, removed and foreign queues cannot become changes to an existing consumer',()=>{
 for(const modify of [i=>i.wanted.queues.pop(),i=>i.wanted.queues[0].consumerId=id('6'),
  i=>i.wanted.queues[0].deadLetterId=id('6'),i=>i.wanted.queues[0].worker='roteiva-api-prod']){
  const i=make();modify(i);assert.throws(()=>planReviewedTriggerChanges(i));
 }
});
test('foreign route, custom domain, duplicate pattern and zone are refused',()=>{
 for(const modify of [i=>i.wanted.routes[0].pattern='roteiva.com',i=>i.wanted.routes[0].pattern='other.com/path',
  i=>i.wanted.routes[0].zone=id('8'),i=>i.wanted.routes[0].worker='other-worker',
  i=>i.wanted.routes.push({...i.wanted.routes[0],id:id('8')})]){
  const i=make();modify(i);assert.throws(()=>planReviewedTriggerChanges(i));
 }
});
test('changed plan hash and stale provider state write nothing',async()=>{
 const i=make();i.wanted.schedules.push('0 3 * * *'); const {go,state}=scenario(i);
 await assert.rejects(go({approvedDigest:'0'.repeat(64)}),/Approved trigger plan changed/);
 state.live.schedules.push('1 3 * * *');await assert.rejects(go(),/0 verified/);
 assert.deepEqual(state.writes,[]);assert.equal(state.smokes,0);
});
test('failed authorization between writes stops all later operations',async()=>{
 const i=make();i.wanted.schedules.push('0 3 * * *');i.wanted.queues[0].settings.max_retries=5;
 const {go,state}=scenario(i);let count=0;
 await assert.rejects(go({reauthorize:async()=>{if(++count===3)throw Error('Authorization moved');}}),/1 verified/);
 assert.deepEqual(state.writes,['schedules']);assert.equal(state.smokes,0);
});
test('inconclusive write is never retried and no smoke can certify a partial run',async()=>{
 const i=make();i.wanted.schedules.push('0 3 * * *');i.wanted.queues[0].settings.max_retries=5;
 const {go,state}=scenario(i);let calls=0;
 await assert.rejects(go({applyOnce:async()=>{calls++;throw Error('Connection reset');}}),/0 verified/);
 assert.equal(calls,1);assert.equal(state.smokes,0);
});
test('HTTP success without conforming provider readback does not proceed',async()=>{
 const i=make();i.wanted.schedules.push('0 3 * * *');const {go,state}=scenario(i);let calls=0;
 await assert.rejects(go({applyOnce:async()=>calls++}),/0 verified/);assert.equal(calls,1);assert.equal(state.smokes,0);
});

test('DEV can operate without a zone only when routes are omitted',()=>{
 const i=make();i.zone=null;i.before.routes=[];i.wanted.routes=[];i.wanted.schedules.push('0 3 * * *');
 assert.equal(planReviewedTriggerChanges(i).ops.length,1);
 i.wanted.routes.push({id:id('9'),zone:null,worker:'roteiva-api-dev',pattern:'qa.roteiva.com/path/*'});
 assert.throws(()=>planReviewedTriggerChanges(i));
});
