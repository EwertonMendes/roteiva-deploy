import assert from 'node:assert/strict';

export const mcpRetentionCron='17 3 * * *';
export const mcpRetentionBinding='MCP_SESSION_RETENTION_ENABLED';
const databaseId='ea4637b0-5021-4f3e-9d8b-39c44366d30d';
const serverName='roteiva-mcp-prod';
const schedulePath='/workers/scripts/'+serverName+'/schedules';
const settingsPath='/workers/scripts/'+serverName+'/settings';
const d1Path='/d1/database/'+databaseId+'/query';
const marker={environment:'prod',firebase_project:'roteiva-web-prod',mcp_origin:'https://mcp.roteiva.com'};
// The only write statements allowed. Must match web integrations/mcp/dev/retention-schema.sql.
const schema=[
 'CREATE INDEX IF NOT EXISTS connect_oauth_revoked_retention_v1 ON connect_oauth_families_v2(revoked_at) WHERE revoked_at IS NOT NULL',
 'CREATE INDEX IF NOT EXISTS connect_full_revoked_retention_v1 ON connect_full_consents_dev_v1(revoked_at) WHERE revoked_at IS NOT NULL',
 'CREATE TABLE IF NOT EXISTS connect_full_retention_retry_v1 (family TEXT PRIMARY KEY, retry_after INTEGER NOT NULL)'
];
const objects=['connect_full_retention_retry_v1','connect_full_revoked_retention_v1','connect_oauth_revoked_retention_v1'];

function cloudflare(env,fetcher=fetch){
 assert.match(env.CLOUDFLARE_ACCOUNT_ID??'',/^[a-f0-9]{32}$/);
 assert.ok(env.CLOUDFLARE_API_TOKEN);
 return async (path,sql)=>{
  const res=await fetcher('https://api.cloudflare.com/client/v4/accounts/'+env.CLOUDFLARE_ACCOUNT_ID+path,{
   method:sql===undefined?'GET':'POST',headers:{Authorization:'Bearer '+env.CLOUDFLARE_API_TOKEN,'Content-Type':'application/json'},
   ...(sql===undefined?{}:{body:JSON.stringify({sql})}),redirect:'error',signal:AbortSignal.timeout(15_000)
  });
  assert.ok(res.ok,'MCP retention preflight failed: Cloudflare HTTP '+res.status);
  const body=await res.json();
  assert.equal(body.success,true,'MCP retention preflight failed: Cloudflare response unavailable');
  return body.result;
 };
}
async function schedules(request){
 const cron=(await request(schedulePath))?.schedules;
 assert.ok(Array.isArray(cron),'MCP schedule inventory unavailable');
 const list=cron.map(x=>x.cron);
 assert.ok(list.length===0||list.length===1&&list[0]===mcpRetentionCron,'Unexpected schedule on production MCP; not modifying it');
 return list.length===1;
}
async function d1(request,sql){
 const outcome=await request(d1Path,sql);
 assert.ok(Array.isArray(outcome)&&outcome.length===1&&outcome[0]?.success===true&&Array.isArray(outcome[0]?.results),
  'Production dedicated connector schema query failed');
 return outcome[0].results;
}

export async function prepareRetention(env,configs,{apply=false,fetcher=fetch}={}){
 assert.equal(env.RELEASE_TARGET,'prod');
 assert.equal(env.MCP_ACTIVATE,'true');
 const mode=env.MCP_RETENTION||'preserve';
 assert.ok(['preserve','enable','pause'].includes(mode),'Unsupported MCP retention mode');
 const {server,api,issuer}=configs;
 assert.equal(server?.name,serverName);
 assert.equal(server.vars?.ROTEIVA_MCP_ENABLED,'true');
 assert.ok(!server.triggers&&!issuer.triggers,'Retention must be derived by the protected controller');
 assert.ok(issuer.vars?.[mcpRetentionBinding]===undefined&&api.vars?.[mcpRetentionBinding]===undefined,'Retention belongs only on the MCP server');
 const capability=server.vars?.[mcpRetentionBinding];
 assert.ok(capability===undefined||capability==='false','Released artifact must not enable retention');
 const request=cloudflare(env,fetcher), currently=await schedules(request);
 const enable=mode==='enable'||mode==='preserve'&&currently;
 if(enable){
  assert.equal(capability,'false','Exact retained-session capability is absent from this artifact; use explicit pause for older rollback');
  assert.deepEqual(server.d1_databases,[{binding:'MCP_DB',database_name:serverName,database_id:databaseId}]);
  assert.deepEqual(api.d1_databases?.filter(x=>x.database_id===databaseId),[
    {binding:'CONNECT_PROJECT_RENEWAL_DB',database_name:serverName,database_id:databaseId}
  ]);
  assert.notEqual(env.CLOUDFLARE_D1_DATABASE_ID,databaseId,'Application D1 must not be the connector database');
  assert.deepEqual(await d1(request,'SELECT environment,firebase_project,mcp_origin FROM mcp_deployment_identity WHERE id=1'),[marker]);
  if(apply){
   for(const sql of schema)await d1(request,sql);
   const names=await d1(request,"SELECT name FROM sqlite_schema WHERE name IN ('"+objects.join("','")+"') ORDER BY name");
   assert.deepEqual(names,objects.map(name=>({name})),'Required retention schema could not be verified');
  }
 }
 const vars={...server.vars,...(capability==='false'?{[mcpRetentionBinding]:String(enable)}:{})};
 return {enabled:enable,server:{...server,vars,triggers:{crons:enable?[mcpRetentionCron]:[]}}};
}

export async function verifyRetentionSchedule(env,enabled,{fetcher=fetch,pause=ms=>new Promise(resolve=>setTimeout(resolve,ms)),attempts=16}={}){
 const request=cloudflare(env,fetcher);
 for(let i=0;i<attempts;i++){
  if(await schedules(request)===enabled){
   const bindings=(await request(settingsPath))?.bindings;
   assert.ok(Array.isArray(bindings),'Active MCP settings unavailable');
   const flag=bindings.filter(x=>x.name===mcpRetentionBinding);
   if(enabled===false&&flag.length===0||flag.length===1&&flag[0].type==='plain_text'&&flag[0].text===String(enabled))return;
  }
  if(i+1<attempts)await pause(20_000);
 }
 throw new Error('Production dedicated MCP cron or active flag did not converge to the reviewed setting');
}

