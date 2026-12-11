import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {stagedMcpWorkers} from './stage-mcp-config.mjs';

export function assertStageRequest(env) {
  assert.equal(env.RELEASE_TARGET,'prod');
  assert.equal(env.MCP_STAGE_APPROVED,'true');
  assert.match(env.CLOUDFLARE_ACCOUNT_ID??'',/^[a-f0-9]{32}$/);
  assert.ok(env.CLOUDFLARE_API_TOKEN,'Production deploy token is missing');
}

export function workerSecretPlan(env) {
  const entries=[
    {
      ROTEIVA_ACTOR_SIGNER_JSON:env.ROTEIVA_MCP_ACTOR_SIGNER_JSON,
      ROTEIVA_PROJECTOR_JSON:env.ROTEIVA_MCP_FIREBASE_PROJECTOR_JSON,
      FIREBASE_API_KEY:env.ROTEIVA_MCP_FIREBASE_API_KEY?.trim()
    },
    {
      MCP_ENCRYPTION_KEY:env.ROTEIVA_MCP_ENCRYPTION_KEY?.trim(),
      FIREBASE_API_KEY:env.ROTEIVA_MCP_FIREBASE_API_KEY?.trim()
    }
  ];
  for(const group of entries)for(const [name,value] of Object.entries(group)){
    assert.ok(typeof value==='string'&&value.length>=16&&value.length<=24000,'A required production secret is unavailable: '+name);
  }
  assert.ok(/^AIza[A-Za-z0-9_-]{30,}$/.test(entries[0].FIREBASE_API_KEY),'Expected only the production Firebase Web configuration');
  const signer=JSON.parse(entries[0].ROTEIVA_ACTOR_SIGNER_JSON);
  assert.ok(signer.type==='service_account'&&signer.project_id==='roteiva-web-prod'&&
   signer.client_email==='roteiva-mcp-actor-signer@roteiva-web-prod.iam.gserviceaccount.com'&&typeof signer.private_key==='string',
   'Production signer belongs to an unexpected identity');
  const projector=JSON.parse(entries[0].ROTEIVA_PROJECTOR_JSON);
  assert.ok(projector.uid==='roteiva-connect-projector-prod'&&/^\d{8,40}$/.test(projector.googleSubject)&&typeof projector.refresh==='string',
   'Production projection identity does not match');
  assert.ok(/^[A-Za-z0-9_-]{43}$/.test(entries[1].MCP_ENCRYPTION_KEY),'Invalid production encryption key');
  return entries;
}

async function assertNotLive(env) {
  const base='https://api.cloudflare.com/client/v4/accounts/'+env.CLOUDFLARE_ACCOUNT_ID;
  const get=async path=>{
    const response=await fetch(base+path,{headers:{Authorization:'Bearer '+env.CLOUDFLARE_API_TOKEN},redirect:'error',signal:AbortSignal.timeout(15_000)});
    assert.ok(response.ok,'Could not verify existing Cloudflare resources: HTTP '+response.status);
    const value=await response.json();
    assert.equal(value.success,true);
    assert.ok(Array.isArray(value.result));
    assert.ok(!value.result_info?.total_pages||value.result_info.total_pages===1,'Incomplete Cloudflare inventory');
    return value.result;
  };
  const [scripts,domains]=await Promise.all([get('/workers/scripts'),get('/workers/domains')]);
  const names=new Set(['roteiva-mcp-issuer-prod','roteiva-mcp-prod']);
  assert.ok(!scripts.some(s=>names.has(s.id)),'Staging refused because an MCP Worker already exists');
  assert.ok(!domains.some(d=>names.has(d.service)||d.hostname==='mcp.roteiva.com'),'Staging refused because an MCP domain already exists');
}

async function main() {
  assertStageRequest(process.env);
  const target=stagedMcpWorkers({releasePath:process.cwd()});
  let secrets;
  try { secrets=workerSecretPlan(process.env); } catch {
    throw new Error('The protected production credentials were not available or did not match. Nothing was deployed.');
  }
  const cliEnv=Object.fromEntries(Object.entries(process.env).filter(([name])=>!name.startsWith('ROTEIVA_MCP_')));
  await assertNotLive(process.env);
  const wrangler=resolve('api/node_modules/wrangler/bin/wrangler.js');
  for(const [i,worker] of target.entries()){
    const child=spawnSync(process.execPath,[wrangler,'deploy',worker.entry,'--config',worker.configPath,'--no-bundle'],{stdio:'inherit',env:cliEnv});
    assert.equal(child.status,0,'Staging did not complete; verify the existing disabled Workers before retrying');
    const secret=spawnSync(process.execPath,[wrangler,'secret','bulk','--config',worker.configPath],{
      input:JSON.stringify(secrets[i]),stdio:['pipe','ignore','ignore'],env:cliEnv
    });
    assert.equal(secret.status,0,'Could not provision the disabled Worker; review protected deployment state before retrying.');
  }
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)main().catch(e=>{console.error(e.message);process.exitCode=1;});
