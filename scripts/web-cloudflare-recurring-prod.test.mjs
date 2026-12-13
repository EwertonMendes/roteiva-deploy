import test from 'node:test';
import assert from 'node:assert/strict';
import { promoteRecurringProdVersion, sequenceRecurringCloudflareProd } from './web-cloudflare-recurring-prod.mjs';
import { checkRecurringWriterContext } from './verify-web-cloudflare-recurring-prod-authority.mjs';

const source='b99eb31fd1a74aa649dfe5d4586422cd7a2ea58d', master='2'.repeat(40);
const before='aaaaaaaa-1111-4aaa-aaaa-aaaaaaaaaaaa', next='bbbbbbbb-2222-4bbb-bbbb-bbbbbbbbbbbb';
const first='cccccccc-3333-4ccc-cccc-cccccccccccc', last='dddddddd-4444-4ddd-dddd-dddddddddddd';
const core='a'.repeat(64), partition='b'.repeat(64);
const run='49148743738', repro='49161423445', at=1797195600000;
const active=(id,v,weight=100)=>({id,strategy:'percentage',versions:[{version_id:v,percentage:weight}]});
function provider({beforeWeight=100,noPrior=false,post=201,wrongAfter=false}={}){
 let gets=0;const calls=[];
 const request=async (url,req)=>{
  calls.push(req.method);
  assert.match(url,/\/accounts\/836f81609b80e6b75be8e33d80c59dd5\/workers\/scripts\/roteiva-api-prod\/deployments$/);
  if(req.method==='POST'){
   assert.deepEqual(JSON.parse(req.body),{strategy:'percentage',versions:[{version_id:next,percentage:100}]});
   return new Response(null,{status:post});
  }
  return Response.json({success:true,result:{deployments:++gets===1?[active(first,before,beforeWeight)]:[
   active(last,wrongAfter?before:next),...(!noPrior?[active(first,before)]:[])]}});
 };return {request,calls};
}
test('one exact app-only percentage update and canonical GET previous rollback, independent of POST body',async()=>{
 const x=provider();
 const out=await promoteRecurringProdVersion({token:'fixture',version:next,previous:before,request:x.request});
 assert.deepEqual(out,{published:last,prior:first});
 assert.deepEqual(x.calls,['GET','POST','GET']);
});
test('mismatched baseline stops before writes; ambiguous acknowledgement or readback never retries',async()=>{
 for(const p of [{beforeWeight:99},{noPrior:true},{post:503},{wrongAfter:true}]){
  const x=provider(p);
  await assert.rejects(promoteRecurringProdVersion({token:'fixture',version:next,previous:before,request:x.request}));
  assert.equal(x.calls.filter(y=>y==='POST').length,p.beforeWeight===99?0:1);
 }
});
const r={controllerSha:master,sourceSha:source,sourceCiRunId:run,reproRunId:repro,previous:before};
const proof={dev:{controllerSha:master,sourceSha:source,sourceCiRunId:run,target:'dev',devPartitionRoot:'c'.repeat(64)},
 prod:{controllerSha:master,sourceSha:source,sourceCiRunId:run,reproRunId:repro,target:'prod',partitionRoot:partition,aggregateCore:core},
 devCompleted:at-60000,reproCompleted:at-1000};
