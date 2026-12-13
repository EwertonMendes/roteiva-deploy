import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ACCOUNT, APP, ISSUER, MCP, PREVIOUS, PROD_CORE, PROD_SHA, observeProd, productionTag,
  readVersionUpload, verifyProdVersion, verifyStagedProdConfig } from './verify-web-prod-preservation.mjs';
import { prodWranglerUpload, promoteReviewedProdVersion } from './publish-web-cloudflare-direct-prod.mjs';
import { verifyActiveHostedProd } from './verify-web-prod-activation-gates.mjs';

const db='082ca9da-af45-4162-a581-ed2c8c1938cb', mcpdb='ea4637b0-5021-4f3e-9d8b-39c44366d30d';
const cfEnv={CLOUDFLARE_ACCOUNT_ID:ACCOUNT,CLOUDFLARE_D1_DATABASE_ID:db,API_BASE_URL:'https://api.roteiva.com'};
const config=()=>({main:'worker.js',compatibility_date:'2026-10-17',env:{prod:{
 name:APP,account_id:ACCOUNT,workers_dev:true,preview_urls:false,
 vars:{ENVIRONMENT:'prod',FIREBASE_PROJECT_ID:'roteiva-web-prod',ROTEIVA_MCP_ENABLED:'true',CONNECT_FULL_RENEWAL_ENABLED:'true'},
 d1_databases:[{binding:'DB',database_name:'roteiva-drive-prod',database_id:db},
 {binding:'CONNECT_PROJECT_RENEWAL_DB',database_name:'roteiva-mcp-prod',database_id:mcpdb}],
 services:[{binding:'CONNECT_FULL_ISSUER',service:ISSUER,entrypoint:'ConnectTechnicalFullIssuer'}],
 send_email:[{name:'FEEDBACK_EMAIL',destination_address:'demo@example.invalid'}],
 triggers:{crons:['* * * * *','*/15 * * * *']},
}}});
const version=(id=PREVIOUS.app)=>{
 const cfg=config().env.prod;
 return {id,annotations:{'workers/message':productionTag()},resources:{script_runtime:{compatibility_date:'2026-10-17'},
   bindings:[...Object.entries(cfg.vars).map(([name,text])=>({name,text,type:'plain_text'})),
   ...cfg.d1_databases.map(x=>({name:x.binding,type:'d1',id:x.database_id})),
   {...cfg.send_email[0],type:'send_email'},
   {name:'CONNECT_FULL_ISSUER',type:'service',service:ISSUER,entrypoint:'ConnectTechnicalFullIssuer',environment:'production'},
   {name:'EXAMPLE_SECRET',type:'secret_text'}],
 }};
};
const prepared='12345678-1234-1234-1234-123456789abc';
test('rejects missing or relaxed feedback binding and secret-name drift before promotion',()=>{
 const expected=verifyStagedProdConfig(config(),cfEnv);
 const active=version(prepared);
 assert.deepEqual(verifyProdVersion(active,expected,{messageRequired:true,previousSecrets:['EXAMPLE_SECRET']}),['EXAMPLE_SECRET']);
 for(const change of [
  x=>x.resources.bindings=x.resources.bindings.filter(b=>b.name!=='FEEDBACK_EMAIL'),
  x=>delete x.resources.bindings.find(b=>b.name==='FEEDBACK_EMAIL').destination_address,
  x=>x.resources.bindings.find(b=>b.name==='FEEDBACK_EMAIL').destination_address='different@example.invalid',
  x=>x.resources.bindings.find(b=>b.name==='FEEDBACK_EMAIL').allowed_destination_addresses=['different@example.invalid'],
  x=>x.resources.bindings.find(b=>b.name==='CONNECT_FULL_ISSUER').environment='development',
  x=>x.resources.bindings.find(b=>b.name==='DB').id=mcpdb,
  x=>x.resources.bindings=x.resources.bindings.filter(b=>b.type!=='secret_text'),
  x=>x.resources.bindings.push({name:'NEW_OTHER_MAIL',type:'send_email'}),
  x=>delete x.annotations['workers/message'],
 ]){
  const rejected=version(prepared);change(rejected);
  assert.throws(()=>verifyProdVersion(rejected,expected,{messageRequired:true,previousSecrets:['EXAMPLE_SECRET']}));
 }
});

