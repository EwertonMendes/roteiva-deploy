import assert from 'node:assert/strict';
import { ACCOUNT, APP, UUID } from './verify-web-prod-preservation.mjs';

const sha=/^[a-f0-9]{40}$/;
const hash=/^[a-f0-9]{64}$/;
const id=/^[1-9][0-9]{0,14}$/;
const deploymentUrl='https://api.cloudflare.com/client/v4/accounts/'+ACCOUNT+'/workers/scripts/'+APP+'/deployments';

const allowedRoot=new Set(['name','main','compatibility_date','compatibility_flags','workers_dev','preview_urls','env']);
const allowedProd=new Set(['name','workers_dev','preview_urls','account_id','vars','triggers','queues','r2_buckets','d1_databases',
 'send_email','observability','ratelimits','services','kv_namespaces']);
export function credentialedAppConfig(config){
 assert.ok(config&&Object.keys(config).every(key=>allowedRoot.has(key)),'Unknown main Worker upload configuration field');
 const prod=config.env?.prod;
 assert.ok(prod&&Object.keys(prod).every(key=>allowedProd.has(key)),'Unknown PROD Worker upload configuration field');
 assert.equal(config.main,'worker.js');
 assert.equal(prod.name,APP);
 assert.equal(prod.account_id,ACCOUNT);
 // Never present non-production settings, dynamic build, asset discovery,
 // plugin/hooks, or other environment declarations to the credentialed CLI.
 return {...structuredClone(config),env:{prod:structuredClone(prod)}};
}
export function recurringProdMessage(sourceSha,aggregateCore){
 assert.match(sourceSha,sha);assert.match(aggregateCore,hash);
 return 'roteiva-web-prod '+sourceSha+' '+aggregateCore;
}
export function exactSingleVersion(deployment,version){
 assert.match(deployment?.id??'',UUID);
 assert.deepEqual(deployment.versions?.map(row=>({version_id:row.version_id,percentage:row.percentage})),[{version_id:version,percentage:100}],'Expected exact sole production Worker version');
 return deployment.id;
}

export async function promoteRecurringProdVersion({token,version,previous,request=fetch}){
 assert.ok(token&&!/\s/.test(token));
 assert.match(previous,UUID);assert.match(version,UUID);assert.notEqual(version,previous);
 const headers={Authorization:'Bearer '+token,Accept:'application/json','Cache-Control':'no-cache'};
 const get=async()=>{
  const r=await request(deploymentUrl,{method:'GET',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(15000),headers});
  assert.ok(r.ok);const j=await r.json();assert.equal(j.success,true);
  assert.ok(Array.isArray(j.result?.deployments));return j.result.deployments;
 };
 const prior=exactSingleVersion((await get())[0],previous);
 const body={strategy:'percentage',versions:[{version_id:version,percentage:100}]};
 const sent=await request(deploymentUrl,{method:'POST',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(25000),
  headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify(body)});
 assert.ok(sent.ok,'Uncertain traffic update; never retry automatically');
 const [active,retained]=await get();
 assert.equal(active?.strategy,'percentage');
 const published=exactSingleVersion(active,version);assert.notEqual(published,prior);
 assert.equal(exactSingleVersion(retained,previous),prior,'Previous production rollback record not proven');
 return {published,prior};
}

export function authorizeRecurringIntent({proof,sourceSha,controllerSha,sourceCiRunId,reproRunId,previous,now=Date.now()}){
 assert.match(sourceSha,sha);assert.match(controllerSha,sha);
 assert.match(sourceCiRunId,id);assert.match(reproRunId,id);assert.match(previous,UUID);
 const {prod,dev}=proof;
 assert.equal(prod.sourceSha,sourceSha);assert.equal(dev.sourceSha,sourceSha);
 assert.equal(prod.controllerSha,controllerSha);assert.equal(dev.controllerSha,controllerSha);
 assert.equal(prod.sourceCiRunId,sourceCiRunId);assert.equal(dev.sourceCiRunId,sourceCiRunId);
 assert.equal(prod.target,'prod');assert.equal(dev.target,'dev');assert.equal(prod.reproRunId,reproRunId);
 assert.match(prod.partitionRoot,hash);assert.match(prod.aggregateCore,hash);assert.match(dev.devPartitionRoot,hash);
 assert.ok([proof.devCompleted,proof.reproCompleted,now].every(Number.isFinite));
 assert.ok(Math.max(proof.devCompleted,proof.reproCompleted)<=now);
 assert.ok(now-proof.devCompleted<=45*60_000&&now-proof.reproCompleted<=120*60_000,'Required DEV/rehearsal evidence expired');
 return Object.freeze({sourceSha,controllerSha,sourceCiRunId,reproRunId,previous,partitionRoot:prod.partitionRoot,aggregateCore:prod.aggregateCore});
}

// The guarded adapter supplies authenticated reauthorization and canonical
// provider readback. No raw digest, single POST acknowledgement, or locally
// reconstructed proof grants publication authority.
export async function sequenceRecurringCloudflareProd({requestIntent,reauthorize,readBaseline,verifySealedStage,upload,
 inspectUploaded,readLedger,promote,activateInfrastructure=async()=>{},smoke,checkRollback,now=Date.now}){
 const authorized=async()=>authorizeRecurringIntent({...requestIntent,proof:await reauthorize(),now:now()});
 const expected=await authorized();
 const baseline=await readBaseline(expected.previous);
 assert.equal(baseline.appVersion,expected.previous);
 const reviewed=await verifySealedStage(expected);
 assert.equal(reviewed.partitionRoot,expected.partitionRoot);assert.equal(reviewed.aggregateCore,expected.aggregateCore);
 const ledger=await readLedger(expected.previous);assert.match(ledger,hash);
 assert.deepEqual(await authorized(),expected);
 assert.deepEqual(await readBaseline(expected.previous),baseline);
 const candidate=await upload(recurringProdMessage(expected.sourceSha,expected.aggregateCore));
 assert.match(candidate,UUID);assert.notEqual(candidate,expected.previous);
 await inspectUploaded(candidate,baseline);
 assert.deepEqual(await verifySealedStage(expected),reviewed);
 assert.deepEqual(await authorized(),expected);
 assert.deepEqual(await readBaseline(expected.previous),baseline);
 assert.equal(await readLedger(expected.previous),ledger);
 const traffic=await promote({version:candidate,previous:expected.previous});
 assert.match(traffic.published,UUID);assert.match(traffic.prior,UUID);
 await activateInfrastructure(candidate);
 const live=await readBaseline(candidate);
 assert.deepEqual(live,{...baseline,appVersion:candidate});
 await smoke(candidate);
 assert.deepEqual(await readBaseline(candidate),live);
 assert.equal(await readLedger(candidate),ledger);
 await checkRollback({traffic,candidate,previous:expected.previous});
 assert.deepEqual(await authorized(),expected);
 return Object.freeze({schema:1,controllerSha:expected.controllerSha,sourceSha:expected.sourceSha,
  sourceCiRunId:expected.sourceCiRunId,target:'prod',reproRunId:expected.reproRunId,
  partitionRoot:expected.partitionRoot,aggregateCore:expected.aggregateCore,workerVersion:candidate});
}
