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
  await assertNotLive(process.env);
  const wrangler=resolve('api/node_modules/wrangler/bin/wrangler.js');
  for(const worker of target){
    const child=spawnSync(process.execPath,[wrangler,'deploy',worker.entry,'--config',worker.configPath,'--no-bundle'],{stdio:'inherit'});
    assert.equal(child.status,0,'Staging did not complete; verify the existing disabled Workers before retrying');
  }
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)main().catch(e=>{console.error(e.message);process.exitCode=1;});
