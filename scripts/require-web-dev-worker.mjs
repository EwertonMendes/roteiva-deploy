import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const controller = 'EwertonMendes/roteiva-deploy';
const controllerId = 1469367994;
const ownerId = 33728924;
const workerWorkflow = 'web-cloudflare-direct-dev.yml';
const workerJob = 'Publish sealed Cloudflare Web DEV';
const workerGate = 'Guard, publish and verify the approved DEV Worker from host-sealed bytes';
const workerWorkflowBlob = '132dbc28bf063dd5b1c129c36d47c8718bcbced1';
const runPattern = /^[1-9][0-9]{0,14}$/;
const shaPattern = /^[a-f0-9]{40}$/;
const corePattern = /^[a-f0-9]{64}$/;
const uuid = '[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}';
const mark = /^(?:\d{4}-\d{2}-\d{2}T[\d:.]+Z )?ROTEIVA_WEB_CLOUDFLARE_DEV_V1 /;
const exact = new RegExp(mark.source + '([a-f0-9]{40}) ([a-f0-9]{64}) (' + uuid + ')$');

export function workerMarker(log, sourceSha, core) {
  assert.ok(typeof log==='string' && Buffer.byteLength(log)<=16*1024*1024,'Missing bounded Worker deployment evidence');
  const markers=log.split(/\r?\n/).filter(x=>mark.test(x));
  assert.equal(markers.length,1,'Expected exactly one trusted live Worker receipt');
  const match=exact.exec(markers[0]);
  assert.ok(match && match[1]===sourceSha && match[2]===core,'Worker release does not match exact Firebase candidate');
  return match[3];
}

export async function requireWebDevWorker({api,logs,runId,sourceSha,core,controllerSha}) {
  assert.match(runId,runPattern);
  assert.match(sourceSha,shaPattern);
  assert.match(core,corePattern);
  assert.match(controllerSha,shaPattern);
  const workflow=await api('/actions/workflows/'+workerWorkflow);
  assert.ok(workflow.state==='active' && workflow.path==='.github/workflows/'+workerWorkflow && Number.isSafeInteger(workflow.id),
    'Missing reviewed direct DEV Worker workflow');
  const reviewed = await api('/contents/.github/workflows/'+workerWorkflow+'?ref='+controllerSha);
  assert.equal(reviewed.sha,workerWorkflowBlob,'Cloudflare DEV workflow changed; review this exact pair before publishing');
  const path='/actions/runs/'+runId;
  const run=await api(path);
  assert.ok(run.id===Number(runId) && run.workflow_id===workflow.id && run.head_sha===controllerSha &&
    run.head_branch==='master' && run.event==='workflow_dispatch' && run.status==='completed' && run.conclusion==='success' &&
    run.repository?.id===controllerId && run.head_repository?.id===controllerId &&
    run.actor?.id===ownerId && run.triggering_actor?.id===ownerId &&
    Number.isSafeInteger(run.run_attempt) && run.run_attempt>0,'Invalid or stale Worker deployment controller run');
  const last=await api('/actions/workflows/'+workflow.id+'/runs?branch=master&event=workflow_dispatch&per_page=10');
  const recent=last.workflow_runs.find(x=>x.conclusion==='success');
  assert.ok(recent?.id===run.id && recent.run_attempt===run.run_attempt,'A newer Worker deployment superseded the receipt');
  const jobs=await api(path+'/attempts/'+run.run_attempt+'/jobs?per_page=25');
  const matches=jobs.jobs.filter(j=>j.name===workerJob);
  const [job]=matches;
  assert.ok(matches.length===1 && job.status==='completed' && job.conclusion==='success' && job.head_sha===controllerSha &&
    Number.isSafeInteger(job.id) && job.id>0,'Missing exact protected Cloudflare DEV job');
  const gate=job.steps?.filter(step=>step.name===workerGate)??[];
  assert.ok(gate.length===1 && gate[0].status==='completed' && gate[0].conclusion==='success','Trusted live Worker postflight did not pass');
  const version=workerMarker(await logs(job.id),sourceSha,core);
  const after=await api(path);
  assert.ok(after.run_attempt===run.run_attempt && after.conclusion==='success','Worker run changed during verification');
  return version;
}

async function main(){
  const {GH_TOKEN:token,WORKER_RUN:runId,RELEASE_SHA:sourceSha,EXPECTED_CORE:core,GITHUB_SHA:controllerSha}=process.env;
  assert.ok(token,'Missing read-only controller token');
  const repo='/repos/'+controller;
  const api=async path=>{
    const response=await fetch('https://api.github.com'+repo+path,{redirect:'error',
      headers:{Authorization:'Bearer '+token,Accept:'application/vnd.github+json',Connection:'close'},
      signal:AbortSignal.timeout(15000)});
    assert.ok(response.ok,'Worker proof read failed (HTTP '+response.status+')');
    return response.json();
  };
  const logs=async id=>{
    const r=spawnSync('gh',['api','--allow-escape-sequences',repo+'/actions/jobs/'+id+'/logs'],{
      env:{PATH:process.env.PATH,GH_TOKEN:token,GH_HOST:'github.com',GH_PROMPT_DISABLED:'1'},encoding:'utf8',
      timeout:25000,maxBuffer:16*1024*1024,stdio:['ignore','pipe','pipe']});
    assert.equal(r.status,0,'Unable to retrieve bounded Worker receipt');
    return r.stdout;
  };
  await requireWebDevWorker({api,logs,runId,sourceSha,core,controllerSha});
  console.log('Verified exact reviewed Worker DEV receipt for same Firebase candidate.');
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  main().catch(error=>{console.error(error.message);process.exitCode=1;});
}
