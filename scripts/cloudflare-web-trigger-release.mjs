import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { TARGETS, SHA, HASH, RUN } from './cloudflare-web-infra-plan.mjs';
import { verifyDevSourceAdmission } from './verify-dev-source-admission.mjs';
import { executeReviewedTriggerPlan, planReviewedTriggerChanges } from './cloudflare-web-trigger-plan.mjs';
import { createTriggerProvider } from './cloudflare-web-trigger-provider.mjs';

import { planExactApiRouteCreation,applyExactApiRouteCreation } from './cloudflare-web-route-create.mjs';

const CONTROLLER='EwertonMendes/roteiva-deploy';
const SOURCE='EwertonMendes/roteiva-web';
const OWNER='33728924';
const exact=(o,ks)=>assert.deepEqual(Object.keys(o).sort(),ks.sort());
const bytesHash=b=>createHash('sha256').update(b).digest('hex');

export function bindTriggerDescriptor({descriptor,source,bytes,controllerSha,sourceSha,target}){
 exact(descriptor,['schema','sourceSha','configSha256','targets']);
 assert.equal(descriptor.schema,1);
 assert.equal(descriptor.sourceSha,sourceSha);
 assert.equal(bytesHash(bytes),descriptor.configSha256,'Reviewed Wrangler config changed');
 exact(descriptor.targets,['dev','prod']);
 const d=descriptor.targets[target], wanted=source.env?.[target];
 exact(d,['zone','before','wanted']);
 assert.equal(wanted?.name,TARGETS[target].worker);
 assert.equal(wanted.account_id,TARGETS[target].account);
 assert.deepEqual([...wanted.triggers.crons].sort(),[...d.wanted.schedules].sort());
 const queues=(wanted.queues?.consumers??[]).map(q=>({
  name:q.queue, deadLetter:q.dead_letter_queue, settings:{
   batch_size:q.max_batch_size, max_wait_time_ms:q.max_batch_timeout*1000,
   max_concurrency:q.max_concurrency??null, max_retries:q.max_retries, retry_delay:q.retry_delay??0
  }
 })).sort((a,b)=>a.name.localeCompare(b.name));
 assert.deepEqual(queues,d.wanted.queues.map(({name,deadLetter,settings})=>({name,deadLetter,settings}))
   .sort((a,b)=>a.name.localeCompare(b.name)),'Desired consumer config diverges from reviewed source');
 assert.ok(!wanted.route,'Use a reviewed path-only route list');
 const routes=(wanted.routes??[]).map(r=>{
  exact(r,['pattern','zone_id']); assert.equal(r.zone_id,d.zone); return r.pattern;
 }).sort();
 assert.deepEqual(routes,d.wanted.routes.map(r=>r.pattern).sort(),'Desired routes diverge from reviewed source');
 if(target==='dev')assert.equal(d.zone,null,'DEV has no managed DNS zone');
 else assert.ok([...d.before.routes,...d.wanted.routes].every(r=>r.pattern.startsWith('api.roteiva.com/')),
  'Only reviewed API paths are in scope');
 return planReviewedTriggerChanges({target,sourceSha,controllerSha,zone:d.zone,before:d.before,wanted:d.wanted});
}
const github=(repo,token)=>async path=>{
 assert.ok(token);
 const r=await fetch('https://api.github.com/repos/'+repo+path,{redirect:'error',cache:'no-store',
  signal:AbortSignal.timeout(20000),headers:{Authorization:'Bearer '+token,Accept:'application/vnd.github+json'}});
 assert.ok(r.ok,'GitHub provenance unavailable (HTTP '+r.status+')');return r.json();
};
const isHead=(r,sha)=>assert.ok(r.ref==='refs/heads/master'&&r.object?.type==='commit'&&r.object?.sha===sha,
 'Reviewed master changed');
