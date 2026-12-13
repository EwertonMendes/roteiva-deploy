import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

export const PROD_SHA='f4d1ba0882de987ff38a9bd79253f34e54638c5b';
export const PROD_CORE='bccb39e508a347f2a609ce158d8f0b069d5319cba0f997d48ea3ac081033711e';
export const ACCOUNT='836f81609b80e6b75be8e33d80c59dd5';
export const APP='roteiva-api-prod', ISSUER='roteiva-mcp-issuer-prod', MCP='roteiva-mcp-prod';
export const PREVIOUS=Object.freeze({
 app:'686d158b-37c6-4449-9bab-51de7055c634',issuer:'c65f5654-a102-4845-8442-69d993dfb6f2',mcp:'eef2ef91-7208-4708-a165-4bcabc2c0d33',
});
export const UUID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const changed=label=>'Cloudflare production drift: '+label;
const same=(actual,expected,label)=>assert.deepEqual(actual,expected,changed(label));
const sorted=value=>[...value].sort();
const root='/client/v4/accounts/'+ACCOUNT;
const byName=worker=>root+'/workers/scripts/'+worker;
const TAG='roteiva-web-prod '+PROD_SHA+' '+PROD_CORE;
export const productionTag=()=>TAG;

function emailPolicy(entry) {
  assert.ok(entry?.name==='FEEDBACK_EMAIL','Required reviewed PROD feedback binding is not defined');
  assert.ok(typeof entry.destination_address==='string'&&/^[^\s@]+@[^\s@]+$/.test(entry.destination_address),
    'Unrestricted or missing feedback destination');
  assert.ok(Object.keys(entry).every(key=>['name','type','destination_address'].includes(key)),
    'Feedback binding policy has additional or unrestricted fields');
  return {name:'FEEDBACK_EMAIL',type:'send_email',destination_address:entry.destination_address};
}
export function verifyStagedProdConfig(cfg,env){
  assert.equal(cfg.main,'worker.js');
  const p=cfg.env?.prod;
  assert.equal(p?.name,APP); assert.equal(p.account_id,ACCOUNT);
  assert.equal(env.CLOUDFLARE_ACCOUNT_ID,ACCOUNT);
  assert.equal(env.CLOUDFLARE_D1_DATABASE_ID,'082ca9da-af45-4162-a581-ed2c8c1938cb');
  assert.equal(env.API_BASE_URL,'https://api.roteiva.com');
  assert.equal(p.vars.ENVIRONMENT,'prod'); assert.equal(p.vars.FIREBASE_PROJECT_ID,'roteiva-web-prod');
  assert.equal(p.vars.ROTEIVA_MCP_ENABLED,'true'); assert.equal(p.vars.CONNECT_FULL_RENEWAL_ENABLED,'true');
  assert.equal(p.workers_dev,true); assert.equal(p.preview_urls,false);
  assert.ok(!p.route&&(p.routes?.length??0)===0,'Unreviewed production route override');
  assert.ok(p.d1_databases.length===2);
  same(p.d1_databases.map(({binding,database_name,database_id})=>({binding,database_name,database_id})),[
    {binding:'DB',database_name:'roteiva-drive-prod',database_id:env.CLOUDFLARE_D1_DATABASE_ID},
    {binding:'CONNECT_PROJECT_RENEWAL_DB',database_name:'roteiva-mcp-prod',database_id:'ea4637b0-5021-4f3e-9d8b-39c44366d30d'},
  ],'production D1 identity');
  same(p.services,[{binding:'CONNECT_FULL_ISSUER',service:ISSUER,entrypoint:'ConnectTechnicalFullIssuer'}],'MCP issuer service');
  assert.ok(p.send_email?.length===1,'Reviewed restricted feedback binding is required');
  emailPolicy(p.send_email[0]);
  assert.equal(cfg.compatibility_date,'2026-10-17','Unexpected staged Worker compatibility date');
  return {...p,approvedCompatibilityDate:cfg.compatibility_date,approvedCompatibilityFlags:cfg.compatibility_flags??[]};
}

