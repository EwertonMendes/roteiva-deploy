import test from 'node:test';
import assert from 'node:assert/strict';
import {verifyProdSourceAdmission} from './verify-web-prod-source-admission.mjs';
const owner=33728924, sourceId=1422595328, gate=428216408;
const b99='b99eb31fd1a74aa649dfe5d4586422cd7a2ea58d', old='f4d1ba0882de987ff38a9bd79253f34e54638c5b';
const current='9b27df20ff67a38c8e12e910313dc2c7a13e1319';
const workflow='.github/workflows/qa-production-gates.yml';
const ci='49148743738', step=v=>({name:v,status:'completed',conclusion:'success'});
const env={GITHUB_REPOSITORY:'EwertonMendes/roteiva-deploy',GITHUB_REPOSITORY_ID:'1469367994',
 GITHUB_REF:'refs/heads/master',GITHUB_EVENT_NAME:'workflow_dispatch',GITHUB_ACTOR_ID:String(owner),
 GITHUB_TRIGGERING_ACTOR:'EwertonMendes',GITHUB_ACTOR:'EwertonMendes',GITHUB_SHA:current,
 GITHUB_RUN_ATTEMPT:'1',GITHUB_WORKFLOW_REF:'EwertonMendes/roteiva-deploy/.github/workflows/web-prod-source-admission.yml@refs/heads/master',
 GITHUB_WORKFLOW_SHA:current,EXPECTED_CONTROLLER_SHA:current,GITHUB_RUN_ID:'49159201795',
 CONFIRMATION:'VERIFY ROTEIVA WEB PROD SOURCE ONLY',SOURCE_SHA:b99,SOURCE_CI_RUN_ID:ci,SOURCE_CI_ATTEMPT:'1'};
function mocked({mergedBy=owner,actor=owner,headBranch='master',event='push',count=0,workflowBlob='3dde4361db436f9ed25ff785deb6cb1ad7fd328d',
 runSha=b99,runtimeControllerChange=false,sourceHead=b99,headRepo=sourceId,triggerActor=actor}={}){
 const writes=[];let reads=0;
 const controllerApi=async p=>{writes.push(p);assert.equal(p,'/git/ref/heads/master');
 return {object:{sha:++reads===2&&runtimeControllerChange?old:current}};};
 const sourceApi=async p=>{
  writes.push(p);
  const pr={number:352,user:{id:owner},base:{ref:'master',repo:{id:sourceId}},head:{ref:'owner-ci-only',repo:{id:headRepo}},
    merged:true,merged_by:{id:mergedBy},merge_commit_sha:b99};
  const run={id:Number(ci),workflow_id:gate,repository:{id:sourceId},head_repository:{id:headRepo},
    actor:{id:actor},triggering_actor:{id:triggerActor},head_branch:headBranch,head_sha:runSha,event,status:'completed',conclusion:'success',run_attempt:1};
  if(p==='')return {id:sourceId,full_name:'EwertonMendes/roteiva-web',private:true,owner:{id:owner},default_branch:'master'};
  if(p==='/git/ref/heads/master')return {object:{sha:sourceHead}};
  if(p==='/commits/'+b99+'/pulls?per_page=30')return [pr];
  if(p==='/pulls/352')return pr;
  if(p==='/actions/workflows/'+gate)return {id:gate,state:'active',path:workflow};
  if(p==='/contents/'+workflow+'?ref='+b99)return {sha:workflowBlob};
  if(p==='/actions/runs/'+ci)return run;
  if(p==='/actions/runs/'+ci+'/artifacts?per_page=1')return {total_count:count};
  if(p==='/actions/runs/'+ci+'/attempts/1/jobs?per_page=25')return {total_count:1,jobs:[{id:151190478877,name:'Release | essential checks and immutable package',
    status:'completed',conclusion:'success',run_attempt:1,head_sha:b99,
    steps:['Verify source and select scoped local build checks','Type checks and isolated D1 migration rehearsal','Isolated Firestore and essential browser smoke',
      'Compile and check provider configuration locally (no archive or upload)','Remove validation-only staging after checks'].map(step).concat(
      [{...step('Validate both builds when no release is authorized'),conclusion:'skipped'}])}]};
  throw new Error('Unexpected fixture path');
 };return {controllerApi,sourceApi,writes};
}
test('exact owner-merged current b99 produces source-only PROD provenance',async()=>{
 const proof=await verifyProdSourceAdmission({env,...mocked()});
 assert.equal(proof.sourceCiJob,151190478877);assert.equal(proof.sourceCiRunId,ci);
 assert.equal(proof.sourceGitRef,'refs/heads/master');assert.equal(proof.target,'prod');
 assert.equal(proof.disposition,'verification-only-no-provider-authority');assert.match(proof.digest,/^[a-f0-9]{64}$/);
});
test('rejects old immutable pilot even if supplied with successful past rehearsal',async()=>{
 await assert.rejects(verifyProdSourceAdmission({env:{...env,SOURCE_SHA:old,SOURCE_CI_RUN_ID:'49137130383'},...mocked()}),/Master changed/i);
 await assert.rejects(verifyProdSourceAdmission({env:{...env,SOURCE_CI_RUN_ID:'49137130383'},...mocked()}));
});
test('rejects PR/tag/arbitrary or re-run controller before any privileged read',async()=>{
 for(const patch of [{GITHUB_REF:'refs/pull/135/head'},{GITHUB_REF:'refs/tags/master'},{GITHUB_ACTOR_ID:'9'},
  {GITHUB_TRIGGERING_ACTOR:'someone'},{GITHUB_RUN_ATTEMPT:'2'},{GITHUB_WORKFLOW_SHA:old},
  {GITHUB_WORKFLOW_REF:env.GITHUB_WORKFLOW_REF.replace('refs/heads/master','refs/heads/other')},{CLOUDFLARE_API_TOKEN:'never'}]){
  const m=mocked();await assert.rejects(verifyProdSourceAdmission({env:{...env,...patch},...m}));assert.equal(m.writes.length,0);
 }
});
test('rejects fork, nonowner merge/trigger, obsolete source, stale controller and artifact-bearing evidence',async()=>{
 for(const patch of [{headRepo:3},{mergedBy:2},{triggerActor:2},{workflowBlob:'a'.repeat(40)},
  {headBranch:'pr'},{event:'pull_request'},{runSha:old},{count:1},{sourceHead:old},{runtimeControllerChange:true}]){
  await assert.rejects(verifyProdSourceAdmission({env,...mocked(patch)}));
 }
 await assert.rejects(verifyProdSourceAdmission({env:{...env,SOURCE_CI_ATTEMPT:'2'},...mocked()}),/different source CI attempt/);
});
