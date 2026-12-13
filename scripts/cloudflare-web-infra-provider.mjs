import assert from 'node:assert/strict';
import { TARGETS, UUID, MIGRATION, digest, safeName, readAffectedD1Schema, expectedAfterAdditions } from './cloudflare-web-infra-plan.mjs';
const HOST='https://api.cloudflare.com';
const QUEUE=/^[a-z0-9_-]{1,128}$/, QID=/^[a-f0-9]{32}$/;
const SQL_LEDGER='SELECT name FROM d1_migrations ORDER BY name LIMIT 1001';
const SQL_IDENTITY='SELECT environment FROM deployment_identity WHERE singleton = 1';
const SQL_ONE_PARAM=new Set([
 "SELECT name FROM sqlite_schema WHERE type = 'table' AND name = ?",
 "SELECT name, type, [notnull], pk, dflt_value FROM pragma_table_info(?) ORDER BY cid",
 "SELECT name, [unique], origin, partial FROM pragma_index_list(?)",
 "SELECT name FROM pragma_index_info(?) ORDER BY seqno",
]);
const sorted=xs=>[...xs].sort();
const canonical=o=>Array.isArray(o)?o.map(canonical):
 o&&typeof o==='object'?Object.fromEntries(sorted(Object.keys(o)).map(k=>[k,canonical(o[k])])):o;

