import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { checkDevControllerContext } from './verify-dev-source-admission.mjs';
import { verifyProdReproAdmission } from './verify-web-prod-repro-admission.mjs';

const controller='EwertonMendes/roteiva-deploy', source='EwertonMendes/roteiva-web';
const writer='.github/workflows/web-cloudflare-current-master-prod.yml';
const observerPath='.github/workflows/web-cloudflare-current-master-prod-observe.yml';
const acceptance='.github/workflows/web-dev-scoped-acceptance.yml';
const acceptanceBlob='82542ef635767ef35b19a3a361596642e43c24dc';
const reproBlob='11e9a48eccc5eb9c6ec533bee0634fb298963ba1';
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const sha=/^[a-f0-9]{40}$/;
const numeric=/^[1-9][0-9]{0,14}$/;

export function recurringProdProofApi(repo,token){
 assert.ok(repo===controller||repo===source);
 assert.ok(typeof token==='string'&&token.length>0&&!/\s/.test(token));
 return async path=>{
  const r=await fetch('https://api.github.com/repos/'+repo+path,{method:'GET',redirect:'error',cache:'no-store',
   signal:AbortSignal.timeout(20000),headers:{Authorization:'Bearer '+token,Accept:'application/vnd.github+json','X-GitHub-Api-Version':'2022-11-28'}});
  assert.ok(r.ok,'Protected GitHub proof read failed');return r.json();
 };
}
export function recurringProdProofLogs(token){
 return async id=>{
  assert.ok(Number.isSafeInteger(id)&&id>0);
  const r=spawnSync('gh',['api','--allow-escape-sequences','/repos/'+controller+'/actions/jobs/'+id+'/logs'],{
   env:{PATH:process.env.PATH,GH_TOKEN:token,GH_HOST:'github.com',GH_PROMPT_DISABLED:'1'},encoding:'utf8',
   timeout:25000,maxBuffer:16*1024*1024,stdio:['ignore','pipe','pipe']});
  assert.equal(r.status,0,'Protected GitHub proof log unavailable');
  return r.stdout;
 };
}
function pinLocal(path){
 const bytes=readFileSync(new URL('../'+path,import.meta.url));
 return createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex');
}

export function checkRecurringWriterContext(e,{observer=false}={}){
 checkDevControllerContext(e);
 assert.equal(e.GITHUB_ACTOR,'EwertonMendes');assert.equal(e.GITHUB_RUN_ATTEMPT,'1');
 assert.equal(e.GITHUB_WORKFLOW_REF,controller+'/'+(observer?observerPath:writer)+'@refs/heads/master');
 assert.equal(e.GITHUB_WORKFLOW_SHA,e.GITHUB_SHA);assert.equal(e.EXPECTED_CONTROLLER_SHA,e.GITHUB_SHA);
 assert.equal(e.RELEASE_TARGET,'prod');
 assert.equal(e.CONFIRMATION,observer?'OBSERVAR ROTEIVA WEB PROD SEM ALTERACOES':'PUBLICAR ROTEIVA WEB PROD PRESERVANDO MCP');
 if(observer)assert.match(e.WRITER_RUN_ID,numeric);
 assert.match(e.SOURCE_SHA,sha);assert.match(e.PREVIOUS_PROD_WORKER,uuid);
 for(const key of ['SOURCE_CI_RUN_ID','SOURCE_CI_ATTEMPT','ADMISSION_RUN_ID','REPRO_RUN_ID','DEV_ACCEPT_RUN_ID'])
  assert.match(e[key],numeric);
 assert.equal(e.SOURCE_CI_ATTEMPT,'1');
}

export async function verifyRecurringCfProdAuthority(e=process.env,options){
 checkRecurringWriterContext(e,options);
 const api=recurringProdProofApi(controller,e.GH_TOKEN),sourceApi=recurringProdProofApi(source,e.SOURCE_READ_TOKEN),readLogs=recurringProdProofLogs(e.GH_TOKEN);
 const head=e.GITHUB_SHA,sourceSha=e.SOURCE_SHA;
 const current=async()=>{
  assert.equal((await api('/git/ref/heads/master')).object?.sha,head);
  assert.equal((await sourceApi('/git/ref/heads/master')).object?.sha,sourceSha);
 };
 await current();
 // These controller-owned modules must be separately reviewed and integrated
 // before this lane can run. Missing producer policy does not have a fallback.
 const {checkedRecurringProof,reproContract,verifyRecurringProdReproReceipt}=await import('./verify-web-firebase-recurring-prod.mjs');
 const {verifyScopedDevAcceptanceReceipt}=await import('./verify-web-dev-scoped-acceptance.mjs');
 assert.equal(pinLocal(acceptance),acceptanceBlob);
 assert.equal((await api('/contents/'+acceptance+'?ref='+head)).sha,acceptanceBlob);
 const admission=await verifyProdReproAdmission({api,sourceApi,logs:readLogs,controllerSha:head,sourceSha,
  sourceCiRunId:e.SOURCE_CI_RUN_ID,sourceCiAttempt:e.SOURCE_CI_ATTEMPT,admissionRunId:e.ADMISSION_RUN_ID});
 const proof=await checkedRecurringProof({api,logs:readLogs,runId:e.REPRO_RUN_ID,head,pin:{...reproContract,blob:reproBlob}});
 const prod=JSON.parse(proof.receipt);
 const partition=verifyRecurringProdReproReceipt(prod,{head,sourceSha,sourceCiRunId:admission.sourceCiRunId,
  sourceCiJob:admission.sourceCiJob,admissionRunId:admission.controllerRunId,admissionJob:admission.admissionJob,admissionDigest:admission.digest});
 const observedDev=await verifyScopedDevAcceptanceReceipt({api,logs:readLogs,controllerSha:head,sourceSha,
  ciRunId:admission.sourceCiRunId,acceptRunId:e.DEV_ACCEPT_RUN_ID,workflowBlob:acceptanceBlob});
 await current();
 const dev=observedDev.receipt;
 assert.ok(dev&&Number.isFinite(observedDev.completed));
 return {dev,partition,manifestSha256:prod.manifestSha256,devCompleted:observedDev.completed,reproCompleted:proof.completed,
  prod:{target:'prod',controllerSha:head,sourceSha,sourceCiRunId:admission.sourceCiRunId,reproRunId:e.REPRO_RUN_ID,
  partitionRoot:partition.root,aggregateCore:partition.aggregateCore}};
}
