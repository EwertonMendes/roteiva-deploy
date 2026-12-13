
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {readFileSync,realpathSync,mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {bindRecurringFirebaseProd,checkedRecurringProof,reproContract} from './verify-web-firebase-recurring-prod.mjs';
import {verifyScopedDevAcceptanceReceipt} from './verify-web-dev-scoped-acceptance.mjs';
import {guardFirebaseStage,prepareFirebaseHostingCopy,verifyFirebaseHostingCopy,readFirebaseHostingRelease,verifyFirebaseHosting} from './guard-web-firebase-stage.mjs';
import {inspectFirebaseRecurringProd} from './verify-web-firebase-recurring-prod-readiness.mjs';
import {checkDevControllerContext} from './verify-dev-source-admission.mjs';
const repo='EwertonMendes/roteiva-deploy',e=process.env,project='roteiva-web-prod';
const writer={file:'web-cloudflare-current-master-prod.yml',blob:'1f45be96265cd878a7a1af23f8079bf3a1918377',
 job:'Publish exact sealed Cloudflare Web PROD',step:'Verify exact ledger, promote one app version, and observe active MCP',
 marker:'ROTEIVA_WEB_CLOUDFLARE_RECURRING_PROD_V1'};
const observer={file:'web-cloudflare-current-master-prod-observe.yml',blob:'657de93415cbf15da2d9163829fe4a85910700c0',
 job:'Observe exact recurring Cloudflare Web PROD without writes',step:'Record live app Worker, rollback and exact D1 ledger',
 marker:'ROTEIVA_WEB_CLOUDFLARE_RECURRING_PROD_OBSERVED_V1'};
const acceptanceBlob='82542ef635767ef35b19a3a361596642e43c24dc';
const repro={...reproContract,blob:'11e9a48eccc5eb9c6ec533bee0634fb298963ba1'};

export async function verifyRecurringHostingOrigins(receipt,request=fetch){
 await verifyFirebaseHosting(receipt,request);
 const url=new URL('/roteiva-build.json','https://roteiva-web-prod.web.app');
 url.searchParams.set('checked',receipt.sourceSha);
 const r=await request(url,{method:'GET',redirect:'error',cache:'no-store',
  headers:{'Cache-Control':'no-cache'},signal:AbortSignal.timeout(12_000)});
 assert.ok(r.status===200&&r.url===url.href);
 const file=Buffer.from(await r.arrayBuffer());
 assert.ok(file.length<65536);
 assert.equal(createHash('sha256').update(file).digest('hex'),receipt.buildMarkerDigest);
}

export async function runCanonicalRecurringHosting({receipt,baseline,stage,runnerTemp,inspect,latest,live,smoke=verifyRecurringHostingOrigins,
 write,wait=ms=>new Promise(r=>setTimeout(r,ms)),notify=console.log}){
 const expected='roteiva-web-prod '+receipt.sourceSha+' '+receipt.core+' '+receipt.hostingDigest;
 assert.equal(receipt.target,'prod'); assert.equal(receipt.project,project); assert.equal(receipt.storybook,null);
 await latest();
 const current=await live();
 assert.equal(current.releaseId,baseline.currentRelease);
 assert.equal(current.versionId,baseline.currentVersion);
 notify('ROLLBACK_BASELINE '+current.releaseId+' '+current.versionId);
 if(baseline.current===receipt.sourceSha){
  assert.equal(current.message,expected,'Same SHA already live with different bytes; refuse an unreviewed rewrite');
  await smoke(receipt);
  await inspect();
  assert.deepEqual(await live(),current);
  return {published:false,current,previous:current};
 }
 const scratch=mkdtempSync(join(realpathSync(runnerTemp),'web-firebase-hosting-'));
 try {
  const copy={original:stage,scratch,runnerTemp,receipt};
  prepareFirebaseHostingCopy(copy);verifyFirebaseHostingCopy(copy);
  await latest();
  assert.deepEqual(await live(),current);
  await write({scratch,message:expected});
  verifyFirebaseHostingCopy(copy);
  for(const ms of [0,3000,6000,12000]){
   try{
    await wait(ms);
    const observed=await live();
    assert.ok(observed.releaseId!==current.releaseId&&observed.versionId!==current.versionId&&
      observed.type==='DEPLOY'&&observed.message===expected);
    await smoke(receipt);
    const after=await inspect();
    assert.equal(after.current,receipt.sourceSha);
    assert.equal(after.currentRelease,observed.releaseId);assert.equal(after.currentVersion,observed.versionId);
    assert.deepEqual(await live(),observed);
    return {published:true,current:observed,previous:current};
   }catch{ /* Retry only readback. A non-green write never authorizes another write. */ }
  }
  throw Error('Hosting was called exactly once; verify canonical live and rollback state independently before any retry.');
 }finally{rmSync(scratch,{recursive:true,force:true});}
}
async function main(){
 checkDevControllerContext(e);
 assert.equal(e.GITHUB_RUN_ATTEMPT,'1');
 assert.equal(e.GITHUB_WORKFLOW_SHA,e.GITHUB_SHA);
 assert.equal(e.GITHUB_WORKFLOW_REF,repo+'/.github/workflows/firebase-release.yml@refs/heads/master');
 assert.equal(e.FIREBASE_PROJECT_ID,project);
 assert.equal(e.CONFIRMATION,'DEPLOY ROTEIVA PROD');
 assert.ok(e.ACCESS_TOKEN&&!e.SOURCE_READ_TOKEN);
 const api=async path=>{
  const f=await fetch('https://api.github.com/repos/'+repo+path,{method:'GET',redirect:'error',
   headers:{Authorization:'Bearer '+e.GH_TOKEN,Accept:'application/vnd.github+json',Connection:'close'},signal:AbortSignal.timeout(15000)});
  assert.ok(f.ok);return f.json();
 };
 const logs=id=>execFileSync('gh',['api','--allow-escape-sequences','/repos/'+repo+'/actions/jobs/'+id+'/logs'],
  {encoding:'utf8',timeout:25000,maxBuffer:16*1024*1024,env:{PATH:e.PATH,GH_TOKEN:e.GH_TOKEN,GH_HOST:'github.com',GH_PROMPT_DISABLED:'1'},stdio:['ignore','pipe','pipe']});
 const common={api,logs,head:e.GITHUB_SHA}, sourceSha=e.SOURCE_SHA,ciRunId=e.SOURCE_CI_RUN_ID,reproRunId=e.REPRO_RUN_ID;
 const get=(pin,runId)=>checkedRecurringProof({...common,pin,runId});
 const q=await get(repro,reproRunId),partition=JSON.parse(q.receipt).partition;
 const dev=await verifyScopedDevAcceptanceReceipt({api,logs,controllerSha:e.GITHUB_SHA,sourceSha,ciRunId,
  acceptRunId:e.DEV_ACCEPT_RUN,workflowBlob:acceptanceBlob});
 const w=await get(writer,e.WORKER_RUN),o=await get(observer,e.WORKER_OBSERVATION_RUN);
 const typed={sourceSha,head:e.GITHUB_SHA,ciRunId,reproRunId,partition,dev,
  writer:{runId:e.WORKER_RUN,completed:w.completed,receipt:JSON.parse(w.receipt)},
  observer:{completed:o.completed,receipt:JSON.parse(o.receipt)}};
 const verify=()=>bindRecurringFirebaseProd(typed);
 verify();
 const latest=async()=>{
  assert.equal((await api('/git/ref/heads/master')).object?.sha,e.GITHUB_SHA);
  const list=await api('/actions/workflows/'+writer.file+'/runs?branch=master&event=workflow_dispatch&per_page=1');
  assert.equal(String(list.workflow_runs?.[0]?.id),e.WORKER_RUN);
  assert.equal(list.workflow_runs[0].conclusion,'success');
  assert.equal((await api('/actions/runs/'+e.WORKER_RUN)).run_attempt,1);
  assert.equal((await api('/actions/runs/'+e.WORKER_OBSERVATION_RUN)).run_attempt,1);
  verify();
 };
 const runnerTemp=realpathSync(e.RUNNER_TEMP),stage=join(runnerTemp,'firebase-recurring-prod-stage');
 const plan=JSON.parse(readFileSync(join(runnerTemp,'firebase-recurring-prod-readiness.json'),'utf8'));
 const receipt=guardFirebaseStage({stage,target:'prod',sourceSha,expectedCore:partition.aggregateCore});
 assert.deepEqual([plan.sourceSha,plan.root,plan.core,plan.hostingDigest],[sourceSha,partition.root,receipt.core,receipt.hostingDigest]);
 const inspect=()=>inspectFirebaseRecurringProd({plan,token:e.ACCESS_TOKEN});
 const baseline=await inspect();
 const live=()=>readFirebaseHostingRelease({target:'prod',accessToken:e.ACCESS_TOKEN});
 const write=async({scratch,message})=>{
  try{
   execFileSync(join(e.GITHUB_WORKSPACE,'tooling/firebase-deploy/node_modules/.bin/firebase'),
    ['deploy','--config',join(scratch,'firebase.controller.json'),'--only','hosting:'+project,'--project',project,'--non-interactive','--message',message],
    {cwd:scratch,env:{PATH:e.PATH,HOME:e.HOME,GOOGLE_APPLICATION_CREDENTIALS:e.GOOGLE_APPLICATION_CREDENTIALS},
     encoding:'utf8',timeout:300000,maxBuffer:6_000_000,stdio:['ignore','pipe','pipe']});
  }catch{throw Error('Hosting command incomplete; independently verify live state before any retry.');}
 };
 const final=await runCanonicalRecurringHosting({receipt,baseline,stage,runnerTemp,inspect,latest,live,write});
 console.log(final.published?'ROTEIVA_WEB_FIREBASE_RECURRING_PROD_HOSTING_V1':'ROTEIVA_WEB_FIREBASE_RECURRING_PROD_ALREADY_LIVE_V1',
  JSON.stringify({sourceSha,controllerSha:e.GITHUB_SHA,root:partition.root,core:receipt.core,hostingDigest:receipt.hostingDigest,
  releaseId:final.current.releaseId,versionId:final.current.versionId,previousReleaseId:final.previous.releaseId,previousVersionId:final.previous.versionId}));
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)main().catch(()=>{
 console.error('No successful recurring Firebase PROD receipt. If Hosting was called, independently verify the live release before any retry.');process.exitCode=1;
});

