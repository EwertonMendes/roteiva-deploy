import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyScopedDevCloudflareObservation, verifyScopedDevCloudflarePublication, SCOPED_CLOUDFLARE_AUTHORITIES, HISTORICAL_AUTHORITIES } from './verify-web-cloudflare-dev-scoped-readback.mjs';
import { observeScopedDevLive, scopedObserverReads } from './observe-web-cloudflare-dev-scoped.mjs';
const sha='a'.repeat(40),ctl='b'.repeat(40),root='c'.repeat(64),core='d'.repeat(64),ledger='e'.repeat(64);
const active='11111111-1111-1111-1111-111111111111',old='22222222-2222-2222-2222-222222222222';
const deploy='33333333-3333-3333-3333-333333333333',prior='44444444-4444-4444-4444-444444444444';
const W='.github/workflows/web-cloudflare-direct-dev-scoped.yml',O='.github/workflows/web-cloudflare-dev-scoped-readback.yml';
const OWNER=33728924,REPO=1469367994, now=Date.parse('2026-12-13T18:00:00Z');
const args={controllerSha:ctl,sourceSha:sha,ciRunId:'100',partitionRunId:'101',workerRunId:'102',observationRunId:'103',now};
function fixture(){
 const proofs={admission:{mode:'reviewed-master-dev',target:'dev',gitRef:'refs/heads/master',
  sourceSha:sha,expectedMaster:sha,runId:'100'},partition:{sourceSha:sha,target:'dev',root,aggregateCore:core},
  scopeVerified:true,disposition:'verification-only-no-provider-write'};
 const ref=s=>({ref:'refs/heads/master',object:{type:'commit',sha:s}});
 const base={status:'completed',conclusion:'success',head_sha:ctl,run_attempt:1};
 const job=(id,name,step,start,finish)=>({id,name,...base,started_at:new Date(start).toISOString(),
  completed_at:new Date(finish).toISOString(),steps:[{name:step,status:'completed',conclusion:'success'}]});
 const auth=job(29,'Verify canonical master DEV admission without provider credentials','prior authorization',now-100000,now-90000);
 const writer=job(30,'Publish exact Cloudflare-only DEV scope from reviewed current master',
   'Verify sealed scope, exact current DEV infrastructure and canonical live application version',now-90000,now-70000);
 const observe=job(31,'Observe exact scoped Cloudflare Web DEV without writes','Verify live scoped Worker, D1 and public DEV health',now-60000,now-40000);
 const ctlRows={'':{id:REPO,owner:{id:OWNER},full_name:'EwertonMendes/roteiva-deploy',default_branch:'master'},
  '/git/ref/heads/master':ref(ctl),['/contents/'+O+'?ref='+ctl]:{sha:'d215b7dc550b1b33876c157f9d6fa358a8c2b5eb'}};
 for(const [p,h] of Object.entries(SCOPED_CLOUDFLARE_AUTHORITIES))ctlRows['/contents/'+p+'?ref='+ctl]={sha:h};
 for(const [id,path,jobs] of [[102,W,[auth,writer]],[103,O,[observe]]]){
   const route='/actions/runs/'+id, wf='/actions/workflows/'+path.split('/').at(-1);
   ctlRows[wf]={id:id+500,path,state:'active'};
   ctlRows[route]={id,workflow_id:id+500,...base,repository:{id:REPO},head_repository:{id:REPO},actor:{id:OWNER},
     triggering_actor:{id:OWNER},head_branch:'master',event:'workflow_dispatch'};
   ctlRows[route+'/attempts/1/jobs?per_page=100']={total_count:jobs.length,jobs};
   ctlRows[route+'/artifacts?per_page=1']={total_count:0};
 }
 const logs={30:'ROTEIVA_WEB_CLOUDFLARE_SCOPED_DEV_V1 '+[sha,root,core,active,old].join(' '),
    31:'ROTEIVA_WEB_CLOUDFLARE_SCOPED_DEV_OBSERVED_V1 '+[sha,root,core,args.workerRunId,active,ledger].join(' ')};
 const sourceRef=ref(sha);
 return {ctlRows,sourceRef,proofs,logs,cfg:{...args,api:async p=>ctlRows[p],sourceApi:async()=>sourceRef,
    logs:async id=>logs[id],verifyMaster:async()=>proofs}};
}
test('returns a fresh read-only exact scoped Cloudflare proof using no provider credential',async()=>{
 const f=fixture();
 const p=await verifyScopedDevCloudflarePublication(f.cfg);
 assert.deepEqual([p.sourceSha,p.partitionRoot,p.aggregateCore,p.version,p.rollback],[sha,root,core,active,old]);
 assert.deepEqual(await verifyScopedDevCloudflareObservation(f.cfg),{sourceSha:sha,partitionRoot:root,aggregateCore:core,
  version:active,ledgerDigest:ledger,workerRunId:'102',observationRunId:'103'});
});
test('rejects wrong owner/fork, scope, PR proof, source, controller, workflow or writer output',async()=>{
 let f=fixture();f.ctlRows['/actions/runs/102'].actor.id=1;
 await assert.rejects(()=>verifyScopedDevCloudflareObservation(f.cfg),/Unverified/);
 f=fixture();f.ctlRows['/actions/runs/103'].head_repository.id=1;
 await assert.rejects(()=>verifyScopedDevCloudflareObservation(f.cfg),/Unverified/);
 f=fixture();f.proofs.admission.mode='benchmark-open-pr-dev';
 await assert.rejects(()=>verifyScopedDevCloudflareObservation(f.cfg));
 f=fixture();f.proofs.partition.target='prod';
 await assert.rejects(()=>verifyScopedDevCloudflareObservation(f.cfg));
 f=fixture();f.sourceRef.object.sha='0'.repeat(40);
 await assert.rejects(()=>verifyScopedDevCloudflareObservation(f.cfg),/ref moved/);
 f=fixture();f.ctlRows['/contents/'+W+'?ref='+ctl].sha='0'.repeat(40);
 await assert.rejects(()=>verifyScopedDevCloudflareObservation(f.cfg),/workflow blob/);
 f=fixture();f.logs[30]=f.logs[30].replace(active,old);
 await assert.rejects(()=>verifyScopedDevCloudflareObservation(f.cfg));
});
test('refuses stale/replayed, duplicate, failed, wrong Worker, artifact-backed observation',async()=>{
 let f=fixture();f.cfg.now+=16*60*1000;
 await assert.rejects(()=>verifyScopedDevCloudflareObservation(f.cfg),/not fresh/);
 f=fixture();f.logs[31]+='\n'+f.logs[31];
 await assert.rejects(()=>verifyScopedDevCloudflareObservation(f.cfg),/ambiguous/);
 f=fixture();f.logs[31]=f.logs[31].replace(active,old);
 await assert.rejects(()=>verifyScopedDevCloudflareObservation(f.cfg));
 f=fixture();f.ctlRows['/actions/runs/103/artifacts?per_page=1'].total_count=1;
 await assert.rejects(()=>verifyScopedDevCloudflareObservation(f.cfg),/artifacts/);
 f=fixture();f.ctlRows['/actions/runs/103/attempts/1/jobs?per_page=100'].jobs[0].steps[0].conclusion='skipped';
 await assert.rejects(()=>verifyScopedDevCloudflareObservation(f.cfg),/step must succeed/);
});
const API='/client/v4/accounts/71d7d72a003796ba12b6bf23d149916c',DEVS=API+'/workers/scripts/roteiva-api-dev';
const DB=API+'/d1/database/4fa31040-0cde-45dc-8140-cd784b5463a0/query';
test('provider reader strictly pins exact DEV routes; only D1 POST is fixed SELECT',async()=>{
 const seen=[];
 const read=scopedObserverReads('fixture',async(url,opts)=>{
  seen.push([url,opts]);
  return {ok:true,json:async()=>url.pathname===DB?{success:true,result:[{success:true,results:[{name:'0001_a.sql'}]}]}:{success:true,result:{}}};
 });
 await read(DEVS+'/deployments');await read(DB);
 await assert.rejects(()=>read(API+'/workers/scripts/roteiva-api-prod/deployments'));
 await assert.rejects(()=>read(DB+'?sql=UPDATE'));
 await assert.rejects(()=>read('https://unexpected.invalid'+DB));
 assert.equal(seen.length,2);
 assert.deepEqual(seen.map(([,req])=>req.method),['GET','POST']);
 assert.deepEqual(JSON.parse(seen[1][1].body),{sql:'SELECT name FROM d1_migrations ORDER BY name LIMIT 1001',params:[]});
});
const versions={id:deploy,strategy:'percentage',source:'api',versions:[{version_id:active,percentage:100}]},
  previous={id:prior,versions:[{version_id:old,percentage:100}]};
