import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { bindTriggerDescriptor, dispatchScope } from './cloudflare-web-trigger-release.mjs';
import { TARGETS } from './cloudflare-web-infra-plan.mjs';
const sha='a'.repeat(40), worker='11111111-1111-4111-8111-111111111111';
const cron='*/15 * * * *';
function fixture(){
 const source={env:{dev:{name:TARGETS.dev.worker,account_id:TARGETS.dev.account,triggers:{crons:[cron]}}}};
 const bytes=Buffer.from(JSON.stringify(source));
 const snap={worker,schedules:[cron],queues:[],routes:[]};
 const d={zone:null,before:snap,wanted:structuredClone(snap)};
 return {source,bytes,sourceSha:sha,controllerSha:'b'.repeat(40),target:'dev',descriptor:{
  schema:1,sourceSha:sha,configSha256:createHash('sha256').update(bytes).digest('hex'),targets:{dev:d,prod:{}}
 }};
}
test('the reviewed snapshot binds the exact source and remains a no-op',()=>{
 const p=bindTriggerDescriptor(fixture());
 assert.deepEqual(p.ops,[]);
});
test('the new source cron creates a full-list operation',()=>{
 const f=fixture();f.descriptor.targets.dev.before.schedules=[];
 assert.deepEqual(bindTriggerDescriptor(f).ops,[{kind:'schedules',before:[],after:[cron]}]);
});
test('digest mismatch, wrong account, omitted desired cron or DEV zone stop planning',()=>{
 for(const mutate of [
  f=>f.bytes=Buffer.from('changed'), f=>f.source.env.dev.account_id=TARGETS.prod.account,
  f=>f.descriptor.targets.dev.wanted.schedules=[],f=>f.descriptor.targets.dev.zone='9'.repeat(32),
 ]){const f=fixture();mutate(f);assert.throws(()=>bindTriggerDescriptor(f));}
});
test('dispatch uses only canonical owner, first attempt, and reviewed master',()=>{
 const env={GITHUB_REPOSITORY:'EwertonMendes/roteiva-deploy',GITHUB_REPOSITORY_ID:'1469367994',
  GITHUB_REF:'refs/heads/master',GITHUB_ACTOR_ID:'33728924',GITHUB_TRIGGERING_ACTOR:'EwertonMendes',
  GITHUB_EVENT_NAME:'workflow_dispatch',GITHUB_RUN_ATTEMPT:'1',GITHUB_SHA:sha,
  SOURCE_SHA:sha,SOURCE_CI_RUN:'123',TARGET:'dev',PLAN_ID:'example'};
 assert.equal(dispatchScope(env).target,'dev');
 for(const [k,v] of [['GITHUB_ACTOR_ID','1'],['GITHUB_REF','refs/heads/branch'],['GITHUB_RUN_ATTEMPT','2'],
  ['GITHUB_TRIGGERING_ACTOR','another'],['GITHUB_EVENT_NAME','pull_request'],['PLAN_ID','../outside']]){
   assert.throws(()=>dispatchScope({...env,[k]:v}));
 }
});
