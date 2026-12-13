
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {cpSync,lstatSync,readFileSync,writeFileSync,realpathSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {runIsolatedProdRepro} from './prepare-web-prod-current-master-repro.mjs';
import {checkedRecurringProof,reproContract,verifyRecurringProdReproReceipt} from './verify-web-firebase-recurring-prod.mjs';
import {guardFirebaseStage,readFirebaseHostingRelease,safeFirebaseConfig} from './guard-web-firebase-stage.mjs';
import {readFirebaseProdPublicConfig} from './verify-existing-firebase-prod-readiness.mjs';
import {observeFirebase,firebaseReadClient} from './prepare-web-firebase-indexes.mjs';
import {checkDevControllerContext} from './verify-dev-source-admission.mjs';

const repo='EwertonMendes/roteiva-deploy', project='roteiva-web-prod';
const repro={...reproContract,blob:'11e9a48eccc5eb9c6ec533bee0634fb298963ba1'};
const hash=x=>createHash('sha256').update(x).digest('hex');
const hex=/^[a-f0-9]{64}$/;
const sha=/^[a-f0-9]{40}$/;
const e=process.env;

function proofClient(token){
 assert.ok(token);
 return async path=>{
  const q=await fetch('https://api.github.com/repos/'+repo+path,{method:'GET',redirect:'error',cache:'no-store',
   signal:AbortSignal.timeout(15_000),headers:{Authorization:'Bearer '+token,Accept:'application/vnd.github+json',Connection:'close'}});
  assert.ok(q.ok);return q.json();
 };
}

export function selectFirebaseRebuiltPlan({stage,sourceSha,partition}){
 const receipt=guardFirebaseStage({stage,target:'prod',sourceSha,expectedCore:partition.aggregateCore});
 assert.equal(receipt.storybook,null);
 const config=safeFirebaseConfig(stage,'prod','hosting');
 assert.equal(config.hosting.site,project);
 const read=path=>{
  const file=join(stage,path), st=lstatSync(file);
  assert.ok(st.isFile()&&st.nlink===1&&st.size<1_000_000);
  return readFileSync(file);
 };
 return {target:'prod',sourceSha,root:partition.root,core:partition.aggregateCore,hostingDigest:receipt.hostingDigest,
  indexes:read('firestore.indexes.json').toString('base64'),rulesSha256:hash(read('firestore.rules'))};
}

export async function inspectFirebaseRecurringProd({plan,token,provider=fetch,publicReader=fetch,observe=observeFirebase}){
 assert.equal(plan.target,'prod'); assert.match(plan.sourceSha,sha);
 for(const key of ['root','core','hostingDigest','rulesSha256'])assert.match(plan[key],hex);
 assert.ok(typeof plan.indexes==='string'&&plan.indexes.length<1_400_000);
 const desired=JSON.parse(Buffer.from(plan.indexes,'base64'));
 assert.ok(Array.isArray(desired.indexes)&&desired.indexes.length>0&&Array.isArray(desired.fieldOverrides)&&desired.fieldOverrides.length===0);
 const get=request=>(url,opts)=>{assert.equal(opts.method,'GET');return request(url,opts);};
 const params={target:'prod',accessToken:token,request:get(provider)};
 const before=await readFirebaseHostingRelease(params), live=await readFirebaseProdPublicConfig(get(publicReader));
 const convergence=await observe({target:'prod',desired,expectedRulesSha256:plan.rulesSha256,
  request:firebaseReadClient('prod',token,get(provider))});
 assert.ok(convergence.converged&&convergence.rulesMatch,'Firebase PROD rules or desired indexes are not exact and READY');
 const after=await readFirebaseHostingRelease(params);
 assert.deepEqual(before,after,'Canonical live Hosting immutable release changed while inspecting');
 assert.equal(await readFirebaseProdPublicConfig(get(publicReader)),live);
 return {schema:1,disposition:'readiness-only-no-provider-write',candidate:plan.sourceSha,partitionRoot:plan.root,
  core:plan.core,hostingDigest:plan.hostingDigest,current:live,currentRelease:after.releaseId,currentVersion:after.versionId,
  rulesSha256:plan.rulesSha256,indexes:convergence.indexes};
}

async function main(){
 checkDevControllerContext(e);
 assert.equal(e.GITHUB_WORKFLOW_REF,repo+'/.github/workflows/firebase-release.yml@refs/heads/master');
 assert.equal(e.GITHUB_WORKFLOW_SHA,e.GITHUB_SHA);
 assert.equal(e.GITHUB_RUN_ATTEMPT,'1');
 assert.equal(e.FIREBASE_PROJECT_ID,project);
 const file=join(realpathSync(e.RUNNER_TEMP),'firebase-recurring-prod-readiness.json');
 if(['rebuild','rebuild-for-publish'].includes(process.argv[2])){
  const api=proofClient(e.GH_TOKEN), logs=id=>execFileSync('gh',['api','--allow-escape-sequences',
   '/repos/'+repo+'/actions/jobs/'+id+'/logs'],{encoding:'utf8',timeout:25000,maxBuffer:16*1024*1024,
    env:{PATH:e.PATH,GH_TOKEN:e.GH_TOKEN,GH_HOST:'github.com',GH_PROMPT_DISABLED:'1'},stdio:['ignore','pipe','pipe']});
  const evidence=await checkedRecurringProof({api,logs,runId:e.REPRO_RUN_ID,head:e.GITHUB_SHA,pin:repro});
  const receipt=JSON.parse(evidence.receipt);
  const fresh=await runIsolatedProdRepro({builds:1,mode:'firebase-readiness',emit:false,inspect:({stage,sha:sourceSha,admission,digest})=>{
   const partition=verifyRecurringProdReproReceipt(receipt,{head:e.GITHUB_SHA,sourceSha,sourceCiRunId:admission.sourceCiRunId,
    sourceCiJob:admission.sourceCiJob,admissionRunId:admission.controllerRunId,admissionJob:admission.admissionJob,admissionDigest:admission.digest});
   assert.equal(digest.manifestSha256,receipt.manifestSha256);
   assert.deepEqual(digest.partition,partition);
   const plan=selectFirebaseRebuiltPlan({stage,sourceSha,partition});
   if(process.argv[2]==='rebuild-for-publish')cpSync(stage,join(realpathSync(e.RUNNER_TEMP),'firebase-recurring-prod-stage'),{recursive:true,errorOnExist:true,force:false});
   return plan;
  }});
  writeFileSync(file,JSON.stringify(fresh.extra),{mode:0o600,flag:'wx'});
 }else{
  assert.equal(process.argv[2],'inspect');
  assert.ok(e.ACCESS_TOKEN&&!e.SOURCE_READ_TOKEN);
  const st=lstatSync(file);
  assert.ok(st.isFile()&&st.nlink===1&&st.size<1_500_000);
  const plan=JSON.parse(readFileSync(file,'utf8'));
  assert.equal(plan.sourceSha,e.SOURCE_SHA);
  console.log('ROTEIVA_WEB_FIREBASE_RECURRING_PROD_READINESS_V1',JSON.stringify(await inspectFirebaseRecurringProd({plan,token:e.ACCESS_TOKEN})));
 }
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)main().catch(()=>{
 console.error('Recurring Firebase PROD readiness stopped without publishing. Check bounded prior phase output.');process.exitCode=1;
});

