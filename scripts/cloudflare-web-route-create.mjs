import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';

const origin='https://api.cloudflare.com/client/v4';
const account='836f81609b80e6b75be8e33d80c59dd5';
const zoneId='356dd14c6ab408e0d305c7a9bc8aae9f';
const zoneName='roteiva.com';
const host='api.roteiva.com';
const canonicalWorker='roteiva-api-prod';
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const cfId=/^[a-f0-9]{32}$/;
const hex=/^[a-f0-9]{64}$/;
const segment=/^[A-Za-z0-9_~.-]+$/;
const root='/zones/'+zoneId;
const routes=root+'/workers/routes';
const accountRoot='/accounts/'+account+'/workers';
const deployments=accountRoot+'/scripts/'+canonicalWorker+'/deployments';
const domains=accountRoot+'/domains?service='+canonicalWorker;

const digest=input=>createHash('sha256').update(JSON.stringify(input)).digest('hex');

function literalPath(pattern) {
 assert.ok(typeof pattern==='string'&&pattern.length<=256&&pattern.startsWith(host+'/'),'Route must be scoped to canonical PROD API hostname');
 const path=pattern.slice(host.length);
 const parts=path.slice(1).split('/');
 assert.ok(parts.length>0&&parts.every(p=>segment.test(p)&&p!=='.'&&p!=='..'),
  'Route addition must be a non-root literal path with no wildcard, escape, query, dot segment, or trailing slash');
 return path;
}

function canonicalInventory(rows){
 assert.ok(Array.isArray(rows)&&rows.length<=1000,'Complete bounded route inventory required');
 const normalized=rows.map(row=>{
  assert.match(row.id??'',cfId);
  assert.ok(typeof row.pattern==='string'&&row.pattern.length>0&&row.pattern.length<=2048);
  const script=row.script??null;
  assert.ok(script===null||typeof script==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(script));
  return {id:row.id,pattern:row.pattern,script};
 }).sort((a,b)=>a.id.localeCompare(b.id));
 assert.equal(new Set(normalized.map(x=>x.id)).size,normalized.length,'Duplicate route ID in inventory');
 return normalized;
}

