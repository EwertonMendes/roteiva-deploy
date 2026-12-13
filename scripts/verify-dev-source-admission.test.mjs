import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {checkDevControllerContext,verifyDevSourceAdmission} from './verify-dev-source-admission.mjs';

const repo={id:1422595328},owner={id:33728924},master='a'.repeat(40),prSha='b'.repeat(40),branch='duca/reviewed';
const gate='.github/workflows/qa-production-gates.yml';
const gateBlob='3dde4361db436f9ed25ff785deb6cb1ad7fd328d';
const runId='49144967184', sourceJob=151178387258;
const jobName='Release | essential checks and immutable package';
const completed=(name,conclusion='success')=>({name,conclusion,status:'completed'});

function fixture(candidate=false){
  const sourceSha=candidate?prSha:master;
  const pr={number:352,state:candidate?'open':'closed',merged:!candidate,merge_commit_sha:candidate?null:master,
    merged_by:candidate?null:owner,user:owner,base:{ref:'master',repo},head:{ref:branch,sha:prSha,repo}};
  const run={id:Number(runId),workflow_id:428216408,repository:repo,head_repository:repo,actor:owner,triggering_actor:owner,
    head_sha:sourceSha,head_branch:candidate?branch:'master',event:candidate?'pull_request':'push',run_attempt:1,
    status:'completed',conclusion:'success'};
  const job={id:sourceJob,name:jobName,head_sha:sourceSha,run_attempt:1,status:'completed',conclusion:'success',
    steps:['Verify source and select scoped local build checks','Type checks and isolated D1 migration rehearsal',
      'Isolated Firestore and essential browser smoke','Compile and check provider configuration locally (no archive or upload)',
      'Remove validation-only staging after checks'].map(name=>completed(name))};
  job.steps.push(completed('Validate both builds when no release is authorized','skipped'));
  const responses=new Map([
    ['',{...repo,full_name:'EwertonMendes/roteiva-web',private:true,owner,default_branch:'master'}],
    ['/git/ref/heads/master',{object:{sha:master}}],
    ['/commits/'+sourceSha+'/pulls?per_page=30',[pr]], ['/pulls/352',pr],
    ['/actions/workflows/428216408',{id:428216408,state:'active',path:gate}],
    ['/contents/'+gate+'?ref='+sourceSha,{sha:gateBlob}],
    ['/actions/runs/'+runId,run],
    ['/actions/runs/'+runId+'/attempts/1/jobs?per_page=25',{total_count:1,jobs:[job]}],
    ['/actions/runs/'+runId+'/artifacts?per_page=1',{total_count:0}]
  ]);
  const sourceApi=async path=>{assert.ok(responses.has(path),path);return responses.get(path);};
  return {job,run,pr,responses,args:{sourceApi,sourceSha,expectedMaster:master,runId,
    mode:candidate?'benchmark-open-pr-dev':'reviewed-master-dev',prNumber:candidate?'352':''}};
}

test('only exact owner-reviewed current master with exact checks is admitted for DEV candidate reconstruction',async()=>{
  const f=fixture();
  assert.deepEqual(await verifyDevSourceAdmission(f.args),{mode:'reviewed-master-dev',sourceSha:master,expectedMaster:master,
    runId,attempt:1,sourceJob,prNumber:'',gitRef:'refs/heads/master',target:'dev'});
  await assert.rejects(verifyDevSourceAdmission({...f.args,mode:'prod'}),/Only DEV/);
  await assert.rejects(verifyDevSourceAdmission({...f.args,prNumber:'352'}),/scope and mode/);
});
test('open owner PR has only benchmark scope, rejects foreign PR or promoted mode',async()=>{
  const f=fixture(true);
  const p=await verifyDevSourceAdmission(f.args);
  assert.equal(p.mode,'benchmark-open-pr-dev');
  assert.equal(p.gitRef,'refs/pull/352/head');
  await assert.rejects(verifyDevSourceAdmission({...f.args,mode:'reviewed-master-dev'}),/scope and mode/);
  f.pr.head.repo={id:1};
  await assert.rejects(verifyDevSourceAdmission(f.args),/same-repository owner PR/);
});
test('rejects triggering actor mismatch, GitHub artifacts, unknown workflow and incomplete provider checks',async()=>{
  let f=fixture();f.run.triggering_actor={id:1};
  await assert.rejects(verifyDevSourceAdmission(f.args),/Missing exact successful source checks/);
  f=fixture();
  f.responses.get('/actions/runs/'+runId+'/artifacts?per_page=1').total_count=1;
  await assert.rejects(verifyDevSourceAdmission(f.args),/must not upload/);
  f=fixture();f.responses.get('/contents/'+gate+'?ref='+master).sha='9'.repeat(40);
  await assert.rejects(verifyDevSourceAdmission(f.args),/Unreviewed checks-only/);
  f=fixture(); f.job.steps[3].conclusion='skipped';
  await assert.rejects(verifyDevSourceAdmission(f.args),/Compile and check/);
});
test('rejects a different current master and a rerun during admission',async()=>{
  let f=fixture(); f.responses.get('/git/ref/heads/master').object.sha=prSha;
  await assert.rejects(verifyDevSourceAdmission(f.args),/master changed/);
  f=fixture();
  let num=0;const original=f.args.sourceApi;
  f.args.sourceApi=async path=>{
    const result=await original(path);
    return path==='/actions/runs/'+runId&&num++>0?{...result,run_attempt:2}:result;
  };
  await assert.rejects(verifyDevSourceAdmission(f.args),/rerun during admission/);
});
test('controller entry cannot run from an unprotected ref and has no policy for deploy or authentication',()=>{
  const e={GITHUB_REPOSITORY:'EwertonMendes/roteiva-deploy',GITHUB_REPOSITORY_ID:'1469367994',
    GITHUB_REF:'refs/heads/master',GITHUB_EVENT_NAME:'workflow_dispatch',GITHUB_ACTOR_ID:'33728924',
    GITHUB_TRIGGERING_ACTOR:'EwertonMendes',GITHUB_SHA:master};
  assert.doesNotThrow(()=>checkDevControllerContext(e));
  assert.throws(()=>checkDevControllerContext({...e,GITHUB_REF:'refs/heads/unauthorized'}));
  assert.throws(()=>checkDevControllerContext({...e,GITHUB_TRIGGERING_ACTOR:'another'}));
  const wf=readFileSync(new URL('../.github/workflows/web-dev-source-admission.yml',import.meta.url),'utf8');
  assert.match(wf,/environment: source-read/);
  assert.match(wf,/github\.triggering_actor == 'EwertonMendes'/);
  assert.match(wf,/ROTEIVA_WEB_DEV_ADMISSION_PROOF_ENABLED == 'true'/);
  assert.doesNotMatch(wf,/deployments:\s*write|id-token:\s*write|cloudflare-(production|development)|firebase-(production|development)|upload-artifact|firebase deploy|wrangler deploy|workflow_run:/);
});
