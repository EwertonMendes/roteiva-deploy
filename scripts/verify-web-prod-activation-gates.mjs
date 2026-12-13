import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { PROD_SHA, PROD_CORE } from './verify-web-prod-preservation.mjs';

const CONTROLLER='EwertonMendes/roteiva-deploy', ID=1469367994, OWNER=33728924;
const RUN_ID='49137130383', HOSTED_CTRL='3517e1d60f3948505d3cefdcc0dade3ea50db368';
const HOSTED_PATH='.github/workflows/web-prod-isolated-rehearsal.yml';
const HOSTED_BLOB='298a0d5e3d8148743dac6a18062ec711d19ecdc2';
const BUILDER_BLOB='80b61ca9f3492ecd7300914c56d3e26743bfe315';
const MAX=16*1024*1024;
const SHA=/^[a-f0-9]{40}$/;
const RUN=/^[1-9][0-9]{0,14}$/;

export async function verifyActiveHostedProd({api,logs,runId}){
  assert.equal(runId,RUN_ID,'Only the exact reviewed hosted proof is accepted');
  const repo=await api('');
  assert.equal(repo.id,ID); assert.equal(repo.owner?.id,OWNER); assert.equal(repo.full_name,CONTROLLER);
  const workflow=await api('/actions/workflows/web-prod-isolated-rehearsal.yml');
  assert.ok(workflow.path===HOSTED_PATH&&workflow.state==='active'&&Number.isSafeInteger(workflow.id));
  assert.equal((await api('/contents/'+HOSTED_PATH+'?ref='+HOSTED_CTRL)).sha,HOSTED_BLOB);
  assert.equal((await api('/contents/scripts/prepare-web-prod-direct.mjs?ref='+HOSTED_CTRL)).sha,BUILDER_BLOB);
  const root='/actions/runs/'+runId, run=await api(root);
  assert.ok(run.id===Number(runId)&&run.workflow_id===workflow.id&&run.actor?.id===OWNER&&
    run.triggering_actor?.id===OWNER&&run.repository?.id===ID&&run.head_repository?.id===ID&&
    run.head_sha===HOSTED_CTRL&&run.head_branch==='master'&&run.event==='workflow_dispatch'&&
    run.status==='completed'&&run.conclusion==='success'&&Number.isSafeInteger(run.run_attempt)&&run.run_attempt>=1,
    'Unexpected or unsuccessful hosted production rehearsal');
  const attempt=run.run_attempt;
  const collection=await api(root+'/attempts/'+attempt+'/jobs?per_page=100');
  const [job]=collection.jobs??[];
  assert.ok(collection.total_count===1&&collection.jobs.length===1&&job.name==='Reproduce sealed Web PROD without deployment authority'&&
    job.head_sha===HOSTED_CTRL&&job.run_attempt===attempt&&job.status==='completed'&&job.conclusion==='success'&&
    Number.isSafeInteger(job.id),'Missing exact isolated production proof job');
  const step=job.steps?.filter(x=>x.name==='Verify reviewed PROD source and build a non-deployable isolated payload');
  assert.ok(step?.length===1&&step[0].status==='completed'&&step[0].conclusion==='success','Hosted proof did not run its build');
  assert.equal((await api(root+'/artifacts?per_page=1')).total_count,0,'Production proof unexpectedly used an artifact');
  const raw=await logs(job.id);
  assert.ok(typeof raw==='string'&&Buffer.byteLength(raw)<=MAX);
  const marker='ROTEIVA_WEB_PROD_PREPARED_ONLY_V1 ';
  const rows=raw.replace(/\r\n?/g,'\n').split('\n').map(l=>l.replace(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z /,''))
    .filter(l=>l.startsWith(marker));
  assert.equal(rows.length,1,'Ambiguous or unavailable hosted production proof');
  const result=JSON.parse(rows[0].slice(marker.length));
  assert.deepEqual(result,{sourceSha:PROD_SHA,profile:'active-mcp-candidate',files:201,reviewedSourceBaseline:PROD_CORE,
    coreSha256:PROD_CORE,independentBuilds:2,disposition:'verification-only-not-deployable'},
    'Hosted proof does not identify exact and complete active MCP profile');
  const after=await api(root);
  assert.equal(after.run_attempt,attempt,'Hosted proof was rerun during validation');
  assert.equal(after.conclusion,'success');
  return result;
}

