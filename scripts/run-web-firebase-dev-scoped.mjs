import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFileSync,spawnSync} from 'node:child_process';
import {appendFileSync,lstatSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {prepareAdmittedDevArchive} from './prepare-admitted-dev-archive.mjs';
import {checkDevControllerContext,verifyDevSourceAdmission} from './verify-dev-source-admission.mjs';
import {verifyMasterDevPartitionForContinuation} from './verify-web-dev-master-partition-receipt.mjs';
import {scopedDevDockerArgs,readDevBenchmarkApi} from './rehearse-web-dev-provider-open-pr.mjs';
import {IMAGE,readPublicBuildConfig,isolateDiagnostic} from './prepare-web-dev-direct.mjs';
import {sealFirebaseDevStorybook} from './verify-web-provider-partition.mjs';
import {guardScopedFirebaseDevStage} from './guard-web-firebase-stage.mjs';
import {withVerifiedScopedFirebaseDevHosting} from './publish-web-firebase-dev-scoped.mjs';

const SOURCE='EwertonMendes/roteiva-web', CONTROLLER='EwertonMendes/roteiva-deploy';
const FIREBASE_FRONTEND_META=Object.freeze({
  'package.json':'2a0afc6bbe1d2e95640480a7c93b8a6eed4e3ed7',
  'pnpm-lock.yaml':'e921c17a6eeff5573720f3ef17450c0a61d3f02c',
  'pnpm-workspace.yaml':'27a6ff50a6cda2dda0f61abdb23742226774e10c',
  '.npmrc':'9f274d6425b9792ae0a70cb0b96a29fd98ec6ed6',
});
const PROJECT='roteiva-web-dev', HASH=/^[a-f0-9]{64}$/;
const blob=b=>createHash('sha1').update('blob '+b.length+'\0').update(b).digest('hex');
const logBound=16*1024*1024;
const phaseLabels=new Set(['Scoped Firebase master and observer trust','Cloudflare proof recheck','Firebase existing rules and indexes',
  'Firebase Hosting baseline','Hosting scoped scratch verification','Firebase Hosting write','Firebase Hosting app and Storybook readback',
  'Firebase rules and indexes after Hosting','Firebase immutable release readback']);
let currentPhase='Scoped Firebase master and observer trust';
const phase=value=>{
  assert.ok(phaseLabels.has(value));
  currentPhase=value;
  console.log('Scoped Firebase DEV phase: '+value);
};
function silently(cmd,args,{env,cwd,stage,maxBuffer=6_000_000,timeout=360000}){
  try{return execFileSync(cmd,args,{env,cwd,timeout,maxBuffer,stdio:['ignore','pipe','pipe']});}
  catch(error){throw Error('Scoped Firebase DEV stopped at '+(stage==='offline compile'?isolateDiagnostic(error.status):stage)+'.');}
}

export function reviewedFirebaseMetadata(entries){
  assert.deepEqual(Object.keys(entries).sort(),Object.keys(FIREBASE_FRONTEND_META).sort());
  return Object.entries(FIREBASE_FRONTEND_META).map(([path,expected])=>{
    const bytes=entries[path];
    assert.ok(Buffer.isBuffer(bytes)&&blob(bytes)===expected,'Firebase frontend metadata needs independent review');
    if(path!=='package.json')return [path,bytes];
    const pkg=JSON.parse(bytes);delete pkg.scripts;return [path,JSON.stringify(pkg)];
  });
}
function readContext(e){
  checkDevControllerContext(e);
  assert.equal(e.FIREBASE_PROJECT_ID,PROJECT);
  assert.match(e.FIREBASE_DEPLOY_ACCOUNT??'',/^[a-z][a-z0-9-]+@roteiva-web-dev\.iam\.gserviceaccount\.com$/);
  assert.match(e.SCOPED_SOURCE_SHA??'',/^[a-f0-9]{40}$/);
  for(const value of [e.SCOPED_SOURCE_CI_RUN,e.SCOPED_PARTITION_RUN,e.SCOPED_WORKER_RUN,e.SCOPED_OBSERVATION_RUN])
    assert.match(value??'',/^[1-9][0-9]{0,14}$/);
  assert.ok(e.RUNNER_TEMP&&e.GH_TOKEN&&e.SOURCE_READ_TOKEN);
  const api=readDevBenchmarkApi(CONTROLLER,e.GH_TOKEN);
  const sourceApi=readDevBenchmarkApi(SOURCE,e.SOURCE_READ_TOKEN);
  const logs=async id=>{
    assert.ok(Number.isSafeInteger(id)&&id>0);
    return silently('gh',['api','--allow-escape-sequences','/repos/'+CONTROLLER+'/actions/jobs/'+id+'/logs'],
      {env:{PATH:e.PATH,GH_TOKEN:e.GH_TOKEN,GH_HOST:'github.com',GH_PROMPT_DISABLED:'1'},stage:'controller proof log read',maxBuffer:logBound,timeout:25000}).toString('utf8');
  };
  return {api,sourceApi,logs,controllerSha:e.GITHUB_SHA,sourceSha:e.SCOPED_SOURCE_SHA,ciRunId:e.SCOPED_SOURCE_CI_RUN,
    partitionRunId:e.SCOPED_PARTITION_RUN,workerRunId:e.SCOPED_WORKER_RUN,observationRunId:e.SCOPED_OBSERVATION_RUN};
}

async function observer(context){
  // A missing or changed complementary reviewer blocks before WIF; no permissive substitute.
  const observer=(await context.api('/contents/.github/workflows/web-cloudflare-dev-scoped-readback.yml?ref='+context.controllerSha));
  assert.equal(observer.sha,'d215b7dc550b1b33876c157f9d6fa358a8c2b5eb','Scoped Cloudflare observer requires exact reviewed workflow');
  const {verifyScopedDevCloudflareObservation}=await import('./verify-web-cloudflare-dev-scoped-readback.mjs');
  return verifyScopedDevCloudflareObservation(context);
}

function stagedTree(value,runnerTemp){
  const base=realpathSync(runnerTemp),root=resolve(value);
  assert.ok(root.startsWith(base+'/web-dev-scoped-firebase-')&&/^[A-Za-z0-9]+$/.test(root.slice((base+'/web-dev-scoped-firebase-').length))&&
    realpathSync(root)===root&&lstatSync(root).isDirectory(),'Unexpected physical Firebase scoped staging root');
  const stage=join(root,'out','firebase');
  assert.ok(lstatSync(stage).isDirectory()&&realpathSync(stage)===stage);
  return {root,stage,seal:join(root,'scope-seal.json')};
}

export async function stageScopedFirebaseDev(e=process.env){
  assert.equal(process.platform,'linux');assert.ok(process.getuid()>0&&process.getgid()>0);
  assert.ok(!e.FIREBASE_TOKEN&&!e.GOOGLE_APPLICATION_CREDENTIALS&&!e.ACCESS_TOKEN,'Prepare must precede Firebase authentication');
  const ctx=readContext(e);
  const proof=await verifyMasterDevPartitionForContinuation(ctx), worker=await observer(ctx);
  const request={mode:'reviewed-master-dev',sourceSha:ctx.sourceSha,expectedMaster:ctx.sourceSha,runId:ctx.ciRunId};
  const admit=r=>verifyDevSourceAdmission({sourceApi:ctx.sourceApi,...r});
  const env=await readPublicBuildConfig(ctx.sourceApi,e.ROTEIVA_WEB_PUBLIC_BUILD_CONFIG);
  const root=mkdtempSync(join(realpathSync(e.RUNNER_TEMP),'web-dev-scoped-firebase-'));
  const path=k=>join(root,k);
  const gitEnv={PATH:e.PATH,HOME:root,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',GIT_TERMINAL_PROMPT:'0'};
  const DockerEnv={PATH:e.PATH,HOME:e.HOME};
  try{
    for(const k of ['clone','source','metadata','cache','out'])mkdirSync(path(k),{mode:0o700});
    silently('git',['init','--quiet'],{env:gitEnv,cwd:path('clone'),stage:'private Git initialization'});
    const auth=Buffer.from('x-access-token:'+e.SOURCE_READ_TOKEN).toString('base64');
    const snapshot=await prepareAdmittedDevArchive({request,admit,git:async args=>silently('git',args,{
      cwd:path('clone'),env:args[0]==='fetch'?{...gitEnv,GIT_CONFIG_COUNT:'1',GIT_CONFIG_KEY_0:'http.https://github.com/.extraheader',
        GIT_CONFIG_VALUE_0:'AUTHORIZATION: basic '+auth}:gitEnv,maxBuffer:350*1024*1024,stage:'admitted Git archive'})});
    assert.equal(snapshot.disposition,'no-write-master-proof');
    assert.deepEqual(snapshot.admission,proof.admission);
    const entries=Object.fromEntries(Object.keys(FIREBASE_FRONTEND_META).map(p=>[p,silently('git',['show',ctx.sourceSha+':'+p],
      {env:gitEnv,cwd:path('clone'),stage:'frontend lock metadata'})]));
    for(const [rel,data] of reviewedFirebaseMetadata(entries)){
      const dst=join(path('metadata'),rel);mkdirSync(dirname(dst),{recursive:true});writeFileSync(dst,data,{mode:0o600,flag:'wx'});
    }
    rmSync(path('clone'),{recursive:true,force:true});
    const unpack=spawnSync('tar',['-xf','-','--no-same-owner','-C',path('source')],{
      input:snapshot.bytes, env:gitEnv,stdio:['pipe','pipe','pipe'],timeout:60000,maxBuffer:6_000_000});
    assert.equal(unpack.status,0,'Exact admitted source extraction failed');
    silently('docker',['pull',IMAGE],{env:DockerEnv,stage:'approved toolchain pull'});
    const opts={provider:'firebase',sourceSha:ctx.sourceSha,uid:process.getuid(),gid:process.getgid(),cache:path('cache')};
    silently('docker',scopedDevDockerArgs({...opts,kind:'bootstrap',data:path('metadata')}),
      {env:DockerEnv,stage:'metadata-only frontend prefetch'});
    rmSync(path('metadata'),{recursive:true,force:true});
    const helper=fileURLToPath(new URL('./stage-web-firebase-scoped.mjs',import.meta.url));
    silently('docker',scopedDevDockerArgs({...opts,kind:'compile',data:path('source'),out:path('out'),helper,env}),
      {env:DockerEnv,stage:'offline compile'});
    for(const p of ['source','cache'])rmSync(path(p),{recursive:true,force:true});
    const {stage,seal}=stagedTree(root,e.RUNNER_TEMP);
    const storybook=sealFirebaseDevStorybook(stage);
    const receipt=guardScopedFirebaseDevStage({stage,masterProof:proof,ownerStorybook:storybook});
    assert.deepEqual(await verifyMasterDevPartitionForContinuation(ctx),proof);
    assert.deepEqual(await observer(ctx),worker);
    writeFileSync(seal,JSON.stringify({storybook,receipt,worker}),{mode:0o600,flag:'wx'});
    appendFileSync(e.GITHUB_OUTPUT,'scope_root='+root+'\n');
  }catch(error){rmSync(root,{recursive:true,force:true});throw error;}
}

export async function deployScopedFirebaseDev(e=process.env){
  const {root,stage,seal}=stagedTree(e.SCOPED_STAGE_ROOT,e.RUNNER_TEMP);
  try{
    const ctx=readContext(e);
    const masterProof=await verifyMasterDevPartitionForContinuation(ctx);
    const readback=()=>observer(ctx);
    const sealed=JSON.parse(readFileSync(seal,'utf8'));
    assert.deepEqual(await readback(),sealed.worker);
    const guarded=guardScopedFirebaseDevStage({stage,masterProof,ownerStorybook:sealed.storybook});
    assert.deepEqual(guarded,sealed.receipt);
    assert.match(guarded.hostingDigest,HASH);
    const cli=join(e.GITHUB_WORKSPACE,'tooling','firebase-deploy','node_modules','.bin','firebase');
    const credential=e.GOOGLE_APPLICATION_CREDENTIALS;
    assert.ok(credential&&lstatSync(credential).isFile()&&resolve(credential)===realpathSync(credential),'Existing WIF credential file required');
    const result=await withVerifiedScopedFirebaseDevHosting({stage,runnerTemp:e.RUNNER_TEMP,masterProof,ownerStorybook:sealed.storybook,
      accessToken:e.ACCESS_TOKEN,verifier:readback,phase,writeHosting:async({scratch,message})=>{
        silently(cli,['deploy','--config',join(scratch,'firebase.controller.json'),'--only','hosting:roteiva-web-dev',
          '--project',PROJECT,'--non-interactive','--message',message],{cwd:scratch,
          env:{PATH:e.PATH,HOME:e.HOME,CI:'true',GOOGLE_APPLICATION_CREDENTIALS:credential},
          stage:'Hosting provider write; verify current release before retry'});
      }});
    // Receipt is emitted only for a verified new immutable Hosting version. No-op is separate.
    if(!result.published){console.log('ROTEIVA_WEB_FIREBASE_SCOPED_DEV_ALREADY_LIVE_V1');return;}
    console.log('ROTEIVA_WEB_FIREBASE_SCOPED_DEV_V1 '+[result.sourceSha,result.partitionRoot,result.hostingDigest,
      result.release.releaseId,result.release.versionId,result.rollback.releaseId,result.rollback.versionId].join(' '));
  }finally{rmSync(root,{recursive:true,force:true});}
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const task=process.argv[2];
  const operation=task==='prepare'?stageScopedFirebaseDev:task==='publish-hosting'?deployScopedFirebaseDev:undefined;
  Promise.resolve().then(()=>{assert.ok(operation,'Choose audited scoped Firebase DEV phase');return operation();}).catch(error=>{
    const code=/^Firebase readback failed \(HTTP (\d{3})\)$/.exec(error.message)?.[1];
    console.error(/^Scoped Firebase DEV stopped at [a-zA-Z; -]+\.$/.test(error.message)?error.message:
      'Scoped Firebase DEV guard stopped at '+currentPhase+(code?' (HTTP '+code+')':'')+
      '; if a provider write was attempted, inspect live release before any retry.');
    process.exitCode=1;
  });
}
