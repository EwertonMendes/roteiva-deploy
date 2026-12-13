import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { verifyMasterDevPartitionRelease } from './verify-web-dev-master-partition-receipt.mjs';

const ciRunId='54230001234',partitionRunId='54230001235',sourceSha='a'.repeat(40),controllerSha='b'.repeat(40);
const owner={id:33728924},privateSource={id:1422595328},control={id:1469367994};
const sha='c'.repeat(64), hash=x=>createHash('sha256').update(x).digest('hex');
const done=(name,conclusion='success')=>({name,conclusion,status:'completed'});
const prefix='ROTEIVA_WEB_PROVIDER_DEV_MASTER_V1 ';
const path='.github/workflows/web-dev-master-provider-rehearsal.yml';
function fixture(){
  const {id}=privateSource;
  const pr={number:353,state:'closed',merged:true,merge_commit_sha:sourceSha,merged_by:owner,
    user:owner,base:{ref:'master',repo:privateSource},head:{ref:'duca/web',repo:privateSource}};
  const sourceRun={id:Number(ciRunId),workflow_id:428216408,repository:privateSource,head_repository:privateSource,actor:owner,
    triggering_actor:owner, head_sha:sourceSha,head_branch:'master',event:'push',run_attempt:2,status:'completed',conclusion:'success'};
  const sourceJob={id:123456789,head_sha:sourceSha,run_attempt:2,status:'completed',conclusion:'success',name:'Release | essential checks and immutable package',
    steps:['Verify source and select scoped local build checks','Type checks and isolated D1 migration rehearsal','Isolated Firestore and essential browser smoke',
      'Compile and check provider configuration locally (no archive or upload)','Remove validation-only staging after checks'].map(x=>done(x))};
  sourceJob.steps.push(done('Validate both builds when no release is authorized','skipped'));
  const source='/actions/runs/'+ciRunId, proof='/actions/runs/'+partitionRunId;
  const sourceMap=new Map([
    ['',{id,full_name:'EwertonMendes/roteiva-web',owner,default_branch:'master',private:true}],
    ['/git/ref/heads/master',{object:{sha:sourceSha}}],
    ['/commits/'+sourceSha+'/pulls?per_page=30',[pr]], ['/pulls/353',pr],
    ['/actions/workflows/428216408',{id:428216408,state:'active',path:'.github/workflows/qa-production-gates.yml'}],
    ['/contents/.github/workflows/qa-production-gates.yml?ref='+sourceSha,{sha:'3dde4361db436f9ed25ff785deb6cb1ad7fd328d'}],
    [source,sourceRun], [source+'/attempts/2/jobs?per_page=25',{total_count:1,jobs:[sourceJob]}],
    [source+'/artifacts?per_page=1',{total_count:0}]
  ]);
  const job={id:90001,name:'Reproduce exact owner-reviewed DEV master without deployment authority',head_sha:controllerSha,run_attempt:1,
    status:'completed',conclusion:'success',steps:[done('Seal scoped provider byte receipts from exact checked DEV master')]};
  const run={id:Number(partitionRunId),workflow_id:123,head_sha:controllerSha,head_branch:'master',event:'workflow_dispatch',
    display_title:'DEV master provider rehearsal (no publication)', status:'completed',conclusion:'success',
    repository:control,head_repository:control,actor:owner,triggering_actor:owner,run_attempt:1};
  const maps=new Map([
    ['',{...control,owner,full_name:'EwertonMendes/roteiva-deploy',default_branch:'master'}],
    ['/git/ref/heads/master',{object:{sha:controllerSha}}],
    ['/actions/workflows/web-dev-master-provider-rehearsal.yml',{id:123,state:'active',path}],
    ['/contents/'+path+'?ref='+controllerSha,{sha:'da1f62e0184e67e6fd65d84f0305dc2cc69afd88'}],
    [proof,run], [proof+'/attempts/1/jobs?per_page=25',{total_count:1,jobs:[job]}],
    [proof+'/artifacts?per_page=1',{total_count:0}]
  ]);
  const admission={mode:'reviewed-master-dev',sourceSha,expectedMaster:sourceSha,runId:ciRunId,attempt:2,sourceJob:sourceJob.id,
    prNumber:'',gitRef:'refs/heads/master',target:'dev'};
  const body={schema:1,sourceSha,target:'dev',profile:'normal-dev',aggregateCore:sha,parts:Object.fromEntries(
    ['cloudflare','firebase','shared'].map((k,i)=>[k,{files:i+1,sha256:sha}])),sharedMetadataDigest:sha};
  const marker={admission,partition:{...body,root:hash(JSON.stringify(body))},firebaseStorybook:{files:7,sha256:sha},
    scopeVerified:true,disposition:'verification-only-no-provider-write'};
  const read=map=>async p=>{assert.ok(map.has(p),p);return map.get(p);};
  return {maps,marker,run,job,sourceRun,proof,args:{api:read(maps),sourceApi:read(sourceMap),logs:async id=>{
    assert.equal(id,job.id);return prefix+JSON.stringify(marker);
  },controllerSha,sourceSha,ciRunId,partitionRunId}};
}
test('authenticates existing owner master proof, exact CI attempt and independent scoped digest',async()=>{
  const f=fixture();
  const release=await verifyMasterDevPartitionRelease(f.args);
  assert.equal(release.admission.attempt,2);
  assert.equal(release.partition.root,f.marker.partition.root);
  assert.equal(release.firebaseStorybook.files,7);
});
test('rejects an open PR marker even alongside a master receipt, and rejects altered owner or scope',async()=>{
  let f=fixture();const log=await f.args.logs(f.job.id);
  await assert.rejects(verifyMasterDevPartitionRelease({...f.args,logs:async()=>log+'\nROTEIVA_WEB_PROVIDER_OPEN_PR_BENCHMARK_V1 {}'}),/open PR benchmark/);
  f=fixture();f.run.triggering_actor={id:1};
  await assert.rejects(verifyMasterDevPartitionRelease(f.args),/owner-only/);
  f=fixture();f.marker.partition.parts.firebase.sha256='d'.repeat(64);
  await assert.rejects(verifyMasterDevPartitionRelease(f.args),/root mismatch/);
  f=fixture();f.marker.admission.attempt=1;
  await assert.rejects(verifyMasterDevPartitionRelease(f.args),/CI\/attempt changed/);
  f=fixture();f.maps.get(f.proof+'/artifacts?per_page=1').total_count=1;
  await assert.rejects(verifyMasterDevPartitionRelease(f.args),/must not upload/);
});
test('exact trusted-reference producer is read-only, default-off and never a PR or PROD workflow',()=>{
  const wf=readFileSync(new URL('../'+path,import.meta.url),'utf8');
  assert.match(wf,/ADMISSION_MODE: reviewed-master-dev/);
  assert.match(wf,/ROTEIVA_WEB_DEV_MASTER_PROVIDER_REHEARSAL_ENABLED == 'true'/);
  assert.match(wf,/environment: source-read/);
  assert.doesNotMatch(wf,/id-token:|deployments:|upload-artifact|cloudflare-production|firebase-production|NOMINATED_PR/);
});
