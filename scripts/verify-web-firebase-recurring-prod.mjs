
import assert from 'node:assert/strict';
import {verifyPartitionEnvelope} from './verify-web-provider-partition.mjs';

const owner=33728924, controller=1469367994;
const sha=/^[a-f0-9]{40}$/, hex=/^[a-f0-9]{64}$/, id=/^[1-9][0-9]{0,14}$/;
const timestamp=/^\d{4}-\d{2}-\d{2}T[\d:.]+Z /;
const maxLogs=16*1024*1024;

function exact(obj,keys) {
  assert.deepEqual(Object.keys(obj??{}).sort(),keys.split(' ').sort(),'Unexpected protected evidence fields');
}

// Pins must be committed policy constants, never dispatch inputs. Each proof
// must come from its designated canonical workflow, job and successful step.
export async function checkedRecurringProof({api,logs,runId,head,pin}) {
  assert.match(String(runId),id); assert.match(head,sha);
  assert.match(pin?.blob??'',sha);
  assert.match(pin.file,/^web-[a-z0-9-]+\.yml$/);
  assert.match(pin.marker,/^ROTEIVA_WEB_[A-Z0-9_]+_V1$/);
  const workflow=(await api('/actions/workflows/'+pin.file));
  assert.ok(workflow.state==='active'&&workflow.path==='.github/workflows/'+pin.file&&Number.isSafeInteger(workflow.id));
  assert.equal((await api('/contents/'+workflow.path+'?ref='+head)).sha,pin.blob,'New workflow requires exact review');
  const endpoint='/actions/runs/'+runId;
  const check=run=>assert.ok(run.id===Number(runId)&&run.workflow_id===workflow.id&&run.head_sha===head&&
    run.repository?.id===controller&&run.head_repository?.id===controller&&run.actor?.id===owner&&
    run.triggering_actor?.id===owner&&run.head_branch==='master'&&run.event==='workflow_dispatch'&&
    run.run_attempt===1&&run.status==='completed'&&run.conclusion==='success','Unexpected protected proof provenance');
  check(await api(endpoint));
  const jobs=await api(endpoint+'/attempts/1/jobs?per_page=100');
  assert.ok(Number.isSafeInteger(jobs.total_count)&&jobs.total_count===jobs.jobs.length);
  const matches=jobs.jobs.filter(job=>job.name===pin.job);
  assert.equal(matches.length,1);
  const [job]=matches;
  assert.ok(job.head_sha===head&&Number.isSafeInteger(job.id)&&job.status==='completed'&&job.conclusion==='success');
  const steps=(job.steps??[]).filter(step=>step.name===pin.step);
  assert.ok(steps.length===1&&steps[0].conclusion==='success'&&steps[0].status==='completed');
  const raw=await logs(job.id);
  assert.ok(typeof raw==='string'&&Buffer.byteLength(raw)<=maxLogs,'Missing bounded trusted log');
  const prefix=pin.marker+' ';
  const markers=raw.split(/\r?\n/).map(line=>line.replace(timestamp,'')).filter(line=>line.startsWith(prefix));
  assert.equal(markers.length,1,'Missing or duplicate protected evidence');
  assert.equal((await api(endpoint+'/artifacts?per_page=1')).total_count,0,'Unexpected uploaded artifacts');
  check(await api(endpoint));
  const completed=Date.parse(job.completed_at);
  assert.ok(Number.isFinite(completed),'Missing evidence finish time');
  return {receipt:markers[0].slice(prefix.length),jobId:job.id,completed};
}

export const reproContract=Object.freeze({
  file:'web-prod-current-master-repro.yml',
  job:'Reproduce exact owner-reviewed Web PROD master without deployment authority',
  step:'Compare two isolated active-MCP PROD builds and record provider scopes',
  marker:'ROTEIVA_WEB_PROD_CURRENT_MASTER_REPRO_V1',
});

