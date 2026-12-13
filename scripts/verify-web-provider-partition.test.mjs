import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { releasePartitionFromFullStage, assertScopedStage, ownedScope, splitRows } from './verify-web-provider-partition.mjs';
import { verifyBuiltRelease } from './verify-web-sealed-stage.mjs';
import { authenticatedPartitionReceipt } from './verify-web-provider-partition-receipt.mjs';

const src='a'.repeat(40),target='prod',profile='active-mcp-candidate',head='b'.repeat(40),blob='d'.repeat(40);
const hash=x=>createHash('sha256').update(x).digest('hex');
function fixture(t){
  const root=mkdtempSync(join(tmpdir(),'roteiva-partition-fixture-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const full=join(root,'all'),scope=join(root,'cloudflare'),put=(dir,path,data)=>{
    mkdirSync(dirname(join(dir,path)),{recursive:true});
    writeFileSync(join(dir,path),typeof data==='string'?data:JSON.stringify(data));
  };
  const data={
    'dist/index.html':'<p>fixture</p>','dist/.nojekyll':'',
    'dist/roteiva-build.json':{environment:target,sha:src,projectId:'roteiva-web-prod',mcpEnabled:true},
    'dist-site/index.html':'<p>site fixture</p>',
    'firebase.site.prod.json':{hosting:{site:'roteiva-site-prod',public:'dist-site'}},
    'firebase.json':{hosting:{site:'roteiva-web-prod',public:'dist'},firestore:{rules:'firestore.rules',indexes:'firestore.indexes.json'}},
    'firestore.rules':'fake rules','firestore.indexes.json':'{}',
    'api/worker.js':'export default {};',
    'api/wrangler.jsonc':{env:{prod:{name:'roteiva-api-prod',vars:{ENVIRONMENT:'prod',FIREBASE_PROJECT_ID:'roteiva-web-prod'},
      d1_databases:[{binding:'DB',database_name:'roteiva-drive-prod'},{binding:'CONNECT_PROJECT_RENEWAL_DB',database_name:'roteiva-mcp-prod'}]}}},
    'api/migrations/0001_init.sql':'-- fixture only',
    'mcp/server.wrangler.jsonc':'{}',
    'shared/environments.ts':'// fixture','scripts/smoke-environment.mjs':'// fixture',
  };
  for(const [path,value] of Object.entries(data))put(full,path,value);
  const manifest={source:'EwertonMendes/roteiva-web',sourceRepositoryId:1422595328,sourceSha:src,target,
    projectId:'roteiva-web-prod',workerName:'roteiva-api-prod',d1DatabaseName:'roteiva-drive-prod',
    files:Object.keys(data).sort((a,b)=>a.localeCompare(b)).map(path=>{const bytes=readFileSync(join(full,path));return{path,size:bytes.length,sha256:hash(bytes)};}),
    billing:Object.fromEntries(['ENABLED','CHECKOUT_ENABLED','PIX_ENABLED','PUBLIC_ROLLOUT_ENABLED'].map(key=>['PRODUCTION_BILLING_'+key,'false']))};
  put(full,'release-manifest.json',manifest);
  const reviewedAggregate=verifyBuiltRelease(full,target,src).core.sha256;
  const {receipt,meta}=releasePartitionFromFullStage(full,{sourceSha:src,target,profile,reviewedAggregate});
  for(const path of Object.keys(data))if(['cloudflare','shared'].includes(ownedScope(path,target)))put(scope,path,data[path]);
  return {full,scope,receipt,meta,reviewedAggregate,put,common:{sourceSha:src,target,profile,reviewedAggregate}};
}
test('scoped stage hashes exact source, scope, shared bytes and approved identity metadata',t=>{
 const f=fixture(t),opts={provider:'cloudflare',expectedScope:'cloudflare',receipt:f.receipt,meta:f.meta};
 assert.equal(assertScopedStage(f.scope,opts).part.sha256,f.receipt.parts.cloudflare.sha256);
 assert.throws(()=>assertScopedStage(f.scope,{...opts,expectedScope:'firebase'}));
 assert.throws(()=>assertScopedStage(f.scope,{...opts,meta:{...f.meta,projectId:'wrong'}}));
 f.put(f.scope,'api/worker.js','changed');assert.throws(()=>assertScopedStage(f.scope,opts),/Scoped release bytes differ/);
});
test('rejects unowned paths, cross-provider spill, aliases and PROD Storybook',t=>{
 const f=fixture(t),opts={provider:'cloudflare',expectedScope:'cloudflare',receipt:f.receipt,meta:f.meta};
 assert.throws(()=>ownedScope('dist/Storybook/payload.js','prod'),/Storybook/);
 assert.throws(()=>ownedScope('scripts/surprise.mjs','prod'),/Unowned/);
 f.put(f.scope,'firebase.json','{}');
 assert.throws(()=>assertScopedStage(f.scope,opts),/Other provider/);
 rmSync(join(f.scope,'firebase.json'));
 f.put(f.scope,'api/migrations/0001_INIT.sql','-- alias');
 assert.throws(()=>assertScopedStage(f.scope,opts),/Aliased|Scoped release bytes differ/);
 assert.throws(()=>splitRows(['0001_init.sql','0001_INIT.sql'].map(p=>({path:'api/migrations/'+p,size:0,sha256:'0'.repeat(64)})),'prod'),/Aliased/);
});
function github(f){
 const runId='123456',id=1469367994,sid=1422595328,who={id:33728924};
 const path='/actions/runs/'+runId,workflow='.github/workflows/web-provider-split-rehearsal.yml';
 const sha=s=>({ref:'refs/heads/master',object:{type:'commit',sha:s}});
 const rec={id:Number(runId),workflow_id:245,event:'workflow_dispatch',head_sha:head,head_branch:'master',
  repository:{id},head_repository:{id},actor:who,triggering_actor:who,run_attempt:1,status:'completed',conclusion:'success'};
 const job={id:654,name:'Reproduce exact source without release authority',head_sha:head,run_attempt:1,status:'completed',
  conclusion:'success',steps:[{name:'Seal verified provider partition digests from independent builds',status:'completed',conclusion:'success'}]};
 const ctl={'':{id,owner:who,full_name:'EwertonMendes/roteiva-deploy',default_branch:'master'},
  '/git/ref/heads/master':sha(head),'/actions/workflows/web-provider-split-rehearsal.yml':{id:245,path:workflow,state:'active'},
  ['/contents/'+workflow+'?ref='+head]:{sha:blob},[path]:rec,[path+'/attempts/1/jobs?per_page=100']:{total_count:1,jobs:[job]},
  [path+'/artifacts?per_page=1']:{total_count:0}};
 const sources={'':{id:sid,owner:who,full_name:'EwertonMendes/roteiva-web',private:true,default_branch:'master'},
  '/git/ref/heads/master':sha(src)};
 const log='ROTEIVA_WEB_PROVIDER_PARTITION_V1 '+JSON.stringify(f.receipt);
 return {rec,ctl,sources,path,log,args:{...f.common,api:async p=>ctl[p],sourceApi:async p=>sources[p],logs:async()=>log,
  runId,reviewedController:head,reviewedWorkflowBlob:blob}};
}
test('authenticates full-scope producer and rejects wrong actors, refs, SHAs, cores, scope and artifact use',async t=>{
 const f=fixture(t);
 let x=github(f);assert.deepEqual(await authenticatedPartitionReceipt(x.args),f.receipt);
 x=github(f);x.rec.actor={id:1};await assert.rejects(()=>authenticatedPartitionReceipt(x.args),/Untrusted/);
 x=github(f);x.rec.head_branch='feature';await assert.rejects(()=>authenticatedPartitionReceipt(x.args),/Untrusted/);
 x=github(f);x.sources['/git/ref/heads/master'].object.sha='f'.repeat(40);
 await assert.rejects(()=>authenticatedPartitionReceipt(x.args),/Reviewed exact ref moved/);
 x=github(f);x.ctl[x.path+'/artifacts?per_page=1'].total_count=1;await assert.rejects(()=>authenticatedPartitionReceipt(x.args),/not approved/);
 x=github(f);await assert.rejects(()=>authenticatedPartitionReceipt({...x.args,reviewedAggregate:'c'.repeat(64)}));
 await assert.rejects(()=>authenticatedPartitionReceipt({...x.args,logs:async()=>x.log+'\n'+x.log}),/Expected one/);
 const altered=f.receipt;altered.parts.cloudflare={files:1,sha256:'0'.repeat(64)};
 await assert.rejects(()=>authenticatedPartitionReceipt({...x.args,logs:async()=> 'ROTEIVA_WEB_PROVIDER_PARTITION_V1 '+JSON.stringify(altered)}),/root mismatch/);
});
