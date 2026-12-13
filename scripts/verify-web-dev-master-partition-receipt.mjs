import assert from 'node:assert/strict';
import { verifyDevSourceAdmission } from './verify-dev-source-admission.mjs';
import { verifyPartitionEnvelope } from './verify-web-provider-partition.mjs';

const OWNER=33728924, REPO_ID=1469367994;
const PATH='.github/workflows/web-dev-master-provider-rehearsal.yml';
const WF='web-dev-master-provider-rehearsal.yml';
const BLOB='da1f62e0184e67e6fd65d84f0305dc2cc69afd88';
const JOB='Reproduce exact owner-reviewed DEV master without deployment authority';
const STEP='Seal scoped provider byte receipts from exact checked DEV master';
const MARKER='ROTEIVA_WEB_PROVIDER_DEV_MASTER_V1 ';
const SHA=/^[a-f0-9]{40}$/;
const HASH=/^[a-f0-9]{64}$/;
const ID=/^[1-9][0-9]{0,14}$/;

export async function verifyMasterDevPartitionRelease({api,sourceApi,logs,controllerSha,sourceSha,ciRunId,partitionRunId}){
  for(const sha of [controllerSha,sourceSha])assert.match(sha??'',SHA);
  for(const id of [ciRunId,partitionRunId])assert.match(id??'',ID);
  const repo=await api('');
  assert.ok(repo.id===REPO_ID&&repo.full_name==='EwertonMendes/roteiva-deploy'&&repo.owner?.id===OWNER&&
    repo.default_branch==='master','Unexpected controller identity');
  const current=async()=>assert.equal((await api('/git/ref/heads/master')).object?.sha,controllerSha,'Reviewed controller changed');
  await current();
  const admit=()=>verifyDevSourceAdmission({sourceApi,mode:'reviewed-master-dev',sourceSha,expectedMaster:sourceSha,runId:ciRunId});
  const admission=await admit();
  const wf=await api('/actions/workflows/'+WF);
  assert.ok(Number.isSafeInteger(wf.id)&&wf.state==='active'&&wf.path===PATH,'Missing canonical DEV master proof workflow');
  assert.equal((await api('/contents/'+PATH+'?ref='+controllerSha)).sha,BLOB,'DEV proof workflow requires exact review');
  const url='/actions/runs/'+partitionRunId;
  const valid=run=>assert.ok(run.id===Number(partitionRunId)&&run.workflow_id===wf.id&&run.head_sha===controllerSha&&
    run.head_branch==='master'&&run.event==='workflow_dispatch'&&run.display_title==='DEV master provider rehearsal (no publication)'&&
    run.status==='completed'&&run.conclusion==='success'&&run.repository?.id===REPO_ID&&run.head_repository?.id===REPO_ID&&
    run.actor?.id===OWNER&&run.triggering_actor?.id===OWNER&&Number.isSafeInteger(run.run_attempt)&&run.run_attempt>0,
    'Expected exact successful owner-only DEV master proof');
  const first=await api(url);valid(first);
  const jobs=await api(url+'/attempts/'+first.run_attempt+'/jobs?per_page=25');
  assert.ok(jobs.total_count===1&&jobs.jobs?.length===1,'Unexpected DEV proof jobs');
  const [job]=jobs.jobs;
  assert.ok(Number.isSafeInteger(job.id)&&job.name===JOB&&job.head_sha===controllerSha&&job.run_attempt===first.run_attempt&&
    job.status==='completed'&&job.conclusion==='success','Missing exact isolated DEV master proof job');
  const steps=job.steps?.filter(step=>step.name===STEP)??[];
  assert.ok(steps.length===1&&steps[0].status==='completed'&&steps[0].conclusion==='success','Master scoped bytes were not verified');
  assert.equal((await api(url+'/artifacts?per_page=1')).total_count,0,'DEV master proof must not upload GitHub artifacts');
  const log=await logs(job.id);
  assert.ok(typeof log==='string'&&Buffer.byteLength(log)<=16*1024*1024,'Missing bounded DEV master receipt');
  const rows=log.split(/\r?\n/).map(l=>l.replace(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z /,''));
  assert.ok(!rows.some(l=>l.startsWith('ROTEIVA_WEB_PROVIDER_OPEN_PR_BENCHMARK_V1 ')),'An open PR benchmark cannot authorize a candidate');
  const needles=rows.filter(l=>l.startsWith(MARKER));
  assert.equal(needles.length,1,'Expected exactly one trusted DEV master receipt');
  const proof=JSON.parse(needles[0].slice(MARKER.length));
  assert.deepEqual(Object.keys(proof).sort(),['admission','disposition','firebaseStorybook','partition','scopeVerified']);
  assert.deepEqual(proof.admission,admission,'Exact immutable owner source CI/attempt changed');
  assert.equal(proof.scopeVerified,true);
  assert.equal(proof.disposition,'verification-only-no-provider-write');
  const partition=verifyPartitionEnvelope(proof.partition,{sourceSha,target:'dev',profile:'normal-dev'});
  const story=proof.firebaseStorybook;
  assert.deepEqual(Object.keys(story).sort(),['files','sha256']);
  assert.ok(Number.isSafeInteger(story.files)&&story.files>0&&story.files<=2000&&HASH.test(story.sha256),
    'Missing independently scoped Firebase DEV Storybook proof');
  const last=await api(url);valid(last);
  assert.equal(last.run_attempt,first.run_attempt,'DEV master rehearsal reran during validation');
  assert.deepEqual(await admit(),admission,'DEV source changed during receipt validation');
  await current();
  return {admission,partition,firebaseStorybook:story,scopeVerified:true,disposition:proof.disposition};
}
