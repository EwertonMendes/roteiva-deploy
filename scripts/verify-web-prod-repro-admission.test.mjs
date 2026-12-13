import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {verifyProdReproAdmission} from './verify-web-prod-repro-admission.mjs';
import {recurringDockerArgs, compareRecurringBuilds} from './prepare-web-prod-current-master-repro.mjs';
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

const admission='49160302794', producer='a2eb93d61d1981fd21c5ab8539b31a2c16b7d090';
const ownerJob=151227378851;
const input={controllerSha:current,sourceSha:b99,sourceCiRunId:ci,sourceCiAttempt:'1',admissionRunId:admission};
function proof({routeActor=owner,job=ownerJob,markerPatch={},extraLog='',skipState='skipped',legacy=0}={}){
 const source=mocked();
 const api=async p=>{
  if(p==='')return {id:1469367994,full_name:'EwertonMendes/roteiva-deploy',owner:{id:owner},default_branch:'master'};
  if(p==='/git/ref/heads/master')return {object:{sha:current}};
  if(p==='/actions/workflows/452660355')return {id:452660355,path:'.github/workflows/web-prod-source-admission.yml',state:'active'};
  if(p==='/contents/.github/workflows/web-prod-source-admission.yml?ref='+producer)return {sha:'48a30231e75ef2ea196aefb0fc71a06bc1b61894'};
  if(p==='/actions/runs/'+admission)return {id:Number(admission),workflow_id:452660355,
    display_title:'Web PROD source admission (read-only)',head_sha:producer,head_branch:'master',
    repository:{id:1469367994},head_repository:{id:1469367994},actor:{id:routeActor},triggering_actor:{id:owner},
    event:'workflow_dispatch',run_attempt:1,status:'completed',conclusion:'success'};
  if(p==='/actions/runs/'+admission+'/artifacts?per_page=1')return {total_count:legacy};
  if(p==='/actions/runs/'+admission+'/attempts/1/jobs?per_page=20')return {total_count:2,jobs:[
    {id:job,head_sha:producer,name:'Admit exact current owner master for PROD rehearsal only',run_attempt:1,status:'completed',conclusion:'success',
      steps:[step('Prove owner merged source and exact successful package-free CI')]},
    {name:'validate-admission-policy',status:'completed',conclusion:skipState}]};
  throw new Error('Unexpected fixture request');
 };
 const logs=async id=>{
  assert.equal(id,job);
  const body={schema:1,disposition:'verification-only-no-provider-authority',target:'prod',controllerSha:producer,controllerRunId:admission,
    sourceSha:b99,sourceGitRef:'refs/heads/master',sourceCiRunId:ci,sourceCiAttempt:1,sourceCiJob:151190478877,...markerPatch};
  return '2026-12-13T20:01:33.000Z ROTEIVA_WEB_PROD_SOURCE_ADMISSION_V1 '+JSON.stringify({...body,
    digest:createHash('sha256').update(JSON.stringify(body)).digest('hex')})+'\n'+extraLog;
 };
 return {api,logs,sourceApi:source.sourceApi};
}
test('authenticates only the exact b99 historical bridge, not the previous f4 pilot',async()=>{
 const r=await verifyProdReproAdmission({...input,...proof()});
 assert.equal(r.admissionJob,ownerJob);assert.equal(r.sourceSha,b99);
 await assert.rejects(verifyProdReproAdmission({...input,sourceSha:old,...proof()}));
 await assert.rejects(verifyProdReproAdmission({...input,admissionRunId:'49137130383',...proof()}));
});
test('rejects alternate actor/job, artifacts, wrong marker and duplicate marker',async()=>{
 for(const bad of [{routeActor:8},{job:2},{skipState:'success'},{legacy:1},
  {markerPatch:{sourceSha:old}},{markerPatch:{sourceCiAttempt:2}},{extraLog:'ROTEIVA_WEB_PROD_SOURCE_ADMISSION_V1 {}'}]){
  await assert.rejects(verifyProdReproAdmission({...input,...proof(bad)}));
 }
});
test('only approved SHA arguments are replaced in build; independent receipts are exact',()=>{
 const dirs={uid:1001,gid:1001,cache:'/tmp/web/a/cache',data:'/tmp/web/a/source'};
 const cfg={PROD_FIREBASE_KEY:'AIza'+'A'.repeat(35),PRODUCTION_BILLING_ENABLED:'false',
    PRODUCTION_BILLING_CHECKOUT_ENABLED:'false',PRODUCTION_BILLING_PIX_ENABLED:'false',PRODUCTION_BILLING_PUBLIC_ROLLOUT_ENABLED:'false'};
 const boot=recurringDockerArgs({...dirs,kind:'bootstrap'},b99);
 assert.ok(!boot.some(s=>s.includes(b99)));assert.ok(!boot.includes('--network=none'));
 const compile=recurringDockerArgs({...dirs,kind:'compile',env:cfg},b99);
 for(const s of ['--network=none','--read-only','--cap-drop=ALL','SOURCE_SHA='+b99,'GITHUB_SHA='+b99,'VITE_ROTEIVA_MCP_ENABLED=true'])assert.ok(compile.includes(s));
 assert.ok(!compile.some(s=>s.includes(old)||s.includes('SOURCE_READ_TOKEN')||s.includes('CLOUDFLARE_API_TOKEN')));
 assert.throws(()=>recurringDockerArgs({...dirs,kind:'compile',env:cfg},'../wrong'));
 const receipt={manifestSha256:'aa',partition:{root:'bb'}};
 assert.deepEqual(compareRecurringBuilds(receipt,structuredClone(receipt)),receipt);
 assert.throws(()=>compareRecurringBuilds(receipt,{...receipt,partition:{root:'cc'}}));
});
