import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {prepareRetention,verifyRetentionSchedule,mcpRetentionCron,mcpRetentionBinding} from './prod-mcp-retention.mjs';

const id='ea4637b0-5021-4f3e-9d8b-39c44366d30d';
function fixture(t,{scheduled=[],mode='enable',env='prod',marker='prod',capability='false'}={}){
 const sql=new DatabaseSync(':memory:');t.after(()=>sql.close());
 sql.exec(`CREATE TABLE mcp_deployment_identity(id INTEGER PRIMARY KEY,environment TEXT,firebase_project TEXT,mcp_origin TEXT);
 INSERT INTO mcp_deployment_identity VALUES(1,'${marker}','roteiva-web-prod','https://mcp.roteiva.com');
 CREATE TABLE connect_oauth_families_v2(revoked_at INTEGER); CREATE TABLE connect_full_consents_dev_v1(revoked_at INTEGER);
 CREATE TABLE unrelated(kept TEXT); INSERT INTO unrelated VALUES('untouched');`);
 const db={database_name:'roteiva-mcp-prod',database_id:id};
 const configs={api:{triggers:{crons:['0 0 * * *']},d1_databases:[{binding:'DB',database_id:'app-db'},{...db,binding:'CONNECT_PROJECT_RENEWAL_DB'}]},
  server:{name:'roteiva-mcp-prod',vars:{ROTEIVA_MCP_ENABLED:'true',[mcpRetentionBinding]:capability},d1_databases:[{...db,binding:'MCP_DB'}]},issuer:{vars:{}}};
 const vars={RELEASE_TARGET:env,MCP_ACTIVATE:'true',MCP_RETENTION:mode,CLOUDFLARE_ACCOUNT_ID:'a'.repeat(32),
  CLOUDFLARE_API_TOKEN:'fixture',CLOUDFLARE_D1_DATABASE_ID:'app-db'};
 const calls=[],runtime={flag:scheduled.length>0?'true':'false'};
 const updated=()=>sql.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE name LIKE 'connect%retention%'").get().n;
 const fetcher=async(url,o)=>{
  assert.ok(url.startsWith('https://api.cloudflare.com/client/v4/accounts/'+'a'.repeat(32)));
  assert.equal(o.redirect,'error');
  calls.push([url,o.method]);
  if(url.endsWith('/workers/scripts/roteiva-mcp-prod/schedules')){
   assert.equal(o.method,'GET');return Response.json({success:true,result:{schedules:scheduled.map(cron=>({cron}))}});
  }
  if(url.endsWith('/workers/scripts/roteiva-mcp-prod/settings')){
   assert.equal(o.method,'GET');return Response.json({success:true,result:{bindings:[{name:mcpRetentionBinding,type:'plain_text',text:runtime.flag}]}});
  }
  assert.ok(url.endsWith('/d1/database/'+id+'/query'));assert.equal(o.method,'POST');
  const q=JSON.parse(o.body).sql;
  assert.match(q,/^(?:SELECT |CREATE (?:INDEX|TABLE) IF NOT EXISTS connect_)/);
  const stmt=sql.prepare(q);
  const results=q.startsWith('SELECT ')?stmt.all():(stmt.run(),[]);
  return Response.json({success:true,result:[{success:true,results}]});
 };
 const plan=apply=>prepareRetention(vars,configs,{apply,fetcher});
 return {vars,configs,plan,calls,updated,sql,fetcher,scheduled,runtime};
}
test('preflight is read-only, protected activation applies just the idempotent dedicated schema and exact server cron',async t=>{
 const x=fixture(t);
 const pre=await x.plan(false);
 assert.equal(pre.enabled,true);assert.equal(x.updated(),0);
 const cfg=await x.plan(true);assert.deepEqual(cfg.server.triggers,{crons:[mcpRetentionCron]});
 assert.equal(cfg.server.vars[mcpRetentionBinding],'true');
 assert.equal(x.configs.server.vars[mcpRetentionBinding],'false');
 assert.equal(x.updated(),3);assert.deepEqual(await x.plan(true),cfg);assert.equal(x.updated(),3);
 assert.equal(x.sql.prepare('SELECT kept FROM unrelated').get().kept,'untouched');
});
test('preserve keeps an exact existing schedule, pause removes cron/config without submitting any D1 query',async t=>{
 const x=fixture(t,{scheduled:[mcpRetentionCron],mode:'preserve'});
 assert.equal((await x.plan(false)).enabled,true);
 x.vars.MCP_RETENTION='pause';const before=x.calls.length;
 const paused=await x.plan(true);
 assert.equal(paused.enabled,false);assert.deepEqual(paused.server.triggers,{crons:[]});
 assert.equal(paused.server.vars[mcpRetentionBinding],'false');assert.equal(x.updated(),0);
 assert.deepEqual(x.calls.slice(before).map(([,method])=>method),['GET']);
 const fresh=fixture(t,{mode:'preserve'});assert.equal((await fresh.plan(false)).enabled,false);
});
test('refuse old artifacts, wrong stores, unsafe schedules, enabled package flags and other endpoints',async t=>{
 for(const options of [{env:'dev'},{marker:'dev'},{capability:null},{capability:'true'},{scheduled:['0 0 * * *']}]) {
  const x=fixture(t,options);await assert.rejects(x.plan(true));assert.equal(x.updated(),0);
 }
 const wrong=fixture(t);wrong.configs.server.d1_databases[0].database_id='app-db';await assert.rejects(wrong.plan(true));
 const issuer=fixture(t);issuer.configs.issuer.triggers={crons:[mcpRetentionCron]};await assert.rejects(issuer.plan(true));
 const old=fixture(t,{scheduled:[mcpRetentionCron],mode:'pause'});delete old.configs.server.vars[mcpRetentionBinding];
 assert.equal((await old.plan(true)).enabled,false);
});
test('verify live schedule without mutation; bounded convergence fails closed',async t=>{
 const x=fixture(t,{scheduled:[mcpRetentionCron]});
 await verifyRetentionSchedule(x.vars,true,{fetcher:x.fetcher,attempts:1});
 await assert.rejects(verifyRetentionSchedule(x.vars,false,{fetcher:x.fetcher,attempts:1}),/did not converge/);
 x.runtime.flag='false';await assert.rejects(verifyRetentionSchedule(x.vars,true,{fetcher:x.fetcher,attempts:1}),/did not converge/);
 x.scheduled.length=0;await verifyRetentionSchedule(x.vars,false,{fetcher:x.fetcher,attempts:1});
 assert.ok(x.calls.every(([,method])=>method==='GET'));
});

