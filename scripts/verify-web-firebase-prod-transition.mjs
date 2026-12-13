import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const OWNER=33728924;
const CONTROLLER=1469367994;
const REPO='/repos/EwertonMendes/roteiva-deploy';
const SHA=/^[a-f0-9]{40}$/;
const SHA256=/^[a-f0-9]{64}$/;
const ID=/^[1-9][0-9]{0,14}$/;
const accepted='ROTEIVA_WEB_DEV_ACCEPTED_V1';
const firebase='ROTEIVA_WEB_FIREBASE_DEV_V1';
const cloudflare='ROTEIVA_WEB_CLOUDFLARE_PROD_V1';
const firebaseHosting='ROTEIVA_WEB_FIREBASE_DEV_HOSTING_V1';
const DEV_FIREBASE=Object.freeze({controller:'f972b38a7b4d67007387c610526573252144e161',workflowBlob:'65ffa3558c1fce9c068ba7b51e0f316a916bc960',runId:'49137491503',
  releaseId:'1797181246736000',versionId:'c15eeaf96f406e7c',previousReleaseId:'1797104107202000',previousVersionId:'ae544d2ba1534a0c',hostingDigest:'6a2e92053de730f0706f9cb49b944eb3968e823aa660406b34d1581400ad92bd'});
const UUID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

function parse(log, prefix) {
  assert.ok(typeof log==='string' && Buffer.byteLength(log)<=16*1024*1024,'Missing bounded controller receipt');
  const lines=log.split(/\r?\n/).map(line=>line.replace(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z /,''))
    .filter(line=>line.startsWith(prefix+' '));
  assert.equal(lines.length,1,'Expected exactly one trusted controller receipt');
  return lines[0].split(' ').slice(1);
}

async function checkedLogs({api,logs,runId,controllerSha,workflowFile,jobName,gateStep}) {
  assert.match(String(runId),ID);
  const workflow=await api('/actions/workflows/'+workflowFile);
  assert.ok(workflow.state==='active' && workflow.path==='.github/workflows/'+workflowFile &&
    Number.isSafeInteger(workflow.id),'Unexpected or inactive release workflow');
  const path='/actions/runs/'+runId;
  const run=await api(path);
  assert.ok(run.id===Number(runId) && run.workflow_id===workflow.id && run.head_sha===controllerSha &&
    run.head_branch==='master' && run.event==='workflow_dispatch' && run.conclusion==='success' &&
    run.status==='completed' && run.repository?.id===CONTROLLER && run.head_repository?.id===CONTROLLER &&
    run.actor?.id===OWNER && run.triggering_actor?.id===OWNER &&
    Number.isSafeInteger(run.run_attempt) && run.run_attempt>0,'Unexpected owner/revision/provenance for release evidence');
  const jobs=await api(path+'/attempts/'+run.run_attempt+'/jobs?per_page=25');
  const matches=jobs.jobs?.filter(job=>job.name===jobName)??[];
  const [job]=matches;
  assert.ok(matches.length===1 && job.head_sha===controllerSha && job.status==='completed' && job.conclusion==='success'
    && Number.isSafeInteger(job.id) && job.id>0,'Missing protected evidence job');
  const found=job.steps?.filter(step=>step.name===gateStep)??[];
  assert.ok(found.length===1 && found[0].status==='completed' && found[0].conclusion==='success',
    'Trusted evidence gate did not pass');
  const raw=await logs(job.id);
  const after=await api(path);
  assert.ok(after.run_attempt===run.run_attempt && after.conclusion==='success','Release evidence changed during verification');
  return raw;
}

