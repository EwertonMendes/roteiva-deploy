import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { RECOVERED_WORKER, verifiedDevAcceptance, verifiedProdWorker } from './verify-web-firebase-prod-transition.mjs';

const repo = 'EwertonMendes/roteiva-deploy', repositoryId=1469367994, ownerId=33728924;
const workflowFile='web-cloudflare-prod-live-readback.yml';
const observerWorkflowBlob='b6aa9f526a7381e1fb71528518a589f4b34d8a8f';
const observerJob='Read active Cloudflare Web PROD release (no writes)';
const observerGate='Verify exact live PROD Worker version and approved D1 ledger without writes';
const publisherFile='web-cloudflare-direct-prod.yml';
const boundFreshnessMs=15*60_000;
const idPattern=/^[1-9][0-9]{0,14}$/;
const sha=/^[a-f0-9]{40}$/;
const hex=/^[a-f0-9]{64}$/;

function parse(raw,recovered){
  assert.ok(typeof raw==='string' && Buffer.byteLength(raw)<=16*1024*1024,'Missing bounded production observation logs');
  const prefix=recovered?'ROTEIVA_WEB_CLOUDFLARE_PROD_RECOVERED_V1 ':'ROTEIVA_WEB_CLOUDFLARE_PROD_OBSERVED_V1 ';
  const markers=raw.split(/\r?\n/).map(line=>line.replace(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z /,''))
    .filter(line=>/^ROTEIVA_WEB_CLOUDFLARE_PROD_(?:OBSERVED|RECOVERED)_V1 /.test(line));
  assert.equal(markers.length,1,'Missing or duplicate direct Cloudflare PROD observation receipt');
  assert.ok(markers[0].startsWith(prefix),'Wrong independent observation type for the original result');
  return markers[0].slice(prefix.length).split(' ');
}

export async function verifyFreshProdCloudflareObservation({api,logs,sourceSha,prodCore,workerRunId,observationRunId,
  controllerSha,workerVersion,historicalFailure=false,now=Date.now()}) {
  assert.ok(sha.test(sourceSha) && sha.test(controllerSha) && hex.test(prodCore) &&
    idPattern.test(workerRunId) && idPattern.test(observationRunId),'Expected exact independent production evidence');
  if(historicalFailure) {
    assert.equal(workerRunId,RECOVERED_WORKER.runId);
    assert.equal(workerVersion,RECOVERED_WORKER.version);
    assert.equal(sourceSha,RECOVERED_WORKER.source);
    assert.equal(prodCore,RECOVERED_WORKER.core);
  }
  const metadata=await api('/actions/workflows/'+workflowFile);
  assert.ok(metadata?.state==='active' && metadata.path==='.github/workflows/'+workflowFile &&
    Number.isSafeInteger(metadata.id),'Missing reviewed protected production observer');
  const reviewed=await api('/contents/.github/workflows/'+workflowFile+'?ref='+controllerSha);
  assert.equal(reviewed.sha,observerWorkflowBlob,'Cloudflare PROD observer workflow changed; independent review required');
  const path='/actions/runs/'+observationRunId;
  const observed=await api(path);
  assert.ok(observed.id===Number(observationRunId) && observed.workflow_id===metadata.id &&
    observed.head_sha===controllerSha && observed.head_branch==='master' && observed.event==='workflow_dispatch' &&
    observed.status==='completed' && observed.conclusion==='success' &&
    observed.repository?.id===repositoryId && observed.head_repository?.id===repositoryId &&
    observed.actor?.id===ownerId && observed.triggering_actor?.id===ownerId &&
    Number.isSafeInteger(observed.run_attempt) && observed.run_attempt>0,'Invalid protected PROD observer provenance');
  const jobs=await api(path+'/attempts/'+observed.run_attempt+'/jobs?per_page=25');
  const matches=jobs.jobs?.filter(x=>x.name===observerJob)??[];
  const job=matches[0];
  assert.ok(matches.length===1 && job.head_sha===controllerSha && job.status==='completed' && job.conclusion==='success' &&
    Number.isSafeInteger(job.id) && job.id>0,'Missing protected Cloudflare PROD observation job');
  const completed=Date.parse(job.completed_at);
  assert.ok(Number.isFinite(completed) && completed<=now && now-completed<=boundFreshnessMs,
    'The independent Cloudflare PROD observation is too old; recheck live first');
  const gate=(job.steps??[]).filter(x=>x.name===observerGate);
  assert.ok(gate.length===1 && gate[0].status==='completed' && gate[0].conclusion==='success',
    'Current PROD Worker and D1 were not independently read back');
  const values=parse(await logs(job.id),historicalFailure);
  assert.ok(values.length===5 && values[0]===sourceSha && values[1]===prodCore &&
    values[2]===workerRunId && values[3]===workerVersion && hex.test(values[4]),
  'Cloudflare PROD observation does not match the exact release and migration sentinel');
  if(historicalFailure) assert.equal(values[4],'afe3604a0e078eecc17826defc90ac7a8dcab5842fee36e447e1636dac30dcf9','Recovered live D1 inventory differs from approved baseline');
  const runs=await api('/actions/workflows/'+publisherFile+'/runs?branch=master&event=workflow_dispatch&per_page=10');
  const latest=runs.workflow_runs?.[0];
  assert.ok(latest?.id===Number(workerRunId) && latest.conclusion===(historicalFailure?'failure':'success') && (!historicalFailure || (latest.run_attempt===1 && latest.head_sha===RECOVERED_WORKER.controller)) &&
    Date.parse(latest.updated_at)<=completed,'Cloudflare writer state changed after this observation; do not publish Firebase');
  const after=await api(path);
  assert.ok(after.run_attempt===observed.run_attempt && after.conclusion==='success',
    'Cloudflare PROD observation was rerun during verification');
  return {workerVersion,ledgerDigest:values[4]};
}

