import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmdirSync,unlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {prepareRetention,verifyRetentionSchedule} from './prod-mcp-retention.mjs';
import {readMcpConfigs,verifyMcpActivationIntent} from './verify-mcp-activation.mjs';

const origin='https://mcp.roteiva.com';
const issuerName='roteiva-mcp-issuer-prod',serverName='roteiva-mcp-prod';
const apiName='roteiva-api-prod';
const expectedWorkerSecrets={
 [issuerName]:['ROTEIVA_ACTOR_SIGNER_JSON','ROTEIVA_PROJECTOR_JSON','FIREBASE_API_KEY'],
 [serverName]:['MCP_ENCRYPTION_KEY','FIREBASE_API_KEY']
};

export function activationSecrets(phase,env) {
 if(phase==='preflight')return {};
 if(phase==='endpoints'){
  const oauth=env.ROTEIVA_MCP_OAUTH_CLIENT_SECRET?.trim();
  assert.match(oauth??'',/^[A-Za-z0-9_-]{32,200}$/,'The production OAuth client secret is unavailable');
  return {OAUTH_CLIENT_SECRET:oauth};
 }
 assert.equal(phase,'api');
 let raw=env.ROTEIVA_MCP_IDENTITY_READER_JSON;
 let reader;
 try{reader=JSON.parse(raw);}catch{throw new Error('The production identity reader secret is unavailable');}
 assert.ok(reader.type==='service_account'&&reader.project_id==='roteiva-web-prod'&&
   reader.client_email==='roteiva-mcp-identity-reader@roteiva-web-prod.iam.gserviceaccount.com'&&
   typeof reader.private_key==='string','Invalid production reader identity');
 const key=env.ROTEIVA_MCP_FIREBASE_API_KEY?.trim();
 assert.match(key??'',/^AIza[A-Za-z0-9_-]{30,}$/,'Production Firebase Web configuration is unavailable');
 return {CONNECT_PROJECT_IDENTITY_READER_JSON:raw,CONNECT_DELETE_FIREBASE_API_KEY:key};
}

async function guardCloudflare(env,{mustNotBePublic=false}={}) {
 const base='https://api.cloudflare.com/client/v4/accounts/'+env.CLOUDFLARE_ACCOUNT_ID;
 const get=async p=>{
  const response=await fetch(base+p,{headers:{Authorization:'Bearer '+env.CLOUDFLARE_API_TOKEN},redirect:'error',signal:AbortSignal.timeout(15_000)});
  assert.ok(response.ok,'Production Worker inventory unavailable: HTTP '+response.status);
  const result=await response.json();
  assert.equal(result.success,true);
  assert.ok(Array.isArray(result.result)&&(!result.result_info?.total_pages||result.result_info.total_pages===1),'Incomplete Worker inventory');
  return result.result;
 };
 const [domains,scripts]=await Promise.all([get('/workers/domains'),get('/workers/scripts')]);
 const publicDomains=domains.filter(d=>d.hostname==='mcp.roteiva.com'||d.service===issuerName||d.service===serverName);
 assert.ok(publicDomains.every(d=>!mustNotBePublic&&d.hostname==='mcp.roteiva.com'&&d.service===serverName),'Unexpected existing MCP domain or Worker');
 for(const name of [apiName,issuerName,serverName])assert.ok(scripts.some(x=>x.id===name),'A protected production Worker was not staged');
 await Promise.all(Object.entries(expectedWorkerSecrets).map(async([name,required])=>{
  const seen=new Set((await get('/workers/scripts/'+name+'/secrets')).map(x=>x.name));
  assert.ok(required.every(key=>seen.has(key)),'The staged production Worker lacks its protected credentials');
 }));
}

function deploy({config,entry,api=false,values,reviewedServer}) {
 const runnerEnv=Object.fromEntries(Object.entries(process.env).filter(([name])=>!name.startsWith('ROTEIVA_MCP_')));
 const args=[resolve('api/node_modules/wrangler/bin/wrangler.js'),'deploy',entry,'--config',config,'--no-bundle'];
 if(api)args.push('--env','prod');
 let file,directory,serverConfig;
 try{
   if(values){
    directory=mkdtempSync(join(tmpdir(),'roteiva-mcp-private-'));
    file=join(directory,'credentials.json');
    writeFileSync(file,JSON.stringify(values),{mode:0o600,flag:'wx'});
    args.push('--secrets-file',file);
   }
   if(reviewedServer){
     if(config!=='mcp/server.wrangler.jsonc'||entry!=='mcp/server.worker.js'||api)throw new Error('Unexpected retention deployment destination');
     // Keep the derived file beside its reviewed entrypoint so relative paths
     // never resolve outside the sealed package.
     serverConfig=resolve('mcp/.protected-retention.wrangler.jsonc');
     writeFileSync(serverConfig,JSON.stringify(reviewedServer),{mode:0o600,flag:'wx'});
     args[args.indexOf('--config')+1]=serverConfig;
   }
   const child=spawnSync(process.execPath,args,{env:runnerEnv,stdio:['ignore','ignore','ignore']});
   assert.equal(child.status,0,'Protected Worker deployment failed; secret output suppressed');
 }finally{if(serverConfig)unlinkSync(serverConfig);if(file)unlinkSync(file);if(directory)rmdirSync(directory);}
}

