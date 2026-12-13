import assert from 'node:assert/strict';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const OWNER=33728924;
const SOURCE_ID=1422595328, CONTROLLER_ID=1469367994;
const SOURCE='EwertonMendes/roteiva-web', CONTROLLER='EwertonMendes/roteiva-deploy';
const GATE_ID=428216408, PATH='.github/workflows/qa-production-gates.yml';
const GATE_BLOB='3dde4361db436f9ed25ff785deb6cb1ad7fd328d';
const JOB='Release | essential checks and immutable package';
const SHA=/^[a-f0-9]{40}$/;
const NUMBER=/^[1-9][0-9]{0,14}$/;
const PR=/^[1-9][0-9]{0,8}$/;

export function checkDevControllerContext(e=process.env){
  assert.equal(e.GITHUB_REPOSITORY,CONTROLLER);
  assert.equal(e.GITHUB_REPOSITORY_ID,String(CONTROLLER_ID));
  assert.equal(e.GITHUB_REF,'refs/heads/master');
  assert.equal(e.GITHUB_EVENT_NAME,'workflow_dispatch');
  assert.equal(e.GITHUB_ACTOR_ID,String(OWNER));
  assert.equal(e.GITHUB_TRIGGERING_ACTOR,'EwertonMendes');
  assert.match(e.GITHUB_SHA??'',SHA);
}

// Proves source checks only, not the candidate byte digest and never provider authority.
// An open PR produces a distinct benchmark result; a deploy consumer must require reviewed-master-dev.
export async function verifyDevSourceAdmission({sourceApi,mode,sourceSha,expectedMaster,runId,prNumber=''}) {
  assert.ok(mode==='reviewed-master-dev'||mode==='benchmark-open-pr-dev','Only DEV source admissions are supported');
  const candidate=mode==='benchmark-open-pr-dev';
  for(const sha of [sourceSha,expectedMaster]) assert.match(sha??'',SHA);
  assert.match(runId??'',NUMBER);
  assert.ok(candidate ? PR.test(prNumber) && sourceSha!==expectedMaster : prNumber===''&&sourceSha===expectedMaster,
    'Source scope and mode disagree');
  const source=await sourceApi('');
  assert.ok(source.id===SOURCE_ID && source.full_name===SOURCE && source.private===true &&
    source.owner?.id===OWNER && source.default_branch==='master','Wrong source repository or owner');
  const currentMaster=async()=>assert.equal((await sourceApi('/git/ref/heads/master')).object?.sha,expectedMaster,
    'Reviewed source master changed');
  await currentMaster();
  const boundPr=(pr,number)=>pr?.number===Number(number) && pr.user?.id===OWNER &&
    pr.base?.ref==='master' && pr.base?.repo?.id===SOURCE_ID &&
    pr.head?.repo?.id===SOURCE_ID && typeof pr.head?.ref==='string' && pr.head.ref!=='master';
  const currentPr=async()=>{
    const pr=await sourceApi('/pulls/'+prNumber);
    assert.ok(boundPr(pr,prNumber) && pr.state==='open' && !pr.merged && pr.head.sha===sourceSha,
      'Expected exact open same-repository owner PR');
    return pr.head.ref;
  };
  const branch=candidate?await currentPr():'master';
  if(!candidate){
    const candidates=await sourceApi('/commits/'+sourceSha+'/pulls?per_page=30');
    const prs=candidates.filter(pr=>boundPr(pr,pr?.number) && pr.merge_commit_sha===sourceSha);
    assert.equal(prs.length,1,'Master commit lacks its exact same-repository owner PR');
    const merged=await sourceApi('/pulls/'+prs[0].number);
    assert.ok(boundPr(merged,prs[0].number)&&merged.merged===true&&merged.merge_commit_sha===sourceSha&&
      merged.merged_by?.id===OWNER,'Exact master was not merged by the owner');
  }
  const wf=await sourceApi('/actions/workflows/'+GATE_ID);
  assert.ok(wf.id===GATE_ID && wf.state==='active' && wf.path===PATH,'Unexpected source quality workflow');
  assert.equal((await sourceApi('/contents/'+PATH+'?ref='+sourceSha)).sha,GATE_BLOB,'Unreviewed checks-only workflow');
  const path='/actions/runs/'+runId;
  const first=await sourceApi(path);
  const checkRun=run=>assert.ok(run.id===Number(runId) && run.workflow_id===GATE_ID &&
    run.repository?.id===SOURCE_ID && run.head_repository?.id===SOURCE_ID &&
    run.actor?.id===OWNER && run.triggering_actor?.id===OWNER &&
    run.head_branch===branch && run.head_sha===sourceSha && run.event===(candidate?'pull_request':'push') &&
    run.status==='completed' && run.conclusion==='success' && Number.isSafeInteger(run.run_attempt) &&
    run.run_attempt>0,'Missing exact successful source checks from the owner');
  checkRun(first);
  const jobs=await sourceApi(path+'/attempts/'+first.run_attempt+'/jobs?per_page=25');
  assert.ok(jobs.total_count===1&&jobs.jobs?.length===1,'Unexpected source review jobs');
  const [job]=jobs.jobs;
  assert.ok(job.name===JOB&&job.head_sha===sourceSha&&job.run_attempt===first.run_attempt&&job.status==='completed'&&
    job.conclusion==='success'&&Number.isSafeInteger(job.id),'Missing exact source checks job');
  const each=(name,status)=>{
    const steps=job.steps?.filter(step=>step.name===name)??[];
    assert.ok(steps.length===1&&steps[0].status==='completed'&&steps[0].conclusion===status,'Missing required source check: '+name);
  };
  for(const name of ['Verify source and select scoped local build checks','Type checks and isolated D1 migration rehearsal',
    'Isolated Firestore and essential browser smoke','Compile and check provider configuration locally (no archive or upload)',
    'Remove validation-only staging after checks']) each(name,'success');
  each('Validate both builds when no release is authorized','skipped');
  assert.ok(!job.steps.some(step=>/upload-artifact|immutable (?:DEV|PROD) artifact|seal the checked revision/i.test(step.name)),
    'Legacy packaging steps are not permitted');
  assert.equal((await sourceApi(path+'/artifacts?per_page=1')).total_count,0,'Source checks must not upload artifacts');
  const after=await sourceApi(path);
  checkRun(after);
  assert.equal(after.run_attempt,first.run_attempt,'Source check was rerun during admission');
  await currentMaster();
  if(candidate)assert.equal(await currentPr(),branch,'PR branch changed during admission');
  return Object.freeze({mode,sourceSha,expectedMaster,runId,attempt:first.run_attempt,sourceJob:job.id,prNumber,
    gitRef:candidate?'refs/pull/'+prNumber+'/head':'refs/heads/master',target:'dev'});
}

