import assert from 'node:assert/strict';
import test from 'node:test';
import { dockerArgs, publicBuildEnv, verifyProdActivationShape, PROD_PILOT } from './prepare-web-prod-direct.mjs';

const key='AIza'+'example'.repeat(5);
const cfg={PROD_FIREBASE_KEY:key, PRODUCTION_BILLING_ENABLED:'false',
  PRODUCTION_BILLING_CHECKOUT_ENABLED:'false', PRODUCTION_BILLING_PIX_ENABLED:'false',
  PRODUCTION_BILLING_PUBLIC_ROLLOUT_ENABLED:'false', CLOUDFLARE_API_TOKEN:'FORBIDDEN', ACTIONS_ID_TOKEN_REQUEST_TOKEN:'FORBIDDEN'};
const d1='ea4637b0-5021-4f3e-9d8b-39c44366d30d';
const app={binding:'DB',database_name:'roteiva-drive-prod',database_id:'082ca9da-af45-4162-a581-ed2c8c1938cb'};
const connector={binding:'CONNECT_PROJECT_RENEWAL_DB',database_name:'roteiva-mcp-prod',database_id:d1};
const workers=s=>({name:s,workers_dev:false,preview_urls:false,vars:{ENVIRONMENT:'prod',ROTEIVA_MCP_ENABLED:'true'}});
const active=()=>({profile:'active-mcp-candidate',
  web:{environment:'prod',projectId:'roteiva-web-prod',apiOrigin:'https://api.roteiva.com',mcpEnabled:true},
  api:{name:'roteiva-api-prod',account_id:'836f81609b80e6b75be8e33d80c59dd5',
    vars:{ROTEIVA_MCP_ENABLED:'true',CONNECT_FULL_RENEWAL_ENABLED:'true'},
    d1_databases:[app,connector], services:[{binding:'CONNECT_FULL_ISSUER',service:'roteiva-mcp-issuer-prod',entrypoint:'ConnectTechnicalFullIssuer'}]},
  issuer:workers('roteiva-mcp-issuer-prod'),
  server:{...workers('roteiva-mcp-prod'),routes:[{pattern:'mcp.roteiva.com',custom_domain:true}],
    d1_databases:[{...connector,binding:'MCP_DB'}],
    services:[{binding:'ROTEIVA_API_SERVICE',service:'roteiva-api-prod'},
      {binding:'ROTEIVA_GRANT_AUTHORITY',service:'roteiva-api-prod',entrypoint:'RoteivaConnectFullRenewal'}]},
});

test('only active candidate can set MCP capability, never any provider authority',()=>{
  assert.equal(publicBuildEnv(cfg,'default-parity').VITE_ROTEIVA_MCP_ENABLED,undefined);
  assert.equal(publicBuildEnv(cfg,'active-mcp-candidate').VITE_ROTEIVA_MCP_ENABLED,'true');
  assert.equal(publicBuildEnv(cfg,'active-mcp-candidate').GITHUB_SHA,PROD_PILOT.sha);
  const a=dockerArgs({kind:'compile',data:'/tmp/private/source',cache:'/tmp/private/cache',uid:1001,gid:1001,
    env:cfg,profile:'active-mcp-candidate'});
  assert.ok(a.includes('--network=none')); assert.ok(a.includes('--read-only'));
  assert.doesNotMatch(a.join(' '),/FORBIDDEN|docker\.sock|ID_TOKEN|CLOUDFLARE_API_TOKEN/);
  assert.match(a.at(-1),/intl|stage-institutional-hosting/);
  assert.match(a.at(-1),/build:prod/);
  assert.match(a.at(-1),/--config wrangler.jsonc --dry-run/);
});
test('active candidate preserves exact app Worker and connector Worker identities and surfaces',()=>{
  const a=active();
  assert.doesNotThrow(()=>verifyProdActivationShape(a));
  for(const change of [
    a=>delete a.web.mcpEnabled,
    a=>a.api.vars.CONNECT_FULL_RENEWAL_ENABLED='false',
    a=>a.api.services[0].entrypoint='wrong',
    a=>a.api.d1_databases=[app],
    a=>a.issuer.preview_urls=true,
    a=>a.issuer.routes=['other.example'],
    a=>a.server.d1_databases[0].database_id=app.database_id,
    a=>a.server.routes[0].pattern='prod.example',
  ]){
    const modified=structuredClone(a);
    change(modified);
    assert.throws(()=>verifyProdActivationShape(modified));
  }
});
test('default inactive rehearsal cannot substitute for an active candidate',()=>{
  const a=active(); a.profile='default-parity';
  assert.throws(()=>verifyProdActivationShape(a));
  delete a.web.mcpEnabled; delete a.api.vars.ROTEIVA_MCP_ENABLED; delete a.api.vars.CONNECT_FULL_RENEWAL_ENABLED;
  a.api.d1_databases=[app]; a.api.services=[]; a.issuer.vars.ROTEIVA_MCP_ENABLED='false'; a.server.vars.ROTEIVA_MCP_ENABLED='false';
  delete a.server.routes;
  assert.doesNotThrow(()=>verifyProdActivationShape(a));
  a.profile='active-mcp-candidate'; assert.throws(()=>verifyProdActivationShape(a));
});
