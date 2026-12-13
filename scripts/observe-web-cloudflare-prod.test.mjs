import test from 'node:test';
import assert from 'node:assert/strict';
import {ACCOUNT,APP,ISSUER,MCP,PREVIOUS,productionTag} from './verify-web-prod-preservation.mjs';
import {DB,reportLedger,prodObserveClient,inspectProdRuntime,RECOVERY,recoverExactPromotion} from './observe-web-cloudflare-prod.mjs';
const root='/client/v4/accounts/'+ACCOUNT, ledger=root+'/d1/database/'+DB+'/query';
const files=[{name:'0001_core.sql',type:'file'},{name:'0002_recent.sql',type:'file'}];
const rows=files.map(({name})=>({name}));
test('exact SQL name set is required; reordered output alone is not drift',()=>{
  assert.equal(reportLedger(files,rows),reportLedger(files,[...rows].reverse()));
  assert.throws(()=>reportLedger(files,[rows[0],rows[0]]));
  assert.throws(()=>reportLedger(files,[rows[0],{name:'0003_other.sql'}]));
  assert.throws(()=>reportLedger(files,[...rows,{name:'0003_extra.sql'}]));
});
test('only exact API paths and one fixed SELECT can carry credentials',async()=>{
  const calls=[];
  const read=prodObserveClient('fixture',PREVIOUS.app,async(url,init)=>{
    calls.push([url,init]);
    return {ok:true,json:async()=>url.endsWith('/query')?{success:true,result:[{success:true,results:rows}]}:{success:true,result:[]}};
  });
  await read(root+'/workers/scripts/'+APP+'/deployments');await read(ledger);
  await assert.rejects(()=>read(root+'/d1/database/wrong/query'));
  await assert.rejects(()=>read(ledger+'?sql=DELETE'));
  await assert.rejects(()=>read(root+'/workers/scripts/'+APP+'/versions/'+PREVIOUS.issuer));
  assert.equal(calls.length,2);assert.equal(calls[0][1].method,'GET');assert.equal(calls[1][1].method,'POST');
  assert.deepEqual(JSON.parse(calls[1][1].body),{sql:'SELECT name FROM d1_migrations ORDER BY name LIMIT 1001',params:[]});
});
function fixture({badAnno=false,vary=false,recovery=false,badOld=false}={}){
  const version=recovery?RECOVERY.version:'2c2aba9a-ed5b-4764-a229-f257dcab1900';
  const bindings=[
    {type:'d1',name:'DB',id:DB},
    {type:'d1',name:'CONNECT_PROJECT_RENEWAL_DB',id:'ea4637b0-5021-4f3e-9d8b-39c44366d30d'},
    {type:'service',name:'CONNECT_FULL_ISSUER',service:ISSUER,entrypoint:'ConnectTechnicalFullIssuer',environment:'production'},
    ...Object.entries({ENVIRONMENT:'prod',FIREBASE_PROJECT_ID:'roteiva-web-prod',ROTEIVA_MCP_ENABLED:'true',CONNECT_FULL_RENEWAL_ENABLED:'true'})
      .map(([name,text])=>({type:'plain_text',name,text})),
  ];
  let reads=0;
  const read=async path=>{
    if(path===ledger)return rows;
    if(path.endsWith('/schedules'))return {schedules:[{cron:'17 3 * * *'}]};
    if(path.includes('/domains?service=')){
      const service=path.split('=').at(-1), hostname={[MCP]:'mcp.roteiva.com',[APP]:'api.roteiva.com'}[service];
      return hostname?[{service,hostname}]:[];
    }
    if(path.endsWith('/deployments')){
      const name=path.split('/').at(-2), id={[APP]:version,[ISSUER]:PREVIOUS.issuer,[MCP]:PREVIOUS.mcp}[name];
      if(name===APP)reads++;
      const current={versions:[{version_id:id,percentage:vary&&reads>1?99:100}]};
      if(recovery&&name===APP)return {deployments:[{...current,id:RECOVERY.deployment,created_on:RECOVERY.deployTime,source:'api',strategy:'percentage'},
        {id:RECOVERY.oldDeployment,versions:[{version_id:PREVIOUS.app,percentage:100}]}]};
      return {deployments:[current]};
    }
    if(recovery&&path.endsWith('/versions/'+PREVIOUS.app))return {id:PREVIOUS.app,resources:{bindings:badOld?bindings.slice(1):bindings,script_runtime:{fixture:true}}};
    return {id:version,metadata:{created_on:RECOVERY.versionTime},annotations:{'workers/message':badAnno?'wrong':productionTag()},resources:{bindings,script_runtime:{fixture:true}}};
  };
  return {read,version,candidate:true,recovery,source:files,publicGet:async url=>url.endsWith('/health')?
    {status:'ok',environment:'prod'}:{resource:'https://mcp.roteiva.com/mcp'}};
}
test('verifies canonical PROD identity twice, rejects wrong annotation and newly split traffic',async()=>{
  assert.equal(await inspectProdRuntime(fixture()),reportLedger(files,rows));
  await assert.rejects(()=>inspectProdRuntime(fixture({badAnno:true})));
  await assert.rejects(()=>inspectProdRuntime(fixture({vary:true})),/Active Worker/);
});