function stage({unsafe={},ledgerDrift=false,staleAfterUpload=false,unhealthy=false}={}){
 const calls=[];let uploads=0,ledgerReads=0;
 const input={requestIntent:r,now:()=>at,reauthorize:async()=>({...proof,...unsafe,
   ...(staleAfterUpload&&uploads?{devCompleted:at-46*60_000}:{})}),
  readBaseline:async version=>({appVersion:version,secrets:['MASKED_BINDING_NAME']}),
  verifySealedStage:async()=>({partitionRoot:partition,aggregateCore:core}),
  upload:async message=>{calls.push('upload');uploads++;assert.equal(message,'roteiva-web-prod '+source+' '+core);return next;},
  inspectUploaded:async()=>{}, readLedger:async()=>ledgerDrift&&++ledgerReads>=2?'e'.repeat(64):'d'.repeat(64),
  promote:async options=>{assert.deepEqual(options,{version:next,previous:before});calls.push('promote');return {published:last,prior:first};},
  smoke:async()=>{calls.push('smoke');if(unhealthy)throw Error('synthetic unhealthy worker');},checkRollback:async()=>calls.push('rollback-proof')};
 return {calls,input};
}
test('requires exact accepted dev + prod scoped proof, preserves D1 and checks live health and rollback before receipt',async()=>{
 const x=stage();
 const receipt=await sequenceRecurringCloudflareProd(x.input);
 assert.equal(receipt.workerVersion,next);assert.equal(receipt.aggregateCore,core);assert.equal(receipt.partitionRoot,partition);
 assert.deepEqual(x.calls,['upload','promote','smoke','rollback-proof']);
});
test('foreign scope or stale evidence stop before upload; changed ledger or proof after upload stop before traffic',async()=>{
 for(const [options,expected] of [[{unsafe:{dev:{...proof.dev,target:'prod'}}},[]],[{unsafe:{prod:{...proof.prod,reproRunId:'999'}}},[]],
  [{unsafe:{devCompleted:at-46*60_000}},[]],[{ledgerDrift:true},['upload']],[{staleAfterUpload:true},['upload']],
  [{unhealthy:true},['upload','promote','smoke']]]){
  const x=stage(options);
  await assert.rejects(sequenceRecurringCloudflareProd(x.input));
  assert.deepEqual(x.calls,expected);
 }
});
test('controller must be exact workflow/master/owner first-attempt',()=>{
 const e={GITHUB_REPOSITORY:'EwertonMendes/roteiva-deploy',GITHUB_REPOSITORY_ID:'1469367994',GITHUB_ACTOR_ID:'33728924',
   GITHUB_ACTOR:'EwertonMendes',GITHUB_TRIGGERING_ACTOR:'EwertonMendes',GITHUB_REF:'refs/heads/master',
   GITHUB_EVENT_NAME:'workflow_dispatch',GITHUB_RUN_ATTEMPT:'1',GITHUB_SHA:master,GITHUB_WORKFLOW_SHA:master,EXPECTED_CONTROLLER_SHA:master,
   GITHUB_WORKFLOW_REF:'EwertonMendes/roteiva-deploy/.github/workflows/web-cloudflare-current-master-prod.yml@refs/heads/master',
   RELEASE_TARGET:'prod',CONFIRMATION:'PUBLICAR ROTEIVA WEB PROD PRESERVANDO MCP',SOURCE_SHA:source,PREVIOUS_PROD_WORKER:before,
   SOURCE_CI_RUN_ID:run,SOURCE_CI_ATTEMPT:'1',ADMISSION_RUN_ID:'49160302794',REPRO_RUN_ID:repro,DEV_ACCEPT_RUN_ID:'49151612516'};
 checkRecurringWriterContext(e);
 for(const x of [{GITHUB_REF:'refs/heads/draft'},{EXPECTED_CONTROLLER_SHA:'9'.repeat(40)},{GITHUB_RUN_ATTEMPT:'2'},
   {GITHUB_ACTOR_ID:'99'},{GITHUB_WORKFLOW_REF:e.GITHUB_WORKFLOW_REF.replace('prod.yml','fake.yml')},{RELEASE_TARGET:'dev'}])
  assert.throws(()=>checkRecurringWriterContext({...e,...x}));
});

import {credentialedAppConfig} from './web-cloudflare-recurring-prod.mjs';
import {inspectRecurringCfProduction,validateRecurringWriterMarker} from './observe-web-cloudflare-recurring-prod.mjs';
test('privileged config carries only the approved PROD section, never dynamic commands or asset paths',()=>{
 const prod={name:'roteiva-api-prod',account_id:'836f81609b80e6b75be8e33d80c59dd5',vars:{ENVIRONMENT:'prod'}};
 const staged={main:'worker.js',compatibility_date:'2026-10-17',env:{prod,dev:{build:{command:'synthetic-denied'}}}};
 assert.deepEqual(credentialedAppConfig(staged).env,{prod});
 for(const patch of [{build:{command:'synthetic-denied'}},{assets:{directory:'/internal'}},{main:'another.js'}]){
  assert.throws(()=>credentialedAppConfig({...staged,...patch}));
  assert.throws(()=>credentialedAppConfig({...staged,env:{prod:{...prod,...patch,name:'foreign'}}}));
 }
 assert.throws(()=>credentialedAppConfig({...staged,env:{prod:{...prod,build:{command:'synthetic-denied'}}}}));
});
test('observer binds exact recurring writer JSON; old trial identity and extra fields cannot count',()=>{
 const expected=proof.prod;
 const marker={schema:1,controllerSha:master,sourceSha:source,sourceCiRunId:run,target:'prod',
  reproRunId:repro,partitionRoot:partition,aggregateCore:core,workerVersion:next};
 assert.equal(validateRecurringWriterMarker(marker,expected),next);
 for(const tampered of [{sourceSha:'f4d1ba0882de987ff38a9bd79253f34e54638c5b'},
  {target:'dev'},{workerVersion:'raw'},{newField:'no'},{reproRunId:'49137130383'}])
  assert.throws(()=>validateRecurringWriterMarker({...marker,...tampered},expected));
});

