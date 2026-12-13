import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { verifyMasterDevPartitionRelease, verifyMasterDevPartitionForContinuation } from './verify-web-dev-master-partition-receipt.mjs';

const ciRunId='54230001234',partitionRunId='54230001235',sourceSha='a'.repeat(40),controllerSha='b'.repeat(40);
const owner={id:33728924},privateSource={id:1422595328},control={id:1469367994};
const sha='c'.repeat(64), hash=x=>createHash('sha256').update(x).digest('hex');
const done=(name,conclusion='success')=>({name,conclusion,status:'completed'});
const prefix='ROTEIVA_WEB_PROVIDER_DEV_MASTER_V1 ';
const path='.github/workflows/web-dev-master-provider-rehearsal.yml';
function fixture(options={}){
  const sourceSha=options.sourceSha??'a'.repeat(40),ciRunId=options.ciRunId??'54230001234',partitionRunId=options.partitionRunId??'54230001235';
  const receiptController=options.receiptController??controllerSha;
  const attempt=options.attempt??2;
  const {id}=privateSource;
  const pr={number:353,state:'closed',merged:true,merge_commit_sha:sourceSha,merged_by:owner,
    user:owner,base:{ref:'master',repo:privateSource},head:{ref:'duca/web',repo:privateSource}};
  const sourceRun={id:Number(ciRunId),workflow_id:428216408,repository:privateSource,head_repository:privateSource,actor:owner,
    triggering_actor:owner, head_sha:sourceSha,head_branch:'master',event:'push',run_attempt:attempt,status:'completed',conclusion:'success'};
  const sourceJob={id:options.ciJob??123456789,head_sha:sourceSha,run_attempt:attempt,status:'completed',conclusion:'success',name:'Release | essential checks and immutable package',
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
    [source,sourceRun], [source+'/attempts/'+attempt+'/jobs?per_page=25',{total_count:1,jobs:[sourceJob]}],
    [source+'/artifacts?per_page=1',{total_count:0}]
  ]);
  const job={id:options.partitionJob??90001,name:'Reproduce exact owner-reviewed DEV master without deployment authority',head_sha:receiptController,run_attempt:1,
    status:'completed',conclusion:'success',steps:[done('Seal scoped provider byte receipts from exact checked DEV master')]};
  const run={id:Number(partitionRunId),workflow_id:123,head_sha:receiptController,head_branch:'master',event:'workflow_dispatch',
    display_title:'DEV master provider rehearsal (no publication)', status:'completed',conclusion:'success',
    repository:control,head_repository:control,actor:owner,triggering_actor:owner,run_attempt:1};
  const maps=new Map([
    ['',{...control,owner,full_name:'EwertonMendes/roteiva-deploy',default_branch:'master'}],
    ['/git/ref/heads/master',{object:{sha:controllerSha}}],
    ['/actions/workflows/web-dev-master-provider-rehearsal.yml',{id:123,state:'active',path}],
    ['/contents/'+path+'?ref='+receiptController,{sha:'da1f62e0184e67e6fd65d84f0305dc2cc69afd88'}],
    [proof,run], [proof+'/attempts/1/jobs?per_page=25',{total_count:1,jobs:[job]}],
    [proof+'/artifacts?per_page=1',{total_count:0}]
  ]);
  const admission={mode:'reviewed-master-dev',sourceSha,expectedMaster:sourceSha,runId:ciRunId,attempt,sourceJob:sourceJob.id,
    prNumber:'',gitRef:'refs/heads/master',target:'dev'};
  const body=options.body??{schema:1,sourceSha,target:'dev',profile:'normal-dev',aggregateCore:sha,parts:Object.fromEntries(
    ['cloudflare','firebase','shared'].map((k,i)=>[k,{files:i+1,sha256:sha}])),sharedMetadataDigest:sha};
  const marker={admission,partition:{...body,root:hash(JSON.stringify(body))},firebaseStorybook:options.story??{files:7,sha256:sha},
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


test('only exact pinned active DEV chain may be re-observed across controller-only fix',async()=>{
  const sourceSha='b99eb31fd1a74aa649dfe5d4586422cd7a2ea58d';
  const body={schema:1,sourceSha,target:'dev',profile:'normal-dev',aggregateCore:'c32caf1440e5af30b6db1f4718d23c99030dd524443ee9819dd0e439e907e802',parts:{
    cloudflare:{files:111,sha256:'26d3d4ffc3ae55705da333d7e8257cdb1a308ef8032d212fecbb23a589c3eca6'},
    firebase:{files:73,sha256:'dba6e2720ae4b6c12e0b6cf96a4c2c0d2fe7d3a2f8cbc68dfc8cb0ceafeac605'},
    shared:{files:2,sha256:'094605d793205649b7d6b2c720f91207314f6a49e3b991b9af48a0a446d37a5e'}},
    sharedMetadataDigest:'6aeb403c8b05a30c87885fda7213aff8d01ae87216d38a1bc50e910ee3d34636'};
  const options={sourceSha,ciRunId:'49148743738',partitionRunId:'49149411602',ciJob:151190478877,attempt:1,
    receiptController:'62f920e1b52185d9787ced8351befa9e091b3a77',partitionJob:151192608738,body,
    story:{files:147,sha256:'2e54e96557285afdd7292a7d6837f7466b89ee6f75b0d07a20b6c3c289642c99'}};
  const f=fixture(options);
  const out=await verifyMasterDevPartitionForContinuation(f.args);
  assert.equal(out.partition.root,'b2eba19c1f339bc9a48ae82b4a3c14e1949346c01d56e5d3224ef8818708dabc');
  await assert.rejects(verifyMasterDevPartitionRelease(f.args));
  await assert.rejects(verifyMasterDevPartitionForContinuation({...f.args,partitionRunId:'49149411603'}));
  const reran=fixture({...options,attempt:2});
  await assert.rejects(verifyMasterDevPartitionForContinuation(reran.args),/Historical DEV source CI/);
  const changed=fixture({...options,story:{...options.story,sha256:'e'.repeat(64)}});
  await assert.rejects(verifyMasterDevPartitionForContinuation(changed.args),/Historical DEV scoped bytes differ/);
});
