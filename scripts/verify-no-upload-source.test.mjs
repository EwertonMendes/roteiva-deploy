import assert from 'node:assert/strict';
import test from 'node:test';
import { capturePrivateComparisonLog, readDigest, verifyNoUploadDryReceipt } from './verify-no-upload-source.mjs';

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
  const pr={number:351,merge_commit_sha:sha,merged:true,merged_by:{id:33728924},base:{ref:'master',repo:repository},head:{repo:repository}};
  const baseNames=['Verify source and select allowed artifact targets','Type checks and isolated D1 migration rehearsal',
    'Isolated Firestore and essential browser smoke','Validate both builds when no release is authorized'];
  const baseSkipped=['Build and seal the checked revision','Store immutable DEV artifact (private source)','Store immutable PROD artifact (private source)'];
  const baseline={name:'Reviewed source quality without packaging / Release | essential checks and immutable package',
    id:9,status:'completed',conclusion:'success',steps:[
      ...baseNames.map(name=>({name,status:'completed',conclusion:'success'})),
      ...baseSkipped.map(name=>({name,status:'completed',conclusion:'skipped'})),
    ]};
  const cases = {
    '':{id:1422595328,private:true,full_name:'EwertonMendes/roteiva-web',owner:{id:33728924},default_branch:'master'},
    ['/commits/'+sha+'/pulls?per_page=30']:[pr], '/pulls/351':pr,
    ['/contents/.github/workflows/qa-production-gates.yml?ref='+sha]:{sha:'eb838ae301e8b6dec70cb52bd95063a129ce3000'},
    '/actions/workflows/release-no-upload-rehearsal.yml':{id:47,path:'.github/workflows/release-no-upload-rehearsal.yml',state:'active'},
    ['\/contents/.github/workflows/release-no-upload-rehearsal.yml?ref='+sha]:{sha:'957153d63d0794bef6274dcd909641992a54cd93'},
    [path]:run, [path+'/attempts/1/jobs?per_page=100']:{total_count:2,jobs:[baseline,
      {name:'compare',id:8,status:'completed',conclusion:'success',steps}]},
    [path+'/artifacts?per_page=1']:{total_count:0}, '/branches/master':{commit:{sha}},
  };
  return {cases,run,path,steps,baseline, options:{api:async path => {
    assert.ok(Object.hasOwn(cases,path), path); return cases[path];
  }, jobLogs:async id=>{assert.equal(id,8);return '2026-12-13T00:00:00.000Z ROTEIVA_NO_UPLOAD_DRY_V1 dev '+sha+' '+core+'\r\n';},
  requestedSha:sha,rehearsalRunId:runId}};
}
test('returns scalar dry receipt only for exact reviewed master and DEV comparison',async()=>{
  const result=await verifyNoUploadDryReceipt(fixture().options);
  assert.deepEqual(result,{mode:'dry-source-verification',target:'dev',SHA:sha,coreSha256:core,
    sourceQualityJob:9,rehearsalRun:971,rehearsalAttempt:1});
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
  f=fixture();f.steps.pop();await assert.rejects(()=>verifyNoUploadDryReceipt(f.options),/Unexpected source rehearsal step/);
  f=fixture();f.cases[f.path+'/artifacts?per_page=1'].total_count=1;
  await assert.rejects(()=>verifyNoUploadDryReceipt(f.options),/must not upload/);
});
test('rejects stale master and a re-run during log read',async()=>{
  let f=fixture(); f.cases['/branches/master'].commit.sha='f'.repeat(40);
  await assert.rejects(()=>verifyNoUploadDryReceipt(f.options),/not current master/);
  f=fixture();f.options.jobLogs=async()=>{f.run.run_attempt++;return 'ROTEIVA_NO_UPLOAD_DRY_V1 dev '+sha+' '+core;};
  await assert.rejects(()=>verifyNoUploadDryReceipt(f.options),/re-run/);
});
test('only one exact lower-case DEV digest marker is accepted',()=>{
  const marker='ROTEIVA_NO_UPLOAD_DRY_V1 dev '+sha+' '+core;
  assert.equal(readDigest(marker, sha),core);
  for(const bad of ['', 'junk '+marker, marker+'\n'+marker, marker+' extra',
    marker.replaceAll('b','B'), marker.replace('dev','prod')]) assert.throws(()=>readDigest(bad, sha));
});

