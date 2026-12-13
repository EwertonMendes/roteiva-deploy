import test from 'node:test';
import assert from 'node:assert/strict';
import {ACCOUNT,APP,ISSUER,MCP,PREVIOUS,productionTag} from './verify-web-prod-preservation.mjs';
import {DB,reportLedger,prodObserveClient,inspectProdRuntime} from './observe-web-cloudflare-prod.mjs';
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
function fixture({badAnno=false,vary=false}={}){
  const version='2c2aba9a-ed5b-4764-a229-f257dcab1900';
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
      return {deployments:[{versions:[{version_id:id,percentage:vary&&reads>1?99:100}]}]};
    }
    return {id:version,annotations:{'workers/message':badAnno?'wrong':productionTag()},resources:{bindings}};
  };
  return {read,version,candidate:true,source:files,publicGet:async url=>url.endsWith('/health')?
    {status:'ok',environment:'prod'}:{resource:'https://mcp.roteiva.com/mcp'}};
}
test('verifies canonical PROD identity twice, rejects wrong annotation and newly split traffic',async()=>{
  assert.equal(await inspectProdRuntime(fixture()),reportLedger(files,rows));
  await assert.rejects(()=>inspectProdRuntime(fixture({badAnno:true})));
  await assert.rejects(()=>inspectProdRuntime(fixture({vary:true})),/Active Worker/);
});