export async function smoke(fetcher=fetch){
 const request=(path,init={})=>fetcher(origin+path,{...init,redirect:'error',signal:AbortSignal.timeout(12_000)});
 const health=await request('/health');
 assert.equal(health.status,200);
 assert.equal((await health.json()).status,'ok');
 const metadata=await request('/.well-known/oauth-protected-resource/mcp');
 assert.equal(metadata.status,200);
 const info=await metadata.json();
 assert.equal(info.resource,origin+'/mcp');
 assert.deepEqual(info.authorization_servers,[origin]);
 const rpc=(id,method,params)=>request('/mcp',{method:'POST',headers:{'Content-Type':'application/json','Accept':'application/json, text/event-stream'},
  body:JSON.stringify({jsonrpc:'2.0',id,method,params})});
 const catalog=await rpc(1,'tools/list',{});
 assert.equal(catalog.status,200,'Public MCP discovery must list schemas without account data');
 const tools=(await catalog.json()).result?.tools;
 assert.ok(Array.isArray(tools)&&tools.some(t=>t.name==='list_projects'));
 assert.ok(tools.every(t=>Array.isArray(t.securitySchemes)&&t.securitySchemes.length===1&&t.securitySchemes[0].type==='oauth2'&&
  Array.isArray(t.securitySchemes[0].scopes)&&t.securitySchemes[0].scopes.length>0),'Every discovered production tool must require OAuth');
 const result=await rpc(2,'tools/call',{name:'list_projects',arguments:{}});
 assert.equal(result.status,401,'MCP must reject tool execution without authenticated OAuth');
 assert.match(result.headers.get('WWW-Authenticate')??'',/^Bearer /i);
 assert.ok((result.headers.get('WWW-Authenticate')??'').includes(origin+'/.well-known/oauth-protected-resource/mcp'),'Missing canonical OAuth challenge');
 assert.equal((await result.json()).error,'authentication_required');
}

async function main(){
 const phase=process.argv[2];
 assert.ok(['preflight','api','endpoints'].includes(phase));
 const env=process.env;
 assert.equal(env.RELEASE_TARGET,'prod');
 assert.equal(env.MCP_ACTIVATE,'true');
 assert.match(env.CLOUDFLARE_ACCOUNT_ID??'',/^[a-f0-9]{32}$/);
 assert.ok(env.CLOUDFLARE_API_TOKEN);
 const root=process.cwd();
 const identity=JSON.parse(readFileSync(join(root,'dist/roteiva-build.json'),'utf8'));
 const configs=readMcpConfigs(root);
 verifyMcpActivationIntent({target:'prod',activate:true,identity,...configs});
 assert.equal(configs.api.account_id,env.CLOUDFLARE_ACCOUNT_ID);
 if(phase==='preflight'){
  activationSecrets('api',env);
  activationSecrets('endpoints',env);
  await guardCloudflare(env);
  await prepareRetention(env,configs);
  console.log('MCP stage, production credentials and release intent verified.');
  return;
 }
 await guardCloudflare(env);
 const values=activationSecrets(phase,env);
 if(phase==='api')deploy({config:'api/wrangler.jsonc',entry:'api/worker.js',api:true,values});
 else {
  const retention=await prepareRetention(env,configs,{apply:true});
  if(retention.enabled)console.log('Production connector-only D1 marker and retention schema verified.');
  deploy({config:'mcp/issuer.wrangler.jsonc',entry:'mcp/issuer.worker.js'});
  deploy({config:'mcp/server.wrangler.jsonc',entry:'mcp/server.worker.js',values,reviewedServer:retention.server});
  await verifyRetentionSchedule(env,retention.enabled);
  console.log('Production MCP retention cron and active flag verified: '+(retention.enabled?'enabled':'paused'));
  for(let i=0;i<12;i++){
    try{await smoke();console.log('Production MCP published; public discovery and authentication enforcement verified.');return;}catch(e){
      if(i===11)throw new Error('The new production MCP did not pass its HTTPS authentication smoke; verify deployment and DNS status.');
      await new Promise(resolve=>setTimeout(resolve,12000));
    }
  }
 }
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)main().catch(e=>{console.error(e.message);process.exitCode=1;});