// The proposed route has no scheme (both HTTP and HTTPS). A scoped existing
// scheme still conflicts if any URL can match both. Wildcard host semantics
// are suffix-text, not DNS-label-only for patterns like *example.com.
function canMatch(pattern,path){
 const bare=pattern.replace(/^https?:\/\//i,'');
 const at=bare.indexOf('/');
 const rawHost=(at<0?bare:bare.slice(0,at)).toLowerCase();
 const oldPath=at<0?'/':bare.slice(at);
 assert.match(rawHost,/^(?:\*\.?|)[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$|^\*$/,'Unknown route host shape requires review');
 if(rawHost!=='*'&&!(rawHost.startsWith('*')?host.endsWith(rawHost.slice(1)):rawHost===host))return false;
 // Existing routes with escapes, unsafe alternate path encodings, or
 // unfamiliar grammar on our hostname cannot establish non-overlap.
 assert.match(oldPath,/^\/[A-Za-z0-9_~.\/\-]*\*?$/,'Ambiguous existing API route path requires review');
 assert.ok(!oldPath.includes('//')&&!oldPath.split('/').some(s=>s==='.'||s==='..'),'Ambiguous existing API route path requires review');
 return oldPath.endsWith('*')?path.startsWith(oldPath.slice(0,-1)):path===oldPath;
}

export function planExactApiRouteCreation({target,zone,worker,version,pattern,baseline}){
 assert.equal(target,'prod','DEV has no approved zone; never fall back to PROD');
 assert.equal(zone,zoneId);
 assert.equal(worker,canonicalWorker);
 assert.match(version??'',uuid);
 const path=literalPath(pattern), before=canonicalInventory(baseline);
 for(const row of before)assert.ok(!canMatch(row.pattern,path),'Existing route overlaps the requested exact API path');
 const plan={schema:1,target,account,zone,zoneName,worker,version,pattern,baseline:before};
 return Object.freeze({...plan,digest:digest(plan)});
}

// This is callable only by an integrated protected controller. reauthorize
// must attest owner/exact source/plan and exclusive operational ownership of
// the managed routes. An Actions mutex alone is not a provider CAS.
export async function applyExactApiRouteCreation({input,approvedDigest,reauthorize,token,zoneToken=token,request=fetch}){
 const plan=planExactApiRouteCreation(input);
 assert.match(approvedDigest??'',hex);
 assert.equal(plan.digest,approvedDigest,'Reviewed route plan digest changed');
 assert.ok(typeof token==='string'&&token.length>0&&!/\s/.test(token));
 assert.ok(typeof zoneToken==='string'&&zoneToken.length>0&&!/\s/.test(zoneToken));
 assert.equal(typeof reauthorize,'function');
 const auth=async()=>assert.equal(await reauthorize(plan.digest),approvedDigest,'Reviewed route authorization expired');
 const headers=path=>({Authorization:'Bearer '+(path===root||path.startsWith(root+'/')?zoneToken:token),
  Accept:'application/json','Cache-Control':'no-cache'});
 const purpose=path=>path===root?'zone metadata':path===routes?'zone route inventory':
  path===deployments?'Worker deployments':path===domains?'Worker custom domain':'exact route readback';
 async function get(path){
  assert.ok([root,routes,deployments,domains].includes(path)||path.startsWith(routes+'/')&&cfId.test(path.slice(routes.length+1)));
  const r=await request(origin+path,{method:'GET',headers:headers(path),redirect:'error',cache:'no-store',signal:AbortSignal.timeout(15000)});
  assert.ok(r.ok,'Canonical route read unavailable ('+purpose(path)+', HTTP '+r.status+')');
  const data=await r.json();
  assert.equal(data.success,true,'Provider did not authenticate read');
  if(Array.isArray(data.result)&&data.result_info){
   assert.ok((data.result_info.total_pages??1)<=1&&(data.result_info.total_count??data.result.length)===data.result.length,
    'Incomplete canonical route inventory');
  }
  return data.result;
 }
 async function state(){
  const [z,live,claims,inventory]=await Promise.all([get(root),get(deployments),get(domains),get(routes)]);
  assert.equal(z.id,zoneId);assert.equal(z.name,zoneName);assert.equal(z.account?.id,account);assert.equal(z.status,'active');
  const active=live.deployments?.[0];assert.match(active?.id??'',uuid);
  assert.deepEqual(active.versions?.map(x=>[x.version_id,x.percentage]),[[plan.version,100]],'Canonical PROD Worker changed');
  const relevant=claims.filter(x=>x.hostname===host);
  assert.equal(relevant.length,1);assert.equal(relevant[0].service,canonicalWorker);
  if(Object.hasOwn(relevant[0],'zone_id'))assert.equal(relevant[0].zone_id,zoneId);
  return {deployment:active.id,routeRows:canonicalInventory(inventory)};
 }
 await auth();const before=await state();assert.deepEqual(before.routeRows,plan.baseline);
 await auth();assert.deepEqual(await state(),before,'Route/Worker baseline drift');
 let response;
 try {
  response=await request(origin+routes,{method:'POST',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(15000),
   headers:{...headers(routes),'Content-Type':'application/json'},body:JSON.stringify({pattern:plan.pattern,script:plan.worker})});
  assert.ok(response.ok);
  const data=await response.json();
  assert.equal(data.success,true);
  const created=canonicalInventory([data.result])[0];
  assert.deepEqual([created.pattern,created.script],[plan.pattern,plan.worker]);
  assert.ok(!plan.baseline.some(r=>r.id===created.id));
  const live=await state();
  assert.equal(live.deployment,before.deployment,'Worker changed after route creation');
  assert.deepEqual(live.routeRows,canonicalInventory([...plan.baseline,created]),'Canonical inventory was not an exact addition');
  assert.deepEqual(canonicalInventory([await get(routes+'/'+created.id)])[0],created,'Route ID readback differs');
  await auth();
  return {schema:1,target:'prod',sourcePlanDigest:plan.digest,route:created,workerVersion:plan.version};
 } catch{
  throw new Error('Route create attempted once; result not fully verified. Inspect canonical state before any newly approved action.');
 }
}