export function verifyRecurringProdReproReceipt(receipt,{head,sourceSha,sourceCiRunId,sourceCiJob,admissionRunId,admissionJob,admissionDigest}) {
  exact(receipt,'schema disposition sourceSha controllerSha sourceCiRunId sourceCiAttempt sourceCiJob admissionRunId admissionJob admissionDigest profile independentBuilds manifestSha256 partition');
  assert.equal(receipt.schema,1);
  assert.equal(receipt.disposition,'verification-only-no-provider-authority');
  assert.equal(receipt.controllerSha,head); assert.match(head,sha);
  assert.equal(receipt.sourceSha,sourceSha); assert.match(sourceSha,sha);
  for(const [key,value] of Object.entries({sourceCiRunId,sourceCiJob,admissionRunId,admissionJob})) {
    assert.match(String(value),id); assert.equal(String(receipt[key]),String(value));
  }
  assert.equal(receipt.sourceCiAttempt,1);
  assert.match(admissionDigest,hex); assert.equal(receipt.admissionDigest,admissionDigest);
  assert.equal(receipt.profile,'active-mcp-candidate'); assert.equal(receipt.independentBuilds,2);
  assert.match(receipt.manifestSha256,hex);
  verifyPartitionEnvelope(receipt.partition,{sourceSha,target:'prod',profile:'active-mcp-candidate'});
  return receipt.partition;
}

export function assertFreshSuccessChain({writer,observer,dev,now=Date.now()}) {
  assert.ok([writer.completed,observer.completed,dev.completed,now].every(Number.isFinite));
  assert.ok(dev.completed<=writer.completed&&writer.completed<=observer.completed&&observer.completed<=now,
    'PROD must follow DEV acceptance and a later live observation');
  assert.ok(now-observer.completed<=15*60_000,'Cloudflare PROD observation expired');
}

// This pure validator is a contract for future reviewed producers, not a
// dispatch route. Nothing here reads provider credentials or deploys.
export function bindRecurringFirebaseProd({sourceSha,head,ciRunId,reproRunId,partition,dev,writer,observer,now}) {
  assert.match(head,sha); assert.match(sourceSha,sha);
  assert.match(String(ciRunId),id); assert.match(String(reproRunId),id);
  verifyPartitionEnvelope(partition,{sourceSha,target:'prod',profile:'active-mcp-candidate'});
  const exactRelease=(r,target)=>{
    assert.equal(r.schema,1);
    assert.equal(r.controllerSha,head);
    assert.equal(r.sourceSha,sourceSha);
    assert.equal(r.sourceCiRunId,String(ciRunId));
    assert.equal(r.target,target);
  };
  const dv=dev.receipt, w=writer.receipt, o=observer.receipt;
  exact(dv,'schema controllerSha sourceSha sourceCiRunId target devPartitionRoot workerVersion hostingRelease hostingVersion hostingDigest');
  exact(w,'schema controllerSha sourceSha sourceCiRunId target reproRunId partitionRoot aggregateCore workerVersion');
  exact(o,'schema controllerSha sourceSha sourceCiRunId target reproRunId partitionRoot aggregateCore writerRunId workerVersion ledgerDigest');
  exactRelease(dv,'dev'); exactRelease(w,'prod'); exactRelease(o,'prod');
  const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
  assert.match(dv.workerVersion,uuid); assert.match(dv.hostingRelease,/^[1-9][0-9]{15}$/);
  assert.match(dv.hostingVersion,/^[a-f0-9]{16}$/); assert.match(dv.hostingDigest,hex); assert.match(dv.devPartitionRoot,hex);
  for(const marker of [w,o]){
    assert.equal(marker.reproRunId,String(reproRunId));
    assert.equal(marker.partitionRoot,partition.root);
    assert.equal(marker.aggregateCore,partition.aggregateCore);
    assert.match(marker.workerVersion,uuid);
  }
  assert.match(o.writerRunId,id);
  assert.equal(o.writerRunId,String(writer.runId)); assert.equal(o.workerVersion,w.workerVersion);
  assert.match(o.ledgerDigest,hex);
  assertFreshSuccessChain({dev,writer,observer,now});
  return Object.freeze({sourceSha,controllerSha:head,target:'prod',workerVersion:w.workerVersion,
    devHostingRelease:dv.hostingRelease,prodCore:partition.aggregateCore,prodFirebaseScope:partition.parts.firebase.sha256});
}

