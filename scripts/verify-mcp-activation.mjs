import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';

export function verifyMcpActivationIntent({target,activate,identity,api,issuer,server}) {
 assert.ok(typeof activate==='boolean');
 assert.equal(identity?.mcpEnabled===true,activate,'Production MCP build and explicit activation intent must match');
 if(!activate){
  assert.ok(api?.vars?.ROTEIVA_MCP_ENABLED!=='true'&&api?.vars?.CONNECT_FULL_RENEWAL_ENABLED!=='true','Ordinary releases cannot activate MCP');
  assert.ok(!issuer&&!server||issuer?.vars?.ROTEIVA_MCP_ENABLED==='false'&&server?.vars?.ROTEIVA_MCP_ENABLED==='false'&&!issuer.routes&&!server.routes,
    'Ordinary releases cannot route or activate an MCP Worker');
  return;
 }
 assert.equal(target,'prod');
 assert.equal(identity.environment,'prod');
 assert.equal(identity.projectId,'roteiva-web-prod');
 assert.equal(api?.name,'roteiva-api-prod');
 assert.equal(api.vars?.ROTEIVA_MCP_ENABLED,'true');
 assert.equal(api.vars?.CONNECT_FULL_RENEWAL_ENABLED,'true');
 assert.equal(issuer?.name,'roteiva-mcp-issuer-prod');
 assert.equal(issuer.main,'issuer.worker.js');
 assert.equal(server?.name,'roteiva-mcp-prod');
 assert.equal(server.main,'server.worker.js');
 for(const cfg of [issuer,server]){
   assert.equal(cfg.workers_dev,false);
   assert.equal(cfg.preview_urls,false);
   assert.equal(cfg.vars?.ROTEIVA_MCP_ENABLED,'true');
   assert.equal(cfg.vars?.ENVIRONMENT,'prod');
   assert.ok(!cfg.route&&!cfg.triggers&&!cfg.assets&&!cfg.env);
 }
 assert.ok(!issuer.routes);
 assert.deepEqual(server.routes,[{pattern:'mcp.roteiva.com',custom_domain:true}]);
}

export function readMcpConfigs(directory,{optional=false}={}) {
 const read=name=>{
   try{return JSON.parse(readFileSync(join(directory,name),'utf8'));}
   catch(e){if(optional&&e.code==='ENOENT')return undefined;throw e;}
 };
 return {api:read('api/wrangler.jsonc')?.env?.prod,issuer:read('mcp/issuer.wrangler.jsonc'),server:read('mcp/server.wrangler.jsonc')};
}