function live({badLedger=false,badPrev=false,badHealth=false,changed=false}={}){
 const expected={vars:{ENVIRONMENT:'dev'},d1_databases:[]};
 const baseline={id:old,resources:{bindings:[{name:'ENVIRONMENT',type:'plain_text',text:'dev'}],script_runtime:{compatibility_date:'2026-10-17'}}};
 const candidate={...baseline,id:active,annotations:{'workers/message':'roteiva-web-dev '+sha+' '+core}};
 let polls=0;
 const read=async p=>{
   if(p===DEVS+'/deployments'){polls++;return {deployments:[polls>1&&changed?{...versions,id:old}:versions,badPrev?{...previous,id:deploy}:previous]};}
   if(p===DEVS+'/versions/'+old)return baseline;
   if(p===DEVS+'/versions/'+active)return candidate;
   if(p===DB)return [{name:badLedger?'0002_b.sql':'0001_a.sql'}];
   throw Error('Unexpected test-only provider path');
 };
 return {read,expected,published:{version:active,rollback:old,sourceSha:sha,aggregateCore:core},
    migrations:['0001_a.sql'],health:async()=>({status:badHealth?'error':'ok',environment:'dev'}),readActive:async()=>active};
}
test('live observer requires stable canonical version, exact previous rollback, D1 and health twice',async()=>{
 assert.match(await observeScopedDevLive(live()),/^[0-9a-f]{64}$/);
 await assert.rejects(()=>observeScopedDevLive(live({badLedger:true})),/D1 ledger/);
 await assert.rejects(()=>observeScopedDevLive(live({badPrev:true})));
 await assert.rejects(()=>observeScopedDevLive(live({badHealth:true})),/health/);
 await assert.rejects(()=>observeScopedDevLive(live({changed:true})),/changed/);
});