test('only the one immutable failed guarded promotion qualifies for recovery; no invented success',async()=>{
 const wfid=99,repo={id:1469367994},owner={id:33728924};
 const run={id:Number(RECOVERY.run),workflow_id:wfid,repository:repo,head_repository:repo,actor:owner,
   triggering_actor:owner,event:'workflow_dispatch',head_branch:'master',head_sha:RECOVERY.controller,
   status:'completed',conclusion:'failure',run_attempt:1};
 const job={head_sha:RECOVERY.controller,status:'completed',run_attempt:1};
 const writer={...job,id:RECOVERY.job,name:'Publish sealed Cloudflare Web PROD',conclusion:'failure',steps:[
   {name:'Rebuild exact active PROD stage with no provider authority in the candidate',status:'completed',conclusion:'success',completed_at:'2026-12-13T17:26:20Z'},
   {name:'Verify approved D1 ledger, exact live Cloudflare PROD version and Worker health',status:'completed',conclusion:'failure',started_at:'2026-12-13T17:26:21Z',completed_at:'2026-12-13T17:26:45Z'},
 ]};
 const auth={...job,id:RECOVERY.auth,name:'Verify exact active-PROD source and accepted DEV without cloud access',conclusion:'success'};
 const p='/actions/runs/'+RECOVERY.run;
 const api=async k=>({
  '/actions/workflows/web-cloudflare-direct-prod.yml':{id:wfid,path:'.github/workflows/web-cloudflare-direct-prod.yml'},
  [p]:run,[p+'/attempts/1/jobs?per_page=100']:{total_count:2,jobs:[writer,auth]},[p+'/artifacts?per_page=1']:{total_count:0}
 })[k];
 const msg='Cloudflare PROD stopped at approved single-version app traffic promotion; no successful PROD receipt. Check current live state before any separately approved action.';
 const logs=async()=>msg;
 assert.deepEqual(await recoverExactPromotion({api,logs,runId:RECOVERY.run}),{version:RECOVERY.version});
 await assert.rejects(()=>recoverExactPromotion({api,logs,runId:'1'}));
 await assert.rejects(()=>recoverExactPromotion({api,logs:async()=>msg+'\nROTEIVA_WEB_CLOUDFLARE_PROD_V1 fabricated',runId:RECOVERY.run}));
 writer.steps[1].started_at='2026-12-13T17:26:50Z';
 await assert.rejects(()=>recoverExactPromotion({api,logs,runId:RECOVERY.run}),/not attributable/);
});

test('recovery requires continuity of exact predecessor runtime and bindings',async()=>{
 assert.equal(await inspectProdRuntime(fixture({recovery:true})),reportLedger(files,rows));
 await assert.rejects(()=>inspectProdRuntime(fixture({recovery:true,badOld:true})),/bindings changed/);
});
