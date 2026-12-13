import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { checkDevControllerContext } from './verify-dev-source-admission.mjs';
import { readDevBenchmarkApi } from './rehearse-web-dev-provider-open-pr.mjs';
import { applyScopedFirebaseInfra,planScopedFirebaseInfra,readScopedFirebaseInfraSource } from './plan-web-firebase-scoped-infra.mjs';
import { getFirebaseLane } from './guard-web-firebase-stage.mjs';

const OWNER=33728924,REPO=1469367994,CL='EwertonMendes/roteiva-deploy';
const SOURCE='EwertonMendes/roteiva-web',WF='firebase-release.yml';
const J='Plan or apply only reviewed Firebase Firestore infrastructure';
const STEP='Verify or apply reviewed Firestore rules and additive indexes';
const MARKER='ROTEIVA_FIREBASE_INFRA_PLAN_V1 ';
const ID=/^[1-9][0-9]{0,14}$/, SHA=/^[a-f0-9]{40}$/, HASH=/^[a-f0-9]{64}$/;
const LIMIT=16*1024*1024;
function marker(raw){
  assert.ok(typeof raw==='string'&&Buffer.byteLength(raw)<=LIMIT,'Missing bounded infra receipt');
  const rows=raw.split(/\r?\n/).map(l=>l.replace(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z /,'')).filter(l=>l.startsWith(MARKER));
  assert.equal(rows.length,1,'Expected one authenticated read-only infrastructure plan');
  return JSON.parse(rows[0].slice(MARKER.length));
}

export async function verifiedFirebaseInfraPlan({api,logs,controllerSha,planRunId,target,sourceSha,sourceCiRun}){
  assert.match(planRunId,ID);assert.match(sourceCiRun,ID);assert.match(controllerSha,SHA);assert.match(sourceSha,SHA);
  const {project}=getFirebaseLane(target);
  const current=async()=>assert.equal((await api('/git/ref/heads/master')).object?.sha,controllerSha,'Current controller changed');
  await current();
  const wf=await api('/actions/workflows/'+WF);
  assert.ok(Number.isSafeInteger(wf.id)&&wf.state==='active'&&wf.path==='.github/workflows/'+WF);
  const p='/actions/runs/'+planRunId;
  const valid=run=>assert.ok(run.id===Number(planRunId)&&run.workflow_id===wf.id&&run.head_sha===controllerSha&&
    run.head_branch==='master'&&run.event==='workflow_dispatch'&&run.status==='completed'&&run.conclusion==='success'&&
    run.display_title==='Plan Firebase Firestore '+target+' (no writes)'&&run.repository?.id===REPO&&run.head_repository?.id===REPO&&
    run.actor?.id===OWNER&&run.triggering_actor?.id===OWNER&&Number.isSafeInteger(run.run_attempt)&&run.run_attempt>0,
    'Expected separately successful owner-only Firestore plan');
  const first=await api(p);valid(first);
  const jobs=await api(p+'/attempts/'+first.run_attempt+'/jobs?per_page=100');
  const owners=jobs.jobs?.filter(j=>j.name===J)??[];
  assert.equal(owners.length,1);
  const [job]=owners;
  assert.ok(Number.isSafeInteger(job.id)&&job.head_sha===controllerSha&&job.run_attempt===first.run_attempt&&
    job.conclusion==='success'&&job.status==='completed');
  const steps=job.steps?.filter(x=>x.name===STEP)??[];
  assert.ok(steps.length===1&&steps[0].status==='completed'&&steps[0].conclusion==='success');
  assert.equal((await api(p+'/artifacts?per_page=1')).total_count,0);
  const plan=marker(await logs(job.id));
  assert.ok(plan.disposition==='read-only-plan'&&plan.target===target&&plan.project===project&&plan.sourceSha===sourceSha&&
    plan.sourceCiRun===sourceCiRun&&plan.additiveOnly===true);
  for(const k of ['rulesSha256','indexesSha256','planDigest','planStateSha256','liveRulesSha256','liveRulesIdentity'])assert.match(plan[k],HASH);
  const after=await api(p);valid(after);assert.equal(after.run_attempt,first.run_attempt);
  await current();
  return plan;
}