function historicalFixture(){
 const f=fixture(), archived='62f920e1b52185d9787ced8351befa9e091b3a77',src='b99eb31fd1a74aa649dfe5d4586422cd7a2ea58d';
 const ci='49148743738',partRun='49149411602',writerRun='49149823645';
 const path='/actions/runs/'+writerRun, oldPath='/actions/runs/102';
 const p='b2eba19c1f339bc9a48ae82b4a3c14e1949346c01d56e5d3224ef8818708dabc';
 const c='c32caf1440e5af30b6db1f4718d23c99030dd524443ee9819dd0e439e907e802';
 const v='b902c8bc-9397-48b8-9e07-f9a3add0a3c1', r='cc1b310d-3a2c-47a8-a82d-1190ad0e7ea7';
 f.cfg={...f.cfg,sourceSha:src,ciRunId:ci,partitionRunId:partRun,workerRunId:writerRun};
 Object.assign(f.proofs.admission,{sourceSha:src,expectedMaster:src,runId:ci});
 Object.assign(f.proofs.partition,{sourceSha:src,root:p,aggregateCore:c});
 f.sourceRef.object.sha=src;
 for(const [k,val] of Object.entries(f.ctlRows)){
   if(k.startsWith(oldPath))f.ctlRows[k.replace(oldPath,path)]=val;
   if(k.startsWith('/contents/')&&k.includes('?ref=')&&!k.includes('scoped-readback.yml'))f.ctlRows[k.replace(ctl,archived)]=val;
 }
 for(const [p,h] of Object.entries(HISTORICAL_AUTHORITIES))f.ctlRows['/contents/'+p+'?ref='+archived]={sha:h};
 Object.assign(f.ctlRows[path],{id:Number(writerRun),head_sha:archived});
 const jobs=f.ctlRows[path+'/attempts/1/jobs?per_page=100'].jobs;
 Object.assign(jobs[0],{id:151193924396,head_sha:archived});
 Object.assign(jobs[1],{id:151194019339,head_sha:archived});
 f.logs[151194019339]='ROTEIVA_WEB_CLOUDFLARE_SCOPED_DEV_V1 '+[src,p,c,v,r].join(' ');
 f.logs[31]='ROTEIVA_WEB_CLOUDFLARE_SCOPED_DEV_OBSERVED_V1 '+[src,p,c,writerRun,v,ledger].join(' ');
 return {...f,path,v};
}
test('continues only one immutable historical scoped writer and requires fresh current independent observation',async()=>{
 let f=historicalFixture();
 const p=await verifyScopedDevCloudflareObservation(f.cfg);
 assert.equal(p.version,f.v);assert.equal(p.workerRunId,'49149823645');
 f=historicalFixture();f.ctlRows[f.path].run_attempt=2;
 await assert.rejects(()=>verifyScopedDevCloudflareObservation(f.cfg),/exact observed attempt/);
 f=historicalFixture();f.ctlRows[f.path+'/attempts/1/jobs?per_page=100'].jobs[1].id=999;
 await assert.rejects(()=>verifyScopedDevCloudflareObservation(f.cfg));
 f=historicalFixture();f.logs[151194019339]=f.logs[151194019339].replace(f.v,active);
 await assert.rejects(()=>verifyScopedDevCloudflareObservation(f.cfg),/specifically reviewed live proof/);
 f=historicalFixture();f.ctlRows['/actions/runs/103'].head_sha='62f920e1b52185d9787ced8351befa9e091b3a77';
 await assert.rejects(()=>verifyScopedDevCloudflareObservation(f.cfg),/Unverified/);
 f=historicalFixture();f.cfg.partitionRunId='405';
 await assert.rejects(()=>verifyScopedDevCloudflareObservation(f.cfg),/Unverified/);
});