export async function verifiedDevAcceptance({api,logs,acceptRunId,sourceSha,controllerSha}) {
  assert.match(sourceSha,SHA);
  assert.match(controllerSha,SHA);
  const base={api,logs,controllerSha};
  const raw=await checkedLogs({...base,runId:acceptRunId,workflowFile:'web-dev-direct-acceptance.yml',
    jobName:'Authenticated Web DEV acceptance',gateStep:'Record owner acceptance only after the live exact Worker and Hosting checks'});
  const values=parse(raw,accepted);
  assert.ok(values.length===4,'Malformed DEV acceptance evidence');
  const [sha,devCore,hostingRunId,workerVersion]=values;
  assert.ok(sha===sourceSha && SHA256.test(devCore) && ID.test(hostingRunId) && UUID.test(workerVersion),
    'DEV acceptance does not identify the requested exact source');
  assert.equal(hostingRunId,DEV_FIREBASE.runId,'Accepted DEV run is not the specifically reviewed Firebase historical producer');
  const pinned=await api('/contents/.github/workflows/firebase-release.yml?ref='+DEV_FIREBASE.controller);
  assert.equal(pinned.sha,DEV_FIREBASE.workflowBlob,'Historical Firebase protected workflow blob changed');
  // Controller commit immutably pins the entire original provider-publish tree and cannot be supplied by the caller.
  const publicReceipt=await checkedLogs({...base,controllerSha:DEV_FIREBASE.controller,runId:hostingRunId,workflowFile:'firebase-release.yml',
    jobName:'Publish exact Firebase DEV from isolated stage (trusted WIF)',
    gateStep:'Publish only the canonical DEV Hosting site, then verify app and Storybook bytes'});
  const fv=parse(publicReceipt,firebase);
  assert.ok(fv.length===3 && fv[0]===sourceSha && fv[1]===devCore && SHA256.test(fv[2]),
    'Firebase DEV publication and accepted evidence disagree');
  const hosting=parse(publicReceipt,firebaseHosting);
  assert.deepEqual(hosting,[sourceSha,DEV_FIREBASE.releaseId,DEV_FIREBASE.versionId,DEV_FIREBASE.previousReleaseId,
    DEV_FIREBASE.previousVersionId,DEV_FIREBASE.hostingDigest],'Immutable Firebase DEV Hosting evidence does not match accepted source');
  return {sourceSha,devCore,hostingRunId,workerVersion,devFirebaseDigest:fv[2],devHostingDigest:DEV_FIREBASE.hostingDigest,
    devHostingRelease:DEV_FIREBASE.releaseId,devHostingVersion:DEV_FIREBASE.versionId};
}

export const RECOVERED_WORKER=Object.freeze({
  runId:'49140069421',jobId:151162765852,controller:'e4d995e276c5b15f727f3b9dcceebc1dc34a94a4',
  workflowBlob:'bdc4b8cd8fea59bd4a8fa47616290ef16aa51220',
  source:'f4d1ba0882de987ff38a9bd79253f34e54638c5b',
  core:'bccb39e508a347f2a609ce158d8f0b069d5319cba0f997d48ea3ac081033711e',
  version:'f270586b-6d12-4c28-afc1-accd087f067a'
});

async function verifiedHistoricalFailedWorker({api,logs,workerRunId,sourceSha,prodCore}) {
  const pin=RECOVERED_WORKER, file='web-cloudflare-direct-prod.yml';
  assert.equal(workerRunId,pin.runId);
  assert.equal(sourceSha,pin.source);
  assert.equal(prodCore,pin.core);
  const workflow=await api('/actions/workflows/'+file);
  assert.ok(workflow.state==='active' && workflow.path==='.github/workflows/'+file && Number.isSafeInteger(workflow.id));
  assert.equal((await api('/contents/.github/workflows/'+file+'?ref='+pin.controller)).sha,pin.workflowBlob);
  const endpoint='/actions/runs/'+pin.runId;
  const stable=run=>assert.ok(run.id===Number(pin.runId) && run.workflow_id===workflow.id &&
    run.head_sha===pin.controller && run.head_branch==='master' && run.event==='workflow_dispatch' &&
    run.status==='completed' && run.conclusion==='failure' && run.run_attempt===1 &&
    run.repository?.id===CONTROLLER && run.head_repository?.id===CONTROLLER &&
    run.actor?.id===OWNER && run.triggering_actor?.id===OWNER,'Unexpected original failed writer provenance');
  stable(await api(endpoint));
  const matches=(await api(endpoint+'/attempts/1/jobs?per_page=25')).jobs?.filter(job=>job.name==='Publish sealed Cloudflare Web PROD')??[];
  const [job]=matches;
  assert.ok(matches.length===1 && job.id===pin.jobId && job.head_sha===pin.controller && job.status==='completed' && job.conclusion==='failure');
  for(const [name,conclusion] of [
    ['Rebuild exact active PROD stage with no provider authority in the candidate','success'],
    ['Verify approved D1 ledger, exact live Cloudflare PROD version and Worker health','failure'],
  ]) {
    const steps=job.steps?.filter(step=>step.name===name)??[];
    assert.ok(steps.length===1 && steps[0].status==='completed' && steps[0].conclusion===conclusion,'Original failure occurred outside the reviewed recovery point');
  }
  const raw=await logs(job.id);
  assert.ok(typeof raw==='string' && Buffer.byteLength(raw)<=16*1024*1024);
  const lines=raw.split(/\r?\n/).map(line=>line.replace(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z /,''));
  assert.equal(lines.filter(line=>line==='Cloudflare PROD stopped at approved single-version app traffic promotion; no successful PROD receipt. Check current live state before any separately approved action.').length,1);
  assert.ok(!lines.some(line=>line.startsWith(cloudflare+' ')),'Original failed writer cannot also claim success');
  stable(await api(endpoint));
  return {sourceSha,prodCore,version:pin.version,historicalFailure:true};
}