function readEnv(e){
  checkDevControllerContext(e);
  const target=e.INFRA_LANE;
  const {project}=getFirebaseLane(target);
  assert.equal(e.FIREBASE_PROJECT_ID,project);
  assert.ok(e.FIREBASE_DEPLOY_ACCOUNT.endsWith('@'+project+'.iam.gserviceaccount.com'));
  assert.ok(['verify-infra','prepare-index','publish-rules'].includes(e.INFRA_PHASE));
  assert.match(e.INFRA_SOURCE_SHA,SHA);assert.match(e.INFRA_SOURCE_CI,ID);
  if(e.INFRA_PHASE!=='verify-infra'){
    assert.match(e.INFRA_PLAN_RUN,ID);
    assert.equal(e.INFRA_CONFIRMATION,'APLICAR FIRESTORE ROTEIVA '+target.toUpperCase());
    if(target==='prod')assert.match(e.INFRA_DEV_PROOF_RUN,ID);
  }else assert.ok(!e.INFRA_PLAN_RUN&&!e.INFRA_DEV_PROOF_RUN&&!e.INFRA_CONFIRMATION);
  return target;
}
function authApis(e){
  const api=readDevBenchmarkApi(CL,e.GH_TOKEN);
  const sourceApi=readDevBenchmarkApi(SOURCE,e.SOURCE_READ_TOKEN);
  const logs=async id=>execFileSync('gh',['api','--allow-escape-sequences','repos/'+CL+'/actions/jobs/'+id+'/logs'],{
    env:{PATH:e.PATH,GH_TOKEN:e.GH_TOKEN,GH_PROMPT_DISABLED:'1'},encoding:'utf8',timeout:25000,maxBuffer:LIMIT,stdio:['ignore','pipe','pipe']});
  return {api,sourceApi,logs};
}
async function execute(e=process.env,preflight=false){
  const target=readEnv(e),{api,sourceApi,logs}=authApis(e);
  const ctx={api,logs,controllerSha:e.GITHUB_SHA,sourceSha:e.INFRA_SOURCE_SHA,sourceCiRun:e.INFRA_SOURCE_CI};
  const current=async()=>assert.equal((await api('/git/ref/heads/master')).object?.sha,ctx.controllerSha);
  await current();
  const source=()=>readScopedFirebaseInfraSource({sourceApi,sourceSha:ctx.sourceSha,ciRunId:ctx.sourceCiRun,target});
  const sealed=await source();
  if(preflight){
    if(e.INFRA_PHASE!=='verify-infra'){
      await verifiedFirebaseInfraPlan({...ctx,target,planRunId:e.INFRA_PLAN_RUN});
      if(target==='prod'){
        const dev=await verifiedFirebaseInfraPlan({...ctx,target:'dev',planRunId:e.INFRA_DEV_PROOF_RUN});
        assert.ok(dev.rulesMatch&&dev.rulesSha256===sealed.hashes['firestore.rules']&&dev.indexesSha256===sealed.hashes['firestore.indexes.json']&&
          dev.indexes.pending+dev.indexes.missing+dev.indexes.failed===0,'Active DEV infrastructure proof required');
      }
    }
    await current();
    console.log('Verified immutable source, owner emulator-backed CI and explicit Firebase infra phase before WIF.');
    return;
  }
  if(e.INFRA_PHASE==='verify-infra'){
    const plan=await planScopedFirebaseInfra({sealed,token:e.ACCESS_TOKEN});
    const final=await source();assert.deepEqual(final.hashes,sealed.hashes);
    await current();
    console.log(MARKER+JSON.stringify(plan));
    return;
  }
  const readReviewedPlan=()=>verifiedFirebaseInfraPlan({...ctx,target,planRunId:e.INFRA_PLAN_RUN});
  const approvedPlan=await readReviewedPlan();
  const recheck=async()=>{
    await current();
    const now=await source();assert.deepEqual(now,sealed,'Reviewed Firestore source changed before an explicit mutation');
  };
  const verifyDevInfra=async()=>{
    const dev=await verifiedFirebaseInfraPlan({...ctx,target:'dev',planRunId:e.INFRA_DEV_PROOF_RUN});
    return {...dev,converged:dev.rulesMatch&&dev.indexes.pending+dev.indexes.missing+dev.indexes.failed===0};
  };
  const writeRules=async({project,bytes})=>{
    await recheck();
    assert.equal(project,getFirebaseLane(target).project);
    const temp=mkdtempSync(join(realpathSync(e.RUNNER_TEMP),'firestore-approved-rules-'));
    try{
      writeFileSync(join(temp,'firestore.rules'),bytes,{mode:0o600,flag:'wx'});
      const config=join(temp,'firebase.rules-only.json');
      writeFileSync(config,JSON.stringify({firestore:{rules:'firestore.rules'}}),{mode:0o600,flag:'wx'});
      execFileSync(join(e.GITHUB_WORKSPACE,'tooling','firebase-deploy','node_modules','.bin','firebase'),
        ['deploy','--config',config,'--only','firestore:rules','--project',project,'--non-interactive'],
        {cwd:temp,env:{PATH:e.PATH,HOME:e.HOME,CI:'true',GOOGLE_APPLICATION_CREDENTIALS:e.GOOGLE_APPLICATION_CREDENTIALS},
          timeout:120000,maxBuffer:4_000_000,stdio:['ignore','pipe','pipe']});
    }finally{rmSync(temp,{recursive:true,force:true});}
  };
  const result=await applyScopedFirebaseInfra({sealed,approvedPlan,readReviewedPlan,verifyDevInfra,writeRules,token:e.ACCESS_TOKEN,
    phase:e.INFRA_PHASE,beforeIndexApply:recheck});
  console.log('ROTEIVA_FIREBASE_INFRA_APPLY_V1 '+JSON.stringify({target,sourceSha:sealed.sourceSha,...result}));
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  execute(process.env,process.argv[2]==='preflight').catch(()=>{
    console.error('Scoped Firebase infra stopped; inspect exact live rules/index state before any retry.');
    process.exitCode=1;
  });
}
