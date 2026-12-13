import test from 'node:test';
import assert from 'node:assert/strict';
import {planExactApiRouteCreation,applyExactApiRouteCreation} from './cloudflare-web-route-create.mjs';

const zone='356dd14c6ab408e0d305c7a9bc8aae9f',account='836f81609b80e6b75be8e33d80c59dd5';
const worker='roteiva-api-prod',version='11111111-1111-4111-a111-111111111111';
const sample='api.roteiva.com/_ci_fixture_route';
const old={pattern:'app.roteiva.com/*',id:'a'.repeat(32),script:'existing-app'};
const newRoute={pattern:sample,id:'b'.repeat(32),script:worker};
const input={target:'prod',zone,worker,version,pattern:sample,baseline:[old]};
const approvedDigest=planExactApiRouteCreation(input).digest;
function provider({collision=false,differentAfter=false,incomplete=false,timeout=false,wrongAccount=false,wrongDirect=false,workerChanged=false,badAck=false}={}){
 const methods=[];let posted=0;
 const request=async (url,init)=>{
  const {pathname,search}=new URL(url);methods.push([init.method,pathname]);
  assert.equal(init.redirect,'error');
  const result=(result,more={})=>Response.json({success:true,result,...more});
  if(init.method==='POST'){
   assert.equal(pathname,'/client/v4/zones/'+zone+'/workers/routes');
   assert.deepEqual(JSON.parse(init.body),{pattern:sample,script:worker});
   posted++;
   if(timeout)throw Error('synthetic uncertain connection');
   return result(badAck?{...newRoute,script:'unexpected'}:newRoute);
  }
  assert.equal(init.method,'GET');assert.equal(init.body,undefined);
  if(pathname.endsWith('/zones/'+zone))return result({id:zone,name:'roteiva.com',status:'active',account:{id:wrongAccount?'x':account}});
  if(pathname.endsWith('/deployments'))return result({deployments:[{id:version,versions:[{version_id:version,percentage:workerChanged?10:100}]}]});
  if(pathname.endsWith('/domains')){
   assert.equal(search,'?service='+worker);
   return result([{hostname:'api.roteiva.com',service:worker,zone_id:zone}]);
  }
  if(pathname.endsWith('/routes/'+newRoute.id))return result(wrongDirect?{...newRoute,script:'different'}:newRoute);
  assert.ok(pathname.endsWith('/routes'));
  if(incomplete)return result([old],{result_info:{total_pages:2,total_count:9}});
  if(collision)return result([old,{...newRoute,pattern:'https://*.roteiva.com/*'}]);
  return result(posted?[...(differentAfter?[]:[old]),newRoute]:[old]);
 };
 return {methods,request};
}
test('matches exact API route, performs 1 typed POST, then verifies canonical complete set and route ID',async()=>{
 const p=provider(),calls=[];
 const out=await applyExactApiRouteCreation({input,approvedDigest,token:'fixture-token',request:p.request,
  reauthorize:async value=>{calls.push(value);return value;}});
 assert.equal(out.route.id,newRoute.id);assert.equal(out.workerVersion,version);
 assert.equal(p.methods.filter(([method])=>method==='POST').length,1);
 assert.ok(p.methods.some(([method,path])=>method==='GET'&&path.endsWith('/routes/'+newRoute.id)));
 assert.deepEqual(calls,[approvedDigest,approvedDigest,approvedDigest]);
 await assert.rejects(applyExactApiRouteCreation({input,approvedDigest,token:'fixture-token',request:p.request,reauthorize:async v=>v}));
 assert.equal(p.methods.filter(([method])=>method==='POST').length,1,'A replay must not create twice');
});
test('literal hostname/canonical PROD zone, Worker and version are required before any connection',async()=>{
 for(const unsafe of [
  {target:'dev'},{zone:'c'.repeat(32)},{worker:'roteiva-api-dev'},{version:'latest'},
  {pattern:'api.roteiva.com/'},{pattern:'api.roteiva.com/*'},{pattern:'api.roteiva.com/../hidden'},
  {pattern:'api.roteiva.com/a/%2F'},{pattern:'api.roteiva.com/route?anything'},{pattern:'api.roteiva.com/route#fragment'},
  {pattern:'app.roteiva.com/route'},{pattern:'api.roteiva.com.evil.example/route'},{pattern:'https://api.roteiva.com/route'},
 ]){
  const p=provider();
  await assert.rejects(applyExactApiRouteCreation({input:{...input,...unsafe},approvedDigest,token:'fixture-token',request:p.request,reauthorize:async x=>x}));
  assert.equal(p.methods.length,0);
 }
});
test('scheme, wildcard host/path and no-Worker exclusions count as overlap; unrelated paths safe',()=>{
 for(const pattern of [sample,'http://'+sample,'HTTPS://API.ROTEIVA.COM/_ci_fixture_route','*.roteiva.com/*',
  '*roteiva.com/_ci_fixture*','*api.roteiva.com/*','api.roteiva.com/_ci_fixture*','api.roteiva.com/%5Fci_fixture_route']){
  assert.throws(()=>planExactApiRouteCreation({...input,baseline:[{...old,script:null,pattern}]}),/overlap|Ambiguous/);
 }
 for(const pattern of ['api.roteiva.com/foo','api.roteiva.com/_CI_fixture_route','*.other.roteiva.com/*','api.roteiva.com',
  '*.api.roteiva.com/*','www.roteiva.com/*'])assert.ok(planExactApiRouteCreation({...input,baseline:[{...old,pattern}]}).digest);
});
test('stale inventory, incomplete listing, wrong provider scope or traffic and expired authorization prevent POST',async()=>{
 for(const options of [{collision:true},{incomplete:true},{wrongAccount:true},{workerChanged:true},{}]){
  const p=provider(options);let authorizations=0;
  await assert.rejects(applyExactApiRouteCreation({input,approvedDigest,token:'fixture-token',request:p.request,
   reauthorize:async x=>{authorizations++;return Object.keys(options).length||authorizations===1?x:'expired';}}));
  assert.equal(p.methods.filter(([method])=>method==='POST').length,0);
 }
});
test('uncertain POST or failed canonical readback never retries and never emits success',async()=>{
 for(const options of [{timeout:true},{differentAfter:true},{wrongDirect:true},{badAck:true}]){
  const p=provider(options);
  await assert.rejects(applyExactApiRouteCreation({input,approvedDigest,token:'fixture-token',request:p.request,reauthorize:async x=>x}),/attempted once/);
  assert.equal(p.methods.filter(([method])=>method==='POST').length,1);
 }
});