test('live inventory pins separate MCP workers and retention, without any mutation',async()=>{
 const expected=verifyStagedProdConfig(config(),cfEnv);
 const api=async path=>{
   if(path.includes('/domains?service=')){
     const work=path.split('=').at(-1);
     if(work===ISSUER)return [];
     return [{service:work,hostname:work===APP?'api.roteiva.com':'mcp.roteiva.com'}];
   }
   const name=[APP,ISSUER,MCP].find(w=>path.includes('/scripts/'+w+'/'));
   if(path.endsWith('/deployments'))return {deployments:[{versions:[{version_id:
      name===APP?PREVIOUS.app:name===ISSUER?PREVIOUS.issuer:PREVIOUS.mcp,percentage:100}]}]};
   if(path.endsWith('/subdomain'))return {enabled:name===APP,previews_enabled:false};
   if(path.endsWith('/schedules'))return {schedules:(name===APP?expected.triggers.crons:name===MCP?['17 3 * * *']:[]).map(cron=>({cron}))};
   return version();
 };
 assert.deepEqual(await observeProd(api,expected),{appVersion:PREVIOUS.app,secrets:['EXAMPLE_SECRET']});
 const bad=async path=>path.includes('/scripts/'+MCP+'/schedules')?{schedules:[]}:api(path);
 await assert.rejects(()=>observeProd(bad,expected),/retention/);
});

test('uses separate upload and exact version traffic command, never direct deploy/migrate',t=>{
 const flags=prodWranglerUpload();
 assert.deepEqual(flags.slice(0,6),['versions','upload','worker.js','--name','roteiva-api-prod','--no-bundle']);
 assert.doesNotMatch(flags.join(' '),/migrat|secret|cron|routes/);
 const root=mkdtempSync(join(tmpdir(),'wrangler-output-'));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 const path=join(root,'output.json'); const receipt={type:'version-upload',worker_name:APP,version_id:prepared};
 writeFileSync(path,JSON.stringify(receipt)+'\n'); assert.equal(readVersionUpload(path),prepared);
 writeFileSync(path,JSON.stringify(receipt)+'\n'+JSON.stringify(receipt)+'\n'); assert.throws(()=>readVersionUpload(path));
});

test('historical proof must be exact approved isolated active workspace, not arbitrary commit or inactive profile',async()=>{
 const id='49137130383', h='3517e1d60f3948505d3cefdcc0dade3ea50db368', w=33, repo={id:1469367994}, owner={id:33728924};
 const run={id:Number(id),workflow_id:w,actor:owner,triggering_actor:owner,repository:repo,head_repository:repo,head_sha:h,
  head_branch:'master',event:'workflow_dispatch',status:'completed',conclusion:'success',run_attempt:1};
 const root='/actions/runs/'+id, wf='.github/workflows/web-prod-isolated-rehearsal.yml';
 const manifest={sourceSha:PROD_SHA,profile:'active-mcp-candidate',files:201,reviewedSourceBaseline:PROD_CORE,
  coreSha256:PROD_CORE,independentBuilds:2,disposition:'verification-only-not-deployable'};
 const hooks={
  '':{...repo,owner,full_name:'EwertonMendes/roteiva-deploy'},
  '/actions/workflows/web-prod-isolated-rehearsal.yml':{id:w,path:wf,state:'active'},
  ['/contents/'+wf+'?ref='+h]:{sha:'298a0d5e3d8148743dac6a18062ec711d19ecdc2'},
  ['/contents/scripts/prepare-web-prod-direct.mjs?ref='+h]:{sha:'80b61ca9f3492ecd7300914c56d3e26743bfe315'},
  [root]:run,
  [root+'/attempts/1/jobs?per_page=100']:{total_count:1,jobs:[{
    id:99,head_sha:h,run_attempt:1,name:'Reproduce sealed Web PROD without deployment authority',
    status:'completed',conclusion:'success',steps:[
      {name:'Verify reviewed PROD source and build a non-deployable isolated payload',status:'completed',conclusion:'success'},
    ],
  }]},
  [root+'/artifacts?per_page=1']:{total_count:0},
 };
 const args={api:async path=>hooks[path],runId:id,logs:async()=> 'ROTEIVA_WEB_PROD_PREPARED_ONLY_V1 '+JSON.stringify(manifest)};
 assert.deepEqual(await verifyActiveHostedProd(args),manifest);
 await assert.rejects(()=>verifyActiveHostedProd({...args,runId:'12'}),/exact reviewed/);
 await assert.rejects(()=>verifyActiveHostedProd({...args,logs:async()=> 'ROTEIVA_WEB_PROD_PREPARED_ONLY_V1 '+JSON.stringify({...manifest,profile:'default-parity'})}),/complete active MCP/);
});

