import assert from 'node:assert/strict';

const REPO=1469367994, OWNER=33728924, SHA=/^[a-f0-9]{40}$/, HASH=/^[a-f0-9]{64}$/, ID=/^[1-9][0-9]{0,14}$/;
const UUID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const MAX_LOG=8*1024*1024, FRESH=15*60*1000;
const PUBLISHER='.github/workflows/web-cloudflare-direct-dev-scoped.yml';
const OBSERVER='.github/workflows/web-cloudflare-dev-scoped-readback.yml';
export const HISTORICAL_AUTHORITIES=Object.freeze({
 [PUBLISHER]:'9d9d964f14efb8b33b9e3cd3ba80696b859ab24b',
 'scripts/web-cloudflare-dev-scoped-guard.mjs':'77e373219c1b312ba4ce3305689dc8a84820bff9',
 'scripts/prepare-web-dev-cloudflare-scope.mjs':'63aeee32f3424535f9a5c85840d797022df03087',
 'scripts/publish-web-cloudflare-dev-scoped.mjs':'cef2aa4f19cc5995857d8d3ad9a85ef9bc419ed8',
 'scripts/publish-web-cloudflare-direct-dev.mjs':'42fbeeca6930aa77e66a4b1bebbba4baebd31c8d',
 'scripts/prepare-admitted-dev-archive.mjs':'e93a978628b8b2702bb1534ebe215abf3adb1b6b',
 'scripts/stage-web-cloudflare-scoped.mjs':'405f05871f6d20c915bfc1177a8cfcc7137968cd',
 'scripts/verify-web-provider-partition.mjs':'cef9b9d6c6703fddf75c3239735a65fa1c1a4eec',
 'tooling/backoffice-deploy/package-lock.json':'955278f54da109f5493249110961436c615bf631',
});
export const SCOPED_CLOUDFLARE_AUTHORITIES=Object.freeze({
 ...HISTORICAL_AUTHORITIES,
 [PUBLISHER]:'6251995ee823aa7b8a9875ce591433ffb54382a7',
 'scripts/publish-web-cloudflare-dev-scoped.mjs':'a45adb4561bbd9d6e3f6e32425ab90169a6536fd',
 'scripts/web-cloudflare-queue-release.mjs':'684d1b3a9199c7de3f3978319ca0919244d1a261',
 'scripts/cloudflare-web-queue-lifecycle.mjs':'9257f6c937f8020048788152359828c42638b902',
 'scripts/cloudflare-web-infra-plan.mjs':'8c4a382a34ff7a548660b88380f93abd7a454880',
});
const HISTORICAL_DEV_RELEASE=Object.freeze({
 controllerSha:'62f920e1b52185d9787ced8351befa9e091b3a77',
 sourceSha:'b99eb31fd1a74aa649dfe5d4586422cd7a2ea58d',ciRunId:'49148743738',
 partitionRunId:'49149411602',workerRunId:'49149823645',attempt:1,
 writerJob:151194019339,authJob:151193924396,
 partitionRoot:'b2eba19c1f339bc9a48ae82b4a3c14e1949346c01d56e5d3224ef8818708dabc',
 aggregateCore:'c32caf1440e5af30b6db1f4718d23c99030dd524443ee9819dd0e439e907e802',
 version:'b902c8bc-9397-48b8-9e07-f9a3add0a3c1',rollback:'cc1b310d-3a2c-47a8-a82d-1190ad0e7ea7',
});
const allowHistoricalWriter=args=>{
 const p=HISTORICAL_DEV_RELEASE;
 return args.controllerSha!==p.controllerSha&&['sourceSha','ciRunId','partitionRunId','workerRunId'].every(k=>args[k]===p[k])?p:null;
};
const contracts=Object.freeze({
 writer:{path:PUBLISHER,blob:SCOPED_CLOUDFLARE_AUTHORITIES[PUBLISHER],job:'Publish exact Cloudflare-only DEV scope from reviewed current master',
   step:'Verify sealed scope, exact current DEV infrastructure and canonical live application version',
   requiredJob:'Verify canonical master DEV admission without provider credentials',
   marker:'ROTEIVA_WEB_CLOUDFLARE_SCOPED_DEV_V1',fields:5},
 observed:{path:OBSERVER,blob:'d215b7dc550b1b33876c157f9d6fa358a8c2b5eb',job:'Observe exact scoped Cloudflare Web DEV without writes',
   step:'Verify live scoped Worker, D1 and public DEV health',
   marker:'ROTEIVA_WEB_CLOUDFLARE_SCOPED_DEV_OBSERVED_V1',fields:6},
});
function fields(raw,contract){
 assert.ok(typeof raw==='string'&&Buffer.byteLength(raw)<=MAX_LOG,'Unexpected scoped Cloudflare receipt size');
 const prefix=contract.marker+' ';
 const matches=raw.replace(/\r\n?/g,'\n').split('\n').map(line=>line.replace(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z /,''))
   .filter(line=>line.startsWith(prefix));
 assert.ok(matches.length===1&&matches[0].length<=600,'Missing or ambiguous scoped Cloudflare receipt');
 const values=matches[0].slice(prefix.length).split(' ');
 assert.equal(values.length,contract.fields,'Invalid scoped Cloudflare receipt envelope');
 return values;
}
const scopedRun=(r,p)=>r?.id===Number(p.runId)&&r.workflow_id===p.workflowId&&r.repository?.id===REPO&&r.head_repository?.id===REPO&&
 r.head_sha===p.controllerSha&&r.head_branch==='master'&&r.actor?.id===OWNER&&r.triggering_actor?.id===OWNER&&
 r.event==='workflow_dispatch'&&r.status==='completed'&&r.conclusion==='success'&&Number.isSafeInteger(r.run_attempt)&&r.run_attempt>0;

