import {test} from 'node:test';
import assert from 'node:assert/strict';
import {GATE_WORKFLOW_ID,GATE_WORKFLOW_PATH,INTEGRATED_GATE_JOB,isIntegratedGateWorkflow,isReviewedGateWorkflow,requiredGateJobs} from './verify-source.mjs';
import {verifyRelease} from './verify-release-package.mjs';

const blob='3b0629efe2dea388da02cb14bd57729a1c562cb4';
const e2eBlob='a4d2756d9615f474341511339d2ec18871919483';
const sha='b'.repeat(40), changedSha='c'.repeat(40);
const id=47431838454, repoId=1422595328, ownerId=33728924;
const owner={id:ownerId}, repo={id:repoId}, other={id:42};
const approved={name:INTEGRATED_GATE_JOB,status:'completed',conclusion:'success'};

function fixture(o={}){
 const prNumber=o.isPR?'42':'';
 const branch=o.isPR?'duca/integrated-pilot':'master';
 const event=o.event||(o.isPR?'workflow_dispatch':'push');
 const sourcePR={number:42,state:'open',merged:!o.isPR,merged_by:owner,merge_commit_sha:sha,
  base:{ref:'master',repo},head:{ref:branch,repo,sha},...o.pr};
 const run={id,workflow_id:GATE_WORKFLOW_ID,head_sha:sha,head_branch:branch,
  event,actor:owner,triggering_actor:owner,repository:repo,head_repository:repo,
  status:'completed',conclusion:'success'};
 const artifact=(target,mods={})=>({id:target==='dev'?456:457,name:'roteiva-release-'+target+'-'+sha,
  digest:'sha256:'+'a'.repeat(64),expired:false,size_in_bytes:12345,workflow_run:{
   id,head_sha:sha,head_branch:branch,repository_id:repoId,head_repository_id:repoId},...mods});
 const artifactTypes=o.artifactTypes||((o.isPR||event==='workflow_dispatch')?['dev']:['dev','prod']);
 let masterReads=0,prReads=0;
 const calls=[];
 const api=async path=>{
  calls.push(path);
  if(path==='')return {...repo,full_name:'EwertonMendes/roteiva-web',owner,default_branch:'master',private:o.private??true};
  if(path==='/branches/master')return {commit:{sha:o.moveMaster&&masterReads++>=2?changedSha:sha}};
  if(path.startsWith('/commits/'))return [sourcePR];
  if(path==='/pulls/42')return o.movePR&&prReads++>=2?{...sourcePR,head:{...sourcePR.head,sha:changedSha}}:sourcePR;
  if(path==='/actions/workflows/'+GATE_WORKFLOW_ID)return {id:GATE_WORKFLOW_ID,path:GATE_WORKFLOW_PATH,state:'active'};
  if(path.startsWith('/contents/'+GATE_WORKFLOW_PATH))return {sha:o.blob||blob};
  if(path.startsWith('/actions/workflows/'+GATE_WORKFLOW_ID+'/runs?')) {
   if(path.includes('event=push')&&event!=='push')return {workflow_runs:[]};
   return {workflow_runs:[{...run,...o.listRun}]};
  }
  if(path==='/actions/runs/'+id)return {...run,...o.rawRun};
  if(path==='/actions/runs/'+id+'/jobs?filter=latest&per_page=100')return {jobs:o.jobs||[approved]};
  if(path==='/actions/runs/'+id+'/artifacts?per_page=100')return {artifacts:artifactTypes.map(x=>artifact(x,o.artifact))};
  throw Error('Unexpected endpoint '+path);
 };
 return {api,requestedSha:sha,packageRunId:o.packageRunId||id,target:o.target||'dev',prNumber,calls};
}

test('integrated master push supplies distinct DEV and PROD artifacts from one successful exact run',async()=>{
 const f=fixture();
 const dev=await verifyRelease(f),prod=await verifyRelease({...f,target:'prod'});
 assert.equal(dev.gateRun,id);
 assert.equal(prod.packageRunId,id);
 assert.notEqual(prod.artifactId,dev.artifactId);
 assert.ok(!f.calls.some(p=>p.includes('release-package.yml')||p.includes('428402383')));
});