test('independent observation checks live and retained Worker, unchanged runtime/MCP and canonical ledger',async()=>{
 const issuer='roteiva-mcp-issuer-prod',mcp='roteiva-mcp-prod', app='roteiva-api-prod';
 const issuerId='c65f5654-a102-4845-8442-69d993dfb6f2',mcpId='eef2ef91-7208-4708-a165-4bcabc2c0d33';
 const db='082ca9da-af45-4162-a581-ed2c8c1938cb';
 const migration='0001_fixture.sql';
 let ledgerReads=0;
 const exactBindings=[
  {name:'CONNECT_PROJECT_RENEWAL_DB',type:'d1',id:'ea4637b0-5021-4f3e-9d8b-39c44366d30d'},
  {name:'DB',type:'d1',id:db},
  {name:'CONNECT_FULL_ISSUER',type:'service',service:issuer,entrypoint:'ConnectTechnicalFullIssuer',environment:'production'},
  ...Object.entries({ENVIRONMENT:'prod',FIREBASE_PROJECT_ID:'roteiva-web-prod',ROTEIVA_MCP_ENABLED:'true',CONNECT_FULL_RENEWAL_ENABLED:'true'})
   .map(([name,text])=>({name,text,type:'plain_text'})),
 ];
 const mk=(different=false,wrongLedger=false)=>async path=>{
  if(path.endsWith('/scripts/'+app+'/deployments'))return {deployments:[active(last,next),active(first,before)]};
  if(path.endsWith('/scripts/'+issuer+'/deployments'))return {deployments:[active(first,issuerId)]};
  if(path.endsWith('/scripts/'+mcp+'/deployments'))return {deployments:[active(first,mcpId)]};
  if(path.endsWith('/scripts/'+app+'/versions/'+next))return {id:next,annotations:{'workers/message':'roteiva-web-prod '+source+' '+core},
   resources:{bindings:exactBindings,script_runtime:{compatibility_date:'2026-10-17'}}};
  if(path.endsWith('/scripts/'+app+'/versions/'+before))return {id:before,
   resources:{bindings:different?exactBindings.slice(1):exactBindings,script_runtime:{compatibility_date:'2026-10-17'}}};
  if(path.endsWith('/workers/domains?service='+app))return [{service:app,hostname:'api.roteiva.com'}];
  if(path.endsWith('/workers/domains?service='+issuer))return [];
  if(path.endsWith('/workers/domains?service='+mcp))return [{service:mcp,hostname:'mcp.roteiva.com'}];
  if(path.endsWith('/scripts/'+mcp+'/schedules'))return {schedules:[{cron:'17 3 * * *'}]};
  if(path.endsWith('/d1/database/'+db+'/query')){ledgerReads++;return [{name:wrongLedger?'0002_mismatch.sql':migration}];}
  assert.fail('Unexpected provider read');
 };
 const read=mk();
 const input={current:next,previous:before,readCurrent:read,readPrevious:read,expected:proof.prod,
  source:[{name:migration,type:'file'}],publicGet:async url=>url.endsWith('/health')?{status:'ok',environment:'prod'}:{resource:'https://mcp.roteiva.com/mcp'}};
 assert.match(await inspectRecurringCfProduction(input),/^[a-f0-9]{64}$/); assert.equal(ledgerReads,2);
 await assert.rejects(inspectRecurringCfProduction({...input,readPrevious:mk(true)}),/bindings changed/);
 await assert.rejects(inspectRecurringCfProduction({...input,readCurrent:mk(false,true)}),/D1 ledger differs/);
});
