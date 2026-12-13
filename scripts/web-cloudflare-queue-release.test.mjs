import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash} from 'node:crypto';
import {bindCloudflareQueueRelease,applyReviewedCronStage,onlyApprovedNewQueueBindings} from './web-cloudflare-queue-release.mjs';
import {TARGETS} from './cloudflare-web-infra-plan.mjs';
const sha='a'.repeat(40),previousWorker='11111111-1111-4111-8111-111111111111';
const old=['* * * * *'],next=['* * * * *','0 3 * * *'];
const targetConfig=t=>({name:TARGETS[t].worker,account_id:TARGETS[t].account,triggers:{crons:next},queues:{producers:[],consumers:[]}});
function review(cfg){
 const cfgBytes=Buffer.from(JSON.stringify(cfg));
 const descriptor={schema:1,target:'prod',sourceSha:sha,previousWorker,configSha256:createHash('sha256').update(cfgBytes).digest('hex'),
  beforeQueues:{producers:[],consumers:[]},beforeCrons:old};
 return bindCloudflareQueueRelease({descriptor,cfgBytes,target:'prod',sourceSha:sha,controllerSha:'b'.repeat(40),previousWorker});
}
test('binds full cron baseline to sealed config and requires matching DEV desired values for PROD',()=>{
 const cfg={env:{dev:targetConfig('dev'),prod:targetConfig('prod')}};
 const p=review(cfg);assert.deepEqual(p.cron,{before:old,after:next});assert.deepEqual(p.priorConfig.triggers.crons,old);
 assert.notEqual(p.reviewedDigest,p.plan.digest);
 cfg.env.dev.triggers={crons:old};
 assert.throws(()=>review(cfg),/differ from accepted DEV/);
});
test('cron stage writes once only after authorization and live release version verification',async()=>{
 let live=old, writes=0;
 const stage={cron:{before:old,after:next},read:async()=>live,reauthorize:async()=>{},readActive:async()=>{},
  write:async value=>{writes++;live=value;}};
 assert.equal(await applyReviewedCronStage(stage),true);assert.equal(writes,1);
 await assert.rejects(applyReviewedCronStage(stage),/baseline changed/);assert.equal(writes,1);
 live=old; await assert.rejects(applyReviewedCronStage({...stage,readActive:async()=>{throw Error('wrong active version');}}));
 assert.equal(writes,1);
 await assert.rejects(applyReviewedCronStage({...stage,write:async()=>{writes++;throw Error('uncertain');}}),/not verified/);
 assert.equal(writes,2);
});
test('candidate queue bindings preserve everything outside the exact reviewed additions',()=>{
 const prev=[{name:'DB',type:'d1',id:'unchanged'}];
 const add={name:'QUEUE',type:'queue',queue_name:'roteiva-task-dev'};
 const p={producers:[{binding:add.name,queue:add.queue_name}]};
 assert.doesNotThrow(()=>onlyApprovedNewQueueBindings([...prev,add],prev,p));
 assert.throws(()=>onlyApprovedNewQueueBindings([...prev,{...add,queue_name:'wrong'}],prev,p));
 assert.throws(()=>onlyApprovedNewQueueBindings([{...prev[0],id:'different'},add],prev,p));
});