function githubApi(repo,token) {
  assert.ok(token,'Required scoped GitHub read token is absent');
  return async path=>{
    const r=await fetch('https://api.github.com/repos/'+repo+path,{
      method:'GET',redirect:'error',signal:AbortSignal.timeout(20_000),
      headers:{Authorization:'Bearer '+token,Accept:'application/vnd.github+json','X-GitHub-Api-Version':'2022-11-28'}
    });
    assert.ok(r.ok,'GitHub DEV admission read failed, HTTP '+r.status);
    return r.json();
  };
}

async function run(){
  checkDevControllerContext();
  const own=githubApi(CONTROLLER,process.env.GH_TOKEN);
  const current=async()=>assert.equal((await own('/git/ref/heads/master')).object?.sha,process.env.GITHUB_SHA,
    'Reviewed controller master changed');
  await current();
  const proof=await verifyDevSourceAdmission({
    sourceApi:githubApi(SOURCE,process.env.SOURCE_READ_TOKEN),mode:process.env.ADMISSION_MODE,sourceSha:process.env.SOURCE_SHA,
    expectedMaster:process.env.EXPECTED_MASTER,runId:process.env.CHECK_RUN_ID,prNumber:process.env.NOMINATED_PR||''
  });
  await current();
  console.log('ROTEIVA_WEB_DEV_ADMISSION_V1 '+JSON.stringify(proof));
  if(process.env.GITHUB_OUTPUT){
    appendFileSync(process.env.GITHUB_OUTPUT,'source_sha='+proof.sourceSha+'\ngit_ref='+proof.gitRef+'\n');
  }
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)
  run().catch(error=>{console.error(error.message);process.exitCode=1;});
