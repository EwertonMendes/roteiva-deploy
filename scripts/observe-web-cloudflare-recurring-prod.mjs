import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import { ACCOUNT, APP, UUID } from './verify-web-prod-preservation.mjs';
import { DB, inspectProdRuntime, prodObserveClient } from './observe-web-cloudflare-prod.mjs';
import { exactSingleVersion, recurringProdMessage } from './web-cloudflare-recurring-prod.mjs';
import {verifyRecurringCfProdAuthority,recurringProdProofApi,recurringProdProofLogs} from './verify-web-cloudflare-recurring-prod-authority.mjs';

const controller='EwertonMendes/roteiva-deploy',sourceRepo='EwertonMendes/roteiva-web';
const writerPin=Object.freeze({file:'web-cloudflare-current-master-prod.yml',blob:'1f45be96265cd878a7a1af23f8079bf3a1918377',
 job:'Publish exact sealed Cloudflare Web PROD',step:'Verify exact ledger, promote one app version, and observe active MCP',
 marker:'ROTEIVA_WEB_CLOUDFLARE_RECURRING_PROD_V1'});
const base='/client/v4/accounts/'+ACCOUNT+'/workers/scripts/'+APP;
const immutableMigrations=/^\d{4}_[a-zA-Z0-9_-]+\.sql$/;
const hash=/^[a-f0-9]{64}$/;

export function validateRecurringWriterMarker(marker,expected){
 assert.deepEqual(Object.keys(marker).sort(),'schema controllerSha sourceSha sourceCiRunId target reproRunId partitionRoot aggregateCore workerVersion'.split(' ').sort());
 assert.deepEqual([marker.schema,marker.controllerSha,marker.sourceSha,marker.sourceCiRunId,marker.target,marker.reproRunId,marker.partitionRoot,marker.aggregateCore],
  [1,expected.controllerSha,expected.sourceSha,expected.sourceCiRunId,'prod',expected.reproRunId,expected.partitionRoot,expected.aggregateCore]);
 assert.match(marker.workerVersion,UUID);
 return marker.workerVersion;
}
export async function inspectRecurringCfProduction({current,previous,readCurrent,readPrevious,expected,source,publicGet}){
 assert.match(current,UUID);assert.match(previous,UUID);assert.notEqual(current,previous);
 const app=async()=>{
  const [active,retained]=(await readCurrent(base+'/deployments')).deployments;
  assert.equal(active.strategy,'percentage');
  const ids={active:exactSingleVersion(active,current),prior:exactSingleVersion(retained,previous)};
  assert.notEqual(ids.active,ids.prior);
  const [v,old]=await Promise.all([readCurrent(base+'/versions/'+current),readPrevious(base+'/versions/'+previous)]);
  assert.equal(v.id,current);assert.equal(old.id,previous);
  assert.equal(v.annotations?.['workers/message'],recurringProdMessage(expected.sourceSha,expected.aggregateCore));
  const bindings=rows=>[...rows].sort((x,y)=>x.name.localeCompare(y.name));
  assert.deepEqual(bindings(v.resources.bindings),bindings(old.resources.bindings),'Existing production bindings changed');
  assert.deepEqual(v.resources.script_runtime,old.resources.script_runtime,'Existing production runtime changed');
  return ids;
 };
 const ids=await app();
 // Existing canonical observer checks immutable MCP/issuer active revisions,
 // service role, D1 identities with fixed SELECT, retention and public smoke.
 const ledgerDigest=await inspectProdRuntime({read:readCurrent,version:current,candidate:false,source,publicGet});
 assert.match(ledgerDigest,hash);
 assert.deepEqual(await app(),ids);
 return ledgerDigest;
}

async function run(){
 const e=process.env,options={observer:true};
 assert.equal(e.CLOUDFLARE_ACCOUNT_ID,ACCOUNT);assert.equal(e.CLOUDFLARE_D1_DATABASE_ID,DB);
 assert.ok(!e.GOOGLE_APPLICATION_CREDENTIALS&&!e.ACTIONS_ID_TOKEN_REQUEST_TOKEN);
 const review=await verifyRecurringCfProdAuthority(e,options);
 const api=recurringProdProofApi(controller,e.GH_TOKEN),logs=recurringProdProofLogs(e.GH_TOKEN);
 const sourceApi=recurringProdProofApi(sourceRepo,e.SOURCE_READ_TOKEN);
 const {checkedRecurringProof}=await import('./verify-web-firebase-recurring-prod.mjs');
 const runId=e.WRITER_RUN_ID;
 const prove=async()=>{
  const p=await checkedRecurringProof({api,logs,head:e.GITHUB_SHA,runId,pin:writerPin});
  assert.ok(p.completed<=Date.now()&&Date.now()-p.completed<=90*60_000,'Writer proof is too old');
  const list=await api('/actions/workflows/'+writerPin.file+'/runs?branch=master&event=workflow_dispatch&per_page=5');
  assert.equal(list.workflow_runs?.[0]?.id,Number(runId),'Newer protected writer requires explicit inspection');
  const marker=JSON.parse(p.receipt);
  return {current:validateRecurringWriterMarker(marker,review.prod),p};
 };
 const p=await prove();
 const migrations=(await sourceApi('/contents/api/migrations?ref='+review.prod.sourceSha)).filter(x=>immutableMigrations.test(x.name));
 const publicGet=async url=>{
  assert.ok(url==='https://api.roteiva.com/health'||url==='https://mcp.roteiva.com/.well-known/oauth-protected-resource');
  const r=await fetch(url,{method:'GET',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(15000)});
  assert.equal(r.status,200);return r.json();
 };
 const previous=e.PREVIOUS_PROD_WORKER;
 const readCurrent=prodObserveClient(e.CLOUDFLARE_API_TOKEN,p.current);
 const readPrevious=prodObserveClient(e.CLOUDFLARE_API_TOKEN,previous);
 const ledgerDigest=await inspectRecurringCfProduction({current:p.current,previous,readCurrent,readPrevious,expected:review.prod,source:migrations,publicGet});
 assert.deepEqual(await prove(),p);
 assert.deepEqual(await verifyRecurringCfProdAuthority(e,options),review);
 const {controllerSha,sourceSha,sourceCiRunId,reproRunId,partitionRoot,aggregateCore}=review.prod;
 console.log('ROTEIVA_WEB_CLOUDFLARE_RECURRING_PROD_OBSERVED_V1 '+JSON.stringify({schema:1,controllerSha,sourceSha,sourceCiRunId,
  target:'prod',reproRunId,partitionRoot,aggregateCore,writerRunId:runId,workerVersion:p.current,ledgerDigest}));
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)run().catch(()=>{
 console.error('Recurring production Cloudflare receipt could not be authenticated or independently observed. No changes attempted.');
 process.exitCode=1;
});