test('both reviewed integrated revisions require the same single job and reject unknown digests',async()=>{
 for(const reviewed of [blob,e2eBlob]){
  assert.equal(isIntegratedGateWorkflow(reviewed),true);
  assert.equal(isReviewedGateWorkflow(reviewed),true);
  assert.deepEqual(requiredGateJobs(reviewed),[INTEGRATED_GATE_JOB]);
  for(const target of ['dev','prod'])assert.equal((await verifyRelease(fixture({blob:reviewed,target}))).gateRun,id);
  await assert.rejects(verifyRelease(fixture({blob:reviewed,jobs:[{...approved,conclusion:'cancelled'}]})),/required release job did not finish successfully/i);
 }
 const unreviewed=e2eBlob.slice(0,-1)+'4';
 assert.equal(isIntegratedGateWorkflow(unreviewed),false);
 assert.equal(isReviewedGateWorkflow(unreviewed),false);
 assert.throws(()=>requiredGateJobs(unreviewed),/Unreviewed release gate workflow/);
 await assert.rejects(verifyRelease(fixture({blob:unreviewed})),/implementation requires controller review/);
});

test('integrated owner PR events and branch-exact dispatch publish DEV only',async()=>{
 for(const event of ['pull_request','workflow_dispatch']){
  const f=fixture({isPR:true,event});
  assert.equal((await verifyRelease(f)).artifactId,456);
  await assert.rejects(verifyRelease({...f,target:'prod'}),/PR releases are DEV-only/);
  await assert.rejects(verifyRelease(fixture({isPR:true,event,artifactTypes:['dev','prod']})),/may not publish a PROD artifact/);
 }
});

test('integrated master owner dispatch is a DEV rehearsal, never a production authorization',async()=>{
 const f=fixture({event:'workflow_dispatch'});
 assert.equal((await verifyRelease(f)).gateEvent,'workflow_dispatch');
 await assert.rejects(verifyRelease({...f,target:'prod'}),/integrated source checks/);
 await assert.rejects(verifyRelease(fixture({event:'workflow_dispatch',artifactTypes:['dev','prod']})),/may not publish a PROD artifact/);
});

test('integrated release rejects ambiguous, missing, cancelled or unreviewed provenance',async()=>{
 for(const options of [
  {private:false},{blob:'c'.repeat(40)},{listRun:{conclusion:'failure'}},{packageRunId:47431838455},
  {rawRun:{actor:other}},{rawRun:{triggering_actor:other}},{rawRun:{head_sha:changedSha}},
  {rawRun:{repository:other}},{rawRun:{head_repository:other}},
  {rawRun:{head_branch:'wrong'}},{rawRun:{workflow_id:428402383}},{rawRun:{conclusion:'failure'}},
  {jobs:[]},{jobs:[approved,approved]},{jobs:[approved,{...approved,name:'unexpected parallel job'}]},
  {jobs:[{...approved,conclusion:'cancelled'}]},{moveMaster:true}
 ])await assert.rejects(verifyRelease(fixture(options)),Error,JSON.stringify(options));
});

test('integrated ARTIFACT identity must bind the exact source run and SHA',async()=>{
 for(const o of [
  {artifactTypes:[]},{artifactTypes:['dev','dev']},
  {artifact:{id:-1}},{artifact:{expired:true}},{artifact:{digest:'broken'}},{artifact:{size_in_bytes:1}},
  {artifact:{size_in_bytes:undefined}},{artifact:{workflow_run:{id:id+1,head_sha:sha}}},
  {artifact:{workflow_run:{id,head_sha:changedSha}}},
  {artifact:{workflow_run:{id,head_sha:sha,head_branch:'wrong',repository_id:repoId,head_repository_id:repoId}}},
  {artifact:{workflow_run:{id,head_sha:sha,head_branch:'master',repository_id:42,head_repository_id:repoId}}},
 ])await assert.rejects(verifyRelease(fixture(o)),/integrated artifact unavailable/,JSON.stringify(o));
});

test('integrated open PR may not cross repositories, move HEAD or use a nonowner run',async()=>{
 for(const o of [
  {pr:{head:{ref:'duca/integrated-pilot',repo:other,sha}}},
  {pr:{state:'closed'}},{movePR:true},{rawRun:{actor:other}},{rawRun:{triggering_actor:other}},
  {rawRun:{event:'push'}},{packageRunId:47431838455},
 ])await assert.rejects(verifyRelease(fixture({...o,isPR:true})),Error,JSON.stringify(o));
});
