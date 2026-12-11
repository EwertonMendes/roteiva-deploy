import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmdirSync,unlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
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

function deploy({config,entry,api=false,values}) {
 const runnerEnv=Object.fromEntries(Object.entries(process.env).filter(([name])=>!name.startsWith('ROTEIVA_MCP_')));
 const args=[resolve('api/node_modules/wrangler/bin/wrangler.js'),'deploy',entry,'--config',config,'--no-bundle'];
 if(api)args.push('--env','prod');
 let file,directory;
 try{
   if(values){
    directory=mkdtempSync(join(tmpdir(),'roteiva-mcp-private-'));
    file=join(directory,'credentials.json');
    writeFileSync(file,JSON.stringify(values),{mode:0o600,flag:'wx'});
    args.push('--secrets-file',file);
   }
   const child=spawnSync(process.execPath,args,{env:runnerEnv,stdio:['ignore','ignore','ignore']});
   assert.equal(child.status,0,'Protected Worker deployment failed; secret output suppressed');
 }finally{if(file)unlinkSync(file);if(directory)rmdirSync(directory);}
}

async function smoke(){
 const health=await fetch(origin+'/health',{redirect:'error',signal:AbortSignal.timeout(12_000)});
 assert.equal(health.status,200);
 assert.equal((await health.json()).status,'ok');
 const metadata=await fetch(origin+'/.well-known/oauth-protected-resource/mcp',{redirect:'error',signal:AbortSignal.timeout(12_000)});
 assert.equal(metadata.status,200);
 const info=await metadata.json();
 assert.equal(info.resource,origin+'/mcp');
 assert.deepEqual(info.authorization_servers,[origin]);
 const result=await fetch(origin+'/mcp',{method:'POST',headers:{'Content-Type':'application/json','Accept':'application/json, text/event-stream'},
  body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/list',params:{}}),redirect:'error',signal:AbortSignal.timeout(12_000)});
 await result.body?.cancel();
 assert.equal(result.status,401,'MCP must reject requests without authenticated OAuth');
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
  console.log('MCP stage, production credentials and release intent verified.');
  return;
 }
 await guardCloudflare(env);
 const values=activationSecrets(phase,env);
 if(phase==='api')deploy({config:'api/wrangler.jsonc',entry:'api/worker.js',api:true,values});
 else {
  deploy({config:'mcp/issuer.wrangler.jsonc',entry:'mcp/issuer.worker.js'});
  deploy({config:'mcp/server.wrangler.jsonc',entry:'mcp/server.worker.js',values});
  for(let i=0;i<12;i++){
    try{await smoke();console.log('Production MCP published; public discovery and authentication enforcement verified.');return;}catch(e){
      if(i===11)throw new Error('The new production MCP did not pass its HTTPS authentication smoke; verify deployment and DNS status.');
      await new Promise(resolve=>setTimeout(resolve,12000));
    }
  }
 }
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)main().catch(e=>{console.error(e.message);process.exitCode=1;});
