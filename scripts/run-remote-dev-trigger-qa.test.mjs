import test from 'node:test';
import assert from 'node:assert/strict';
import {validateFixtureDispatch,fixtureNames,assertEmptyQAQueue,assertFixtureConsumer} from './run-remote-dev-trigger-qa.mjs';
const env={GITHUB_REPOSITORY:'EwertonMendes/roteiva-deploy',GITHUB_REPOSITORY_ID:'1469367994',GITHUB_REF:'refs/heads/master',
 GITHUB_EVENT_NAME:'workflow_dispatch',GITHUB_ACTOR_ID:'33728924',GITHUB_TRIGGERING_ACTOR:'EwertonMendes',GITHUB_RUN_ATTEMPT:'1',
 GITHUB_SHA:'a'.repeat(40),CLOUDFLARE_ACCOUNT_ID:'71d7d72a003796ba12b6bf23d149916c',CONFIRMATION:'RUN DISPOSABLE DEV CRON AND QUEUE QA'};
test('only exact DEV account, current owner dispatch, master and fresh attempt',()=>{
 validateFixtureDispatch(env);
 for(const [k,v] of Object.entries({GITHUB_REPOSITORY:'fork/roteiva-deploy',GITHUB_REF:'refs/heads/other',GITHUB_EVENT_NAME:'pull_request',
  GITHUB_RUN_ATTEMPT:'2',GITHUB_TRIGGERING_ACTOR:'other',CLOUDFLARE_ACCOUNT_ID:'836f81609b80e6b75be8e33d80c59dd5',CONFIRMATION:'wrong'}))
  assert.throws(()=>validateFixtureDispatch({...env,[k]:v}));
});
test('fixture names cannot target existing app resources',()=>{
 const f=fixtureNames('a'.repeat(32));assert.match(f.w,/^roteiva-fixture-[a-f0-9]{32}-dev$/);
 for(const v of ['roteiva-api-dev','../prod','b'.repeat(31)])assert.throws(()=>fixtureNames(v));
});
test('queue removal is safe only for known empty unattached fixture',()=>{
 const row={queue_id:'1',queue_name:'qa',producers_total_count:0,consumers_total_count:0};assertEmptyQAQueue(row,'qa','1');
 assert.throws(()=>assertEmptyQAQueue({...row,consumers_total_count:1},'qa','1'));
 assert.throws(()=>assertEmptyQAQueue(row,'qa','other'));
});
test('consumer readback fails on wrong fixture identity, retry or duplicate',()=>{
 const c={consumer_id:'id',type:'worker',script:'qa',dead_letter_queue:'dlq',settings:{batch_size:1,max_wait_time_ms:1000,max_concurrency:1,max_retries:3,retry_delay:0}};
 assertFixtureConsumer([c],'id','qa','dlq',3);
 assert.throws(()=>assertFixtureConsumer([c,c],'id','qa','dlq',3));
 assert.throws(()=>assertFixtureConsumer([c],'id','different','dlq',3));
 assert.throws(()=>assertFixtureConsumer([c],'id','qa','dlq',2));
});
