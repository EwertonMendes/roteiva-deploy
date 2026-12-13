import assert from 'node:assert/strict';
import { verifyPartitionEnvelope } from './verify-web-provider-partition.mjs';

const REPO=1469367994, OWNER=33728924, SOURCE=1422595328;
const WF='.github/workflows/web-provider-split-rehearsal.yml';
const JOB='Reproduce exact source without release authority';
const STEP='Seal verified provider partition digests from independent builds';
const PREFIX='ROTEIVA_WEB_PROVIDER_PARTITION_V1 ';
const SHA=/^[0-9a-f]{40}$/, ID=/^[1-9][0-9]{0,14}$/;
export async function authenticatedPartitionReceipt({api,sourceApi,logs,runId,reviewedController,reviewedWorkflowBlob,
 sourceSha,target,profile,reviewedAggregate}){
  assert.match(runId??'',ID);assert.match(reviewedWorkflowBlob??'',SHA);assert.match(reviewedController??'',SHA);
  assert.match(sourceSha??'',SHA);assert.match(reviewedAggregate??'',/^[0-9a-f]{64}$/);
  const repo=await api(''),source=await sourceApi('');
  assert.ok(repo.id===REPO&&repo.owner?.id===OWNER&&repo.full_name==='EwertonMendes/roteiva-deploy'&&repo.default_branch==='master');
  assert.ok(source.id===SOURCE&&source.owner?.id===OWNER&&source.full_name==='EwertonMendes/roteiva-web'&&
    source.private===true&&source.default_branch==='master');
  const current=async()=>{
    const [controller,src]=await Promise.all([api('/git/ref/heads/master'),sourceApi('/git/ref/heads/master')]);
    for(const [ref,expected] of [[controller,reviewedController],[src,sourceSha]])
      assert.ok(ref.ref==='refs/heads/master'&&ref.object?.type==='commit'&&ref.object?.sha===expected,'Reviewed exact ref moved');
  };
  await current();
  const wf=await api('/actions/workflows/web-provider-split-rehearsal.yml'), known=await api('/contents/'+WF+'?ref='+reviewedController);
  assert.ok(wf.path===WF&&wf.state==='active'&&Number.isSafeInteger(wf.id)&&known.sha===reviewedWorkflowBlob);
  const runPath='/actions/runs/'+runId,run=await api(runPath);
  assert.ok(run.id===Number(runId)&&run.workflow_id===wf.id&&run.event==='workflow_dispatch'&&
    run.head_sha===reviewedController&&run.head_branch==='master'&&run.repository?.id===REPO&&run.head_repository?.id===REPO&&
    run.actor?.id===OWNER&&run.triggering_actor?.id===OWNER&&run.run_attempt===1&&
    run.status==='completed'&&run.conclusion==='success','Untrusted scoped proof run');
  const inventory=await api(runPath+'/attempts/1/jobs?per_page=100'),jobs=inventory.jobs;
  assert.ok(inventory.total_count===1&&jobs?.length===1,'Unexpected scoped proof job inventory');
  const job=jobs[0];
  assert.ok(job.name===JOB&&job.head_sha===reviewedController&&job.run_attempt===1&&Number.isSafeInteger(job.id)&&job.id>0&&
    job.status==='completed'&&job.conclusion==='success','Protected scoped proof job did not succeed');
  const expected=job.steps?.filter(step=>step.name===STEP);
  assert.ok(expected?.length===1&&expected[0].status==='completed'&&expected[0].conclusion==='success');
  assert.equal((await api(runPath+'/artifacts?per_page=1')).total_count,0,'GitHub artifact transport is not approved');
  const raw=await logs(job.id);
  assert.ok(typeof raw==='string'&&Buffer.byteLength(raw)<=8*1024*1024,'Unexpected scoped proof log size');
  const matching=raw.replace(/\r\n?/g,'\n').split('\n').map(row=>row.replace(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z /,'')).filter(row=>row.startsWith(PREFIX));
  assert.ok(matching.length===1&&matching[0].length<2500,'Expected one scoped production proof envelope');
  const proof=verifyPartitionEnvelope(JSON.parse(matching[0].slice(PREFIX.length)),{sourceSha,target,profile,aggregateCore:reviewedAggregate});
  const after=await api(runPath);
  assert.ok(after.run_attempt===1&&after.head_sha===reviewedController&&after.conclusion==='success','Scoped proof run replaced during check');
  await current();
  return proof;
}
