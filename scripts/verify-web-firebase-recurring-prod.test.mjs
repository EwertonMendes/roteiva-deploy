import test from 'node:test';
import assert from 'node:assert/strict';
import {checkedRecurringProof,assertFreshSuccessChain,reproContract,verifyRecurringProdReproReceipt} from './verify-web-firebase-recurring-prod.mjs';
const head='a'.repeat(40);
const pin={...reproContract,blob:'b'.repeat(40)};
function fixture(change={}){
 const run={id:42,workflow_id:30,head_sha:head,repository:{id:1469367994},head_repository:{id:1469367994},
  actor:{id:33728924},triggering_actor:{id:33728924},head_branch:'master',event:'workflow_dispatch',run_attempt:1,status:'completed',conclusion:'success',...change.run};
 const job={id:40,name:pin.job,head_sha:head,status:'completed',conclusion:'success',completed_at:'2026-12-13T19:00:00Z',
  steps:[{name:pin.step,status:'completed',conclusion:'success'}],...change.job};
 const routes={
  ['/actions/workflows/'+pin.file]:{id:30,state:'active',path:'.github/workflows/'+pin.file},
  ['/contents/.github/workflows/'+pin.file+'?ref='+head]:{sha:change.blob??pin.blob},
  '/actions/runs/42':run,
  '/actions/runs/42/attempts/1/jobs?per_page=100':{total_count:1,jobs:[job]},
  '/actions/runs/42/artifacts?per_page=1':{total_count:change.artifacts??0},
 };
 return {api:async path=>{assert.ok(path in routes);return routes[path];},logs:async jobId=>{
  assert.equal(jobId,40);return change.raw??'2026-12-13T19:00:00Z '+pin.marker+' {"bound":true}';
 },runId:'42',head,pin};
}
test('only successful exact canonical evidence, owner, first attempt and no upload',async()=>{
 const result=await checkedRecurringProof(fixture());
 assert.equal(result.receipt,'{"bound":true}');
 assert.equal(result.jobId,40);
});
for(const [name,change] of Object.entries({
 'unreviewed workflow blob':{blob:'c'.repeat(40)}, 'fork repo':{run:{head_repository:{id:888}}},
 'workflow actor':{run:{actor:{id:888}}}, 'trigger actor':{run:{triggering_actor:{id:888}}},
 'nonfirst attempt':{run:{run_attempt:2}}, 'pull ref':{run:{head_branch:'other'}},
 'provider failed':{run:{conclusion:'failure'}}, 'protected gate skipped':{job:{steps:[{name:pin.step,conclusion:'skipped'}]}},
 'artifacts present':{artifacts:1}, 'duplicate markers':{raw:pin.marker+' {}\n'+pin.marker+' {}'},
 'wrong old pilot marker':{raw:'ROTEIVA_WEB_CLOUDFLARE_PROD_RECOVERED_V1 {}'}
}))test('rejects '+name,async()=>await assert.rejects(checkedRecurringProof(fixture(change))));
test('fresh independent PROD observation after DEV and writer',()=>{
 const now=Date.parse('2026-12-13T19:15:30Z');
 const proof={dev:{completed:now-2e6},writer:{completed:now-1e6},observer:{completed:now-60e3},now};
 assert.doesNotThrow(()=>assertFreshSuccessChain(proof));
 assert.throws(()=>assertFreshSuccessChain({...proof,now:now+900e3}));
 assert.throws(()=>assertFreshSuccessChain({...proof,observer:{completed:now-1.1e6}}));
 assert.throws(()=>assertFreshSuccessChain({...proof,dev:{completed:now-90e3}}));
});
test('a historical/hardcoded proof never satisfies the recurring schema',()=>{
 assert.throws(()=>verifyRecurringProdReproReceipt({coreSha256:'a'.repeat(64),profile:'active-mcp-candidate'},{head}));
});

import {createHash} from 'node:crypto';
import {bindRecurringFirebaseProd} from './verify-web-firebase-recurring-prod.mjs';
const digest=(value)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const sourceSha='b'.repeat(40), h='1'.repeat(64), workerVersion='ca86455b-7f83-4d18-afd0-936e84af6a85';
const profile='active-mcp-candidate';
const body={schema:1,sourceSha,target:'prod',profile,aggregateCore:h,
 parts:{cloudflare:{files:10,sha256:h},firebase:{files:10,sha256:h},shared:{files:2,sha256:h}},
 sharedMetadataDigest:h};
const partition={...body,root:digest(body)};
const run={schema:1,sourceSha,controllerSha:head,sourceCiRunId:'100'};
const prod={...run,target:'prod',reproRunId:'102',partitionRoot:partition.root,aggregateCore:h,workerVersion};
const record={schema:1,disposition:'verification-only-no-provider-authority',sourceSha,controllerSha:head,
  sourceCiRunId:'100',sourceCiAttempt:1,sourceCiJob:101,admissionRunId:'99',admissionJob:98,admissionDigest:h,
  profile,independentBuilds:2,manifestSha256:'2'.repeat(64),partition};
test('whole manifest hash and provider aggregate are distinct contracts',()=>{
 assert.equal(verifyRecurringProdReproReceipt(record,{head,sourceSha,sourceCiRunId:'100',sourceCiJob:101,admissionRunId:'99',admissionJob:98,admissionDigest:h}),partition);
});
test('matches actual reviewed PROD scope to fresh matching receipts; rejects substitution',()=>{
 const context={sourceSha,head,ciRunId:'100',reproRunId:'102',partition,
   dev:{completed:100,receipt:{...run,target:'dev',devPartitionRoot:h,workerVersion,hostingRelease:'1797189281146000',hostingVersion:'a'.repeat(16),hostingDigest:h}},
   writer:{completed:200,runId:'103',receipt:prod},
   observer:{completed:300,receipt:{...prod,writerRunId:'103',ledgerDigest:h}},now:400};
 assert.equal(bindRecurringFirebaseProd(context).prodFirebaseScope,h);
 for(const patch of [{target:'dev'},{writerRunId:'104'},{workerVersion:'7ee46a07-ff7b-4938-9d56-929587deaac6'},{aggregateCore:'f'.repeat(64)}]){
  assert.throws(()=>bindRecurringFirebaseProd({...context,observer:{...context.observer,receipt:{...context.observer.receipt,...patch}}}));
 }
});

