import assert from 'node:assert/strict';
import test from 'node:test';
import {verifyMcpActivationIntent} from './verify-mcp-activation.mjs';
import {activationSecrets} from './publish-active-mcp.mjs';
const input=()=>{
 const common={workers_dev:false,preview_urls:false,vars:{ENVIRONMENT:'prod',ROTEIVA_MCP_ENABLED:'true'}};
 return {target:'prod',activate:true,identity:{environment:'prod',projectId:'roteiva-web-prod',mcpEnabled:true},
   api:{name:'roteiva-api-prod',vars:{ROTEIVA_MCP_ENABLED:'true',CONNECT_FULL_RENEWAL_ENABLED:'true'}},
   issuer:{...structuredClone(common),name:'roteiva-mcp-issuer-prod',main:'issuer.worker.js'},
   server:{...structuredClone(common),name:'roteiva-mcp-prod',main:'server.worker.js',routes:[{pattern:'mcp.roteiva.com',custom_domain:true}]}};
};
test('requires explicit opt-in for a complete active artifact, rejects half active configuration',()=>{
 verifyMcpActivationIntent(input());
 for(const change of [
   o=>o.activate=false,o=>o.identity.mcpEnabled=false,o=>o.target='dev',o=>o.api.vars.CONNECT_FULL_RENEWAL_ENABLED='false',
   o=>o.issuer.routes=[],o=>o.server.routes[0].pattern='app.roteiva.com',o=>o.server.preview_urls=true
 ]){
   const o=input();change(o);assert.throws(()=>verifyMcpActivationIntent(o));
 }
 assert.doesNotThrow(()=>verifyMcpActivationIntent({target:'prod',activate:false,identity:{environment:'prod'},api:{vars:{}}}));
});
test('routes only the exact credentials to the corresponding release step',()=>{
 const x={
   ROTEIVA_MCP_IDENTITY_READER_JSON:JSON.stringify({type:'service_account',project_id:'roteiva-web-prod',client_email:'roteiva-mcp-identity-reader@roteiva-web-prod.iam.gserviceaccount.com',private_key:'fixture'}),
   ROTEIVA_MCP_OAUTH_CLIENT_SECRET:'x'.repeat(40),
   ROTEIVA_MCP_FIREBASE_API_KEY:'AIza'+'a'.repeat(35),
   ROTEIVA_MCP_ACTOR_SIGNER_JSON:'never forwarded'
 };
 assert.deepEqual(Object.keys(activationSecrets('api',x)).sort(),['CONNECT_DELETE_FIREBASE_API_KEY','CONNECT_PROJECT_IDENTITY_READER_JSON']);
 assert.deepEqual(Object.keys(activationSecrets('endpoints',x)),['OAUTH_CLIENT_SECRET']);
 assert.throws(()=>activationSecrets('api',{...x,ROTEIVA_MCP_IDENTITY_READER_JSON:x.ROTEIVA_MCP_IDENTITY_READER_JSON.replaceAll('prod','dev')}));
 assert.throws(()=>activationSecrets('endpoints',{}));
});
