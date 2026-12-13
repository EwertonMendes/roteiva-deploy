import test from 'node:test';
import assert from 'node:assert/strict';
import {bindScopedDevAcceptance} from './verify-web-dev-scoped-acceptance.mjs';
const sourceSha='a'.repeat(40),controllerSha='b'.repeat(40),partitionRoot='f'.repeat(64),aggregateCore='1'.repeat(64),hostingDigest='2'.repeat(64);
const fb={completed:100,runId:'123',releaseId:'456',versionId:'b'.repeat(16),hostingDigest};
const cf={partitionRoot,aggregateCore,version:'b902c8bc-9397-48b8-9e07-f9a3add0a3c1'};
const observation={completed:200,payload:[sourceSha,partitionRoot,aggregateCore,fb.runId,fb.releaseId,fb.versionId,hostingDigest].join(' ')};
const chain={sourceSha,controllerSha,ciRunId:'999',cf,fb,observation,now:300};
test('integrates exact independently observed Firebase and Cloudflare scoped releases',()=>{
 const r=bindScopedDevAcceptance(chain);
 assert.equal(r.hostingRelease,fb.releaseId);
 assert.equal(r.workerVersion,cf.version);
 assert.equal(r.sourceCiRunId,'999');
});
test('rejects stale, future and before-write observations',()=>{
 for(const patch of [{completed:99},{completed:301},{completed:200}]){
  assert.throws(()=>bindScopedDevAcceptance({...chain,observation:{...observation,...patch},now:1_000_000}));
 }
});
test('wrong partition or digest cannot become acceptance',()=>{
 assert.throws(()=>bindScopedDevAcceptance({...chain,cf:{...cf,partitionRoot:'0'.repeat(64)}}));
 assert.throws(()=>bindScopedDevAcceptance({...chain,fb:{...fb,hostingDigest:'0'.repeat(64)}}));
});

