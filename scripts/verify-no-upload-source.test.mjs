import assert from 'node:assert/strict';
import test from 'node:test';
import { readDigest, verifyNoUploadDryReceipt } from './verify-no-upload-source.mjs';

const sha='a'.repeat(40), core='b'.repeat(64), runId='971';
function fixture() {
  const repository = { id: 1422595328 };
  const run = { id: 971, workflow_id: 47, repository, head_repository: repository,
    actor: {id:33728924}, triggering_actor:{id:33728924}, head_branch:'master',
    head_sha: sha, event:'workflow_dispatch', display_title:'No-upload rehearsal (dev)',
    status:'completed', conclusion:'success', run_attempt:1 };
  const path='/actions/runs/971';
  const steps=['Verify exact reviewed source','Validate packaging and provider assertions',
    'Build twice and verify both provider manifests without publishing']
    .map(name => ({name,status:'completed',conclusion:'success'}));
  const cases = {
    '/actions/workflows/release-no-upload-rehearsal.yml':{id:47,path:'.github/workflows/release-no-upload-rehearsal.yml',state:'active'},
    ['\/contents/.github/workflows/release-no-upload-rehearsal.yml?ref='+sha]:{sha:'2accdd93c56bda0f1692518e1ddbccac4d2fde18'},
    [path]:run, [path+'/attempts/1/jobs?per_page=100']:{total_count:1,jobs:[
      {name:'compare',id:8,status:'completed',conclusion:'success',steps}]},
    [path+'/artifacts?per_page=1']:{total_count:0}, '/branches/master':{commit:{sha}},
  };
  return {cases,run,path,steps, options:{api:async path => {
    assert.ok(Object.hasOwn(cases,path), path); return cases[path];
  }, jobLogs:async id=>{assert.equal(id,8);return '2026-12-13T00:00:00.000Z Verified dev core digest: '+core+'\r\n';},
  requestedSha:sha,rehearsalRunId:runId,
  verifyReleaseSource:async ({requestedSha})=>({sha:requestedSha,privateSource:true,gateRun:33})}};
}
test('returns scalar dry receipt only for exact reviewed master and DEV comparison',async()=>{
  const result=await verifyNoUploadDryReceipt(fixture().options);
  assert.deepEqual(result,{mode:'dry-source-verification',target:'dev',SHA:sha,coreSha256:core,
    sourceGateRun:33,rehearsalRun:971,rehearsalAttempt:1});
});
test('rejects wrong actor/source/workflow, PROD, or unresolved run',async()=>{
  for(const mutation of [{actor:{id:1}}, {head_sha:'c'.repeat(40)}, {workflow_id:4},
    {display_title:'No-upload rehearsal (prod)'},{conclusion:'failure'}, {event:'pull_request'}]){
    const f=fixture(); Object.assign(f.run, mutation);
    await assert.rejects(()=>verifyNoUploadDryReceipt(f.options),/successful owner-dispatched DEV/);
  }
});
test('rejects unreviewed source workflow, missing quality steps or unexpected artifact',async()=>{
  let f=fixture();f.cases['/contents/.github/workflows/release-no-upload-rehearsal.yml?ref='+sha].sha='f'.repeat(40);
  await assert.rejects(()=>verifyNoUploadDryReceipt(f.options),/independent review/);
  f=fixture();f.steps.pop();await assert.rejects(()=>verifyNoUploadDryReceipt(f.options),/successful source rehearsal step/);
  f=fixture();f.cases[f.path+'/artifacts?per_page=1'].total_count=1;
  await assert.rejects(()=>verifyNoUploadDryReceipt(f.options),/must not upload/);
});
test('rejects stale master and a re-run during log read',async()=>{
  let f=fixture(); f.cases['/branches/master'].commit.sha='f'.repeat(40);
  await assert.rejects(()=>verifyNoUploadDryReceipt(f.options),/master changed/);
  f=fixture();f.options.jobLogs=async()=>{f.run.run_attempt++;return 'Verified dev core digest: '+core;};
  await assert.rejects(()=>verifyNoUploadDryReceipt(f.options),/re-run/);
});
test('only one exact lower-case DEV digest marker is accepted',()=>{
  const marker='Verified dev core digest: '+core;
  assert.equal(readDigest(marker),core);
  for(const bad of ['', 'junk '+marker, marker+'\n'+marker, marker+' extra',
    marker.replaceAll('b','B'), marker.replace('dev','prod')]) assert.throws(()=>readDigest(bad));
});
test('existing full source CI is required even when the no-upload rehearsal succeeded',async()=>{
  const f=fixture();
  f.options.verifyReleaseSource=async()=>{throw new Error('Original tests or package did not succeed');};
  await assert.rejects(()=>verifyNoUploadDryReceipt(f.options),/did not succeed/);
});
