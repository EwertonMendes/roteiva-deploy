import assert from 'node:assert/strict';
import {isIntegratedGateWorkflow,isChecksOnlyGateWorkflow,isReviewedGateWorkflow,requiredGateJobs} from './verify-source.mjs';
const SOURCE='EwertonMendes/roteiva-web',ID=1422595328,OWNER=33728924,GATE=428216408;
export async function verifyPrSource({api,requestedSha,prNumber,integratedRunId}){
 assert.match(requestedSha||'',/^[a-f0-9]{40}$/);
 assert.match(String(prNumber||''),/^[1-9][0-9]{0,8}$/);
 const repo=await api('');
 assert.ok(repo.id===ID&&repo.full_name===SOURCE&&repo.owner?.id===OWNER&&repo.default_branch==='master','Unexpected source');
 const checkPr=async()=>{
  const pr=await api('/pulls/'+prNumber);
  assert.ok(pr.state==='open'&&pr.base?.ref==='master'&&pr.base?.repo?.id===ID&&
    pr.head?.repo?.id===ID&&pr.head?.sha===requestedSha&&pr.head?.ref!=='master','PR no longer authorizes this SHA');
  return pr;
 };
 const pr=await checkPr();
 const wf=await api('/actions/workflows/'+GATE);
 assert.ok(wf.id===GATE&&wf.path==='.github/workflows/qa-production-gates.yml'&&wf.state==='active','Unexpected quality workflow');
 const revision=await api('/contents/.github/workflows/qa-production-gates.yml?ref='+requestedSha);
 assert.ok(isReviewedGateWorkflow(revision.sha),'PR quality workflow needs controller review');
 const integrated=isIntegratedGateWorkflow(revision.sha);
 const checksOnly=isChecksOnlyGateWorkflow(revision.sha);
 assert.ok(!(integrated||checksOnly)||repo.private===true,'Integrated packages require a private source');
 const params=new URLSearchParams({branch:pr.head.ref,head_sha:requestedSha,per_page:'30'});
 const list=await api('/actions/workflows/'+GATE+'/runs?'+params);
 const run=list.workflow_runs?.find(r=>(!integrated||String(r.id)===String(integratedRunId))&&r.workflow_id===GATE&&r.head_sha===requestedSha&&r.head_branch===pr.head.ref&&
  r.head_repository?.id===ID&&r.repository?.id===ID&&
  (r.event==='pull_request'||(r.event==='workflow_dispatch'&&r.actor?.id===OWNER&&(!checksOnly||r.triggering_actor?.id===OWNER))));
 assert.ok(Number.isSafeInteger(run?.id)&&run.status==='completed'&&run.conclusion==='success','PR quality checks are not green');
 const result=await api('/actions/runs/'+run.id+'/jobs?filter=latest&per_page=100');
 assert.ok(requiredGateJobs(revision.sha).every(name=>{
  const matches=result.jobs?.filter(j=>j.name===name);
  return matches?.length===1&&matches[0].status==='completed'&&matches[0].conclusion==='success';
 }),'Missing green PR release checks');
 await checkPr();
 return {sha:requestedSha,pullRequest:Number(prNumber),gateRun:run.id,branch:pr.head.ref,privateSource:repo.private,
  ...(integrated?{integratedPackage:true,gateEvent:run.event}:{})};
}
