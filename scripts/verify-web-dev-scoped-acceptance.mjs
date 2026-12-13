
import assert from 'node:assert/strict';
import {appendFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {verifyScopedDevCloudflareObservation} from './verify-web-cloudflare-dev-scoped-readback.mjs';
import {observeLiveFirebaseDev} from './observe-web-dev-firebase-hosting.mjs';

export const acceptance=Object.freeze({file:'web-dev-scoped-acceptance.yml',job:'Accept exact scoped Web DEV without provider authority',
 step:'Record both independently read-back live provider versions',marker:'ROTEIVA_WEB_DEV_SCOPED_ACCEPTED_V1'});
const writer={file:'firebase-release.yml',job:'Publish Firebase-only DEV Hosting from reviewed current master',
 step:'Publish only canonical Firebase DEV Hosting with exact independent Worker evidence',marker:'ROTEIVA_WEB_FIREBASE_SCOPED_DEV_V1'};
const observer={file:writer.file,job:'Observe scoped Firebase DEV Hosting (no writes)',
 step:'Read canonical scoped Firebase DEV Hosting, application and Storybook',marker:'ROTEIVA_WEB_FIREBASE_SCOPED_DEV_OBSERVED_V1'};
const cap=/^[1-9][0-9]{0,14}$/, sha=/^[a-f0-9]{40}$/, hash=/^[a-f0-9]{64}$/, version=/^[a-f0-9]{16}$/, hostingReleaseId=/^[1-9][0-9]{15}$/;
const historical=Object.freeze({runId:'49151612516',head:'1b099924f84cd56a96e231f39f3d2ff6d73e9907',
 source:'b99eb31fd1a74aa649dfe5d4586422cd7a2ea58d',ci:'49148743738',job:151199547892,blob:'3cd02f23abbf29ca584061dd56407cb3d369fb04',
 root:'b2eba19c1f339bc9a48ae82b4a3c14e1949346c01d56e5d3224ef8818708dabc',core:'c32caf1440e5af30b6db1f4718d23c99030dd524443ee9819dd0e439e907e802',
 fields:['0e0c6e747394ba08484b6e077e0448980e526bb0ffe31464e272a16339f78f10','1797189281146000','8f9403847e7587a2','1797181246736000','c15eeaf96f406e7c']});
async function checked({api,logs,runId,head,contract,blob,jobId}){
 assert.match(runId??'',cap); assert.match(head??'',sha);
 const route='/actions/runs/'+runId, file='.github/workflows/'+contract.file;
 const wf=await api('/actions/workflows/'+contract.file);
 assert.ok(wf.path===file&&wf.state==='active'&&Number.isSafeInteger(wf.id));
 if(blob!==undefined)assert.equal((await api('/contents/'+file+'?ref='+head)).sha,blob);
 const validate=run=>assert.ok(run.id===Number(runId)&&run.workflow_id===wf.id&&run.head_sha===head&&
  run.event==='workflow_dispatch'&&run.head_branch==='master'&&run.status==='completed'&&run.conclusion==='success'&&
  run.run_attempt===1&&run.repository?.id===1469367994&&run.head_repository?.id===1469367994&&
  run.actor?.id===33728924&&run.triggering_actor?.id===33728924,'Invalid immutable DEV receipt origin');
 validate(await api(route));
 const jobs=(await api(route+'/attempts/1/jobs?per_page=100')).jobs.filter(j=>j.name===contract.job);
 assert.equal(jobs.length,1);
 const [job]=jobs;
 assert.ok(Number.isSafeInteger(job.id)&&(jobId===undefined||job.id===jobId)&&job.head_sha===head&&
  job.conclusion==='success'&&job.status==='completed');
 const steps=job.steps.filter(s=>s.name===contract.step);
 assert.ok(steps.length===1&&steps[0].status==='completed'&&steps[0].conclusion==='success');
 const raw=await logs(job.id);
 assert.ok(typeof raw==='string'&&Buffer.byteLength(raw)<=16*1024*1024);
 const prefix=contract.marker+' ';
 const matches=raw.split(/\r?\n/).map(l=>l.replace(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z /,'')).filter(l=>l.startsWith(prefix));
 assert.equal(matches.length,1);
 assert.equal((await api(route+'/artifacts?per_page=1')).total_count,0);
 validate(await api(route));
 const completed=Date.parse(job.completed_at);
 assert.ok(Number.isFinite(completed));
 return {payload:matches[0].slice(prefix.length),completed};
}

export function parseScopedFirebaseWriterMarker(payload,{sourceSha,partitionRoot}){
 const [source,root,hostingDigest,releaseId,versionId,previousRelease,previousVersion,...rest]=payload.split(' ');
 assert.ok(rest.length===0&&source===sourceSha&&root===partitionRoot&&hash.test(hostingDigest)&&hostingReleaseId.test(releaseId)&&
  hostingReleaseId.test(previousRelease)&&version.test(versionId)&&version.test(previousVersion)&&releaseId!==previousRelease&&versionId!==previousVersion);
 return {source,root,hostingDigest,releaseId,versionId,previousRelease,previousVersion};
}

export async function verifiedScopedFirebaseDevWriter({api,logs,controllerSha,sourceSha,ciRunId,firebaseRun,cf}){
 const archived=firebaseRun===historical.runId;
 if(archived){
  assert.deepEqual([sourceSha,ciRunId,cf.partitionRoot,cf.aggregateCore],
    [historical.source,historical.ci,historical.root,historical.core]);
 }
 const base=await checked({api,logs,runId:firebaseRun,head:archived?historical.head:controllerSha,contract:writer,
  blob:archived?historical.blob:undefined,jobId:archived?historical.job:undefined});
 const {source,root,hostingDigest,releaseId,versionId,previousRelease,previousVersion}=parseScopedFirebaseWriterMarker(base.payload,{sourceSha,partitionRoot:cf.partitionRoot});
 if(archived)assert.deepEqual([hostingDigest,releaseId,versionId,previousRelease,previousVersion],historical.fields);
 return {source,root,core:cf.aggregateCore,runId:firebaseRun,hostingDigest,releaseId,versionId,completed:base.completed};
}

export function bindScopedDevAcceptance({sourceSha,controllerSha,ciRunId,cf,fb,observation,now=Date.now()}){
 const fields=observation.payload.split(' ');
 assert.deepEqual(fields,[sourceSha,cf.partitionRoot,cf.aggregateCore,fb.runId,fb.releaseId,fb.versionId,fb.hostingDigest]);
 assert.ok(observation.completed>fb.completed&&now>=observation.completed&&now-observation.completed<=15*60_000,
   'Independent scoped DEV Hosting observation expired or did not follow publication');
 return {schema:1,controllerSha,sourceSha,sourceCiRunId:ciRunId,target:'dev',devPartitionRoot:cf.partitionRoot,
    workerVersion:cf.version,hostingRelease:fb.releaseId,hostingVersion:fb.versionId,hostingDigest:fb.hostingDigest};
}
export async function verifyScopedDevAcceptanceReceipt({api,logs,controllerSha,sourceSha,ciRunId,acceptRunId,workflowBlob}){
 assert.match(workflowBlob??'',sha);
 const {payload,completed}=await checked({api,logs,runId:acceptRunId,head:controllerSha,contract:acceptance,blob:workflowBlob});
 const receipt=JSON.parse(payload);
 assert.deepEqual(Object.keys(receipt).sort(),'schema controllerSha sourceSha sourceCiRunId target devPartitionRoot workerVersion hostingRelease hostingVersion hostingDigest'.split(' ').sort());
 assert.deepEqual([receipt.schema,receipt.controllerSha,receipt.sourceSha,receipt.sourceCiRunId,receipt.target],[1,controllerSha,sourceSha,ciRunId,'dev']);
 assert.ok(hash.test(receipt.devPartitionRoot)&&hash.test(receipt.hostingDigest)&&hostingReleaseId.test(receipt.hostingRelease)&&version.test(receipt.hostingVersion)&&
  /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(receipt.workerVersion));
 return {receipt,completed};
}

let phase='inspect-runtime-context';
const mark=value=>{phase=value;console.log('SCOPED_DEV_EVIDENCE_PHASE '+value);};
const delay=()=>new Promise(resolve=>setTimeout(resolve,650));
export async function boundedGetJson(request,{pause=delay}={}){
 for(let n=0;n<2;n++){
  let response;
  try{response=await request();}
  catch(error){
   if(n===0&&(error?.name==='TimeoutError'||error?.name==='AbortError'||
      ['UND_ERR_CONNECT_TIMEOUT','UND_ERR_SOCKET','ECONNRESET','ETIMEDOUT','EAI_AGAIN'].includes(error?.cause?.code))){
     await pause(); continue;
   }
   throw Error('transient or rejected GitHub transport');
  }
  if(response.ok)return response.json();
  if(n===0&&[502,503,504].includes(response.status)){await pause();continue;}
  throw Error('GitHub protected lookup rejected (HTTP '+response.status+')');
 }
 throw Error('GitHub protected lookup unavailable');
}
function client(repo,token){
 assert.ok(token,'missing existing scoped source credential');
 return p=>boundedGetJson(()=>fetch('https://api.github.com/repos/'+repo+p,{method:'GET',redirect:'error',cache:'no-store',
  headers:{Authorization:'Bearer '+token,Accept:'application/vnd.github+json',Connection:'close'},signal:AbortSignal.timeout(10_000)}));
}
async function main(mode){
 const e=process.env,repo='EwertonMendes/roteiva-deploy';
 assert.ok(e.GITHUB_REPOSITORY===repo&&e.GITHUB_REPOSITORY_ID==='1469367994'&&e.GITHUB_EVENT_NAME==='workflow_dispatch'&&
  e.GITHUB_ACTOR==='EwertonMendes'&&e.GITHUB_ACTOR_ID==='33728924'&&e.GITHUB_RUN_ATTEMPT==='1'&&e.GITHUB_REF==='refs/heads/master'&&
  e.GITHUB_WORKFLOW_SHA===e.GITHUB_SHA);
 const observe=mode==='observe';
 assert.ok(mode==='accept'||mode==='authorize'||observe);
 assert.equal(e.GITHUB_WORKFLOW_REF,repo+'/.github/workflows/'+(mode==='accept'?acceptance.file:observer.file)+'@refs/heads/master');
 if(mode==='accept')assert.equal(e.CONFIRMATION,'ACEITO ESTA VERSAO ROTEIVA WEB DEV');
 if(!observe)assert.ok(!e.ACCESS_TOKEN&&!e.ACTIONS_ID_TOKEN_REQUEST_TOKEN&&!e.GOOGLE_APPLICATION_CREDENTIALS);
 if(observe){
  assert.ok(e.ACCESS_TOKEN&&e.FIREBASE_PROJECT_ID==='roteiva-web-dev'&&!e.SOURCE_READ_TOKEN);
  const fields=(e.OBSERVED_PAYLOAD??'').split(' ');
  const [source,root,core,runId,releaseId,versionId,hostingDigest]=fields;
  assert.ok(fields.length===7&&sha.test(source)&&hash.test(root)&&hash.test(core)&&cap.test(runId)&&
    hostingReleaseId.test(releaseId)&&version.test(versionId)&&hash.test(hostingDigest));
  const current=client(repo,e.GH_TOKEN);
  const exact=async()=>assert.equal((await current('/git/ref/heads/master')).object?.sha,e.GITHUB_SHA);
  await exact();
  await observeLiveFirebaseDev({proof:{source,root,core,runId,releaseId,versionId,hostingDigest},accessToken:e.ACCESS_TOKEN});
  await exact();
  console.log(observer.marker,fields.join(' '));
  return;
 }
 const api=client(repo,e.GH_TOKEN),sourceApi=client('EwertonMendes/roteiva-web',e.SOURCE_READ_TOKEN);
 const logs=async id=>{
  const result=spawnSync('gh',['api','--allow-escape-sequences','repos/'+repo+'/actions/jobs/'+id+'/logs'],
   {env:{PATH:e.PATH,GH_TOKEN:e.GH_TOKEN,GH_HOST:'github.com',GH_PROMPT_DISABLED:'1'},encoding:'utf8',timeout:25000,maxBuffer:16*1024*1024});
  assert.equal(result.status,0);return result.stdout;
 };
 const args={api,sourceApi,logs,controllerSha:e.GITHUB_SHA,sourceSha:e.SOURCE_SHA,ciRunId:e.SOURCE_CI_RUN,
  partitionRunId:e.PARTITION_RUN,workerRunId:e.WORKER_RUN,observationRunId:e.WORKER_OBSERVER_RUN,firebaseRun:e.FIREBASE_RUN};
 const exact=async()=>{
  assert.equal((await api('/git/ref/heads/master')).object?.sha,args.controllerSha);
  assert.equal((await sourceApi('/git/ref/heads/master')).object?.sha,args.sourceSha);
 };
 await exact();
 const cf=await verifyScopedDevCloudflareObservation(args);
 mark("verify-firebase-writer-run-workflow-and-receipt");
 const fb=await verifiedScopedFirebaseDevWriter({...args,cf});
 if(mode==='authorize'){
  await exact();
  assert.ok(e.GITHUB_OUTPUT);
  mark("seal-canonical-firebase-readback-input");
  appendFileSync(e.GITHUB_OUTPUT,'observed_payload='+[fb.source,fb.root,fb.core,fb.runId,fb.releaseId,fb.versionId,fb.hostingDigest].join(' ')+'\n');
 }else{
  mark("verify-fresh-firebase-dev-observation");
  const observation=await checked({api,logs,runId:e.FIREBASE_OBSERVER_RUN,head:args.controllerSha,contract:observer});
  const result=bindScopedDevAcceptance({...args,cf,fb,observation});
  await exact();
  console.log(acceptance.marker,JSON.stringify(result));
 }
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)
 main(process.argv[2]).catch(error=>{
  const reason=/^(GitHub protected lookup rejected \(HTTP \d{3}\)|missing existing scoped source credential|transient or rejected GitHub transport)$/.test(error.message)?error.message:"evidence check rejected";
  console.error("Scoped Web DEV stopped at "+phase+" ("+reason+"). No provider changes attempted.");process.exitCode=1;
 });