async function main(){
  const {GH_TOKEN:token,GITHUB_SHA:controllerSha,RELEASE_SHA:sourceSha,DEV_ACCEPT_RUN:acceptRunId,
    WORKER_PROD_RUN:workerRunId,PROD_OBSERVATION_RUN:observationRunId,EXPECTED_CORE:prodCore}=process.env;
  assert.ok(token && acceptRunId,'No protected PROD evidence context');
  const prefix='/repos/'+repo;
  const api=async route=>{
    const r=await fetch('https://api.github.com'+prefix+route,{method:'GET',redirect:'error',
      headers:{Authorization:'Bearer '+token,Accept:'application/vnd.github+json',Connection:'close'},signal:AbortSignal.timeout(15_000)});
    assert.ok(r.ok,'GitHub protected PROD receipt request failed (HTTP '+r.status+')');
    return r.json();
  };
  const logs=async id=>{
    const q=spawnSync('gh',['api','--allow-escape-sequences',prefix+'/actions/jobs/'+id+'/logs'],{
      env:{PATH:process.env.PATH,GH_TOKEN:token,GH_HOST:'github.com',GH_PROMPT_DISABLED:'1'},
      encoding:'utf8',timeout:25000,maxBuffer:16*1024*1024,stdio:['ignore','pipe','pipe']});
    assert.equal(q.status,0,'Protected PROD original observation log unavailable');
    return q.stdout;
  };
  const base={api,logs,sourceSha,controllerSha};
  await verifiedDevAcceptance({...base,acceptRunId});
  const prod=await verifiedProdWorker({...base,workerRunId,prodCore,allowHistoricalFailure:true});
  await verifyFreshProdCloudflareObservation({...base,prodCore,workerRunId,observationRunId,workerVersion:prod.version,historicalFailure:prod.historicalFailure});
  console.log('Verified fresh independent Cloudflare PROD Worker and D1 readback and authenticated DEV acceptance.');
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)
  main().catch(error=>{console.error(error.message);process.exitCode=1;});