test('promotes one exact version with one POST and canonical GET before and after',async()=>{
 const calls=[], baseline={id:PREVIOUS.issuer,versions:[{percentage:100,version_id:PREVIOUS.app}]};
 const active={id:PREVIOUS.mcp,strategy:'percentage',versions:[{percentage:100,version_id:prepared}]};
 function request({before=baseline,after=active,predecessor=baseline,ok=true}={}){
   let sent=false;
   return async(url,opts)=>{
     calls.push([url,opts]);
     if(opts.method==='POST'){
       sent=true;
       return {ok,json:async()=>{throw Error('POST acknowledgment is not a readback');}};
     }
     return {ok:true,json:async()=>({success:true,result:{deployments:sent?[after,predecessor]:[before]}})};
   };
 }
 await assert.rejects(()=>promoteReviewedProdVersion('fixture',PREVIOUS.app,request()));
 await assert.rejects(()=>promoteReviewedProdVersion('fixture','../../other',request()));
 assert.equal(calls.length,0);
 await promoteReviewedProdVersion('fixture',prepared,request());
 assert.deepEqual(calls.map(([,opts])=>opts.method),['GET','POST','GET']);
 for(const [url,opts] of calls){
   assert.equal(url,'https://api.cloudflare.com/client/v4/accounts/'+ACCOUNT+'/workers/scripts/roteiva-api-prod/deployments');
   assert.equal(opts.redirect,'error');
 }
 assert.deepEqual(JSON.parse(calls[1][1].body),{strategy:'percentage',versions:[{percentage:100,version_id:prepared}]});
 calls.length=0;
 await assert.rejects(()=>promoteReviewedProdVersion('fixture',prepared,request({before:active})),/baseline changed/);
 assert.deepEqual(calls.map(([,opts])=>opts.method),['GET']);
 calls.length=0;
 await assert.rejects(()=>promoteReviewedProdVersion('fixture',prepared,request({ok:false})),/verify provider state before retry/);
 assert.deepEqual(calls.map(([,opts])=>opts.method),['GET','POST']);
 calls.length=0;
 await assert.rejects(()=>promoteReviewedProdVersion('fixture',prepared,request({after:{...active,versions:[{percentage:90,version_id:prepared}]}})),/not active at 100%/);
 assert.deepEqual(calls.map(([,opts])=>opts.method),['GET','POST','GET']);
 calls.length=0;
 await assert.rejects(()=>promoteReviewedProdVersion('fixture',prepared,request({predecessor:{...baseline,id:prepared}})),/Previous deployment changed/);
 assert.deepEqual(calls.map(([,opts])=>opts.method),['GET','POST','GET']);
 calls.length=0;
 await assert.rejects(()=>promoteReviewedProdVersion('fixture',prepared,request({after:{...active,versions:[{percentage:100,version_id:PREVIOUS.app}]}})),/not active at 100%/);
 assert.equal(calls.filter(([,opts])=>opts.method==='POST').length,1);
});