export function dispatchScope(e){
 assert.equal(e.GITHUB_REPOSITORY,CONTROLLER);assert.equal(String(e.GITHUB_REPOSITORY_ID),'1469367994');
 assert.equal(e.GITHUB_REF,'refs/heads/master');assert.equal(e.GITHUB_ACTOR_ID,OWNER);
 assert.equal(e.GITHUB_TRIGGERING_ACTOR,'EwertonMendes');assert.equal(e.GITHUB_EVENT_NAME,'workflow_dispatch');
 assert.equal(e.GITHUB_RUN_ATTEMPT,'1');
 const {GITHUB_SHA:controllerSha,SOURCE_SHA:sourceSha,SOURCE_CI_RUN:ci,TARGET:target,PLAN_ID:planId}=e;
 assert.match(controllerSha??'',SHA);assert.match(sourceSha??'',SHA);assert.match(ci??'',RUN);
 assert.ok(Object.hasOwn(TARGETS,target));
 assert.match(planId??'',/^[a-z][a-z0-9-]{2,60}$/);return {controllerSha,sourceSha,ci,target,planId};
}
async function run(e,mode){
 assert.ok(['plan','verify','apply','route-plan','route-apply'].includes(mode));
 const scope=dispatchScope(e);
 const {controllerSha,sourceSha,ci,target,planId}=scope;
 const code=github(CONTROLLER,e.GH_TOKEN),sourceApi=github(SOURCE,e.SOURCE_READ_TOKEN);
 const descriptorPath='infra/approved/cloudflare-triggers/'+planId+'.json';
 async function provenance(){
  const [c,s]=await Promise.all([code('/git/ref/heads/master'),sourceApi('/git/ref/heads/master')]);
  isHead(c,controllerSha);isHead(s,sourceSha);
  await verifyDevSourceAdmission({sourceApi,mode:'reviewed-master-dev',sourceSha,expectedMaster:sourceSha,runId:ci});
 }
 await provenance();
 const [g,s]=await Promise.all([code('/contents/'+descriptorPath+'?ref='+controllerSha),
  sourceApi('/contents/api/wrangler.jsonc?ref='+sourceSha)]);
 const decode=(f,path)=>{
  assert.ok(f.path===path&&f.type==='file'&&f.encoding==='base64'&&typeof f.content==='string'&&f.content.length<=250000);
  const b=Buffer.from(f.content,'base64');
  assert.equal(createHash('sha1').update('blob '+b.length+'\0').update(b).digest('hex'),f.sha);
  return b;
 };
 const descriptorBytes=decode(g,descriptorPath);
 assert.deepEqual(readFileSync(new URL('../'+descriptorPath,import.meta.url)),descriptorBytes);
 const bytes=decode(s,'api/wrangler.jsonc');
 if(mode==='route-plan'||mode==='route-apply'){
  assert.equal(target,'prod','DEV has no approved zone; no PROD fallback');
  const descriptor=JSON.parse(descriptorBytes);
  exact(descriptor,['schema','sourceSha','configSha256','aggregateCore','route']);
  assert.equal(descriptor.schema,1);assert.equal(descriptor.sourceSha,sourceSha);
  assert.equal(descriptor.configSha256,bytesHash(bytes),'Approved source config changed');
  assert.match(descriptor.aggregateCore,HASH);
  exact(descriptor.route,['target','zone','worker','version','pattern','baseline']);
  const route=planExactApiRouteCreation(descriptor.route);
  const sealed=bytesHash(Buffer.from(JSON.stringify({route:route.digest,sourceSha,controllerSha,ci,descriptor:bytesHash(descriptorBytes)})));
  if(mode==='route-plan'){
   assert.ok(!e.CLOUDFLARE_API_TOKEN,'Planner must not have Cloudflare credentials');
   console.log('ROTEIVA_CLOUDFLARE_ROUTE_PLAN_V1',sealed);return;
  }
  assert.equal(sealed,e.APPROVED_DIGEST,'Route digest does not match immutable source and descriptor');
  assert.equal(e.CLOUDFLARE_ACCOUNT_ID,TARGETS.prod.account);
  const versionUrl='https://api.cloudflare.com/client/v4/accounts/'+TARGETS.prod.account+'/workers/scripts/'+TARGETS.prod.worker+'/versions/'+route.version;
  const health=async()=>{
   const r=await fetch(TARGETS.prod.origin+'/health',{redirect:'error',cache:'no-store',signal:AbortSignal.timeout(12000)});
   assert.equal(r.status,200,'Canonical API health did not pass');
  };
  const authorize=async()=>{
   await provenance();
   const response=await fetch(versionUrl,{headers:{Authorization:'Bearer '+e.CLOUDFLARE_API_TOKEN},redirect:'error',cache:'no-store',signal:AbortSignal.timeout(15000)});
   assert.ok(response.ok,'Could not verify the exact prior PROD Worker');
   const body=await response.json();assert.equal(body.success,true);
   const v=body.result;assert.equal(v.id,route.version);
   assert.equal(v.annotations?.['workers/message'],'roteiva-web-prod '+sourceSha+' '+descriptor.aggregateCore,
    'PROD Worker does not carry the approved source and payload');
   return route.digest;
  };
  await health();
  await applyExactApiRouteCreation({input:descriptor.route,approvedDigest:route.digest,reauthorize:authorize,token:e.CLOUDFLARE_API_TOKEN,zoneToken:e.CLOUDFLARE_ROUTE_API_TOKEN||undefined});
  await health();
  console.log('ROTEIVA_CLOUDFLARE_ROUTE_VERIFIED_V1',sealed);
  return;
 }

 const p=bindTriggerDescriptor({descriptor:JSON.parse(descriptorBytes),source:JSON.parse(bytes),bytes,...scope});
 await provenance();
 if(mode==='plan'){
  assert.ok(!e.CLOUDFLARE_API_TOKEN,'Planner must not have Cloudflare credentials');
  console.log('ROTEIVA_CLOUDFLARE_TRIGGER_PLAN_V1',p.digest,p.ops.map(x=>x.kind).join(',')||'no-change');
  return;
 }
 assert.match(e.APPROVED_DIGEST??'',HASH);assert.equal(e.APPROVED_DIGEST,p.digest);
 assert.equal(e.CLOUDFLARE_ACCOUNT_ID,TARGETS[target].account);
 if(mode==='verify')assert.equal(p.ops.length,0,'Verify mode never writes; use a separately approved apply');
 // Deliberately do not enable production mutations until DEV release linkage is enforced and verified.
 if(mode==='apply')assert.equal(target,'dev','Production trigger mutation is not enabled');
 const {schema,digest,ops,...input}=p;
 const a=createTriggerProvider({input,approvedDigest:digest,token:e.CLOUDFLARE_API_TOKEN});
 const receipt=await executeReviewedTriggerPlan({input,approvedDigest:digest,...a,
  reauthorize:provenance,verifyRuntime:async ()=>{
   const r=await fetch(TARGETS[target].origin+'/health',{redirect:'error',signal:AbortSignal.timeout(12000)});
   assert.equal(r.status,200,'Cloudflare canonical runtime health failed');
  }});
 console.log('ROTEIVA_CLOUDFLARE_TRIGGER_VERIFIED_V1 '+JSON.stringify(receipt));
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)
 run(process.env,process.argv[2]).catch(e=>{
  console.error('Cloudflare trigger stage stopped without a success receipt: '+e.message);
  process.exitCode=1;
 });