export async function verifiedProdWorker({api,logs,workerRunId,sourceSha,prodCore,controllerSha,allowHistoricalFailure=false}) {
  assert.match(sourceSha,SHA);
  assert.match(prodCore,SHA256);
  assert.match(controllerSha,SHA);
  if(allowHistoricalFailure && workerRunId===RECOVERED_WORKER.runId) {
    return verifiedHistoricalFailedWorker({api,logs,workerRunId,sourceSha,prodCore});
  }
  const raw=await checkedLogs({api,logs,runId:workerRunId,controllerSha,
    workflowFile:'web-cloudflare-direct-prod.yml',jobName:'Publish sealed Cloudflare Web PROD',
    gateStep:'Verify approved D1 ledger, exact live Cloudflare PROD version and Worker health'});
  const marker=parse(raw,cloudflare);
  assert.ok(marker.length===3 && marker[0]===sourceSha && marker[1]===prodCore && UUID.test(marker[2]),
    'Cloudflare PROD evidence is not for the independent target-specific digest');
  return {sourceSha,prodCore,version:marker[2]};
}

async function main(){
  const {GH_TOKEN:token,GITHUB_SHA:controllerSha,RELEASE_SHA:sourceSha,DEV_ACCEPT_RUN:acceptRunId,
    WORKER_PROD_RUN:workerRunId,EXPECTED_CORE:prodCore}=process.env;
  assert.ok(token,'No read-only controller credential');
  const api=async path=>{
    const res=await fetch('https://api.github.com'+REPO+path,{redirect:'error',
      headers:{Authorization:'Bearer '+token,Connection:'close',Accept:'application/vnd.github+json'},
      signal:AbortSignal.timeout(15000)});
    assert.ok(res.ok,'Controller release verification failed (HTTP '+res.status+')');
    return res.json();
  };
  const logs=async id=>{
    const result=spawnSync('gh',['api','--allow-escape-sequences',REPO+'/actions/jobs/'+id+'/logs'],
      {env:{PATH:process.env.PATH,GH_TOKEN:token,GH_HOST:'github.com',GH_PROMPT_DISABLED:'1'},
      encoding:'utf8',timeout:25000,maxBuffer:16*1024*1024,stdio:['ignore','pipe','pipe']});
    assert.equal(result.status,0,'Unable to retrieve original release evidence');
    return result.stdout;
  };
  const base={api,logs,controllerSha,sourceSha};
  await verifiedDevAcceptance({...base,acceptRunId});
  assert.ok(['infra','hosting'].includes(process.argv[2]),'Specify exact production phase');
  await verifiedProdWorker({...base,workerRunId,prodCore});
  console.log('Accepted exact DEV release and the required production evidence for this phase.');
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)
  main().catch(error=>{console.error(error.message);process.exitCode=1;});
