import test from 'node:test';
import assert from 'node:assert/strict';
import {basename} from 'node:path';
import {stagedMcpWorkers} from './stage-mcp-config.mjs';
import {assertStageRequest,workerSecretPlan} from './publish-staged-mcp.mjs';
import {releaseControlFingerprint} from './verify-release-controls.mjs';

const config=(kind)=>({name:kind==='issuer'?'roteiva-mcp-issuer-prod':'roteiva-mcp-prod',
 main:kind+'.worker.js',workers_dev:false,preview_urls:false,vars:{ENVIRONMENT:'prod',ROTEIVA_MCP_ENABLED:'false'}});
const readFile=(path)=>JSON.stringify(config(basename(path).split('.')[0]));
test('stage accepts exactly a disabled issuer and server',()=>{
  assert.deepEqual(stagedMcpWorkers({releasePath:'artifact',readFile}).map(x=>basename(x.entry)),['issuer.worker.js','server.worker.js']);
  for(const change of [x=>x.vars.ROTEIVA_MCP_ENABLED='true',x=>x.vars.ENVIRONMENT='dev',x=>x.routes=[],x=>x.main='../worker.js']){
    assert.throws(()=>stagedMcpWorkers({releasePath:'artifact',readFile:path=>{
      const data=JSON.parse(readFile(path));change(data);return JSON.stringify(data);
    }}));
  }
});
test('stage explicitly requires PROD, approval and a dedicated protected token',()=>{
  const env={RELEASE_TARGET:'prod',MCP_STAGE_APPROVED:'true',CLOUDFLARE_ACCOUNT_ID:'a'.repeat(32),CLOUDFLARE_API_TOKEN:'fixture'};
  assertStageRequest(env);
  for(const [name,value] of [['RELEASE_TARGET','dev'],['MCP_STAGE_APPROVED','false'],['CLOUDFLARE_ACCOUNT_ID','bad'],['CLOUDFLARE_API_TOKEN','']]){
    assert.throws(()=>assertStageRequest({...env,[name]:value}));
  }
});
test('MCP config hashes participate in independent PROD review and are forbidden in DEV',()=>{
 const mcp=[{path:'mcp/issuer.wrangler.jsonc',sha256:'fixture'},{path:'mcp/server.worker.js',sha256:'worker'}];
 assert.notEqual(releaseControlFingerprint(mcp,'prod'),releaseControlFingerprint([],'prod'));
 assert.throws(()=>releaseControlFingerprint(mcp,'dev'));
 assert.throws(()=>releaseControlFingerprint([{path:'mcp/other.worker.js',sha256:'x'}],'prod'));
});

test('passes only issuer keys to the issuer and encrypting material to the server',()=>{
 const env={
  ROTEIVA_MCP_ACTOR_SIGNER_JSON:JSON.stringify({type:'service_account',project_id:'roteiva-web-prod',client_email:'roteiva-mcp-actor-signer@roteiva-web-prod.iam.gserviceaccount.com',private_key:'fixture'}),
  ROTEIVA_MCP_FIREBASE_PROJECTOR_JSON:JSON.stringify({uid:'roteiva-connect-projector-prod',googleSubject:'123456789',refresh:'fixture'}),
  ROTEIVA_MCP_FIREBASE_API_KEY:'AIza'+'x'.repeat(36)+'\n',
  ROTEIVA_MCP_ENCRYPTION_KEY:'a'.repeat(43)+'\n',
  ROTEIVA_MCP_IDENTITY_READER_JSON:'preserve for a separate approved release'
 };
 const [issuer,server]=workerSecretPlan(env);
 assert.deepEqual(Object.keys(issuer).sort(),['FIREBASE_API_KEY','ROTEIVA_ACTOR_SIGNER_JSON','ROTEIVA_PROJECTOR_JSON']);
 assert.deepEqual(Object.keys(server).sort(),['FIREBASE_API_KEY','MCP_ENCRYPTION_KEY']);
 assert.equal(server.MCP_ENCRYPTION_KEY.length,43);
 assert.throws(()=>workerSecretPlan({...env,ROTEIVA_MCP_FIREBASE_PROJECTOR_JSON:'{"uid":"roteiva-connect-projector-dev"}'}));
 assert.throws(()=>workerSecretPlan({...env,ROTEIVA_MCP_ENCRYPTION_KEY:''}));
});