function githubRead(token,repo){
  const host='https://api.github.com/repos/'+repo;
  return async path=>{
    const r=await fetch(host+path,{headers:{Authorization:'Bearer '+token,Accept:'application/vnd.github+json'},
      redirect:'error',signal:AbortSignal.timeout(20000)});
    assert.ok(r.ok,'GitHub read failed (HTTP '+r.status+')');return r.json();
  };
}
function readLogs(token){
  return id=>{
    const res=spawnSync('gh',['api','--allow-escape-sequences','/repos/'+CONTROLLER+'/actions/jobs/'+id+'/logs'],{
      env:{PATH:process.env.PATH,GH_TOKEN:token,GH_HOST:'github.com',GH_PROMPT_DISABLED:'1'},encoding:'utf8',
      maxBuffer:MAX,timeout:25000,stdio:['ignore','pipe','pipe'],
    });
    assert.equal(res.status,0,'Trusted proof log was unavailable');
    return res.stdout;
  };
}

export async function gateProtectedProd(env=process.env,{provider='cloudflare'}={}){
  assert.ok(SHA.test(env.GITHUB_SHA??'')&&env.GH_TOKEN&&env.SOURCE_READ_TOKEN,'Missing trusted controller context');
  assert.equal(env.RELEASE_SHA,PROD_SHA);
  const confirm={ cloudflare:'PUBLICAR ROTEIVA WEB PROD PRESERVANDO MCP', firebase:'DEPLOY ROTEIVA PROD' };
  assert.ok(Object.hasOwn(confirm,provider));
  assert.equal(env.CONFIRMATION,confirm[provider]);
  assert.match(env.DEV_ACCEPT_RUN??'',RUN,'Enter authenticated integrated DEV acceptance run');
  const read=githubRead(env.GH_TOKEN,CONTROLLER), readSource=githubRead(env.SOURCE_READ_TOKEN,'EwertonMendes/roteiva-web');
  const logs=readLogs(env.GH_TOKEN);
  const current=async()=>{
    assert.equal((await read('/branches/master')).commit?.sha,env.GITHUB_SHA,'Controller changed during authorization');
    assert.equal((await readSource('/branches/master')).commit?.sha,PROD_SHA,'Reviewed private source changed during authorization');
  };
  await current();
  await verifyActiveHostedProd({api:read,logs,runId:env.HOSTED_PROD_RUN});
  // The accepted proof is not optional. It must be produced by the reviewed #108 chain
  // and consumed by #97, with the same controller revision.
  const {verifiedDevAcceptance,verifiedProdWorker}=await import('./verify-web-firebase-prod-transition.mjs');
  await verifiedDevAcceptance({api:read,logs,acceptRunId:env.DEV_ACCEPT_RUN,sourceSha:PROD_SHA,controllerSha:env.GITHUB_SHA});
  if(provider==='firebase'){
    assert.match(env.WORKER_PROD_RUN??'',RUN,'Enter exact reviewed production Worker receipt run');
    const base={api:read,logs,workerRunId:env.WORKER_PROD_RUN,sourceSha:PROD_SHA,prodCore:PROD_CORE,controllerSha:env.GITHUB_SHA};
    const prod=await verifiedProdWorker({...base,allowHistoricalFailure:true});
    if(prod.historicalFailure){
      const {verifyFreshProdCloudflareObservation}=await import('./verify-firebase-prod-observation.mjs');
      await verifyFreshProdCloudflareObservation({...base,workerVersion:prod.version,
        observationRunId:env.PROD_OBSERVATION_RUN,historicalFailure:true});
    }
  }
  await current();
  return true;
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  gateProtectedProd().then(()=>console.log('Exact source, isolated active-MCP build and authenticated DEV acceptance verified.'))
    .catch(()=>{console.error('Cloudflare PROD authorization gate failed; no provider action allowed.');process.exitCode=1;});
}