export function verifyProdVersion(known,stage,{messageRequired=false,previousSecrets}={}){
  assert.match(known.id??'',UUID);
  if(messageRequired)assert.equal(known.annotations?.['workers/message'],TAG,'New version lacks exact source and core annotation');
  same(known.resources?.script_runtime?.compatibility_date,stage.approvedCompatibilityDate,'Worker compatibility date');
  same(sorted(known.resources?.script_runtime?.compatibility_flags??[]),sorted(stage.approvedCompatibilityFlags),'Worker compatibility flags');
  const bindings=known.resources?.bindings;
  assert.ok(Array.isArray(bindings),'Missing production binding inventory');
  const map=new Map(bindings.map(b=>[b.name,b])); same(map.size,bindings.length,'duplicate binding identities');
  const expected=new Set(Object.keys(stage.vars));
  const binding=(name,type)=>{
    expected.add(name);
    const value=map.get(name);
    assert.equal(value?.type,type,changed('binding type'));
    return value;
  };
  for(const [name,value] of Object.entries(stage.vars)){
    const b=binding(name,typeof value==='string'?'plain_text':'json');
    same(typeof value==='string'?b.text:b.json,value,'runtime variable');
  }
  for(const b of stage.d1_databases){
    const row=binding(b.binding,'d1');
    same(row.id,b.database_id,'D1 target');
    if(row.database_id!==undefined)same(row.database_id,b.database_id,'D1 explicit ID');
  }
  for(const b of stage.kv_namespaces??[])
    same(binding(b.binding,'kv_namespace').namespace_id,b.id,'KV target');
  for(const b of stage.r2_buckets??[])
    same(binding(b.binding,'r2_bucket').bucket_name,b.bucket_name,'existing R2 target');
  for(const b of stage.queues?.producers??[])
    same(binding(b.binding,'queue').queue_name,b.queue,'queue producer');
  for(const b of stage.ratelimits??[]){
    const row=binding(b.name,'ratelimit');
    same(row.namespace_id,b.namespace_id,'rate limit namespace');
    same(row.simple,b.simple,'rate limit settings');
  }
  for(const b of stage.services){
    const row=binding(b.binding,'service');
    same(row.service,b.service,'MCP issuer');
    same(row.entrypoint,b.entrypoint,'MCP issuer entrypoint');
    same(row.environment,'production','MCP issuer environment');
  }
  for(const b of stage.send_email){
    const live=binding(b.name,'send_email');
    same(emailPolicy(live),emailPolicy(b),'restricted feedback destination policy');
  }
  const secrets=[];
  for(const [name,row] of map){
    if(expected.has(name))continue;
    assert.equal(row.type,'secret_text','Unreviewed non-secret production binding');
    assert.match(name,/^[A-Z0-9_]{1,128}$/,'Unexpected secret binding identity');
    secrets.push(name); // names only, never values.
  }
  if(previousSecrets!==undefined)same(sorted(secrets),previousSecrets,'preserved secret binding names');
  return sorted(secrets);
}

const queueId=/^[a-f0-9]{32}$/;
async function verifyQueues(api,wanted){
  for(const q of wanted.queues?.consumers??[]){
    const current=await api(root+'/queues?name='+encodeURIComponent(q.queue));
    const dead=await api(root+'/queues?name='+encodeURIComponent(q.dead_letter_queue));
    assert.ok(current?.length===1&&current[0].queue_name===q.queue&&queueId.test(current[0].queue_id)
      &&dead?.length===1&&dead[0].queue_name===q.dead_letter_queue,changed('existing queue targets'));
    const consumers=await api(root+'/queues/'+current[0].queue_id+'/consumers');
    assert.ok(consumers?.length===1,changed('queue consumer count'));
    const c=consumers[0], aliases=['script','script_name'].filter(name=>Object.hasOwn(c,name));
    assert.ok(aliases.length>0&&aliases.every(name=>c[name]===APP),changed('queue consumer Worker'));
    same(c.dead_letter_queue,q.dead_letter_queue,'queue dead-letter destination');
    same(c.settings?.batch_size,q.max_batch_size,'queue batch size');
    same(c.settings?.max_wait_time_ms,q.max_batch_timeout*1000,'queue batch wait');
    same(c.settings?.max_concurrency,q.max_concurrency,'queue concurrency');
    same(c.settings?.max_retries,q.max_retries,'queue retries');
  }
}
export async function observeProd(api,stage,{appVersion=PREVIOUS.app,previousSecrets,messageRequired=false}={}){
  const workers=[
    {name:APP,id:appVersion,exposed:true,domains:['api.roteiva.com'],cron:stage.triggers.crons},
    {name:ISSUER,id:PREVIOUS.issuer,exposed:false,domains:[],cron:[]},
    {name:MCP,id:PREVIOUS.mcp,exposed:false,domains:['mcp.roteiva.com'],cron:['17 3 * * *']},
  ];
  let secrets;
  for(const w of workers){
    const base=byName(w.name);
    const state=await api(base+'/deployments');
    const active=state.deployments?.[0]?.versions;
    assert.ok(active?.length===1&&active[0].percentage===100&&active[0].version_id===w.id,changed('active version'));
    if(w.name===APP){
      const found=await api(base+'/versions/'+w.id);
      same(found.id,w.id,'read version response');
      secrets=verifyProdVersion(found,stage,{messageRequired,previousSecrets});
    }
    const [claims,expose,cron]=await Promise.all([
      api(root+'/workers/domains?service='+w.name),api(base+'/subdomain'),api(base+'/schedules'),
    ]);
    assert.ok(Array.isArray(claims)&&claims.every(x=>x.service===w.name),changed('custom domain service'));
    same(sorted(claims.map(x=>x.hostname)),w.domains,'existing custom domains');
    same(expose.enabled,w.exposed,'existing subdomain policy');
    same(expose.previews_enabled,false,'existing preview policy');
    same(sorted((cron.schedules??[]).map(x=>x.cron)),sorted(w.cron),'existing schedules and retention');
  }
  await verifyQueues(api,stage);
  return {appVersion,secrets};
}

export function readVersionUpload(path){
  const raw=readFileSync(path,'utf8');
  assert.ok(Buffer.byteLength(raw)<1_000_000,'Wrangler structured output exceeds bound');
  const entries=raw.trim().split('\n').map(line=>JSON.parse(line));
  const versions=entries.filter(x=>x.type==='version-upload');
  assert.ok(versions.length===1&&versions[0].worker_name===APP&&UUID.test(versions[0].version_id),
    'Expected one unattached approved production Worker version');
  assert.notEqual(versions[0].version_id,PREVIOUS.app);
  return versions[0].version_id;
}