export function cloudflareInfraReads(target,token,request=fetch){
 assert.ok(Object.hasOwn(TARGETS,target)&&token&&!/\s/.test(token));
 const {account,db,worker}=TARGETS[target],base='/client/v4/accounts/'+account,script=base+'/workers/scripts/'+worker,database=base+'/d1/database/'+db;
 const path=Object.freeze({deployments:script+'/deployments',version:script+'/versions/',database,
   schedules:script+'/schedules',domains:base+'/workers/domains?service='+worker,
   subdomain:script+'/subdomain',queues:base+'/queues'});
 const exec=async (key,sql,params)=>{
  const res=await request(HOST+key,{method:sql?'POST':'GET',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(15000),
    headers:{Authorization:'Bearer '+token,Accept:'application/json','Cache-Control':'no-cache',...(sql?{'Content-Type':'application/json'}:{})},
    ...(sql?{body:JSON.stringify({sql,params})}:{})});
  assert.ok(res.ok,'Existing Cloudflare target not readable');
  const data=await res.json();assert.equal(data.success,true);
  if(sql){const [item]=data.result??[];assert.ok(data.result?.length===1&&item.success===true&&Array.isArray(item.results));return item.results;}
  return data.result;
 };
 return {path,
  read:async key=>{
   const permitted=[path.deployments,path.database,path.schedules,path.domains,path.subdomain].includes(key)||
    key.startsWith(path.version)&&UUID.test(key.slice(path.version.length))||
    key.startsWith(path.queues+'?name=')&&QUEUE.test(key.slice((path.queues+'?name=').length))||
    key.startsWith(path.queues+'/')&&/^\/[a-f0-9]{32}\/consumers$/.test(key.slice(path.queues.length));
   assert.ok(permitted,'Unexpected Cloudflare API read destination');
   return exec(key);
  },
  query:async (sql,params=[])=>{
   if(sql===SQL_LEDGER||sql===SQL_IDENTITY)assert.deepEqual(params,[]);
   else assert.ok(SQL_ONE_PARAM.has(sql)&&params.length===1&&/^[a-zA-Z0-9_]{1,150}$/.test(params[0]),'Unexpected D1 read query');
   return exec(path.database+'/query',sql,params);
  },
 };
}
export async function existingCloudflareView(client,target,expectedWorker,sourceWrangler){
 const {read,query,path}=client,t=TARGETS[target],s=sourceWrangler.env?.[target];
 assert.equal(s?.name,t.worker);assert.equal(s.account_id,t.account);
 assert.equal(s.vars.ENVIRONMENT,target);assert.equal(s.vars.FIREBASE_PROJECT_ID,'roteiva-web-'+target);
 const primary=s.d1_databases.filter(b=>b.binding==='DB');
 assert.deepEqual(primary.map(b=>[b.database_id,b.database_name]),[[t.db,t.database]]);
 const d=await read(path.database);
 assert.equal(d.uuid,t.db);assert.equal(d.name,t.database);
 assert.deepEqual((await query(SQL_IDENTITY)).map(x=>x.environment),[target],'Existing D1 application identity mismatch');
 const {deployments:[active]}=await read(path.deployments);
 assert.match(active.id,UUID);assert.equal(active.versions.length,1);
 assert.equal(active.versions[0].percentage,100);assert.equal(active.versions[0].version_id,expectedWorker);
 const ver=await read(path.version+expectedWorker);
 assert.equal(ver.id,expectedWorker);
 const b=ver.resources?.bindings;
 assert.ok(Array.isArray(b)&&b.length>0&&new Set(b.map(x=>x.name)).size===b.length);
 assert.deepEqual(b.filter(x=>x.name==='DB'&&x.type==='d1').map(x=>x.id),[t.db]);
 for(const [k,want] of [['ENVIRONMENT',target],['FIREBASE_PROJECT_ID','roteiva-web-'+target]]){
   assert.deepEqual(b.filter(x=>x.name===k&&x.type==='plain_text').map(x=>x.text),[want]);
 }
 const selected=(name,type)=>{
   const list=b.filter(v=>v.name===name);assert.ok(list.length===1&&list[0].type===type,'Reviewed binding shape changed');return list[0];
 };
 for(const k of s.kv_namespaces??[])assert.equal(selected(k.binding,'kv_namespace').namespace_id,k.id);
 for(const k of s.r2_buckets??[])assert.equal(selected(k.binding,'r2_bucket').bucket_name,k.bucket_name);
 for(const k of s.queues?.producers??[])assert.equal(selected(k.binding,'queue').queue_name,k.queue);
 for(const k of s.ratelimits??[]){
  const rate=selected(k.name,'ratelimit');
  assert.equal(rate.namespace_id,k.namespace_id);assert.deepEqual(rate.simple,k.simple);
 }
 for(const k of s.send_email??[]){
  assert.ok(typeof k.destination_address==='string'&&k.destination_address.includes('@'));
  assert.equal(selected(k.name,'send_email').destination_address,k.destination_address);
 }
 if(target==='prod'){
  assert.equal(selected('ROTEIVA_MCP_ENABLED','plain_text').text,'true');
  assert.equal(selected('CONNECT_PROJECT_RENEWAL_DB','d1').id,'ea4637b0-5021-4f3e-9d8b-39c44366d30d');
  const issuer=selected('CONNECT_FULL_ISSUER','service');
  assert.ok(issuer.service==='roteiva-mcp-issuer-prod'&&issuer.entrypoint==='ConnectTechnicalFullIssuer');
 }
 const sched=await read(path.schedules), claims=await read(path.domains),sub=await read(path.subdomain);
 assert.ok(Array.isArray(sched.schedules)&&Array.isArray(claims)&&claims.every(x=>x.service===t.worker));
 assert.deepEqual(sorted(claims.map(x=>x.hostname)),target==='prod'?['api.roteiva.com']:[],'Custom domain changed; separate explicit route cutover required');
 assert.equal(sub.enabled,s.workers_dev===true);assert.equal(sub.previews_enabled,s.preview_urls===true);
 assert.deepEqual(sorted(sched.schedules.map(x=>x.cron)),sorted(s.triggers?.crons??[]),'Cloudflare schedules require a separate reviewed adapter');
 // Bind the live infrastructure snapshot, without copying secret values or publishing its raw contents.
 const bindings=b.map(x=>x.type==='secret_text'?{name:x.name,type:x.type}:canonical(x)).sort((a,b)=>a.name.localeCompare(b.name));
 const queueConsumers=[];
 for(const q of s.queues?.consumers??[]){
   assert.match(q.queue,QUEUE);assert.match(q.dead_letter_queue,QUEUE);
   const [queue,dead]=await Promise.all([read(path.queues+'?name='+q.queue),read(path.queues+'?name='+q.dead_letter_queue)]);
   assert.ok(queue?.length===1&&queue[0].queue_name===q.queue&&QID.test(queue[0].queue_id));
   assert.ok(dead?.length===1&&dead[0].queue_name===q.dead_letter_queue&&QID.test(dead[0].queue_id));
   const rows=await read(path.queues+'/'+queue[0].queue_id+'/consumers');
   assert.ok(rows?.length===1);
   const c=rows[0],names=['script','script_name'].filter(k=>Object.hasOwn(c,k));
   assert.ok(names.length>0&&names.every(k=>c[k]===t.worker));
   assert.equal(c.dead_letter_queue,q.dead_letter_queue);
   assert.equal(c.settings?.batch_size,q.max_batch_size);
   assert.equal(c.settings?.max_wait_time_ms,q.max_batch_timeout*1000);
   assert.equal(c.settings?.max_concurrency,q.max_concurrency);
   assert.equal(c.settings?.max_retries,q.max_retries);
   queueConsumers.push({queueId:queue[0].queue_id,deadId:dead[0].queue_id,settings:canonical(c.settings)});
 }
 const snapshot={account:t.account,database:t.db,worker:t.worker,version:expectedWorker,deployment:active.id,
  bindings,compatibility:canonical(ver.resources.script_runtime),schedules:sorted(sched.schedules.map(x=>x.cron)),
  domains:sorted(claims.map(x=>x.hostname)),subdomain:{enabled:sub.enabled,previews_enabled:sub.previews_enabled},queueConsumers};
 return {digest:digest(snapshot),version:expectedWorker};
}
async function ledger(query){
 const rows=await query(SQL_LEDGER);assert.ok(rows.length>0&&rows.length<=1000&&rows.every(x=>MIGRATION.test(x.name)));
 const names=sorted(rows.map(r=>r.name));assert.equal(new Set(names).size,names.length);
 return names;
}
export async function applyReviewedCloudflareD1Plan({plan,target,live,query,health,reauthorize,applyOnce}){
 const receipt=plan.receipt;
 assert.equal(receipt.target,target);
 const expectedInfra={digest:receipt.existingResourcesDigest,version:receipt.previousWorker};
 const scope=async()=>{
   assert.deepEqual(await live(),expectedInfra,'Scoped existing Worker/resources differ; no automatic reconciliation');
 };
 await scope();
 assert.deepEqual(await ledger(query),plan.before,'Current D1 ledger differs from all and only expected reviewed migrations');
 const before=await readAffectedD1Schema(query,plan.operations);
 const after=expectedAfterAdditions(before,plan.operations);
 await reauthorize();
 await scope();
 assert.deepEqual(await ledger(query),plan.before,'D1 pending set moved before migration');
 assert.deepEqual(await readAffectedD1Schema(query,plan.operations),before,'D1 schema drifted before write');
 // The trusted adapter is invoked exactly once with only canonical generated, source-verified,
 // reviewed pending migrations. A partial/uncertain command failure is never silently retried.
 await applyOnce(plan.operations);
 assert.deepEqual(await ledger(query),plan.after,'D1 did not apply the exact reviewed migration set');
 assert.deepEqual(await readAffectedD1Schema(query,plan.operations),after,'D1 actual table/index schema differs');
 await scope();
 assert.deepEqual(await health(),{status:'ok',environment:target},'Existing Worker health failed after database change');
 await reauthorize();
 return {planDigest:receipt.planDigest,migrationSet:receipt.migrationSet,ledger:receipt.afterLedger,
   version:receipt.previousWorker,schemaDigest:digest(after),target};
}
