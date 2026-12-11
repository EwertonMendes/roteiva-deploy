import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
function assertOnePage(response, label) {
  assert.ok(!response.result_info?.total_pages||response.result_info.total_pages===1,'Incomplete Cloudflare '+label);
  assert.ok(Array.isArray(response.result),'Unavailable Cloudflare '+label);
  return response.result;
}

export function createStageProof({env,fetcher=fetch,read=readFileSync}) {
  const base='https://api.cloudflare.com/client/v4/accounts/'+env.CLOUDFLARE_ACCOUNT_ID+'/workers';
  const get=async path=>{
    const response=await fetcher(base+path,{headers:{Authorization:'Bearer '+env.CLOUDFLARE_API_TOKEN},redirect:'error',signal:AbortSignal.timeout(15_000)});
    assert.ok(response.ok,'Could not verify inactive Cloudflare state: HTTP '+response.status);
    return response;
  };
  const json=async path=>{
    const value=await (await get(path)).json();
    assert.equal(value.success,true,'Cloudflare state was not confirmed');
    return value;
  };
  const names=new Set(['roteiva-mcp-issuer-prod','roteiva-mcp-prod']);
  async function exists(name) {
    assert.ok(names.has(name),'Unexpected MCP target');
    const [scripts,domains]=await Promise.all([json('/scripts'),json('/domains')]);
    assert.ok(!assertOnePage(domains,'domain inventory').some(d=>names.has(d.service)||d.hostname==='mcp.roteiva.com'),'An MCP domain already exists');
    return assertOnePage(scripts,'Worker inventory').some(s=>s.id===name);
  }
  async function verify(worker,secretNames,{secretsComplete=false}={}) {
    const {name,main,vars,d1_databases=[],services=[],ratelimits=[]}=worker.config;
    assert.ok(names.has(name),'Unexpected MCP target');
    assert.equal(vars.ENVIRONMENT,'prod');assert.equal(vars.ROTEIVA_MCP_ENABLED,'false');
    const path='/scripts/'+name;
    const [settings,subdomain,schedule,deployment,versions,content]=await Promise.all([
      json(path+'/settings'),json(path+'/subdomain'),json(path+'/schedules'),json(path+'/deployments'),json(path+'/versions'),get(path+'/content/v2')
    ]);
    assert.equal(subdomain.result.enabled,false,'Unexpected workers.dev exposure');
    assert.equal(subdomain.result.previews_enabled,false,'Unexpected preview exposure');
    assert.deepEqual(schedule.result.schedules,[],'Unexpected MCP schedules');
    const active=deployment.result.deployments?.[0]?.versions;
    const latest=versions.result.items?.[0]?.id;
    assert.ok(Array.isArray(active)&&active.length===1&&active[0].percentage===100&&latest&&active[0].version_id===latest,'Only the current complete Worker version may be resumed');
    const form=await content.formData();
    assert.deepEqual([...form.keys()],[main],'Unexpected MCP Worker modules');
    const file=form.get(main);
    assert.ok(file instanceof Blob,'Unavailable MCP Worker content');
    assert.equal(sha256(Buffer.from(await file.arrayBuffer())),sha256(read(worker.entry)),'Cloudflare Worker content differs from the approved package');
    const bindings=settings.result.bindings;
    assert.ok(Array.isArray(bindings));
    const allowed=new Map();
    for(const [key,value] of Object.entries(vars))allowed.set(key,b=>b.type==='plain_text'&&b.text===value);
    for(const db of d1_databases)allowed.set(db.binding,b=>b.type==='d1'&&(b.database_id??b.id)===db.database_id);
    for(const svc of services)allowed.set(svc.binding,b=>b.type==='service'&&b.service===svc.service&&
      (b.entrypoint??null)===(svc.entrypoint??null)&&(!b.environment||b.environment==='production'));
    for(const limit of ratelimits)allowed.set(limit.name,b=>b.type==='ratelimit'&&String(b.namespace_id)===String(limit.namespace_id)&&
      Number(b.simple?.limit)===limit.simple.limit&&Number(b.simple?.period)===limit.simple.period);
    const seen=new Set();
    for(const binding of bindings){
      assert.ok(!seen.has(binding.name),'Duplicate MCP Worker binding');
      seen.add(binding.name);
      assert.ok(allowed.get(binding.name)?.(binding)||(!allowed.has(binding.name)&&secretNames.includes(binding.name)&&binding.type==='secret_text'),'Unexpected MCP Worker binding: '+binding.name);
    }
    for(const key of [...allowed.keys(),...(secretsComplete?secretNames:[])])assert.ok(seen.has(key),'Missing expected MCP Worker binding: '+key);
  }
  return {exists,verify};
}

export async function stageWorker({worker,proof,secretNames,deploy,provision,wait=ms=>new Promise(r=>setTimeout(r,ms))}) {
  if(!await proof.exists(worker.config.name)){
    const result=deploy();
    if(result.status!==0){
      // Wrangler can upload and deploy the initial version, then receive 10007
      // reading trigger state. Continue only with an exact live API attestation.
      assert.ok(result.status===1&&/\[code:\s*10007\]/.test((String(result.stderr)+String(result.stdout))),'Staged upload failed; no credentials were sent');
      let attested=false;
      for(const delay of [0,1000,2500]){
        if(delay)await wait(delay);
        if(await proof.exists(worker.config.name)){await proof.verify(worker,secretNames);attested=true;break;}
      }
      assert.ok(attested,'Cloudflare did not confirm the exact disabled upload');
    }
  }
  await proof.verify(worker,secretNames);
  assert.equal(provision().status,0,'Could not provision credentials on the verified disabled Worker');
  await proof.verify(worker,secretNames,{secretsComplete:true});
}