test('requires full existing source quality but rejects running any legacy upload',async()=>{
  let f=fixture(); f.baseline.steps.find(s=>s.name==='Isolated Firestore and essential browser smoke').conclusion='failure';
  await assert.rejects(()=>verifyNoUploadDryReceipt(f.options),/Unexpected source rehearsal step/);
  f=fixture(); f.baseline.steps.find(s=>s.name==='Store immutable DEV artifact (private source)').conclusion='success';
  await assert.rejects(()=>verifyNoUploadDryReceipt(f.options),/Unexpected source rehearsal step/);
  f=fixture(); f.cases['/contents/.github/workflows/qa-production-gates.yml?ref='+sha].sha='c'.repeat(40);
  await assert.rejects(()=>verifyNoUploadDryReceipt(f.options),/requires independent review/);
});
test('rejects a SHA substitution in the log and an independently fabricated quality job',async()=>{
  const f=fixture();
  assert.throws(()=>readDigest('ROTEIVA_NO_UPLOAD_DRY_V1 dev '+'f'.repeat(40)+' '+core, sha), /envelope/);
  f.baseline.name='apparent quality success';
  await assert.rejects(()=>verifyNoUploadDryReceipt(f.options),/Missing trusted source job/);
});

test('captures ANSI-bearing job logs without terminal output and parses only the bound marker', () => {
  const escape = '\u001b';
  const envelope = 'ROTEIVA_NO_UPLOAD_DRY_V1 dev ' + sha + ' ' + core;
  const logs = capturePrivateComparisonLog({ id: 42, token: 'fixture-not-a-credential', capture: (cmd, args, opts) => {
    assert.equal(cmd, 'gh');
    assert.deepEqual(args, ['api', '--allow-escape-sequences', '/repos/EwertonMendes/roteiva-web/actions/jobs/42/logs']);
    assert.deepEqual(opts.stdio, ['ignore', 'pipe', 'pipe']);
    assert.equal(opts.maxBuffer, 16 * 1024 * 1024);
    return { status: 0, stdout: escape + '[31mcolored irrelevant output' + escape + '[0m\n' + envelope };
  }});
  assert.equal(readDigest(logs, sha), core);
  assert.throws(() => readDigest(envelope + escape + '[0m', sha), /envelope/);
});

test('PROD verification binds both the workflow metadata and the strict digest to PROD', async () => {
  const f = fixture();
  f.run.display_title = 'No-upload rehearsal (prod)';
  f.options.target = 'prod';
  await assert.rejects(() => verifyNoUploadDryReceipt(f.options), /envelope/);
  f.options.jobLogs = async () => 'ROTEIVA_NO_UPLOAD_DRY_V1 prod ' + sha + ' ' + core;
  const result = await verifyNoUploadDryReceipt(f.options);
  assert.equal(result.target, 'prod');
  assert.equal(result.coreSha256, core);
  f.run.display_title = 'No-upload rehearsal (dev)';
  await assert.rejects(() => verifyNoUploadDryReceipt(f.options), /owner-dispatched PROD/);
});
test('rejects an unrecognized target before reading any repository or log', async () => {
  await assert.rejects(() => verifyNoUploadDryReceipt({target:'production'}), /Invalid rehearsal target/);
  assert.throws(() => readDigest('', sha, 'preview'), /Invalid rehearsal target/);
});

test('reusable checks-only rehearsal requires cleanup and forbids even skipped legacy uploads',async()=>{
 const f=fixture();
 f.cases['/contents/.github/workflows/qa-production-gates.yml?ref='+sha].sha='3dde4361db436f9ed25ff785deb6cb1ad7fd328d';
 const old=f.baseline.steps.splice(4);
 f.baseline.steps[0].name='Verify source and select scoped local build checks';
 f.baseline.steps.push({name:'Compile and check provider configuration locally (no archive or upload)',status:'completed',conclusion:'skipped'},
  {name:'Remove validation-only staging after checks',status:'completed',conclusion:'success'});
 assert.equal((await verifyNoUploadDryReceipt(f.options)).coreSha256,core);
 f.baseline.steps.push(old[1]);
 await assert.rejects(verifyNoUploadDryReceipt(f.options),/legacy packaging step/);
 f.baseline.steps.pop();
 f.baseline.steps.at(-1).conclusion='skipped';
 await assert.rejects(verifyNoUploadDryReceipt(f.options),/Remove validation-only staging/);
});