test('a dedicated zone token never reaches account endpoints and is the only token used for route POST',async()=>{
 const p=provider(),seen=new Set();
 const wrapped=async(url,opts)=>{
  const zone=new URL(url).pathname.startsWith('/client/v4/zones/');
  assert.equal(opts.headers.Authorization,'Bearer '+(zone?'zone-only':'account-only'));
  if(opts.method==='POST')assert.ok(zone);
  seen.add(zone);
  return p.request(url,opts);
 };
 const r=await applyExactApiRouteCreation({input,approvedDigest,token:'account-only',zoneToken:'zone-only',
  request:wrapped,reauthorize:async v=>v});
 assert.equal(r.route.id,newRoute.id);assert.equal(seen.size,2);
});
test('missing zone permission stops before writes and reports only an endpoint class and status',async()=>{
 const p=provider();
 const wrapped=(url,opts)=>new URL(url).pathname.endsWith('/zones/'+zone)
  ?Promise.resolve(Response.json({message:'sensitive fixture body'},{status:403})):p.request(url,opts);
 await assert.rejects(applyExactApiRouteCreation({input,approvedDigest,token:'fixture',request:wrapped,reauthorize:async v=>v}),
  e=>e.message==='Canonical route read unavailable (zone metadata, HTTP 403)');
 assert.ok(!p.methods.some(([method])=>method==='POST'));
});