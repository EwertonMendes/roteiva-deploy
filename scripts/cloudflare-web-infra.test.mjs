import test from 'node:test';
import assert from 'node:assert/strict';
import { sealCloudflareInfraPlan, generatedMigration, sha256, digest, TARGETS, verifyCloudflareInfraReceipt } from './cloudflare-web-infra-plan.mjs';
import { cloudflareInfraReads, existingCloudflareView, applyReviewedCloudflareD1Plan } from './cloudflare-web-infra-provider.mjs';
import { reviewInfraDispatch, verifyInfraEvidence, confirmDevInfraBeforeProd } from './cloudflare-web-infra.mjs';

const sha='a'.repeat(40),ctl='b'.repeat(40),conf='c'.repeat(64),resource='d'.repeat(64);
const version='11111111-1111-1111-1111-111111111111',deployment='22222222-2222-2222-2222-222222222222';
const migration='0002_catalog_extra.sql',base='0001_catalog.sql';
const op={kind:'add_nullable_column',table:'catalog',column:{name:'notes',type:'TEXT'}};
const scope={sourceSha:sha,controllerSha:ctl,planId:'catalog-notes',sourceCiRun:'321',target:'dev'};
function fixture(){
 const sql=Buffer.from(generatedMigration(op),'utf8');
 const view={workerVersion:version,existingResourcesDigest:resource};
 const descriptor={schema:1,sourceSha:sha,wranglerConfigSha256:conf,targets:{dev:view,prod:{...view}},
  migrations:[{file:migration,sha256:sha256(sql),operation:op}]};
 const params={descriptor,...scope,sourceInventory:[base,migration],readMigration:()=>sql,configSha256:conf};
 return {params,descriptor,plan:sealCloudflareInfraPlan(params)};
}
test('exact immutable typed additive migration plan and scope; arbitrary, reserved and unexpected deltas rejected',()=>{
 const {plan,params,descriptor}=fixture();
 assert.deepEqual(plan.before,[base]);assert.deepEqual(plan.after,[base,migration]);
 assert.deepEqual(verifyCloudflareInfraReceipt(plan.receipt,scope),plan.receipt);
 assert.equal(plan.receipt.beforeLedger,digest([base]));
 assert.throws(()=>sealCloudflareInfraPlan({...params,sourceSha:'e'.repeat(40)}));
 assert.throws(()=>sealCloudflareInfraPlan({...params,readMigration:()=>Buffer.from('DROP TABLE catalog;\n')}),/exact reviewed/);
 assert.throws(()=>generatedMigration({...op,table:'billing_ledger'}),/Reserved/);
 assert.throws(()=>generatedMigration({...op,kind:'drop_column'}),/non-destructive/);
 assert.throws(()=>generatedMigration({...op,column:{name:'notes;DROP',type:'TEXT'}}));
 assert.throws(()=>sealCloudflareInfraPlan({...params,sourceInventory:[base,migration,'0003_unrelated.sql']}),/appended/);
 assert.throws(()=>sealCloudflareInfraPlan({...params,descriptor:{...descriptor,targets:{...descriptor.targets,extra:{}}}}));
});
test('controller owner/current-master only; PROD requires exact reviewed DEV apply of same source and plan',()=>{
 const env={GITHUB_EVENT_NAME:'workflow_dispatch',GITHUB_REPOSITORY:'EwertonMendes/roteiva-deploy',
  GITHUB_REPOSITORY_ID:'1469367994',GITHUB_REF:'refs/heads/master',GITHUB_ACTOR_ID:'33728924',GITHUB_TRIGGERING_ACTOR:'EwertonMendes',
  GITHUB_SHA:ctl,INFRA_RELEASE_SHA:sha,INFRA_SOURCE_CI_RUN:'321',INFRA_RELEASE_TARGET:'dev',INFRA_PLAN_ID:'catalog-notes'};
 assert.deepEqual(reviewInfraDispatch(env),scope);
 for(const x of [{GITHUB_REF:'refs/pull/20/head'},{GITHUB_ACTOR_ID:'100'},{INFRA_RELEASE_TARGET:'other'},
  {INFRA_PLAN_ID:'../other'},{GITHUB_REPOSITORY_ID:'11'}])assert.throws(()=>reviewInfraDispatch({...env,...x}));
 const f=fixture(),p=sealCloudflareInfraPlan({...f.params,target:'prod'}).receipt,d=f.plan.receipt;
 const dev={schema:1,...scope,target:'dev',planDigest:d.planDigest,migrationSet:d.migrationSet,ledger:d.afterLedger,
   version:d.previousWorker,schemaDigest:'f'.repeat(64),resources:resource};
 confirmDevInfraBeforeProd(dev,p,d);
 assert.throws(()=>confirmDevInfraBeforeProd({...dev,target:'prod'},p,d));
 assert.throws(()=>confirmDevInfraBeforeProd({...dev,sourceSha:'c'.repeat(40)},p,d));
 assert.throws(()=>confirmDevInfraBeforeProd({...dev,migrationSet:'a'.repeat(64)},p,d));
});
function planProof(f){
 const id='42',p='/actions/runs/'+id,path='.github/workflows/cloudflare-web-infra-plan.yml';
 const job={id:99,head_sha:ctl,run_attempt:1,status:'completed',conclusion:'success',
  name:'Plan exact reviewed Cloudflare infrastructure without provider authority',steps:[
  {name:'Seal immutable additive D1 and existing-resource identity plan',status:'completed',conclusion:'success'}]};
 const rows={
 '/actions/workflows/cloudflare-web-infra-plan.yml':{path,state:'active',id:777},
 ['/contents/'+path+'?ref='+ctl]:{sha:'eecc6944cffcf8f8f0bd93b84a3caa7812578832'},
 [p]:{id:42,workflow_id:777,head_sha:ctl,head_branch:'master',head_repository:{id:1469367994},repository:{id:1469367994},
   actor:{id:33728924},triggering_actor:{id:33728924},event:'workflow_dispatch',status:'completed',conclusion:'success',run_attempt:1},
 [p+'/attempts/1/jobs?per_page=100']:{total_count:1,jobs:[job]},
 [p+'/artifacts?per_page=1']:{total_count:0},
 };
 const log='ROTEIVA_CLOUDFLARE_INFRA_PLAN_V1 '+JSON.stringify(f.plan.receipt);
 return {p,rows,log,opts:{api:async x=>rows[x],logs:async()=>log,runId:id,controllerSha:ctl,kind:'plan'}};
}
test('exact successful no-artifact planner workflow provenance and marker, no untrusted run/owner',async()=>{
 const f=fixture();let a=planProof(f);assert.deepEqual(await verifyInfraEvidence(a.opts),f.plan.receipt);
 a=planProof(f);a.rows[a.p].head_repository.id=2;await assert.rejects(()=>verifyInfraEvidence(a.opts));
 a=planProof(f);a.rows[a.p].triggering_actor.id=3;await assert.rejects(()=>verifyInfraEvidence(a.opts));
 a=planProof(f);a.rows[a.p+'/artifacts?per_page=1'].total_count=1;await assert.rejects(()=>verifyInfraEvidence(a.opts),/Artifact/);
 a=planProof(f);await assert.rejects(()=>verifyInfraEvidence({...a.opts,logs:async()=>a.log+'\n'+a.log}),/one exact/);
});
test('read adapter binds known account and database; no arbitrary SQL or write destination',async()=>{
 const seen=[];
 const d=cloudflareInfraReads('dev','fixture',async(url,args)=>{
  seen.push([url,args]);return{ok:true,json:async()=>args.method==='POST'?{success:true,result:[{success:true,results:[]}]}:{success:true,result:{}}};
 });
 await d.read(d.path.deployments);await d.query('SELECT name FROM d1_migrations ORDER BY name LIMIT 1001');
 await assert.rejects(()=>d.query('DROP TABLE malicious'));
 await assert.rejects(()=>d.read('/client/v4/accounts/'+TARGETS.prod.account+'/workers/scripts/roteiva-api-prod/deployments'));
 assert.equal(seen.length,2);assert.deepEqual(seen.map(([,opts])=>opts.method),['GET','POST']);
 assert.deepEqual(JSON.parse(seen[1][1].body),{sql:'SELECT name FROM d1_migrations ORDER BY name LIMIT 1001',params:[]});
});
function mockApply({beforeDrift=false,partial=false,resourceDrift=false,badPostSchema=false}={}){
 const f=fixture();let written=0,auth=0;
 const runtime={target:'dev',plan:f.plan,live:async()=>({digest:resourceDrift?'0'.repeat(64):resource,version}),
  query:async sql=>{
   if(sql.includes('FROM d1_migrations'))return (beforeDrift?['0042_unknown.sql']:written&&!partial?[base,migration]:[base]).map(name=>({name}));
   if(sql.includes('sqlite_schema'))return [{name:'catalog'}];
   if(sql.includes('pragma_table_info'))return [{name:'id',type:'INTEGER',notnull:0,pk:1,dflt_value:null},
     ...(written&&!badPostSchema?[{name:'notes',type:'TEXT',notnull:0,pk:0,dflt_value:null}]:[])];
   if(sql.includes('pragma_index_list'))return [];
   throw Error('Unexpected fake host query');
  },reauthorize:async()=>{auth++;},health:async()=>({status:'ok',environment:'dev'}),applyOnce:async ops=>{
   assert.equal(ops.length,1);written++;
  }};
 return {runtime,stats:()=>({written,auth})};
}
test('applies one reviewed additive payload, refuses D1/resource drift, does not retry partial or unverified postflight',async()=>{
 let f=mockApply();const out=await applyReviewedCloudflareD1Plan(f.runtime);assert.equal(out.version,version);
 assert.deepEqual(f.stats(),{written:1,auth:2});
 f=mockApply({beforeDrift:true});await assert.rejects(()=>applyReviewedCloudflareD1Plan(f.runtime),/D1 ledger/);
 assert.equal(f.stats().written,0);
 f=mockApply({resourceDrift:true});await assert.rejects(()=>applyReviewedCloudflareD1Plan(f.runtime),/resources differ/);
 assert.equal(f.stats().written,0);
 f=mockApply({partial:true});await assert.rejects(()=>applyReviewedCloudflareD1Plan(f.runtime),/exact reviewed migration set/);
 assert.equal(f.stats().written,1);
 f=mockApply({badPostSchema:true});await assert.rejects(()=>applyReviewedCloudflareD1Plan(f.runtime),/table\/index schema/);
 assert.equal(f.stats().written,1);
});