async function readRun({api,logs,controllerSha,runId,contract,historical}){
 assert.match(runId,ID);
 const meta=await api('/actions/workflows/'+contract.path.split('/').at(-1));
 assert.ok(meta.path===contract.path&&meta.state==='active'&&Number.isSafeInteger(meta.id));
 const workflow=await api('/contents/'+contract.path+'?ref='+controllerSha);
 const approved=historical?HISTORICAL_AUTHORITIES:SCOPED_CLOUDFLARE_AUTHORITIES;
 assert.equal(workflow.sha,contract===contracts.writer?approved[PUBLISHER]:contract.blob,'Unreviewed scoped Cloudflare workflow blob');
 if(contract===contracts.writer)for(const [path,expected] of Object.entries(approved)){
  if(path!==contract.path)assert.equal((await api('/contents/'+path+'?ref='+controllerSha)).sha,expected,'Unreviewed scoped Cloudflare writer dependency');
 }
 const runPath='/actions/runs/'+runId,p={runId,controllerSha,workflowId:meta.id},run=await api(runPath);
 assert.ok(scopedRun(run,p),'Unverified run, owner, controller or conclusion');
 const attempt=run.run_attempt;
 if(historical)assert.equal(attempt,historical.attempt,'Historical scoped writer must be its exact observed attempt');
 const inventory=await api(runPath+'/attempts/'+attempt+'/jobs?per_page=100');
 assert.ok(inventory.total_count===(contract.requiredJob?2:1)&&inventory.jobs?.length===inventory.total_count);
 const selected=(name)=>{
  const jobs=inventory.jobs.filter(j=>j.name===name), [job]=jobs;
  assert.ok(jobs.length===1&&job.head_sha===controllerSha&&job.run_attempt===attempt&&job.status==='completed'&&
    job.conclusion==='success'&&Number.isSafeInteger(job.id)&&job.id>0,'Exact successful scoped Cloudflare job required');
  return job;
 };
 const auth=contract.requiredJob?selected(contract.requiredJob):null;
 const job=selected(contract.job),steps=job.steps?.filter(s=>s.name===contract.step);
 if(historical){assert.equal(auth?.id,historical.authJob);assert.equal(job.id,historical.writerJob);}
 assert.ok(steps?.length===1&&steps[0].conclusion==='success'&&steps[0].status==='completed','Exact protected verification step must succeed');
 assert.equal((await api(runPath+'/artifacts?per_page=1')).total_count,0,'Scoped Cloudflare proof must not transport artifacts');
 const values=fields(await logs(job.id),contract);
 const fresh=await api(runPath);
 assert.ok(scopedRun(fresh,p)&&fresh.run_attempt===attempt,'Scoped Cloudflare evidence changed during verification');
 const started=Date.parse(job.started_at),finished=Date.parse(job.completed_at);
 assert.ok(Number.isFinite(started)&&Number.isFinite(finished)&&started<=finished);
 return {values,started,finished};
}
async function current({api,sourceApi,controllerSha,sourceSha}){
 assert.match(controllerSha,SHA);assert.match(sourceSha,SHA);
 const [controller,source]=await Promise.all([api('/git/ref/heads/master'),sourceApi('/git/ref/heads/master')]);
 for(const [r,sha] of [[controller,controllerSha],[source,sourceSha]])
  assert.ok(r.ref==='refs/heads/master'&&r.object?.type==='commit'&&r.object?.sha===sha,'Reviewed exact master ref moved');
}
export async function verifyScopedDevCloudflarePublication(args){
 const {api,sourceApi,logs,controllerSha,sourceSha,ciRunId,partitionRunId,workerRunId}=args;
 for(const id of [ciRunId,partitionRunId,workerRunId])assert.match(id,ID);
 assert.equal(new Set([ciRunId,partitionRunId,workerRunId]).size,3);
 await current(args);
 const {id,owner,full_name,default_branch}=await api('');
 assert.ok(id===REPO&&owner?.id===OWNER&&full_name==='EwertonMendes/roteiva-deploy'&&default_branch==='master');
 const historical=allowHistoricalWriter(args);
 let admit=args.verifyMaster;
 if(!admit){
   const m=await import('./verify-web-dev-master-partition-receipt.mjs');
   admit=historical?m.verifyMasterDevPartitionForContinuation:m.verifyMasterDevPartitionRelease;
 }
 assert.equal(typeof admit,'function','Reviewed immutable Cloudflare continuation verifier is not installed');
 const proof=await admit({api,sourceApi,logs,controllerSha,sourceSha,ciRunId,partitionRunId});
 assert.ok(proof.admission?.mode==='reviewed-master-dev'&&proof.admission.sourceSha===sourceSha&&
   proof.admission.gitRef==='refs/heads/master'&&proof.admission.expectedMaster===sourceSha&&
   String(proof.admission.runId)===ciRunId&&proof.partition?.sourceSha===sourceSha&&proof.partition.target==='dev'&&
   proof.scopeVerified===true&&proof.disposition==='verification-only-no-provider-write');
 const writer=await readRun({...args,controllerSha:historical?.controllerSha??controllerSha,runId:workerRunId,contract:contracts.writer,historical});
 const [sha,partitionRoot,aggregateCore,version,rollback]=writer.values;
 assert.equal(sha,sourceSha);assert.match(partitionRoot,HASH);assert.match(aggregateCore,HASH);
 assert.deepEqual([partitionRoot,aggregateCore],[proof.partition.root,proof.partition.aggregateCore]);
 assert.match(version,UUID);assert.match(rollback,UUID);assert.notEqual(version,rollback);
 if(historical)assert.deepEqual([partitionRoot,aggregateCore,version,rollback],
  [historical.partitionRoot,historical.aggregateCore,historical.version,historical.rollback],
  'Historical writer differs from the specifically reviewed live proof');
 await current(args);
 return {sourceSha,partitionRoot,aggregateCore,version,rollback,workerRunId,writerCompleted:writer.finished};
}
export async function verifyScopedDevCloudflareObservation(args){
 const {observationRunId,workerRunId,ciRunId,partitionRunId}=args;
 assert.match(observationRunId,ID);
 assert.equal(new Set([observationRunId,workerRunId,ciRunId,partitionRunId]).size,4);
 const original=await verifyScopedDevCloudflarePublication(args);
 const observed=await readRun({...args,runId:observationRunId,contract:contracts.observed});
 const [src,root,core,runId,version,ledgerDigest]=observed.values;
 assert.deepEqual([src,root,core,runId,version],[original.sourceSha,original.partitionRoot,original.aggregateCore,workerRunId,original.version]);
 assert.match(ledgerDigest,HASH);
 const now=args.now??Date.now();
 assert.ok(Number.isFinite(now)&&observed.started>=original.writerCompleted&&observed.finished<=now&&now-observed.finished<=FRESH,
   'Scoped Cloudflare observation was not fresh and after the successful scoped publication');
 await current(args);
 return {sourceSha:src,partitionRoot:root,aggregateCore:core,version,ledgerDigest,workerRunId,observationRunId};
}
