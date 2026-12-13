import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { checkDevControllerContext } from './verify-dev-source-admission.mjs';
import { verifyProdReproAdmission } from './verify-web-prod-repro-admission.mjs';
import { createFreshProdProofReader, ScopedProofReadError } from './web-prod-proof-read.mjs';
import { IMAGE, PROD_PILOT, isolateDiagnostic, readPublicBuildConfig, dockerArgs, verifyProdActivationShape } from './prepare-web-prod-direct.mjs';
import { verifyBuiltRelease } from './verify-web-sealed-stage.mjs';
import { releasePartitionFromFullStage } from './verify-web-provider-partition.mjs';

const SOURCE='EwertonMendes/roteiva-web', CONTROLLER='EwertonMendes/roteiva-deploy';
const profile='active-mcp-candidate';
const tarLimit=350*1024*1024;
const blob=data=>createHash('sha1').update('blob '+data.length+'\0').update(data).digest('hex');
const META=Object.freeze({
  'package.json':'2a0afc6bbe1d2e95640480a7c93b8a6eed4e3ed7',
  'pnpm-lock.yaml':'e921c17a6eeff5573720f3ef17450c0a61d3f02c',
  'pnpm-workspace.yaml':'27a6ff50a6cda2dda0f61abdb23742226774e10c',
  '.npmrc':'9f274d6425b9792ae0a70cb0b96a29fd98ec6ed6',
  'api/package.json':'0f19675dca7d777cd4f196db314308a0fab889b0',
  'api/package-lock.json':'3ab1d3052c68b888d7f2a78c03c155e9f43b2280',
});

function silent(command,args,{env,cwd,timeout=360000,maxBuffer=6_000_000}={},stage) {
  try { return execFileSync(command,args,{env,cwd,timeout,maxBuffer,stdio:['ignore','pipe','pipe']}); }
  catch (error) {
    const reported=stage==='isolated offline compile'?isolateDiagnostic(error.status):stage;
    throw new Error('Private Web '+reported+' failed; command output suppressed');
  }
}
function physical(dir) {
  const s=lstatSync(dir);
  assert.ok(s.isDirectory()&&!s.isSymbolicLink(),'Expected isolated physical staging directory');
  return dir;
}
function regular(path,limit=20_000_000) {
  const s=lstatSync(path);
  assert.ok(s.isFile()&&!s.isSymbolicLink()&&s.size<=limit,'Unsafe staged build file');
  return readFileSync(path);
}
function validateOutputTree(root, directory=root, limits={files:0,bytes:0}) {
  physical(directory);
  for(const name of readdirSync(directory)) {
    const approvedHidden=directory===join(root,'dist')&&name==='.nojekyll';
    const inStorybook=directory===join(root,'dist','storybook') ||
      directory.startsWith(join(root,'dist','storybook')+sep);
    if(!approvedHidden){
      if(name.startsWith('.')){
        const code=directory===join(root,'dist','storybook')&&name==='.nojekyll'
          ? 'storybookKnownMarker' : directory===join(root,'api')&&name==='.wrangler'
            ? 'apiWranglerScratch' : inStorybook ? 'storybookHidden' : 'coreHidden';
        throw new SafeStageFailure(code);
      }
      if(!/^[A-Za-z0-9_@+.,()!-][A-Za-z0-9_@+.,()!-]*$/.test(name)||name.endsWith('.'))
        throw new SafeStageFailure(inStorybook?'storybookName':'coreName');
      if(name.toLowerCase()==='node_modules')throw new SafeStageFailure('modules');
    }
    const path=join(directory,name), st=lstatSync(path);
    if(st.isDirectory()&&!st.isSymbolicLink()){
      if(approvedHidden)throw new SafeStageFailure('type');
      validateOutputTree(root,path,limits);
    }else{
      if(st.isSymbolicLink())throw new SafeStageFailure('link');
      if(!st.isFile())throw new SafeStageFailure('type');
      if(st.nlink!==1)throw new SafeStageFailure('hardlink');
      if(st.size>30_000_000)throw new SafeStageFailure(inStorybook?'storybookFileLimit':'coreFileLimit');
      limits.files++; limits.bytes+=st.size;
      if(limits.files>2000||limits.bytes>180_000_000)throw new SafeStageFailure('totalLimit');
    }
  }
}

const STAGE_MESSAGES=Object.freeze({
  provenance:'reviewed source CI and digest provenance',
  config:'public build configuration validation',
  checkout:'private checkout and pinned dependency metadata',
  output:'isolated output discovery',
  inventory:'host staged file inventory and safety',
  storybookKnownMarker:'staged Storybook known dot marker not yet approved',
  storybookHidden:'staged Storybook hidden path',coreHidden:'staged core hidden path',
  apiWranglerScratch:'staged API Wrangler scratch path (forbidden)',
  storybookName:'staged Storybook path encoding',coreName:'staged core path encoding',
  modules:'staged dependency directory',type:'staged non-regular filesystem type',
  link:'staged symbolic link',hardlink:'staged hard link',
  storybookFileLimit:'staged Storybook per-file limit',coreFileLimit:'staged core per-file limit',
  totalLimit:'staged aggregate size and count limit',
  manifest:'staged manifest and target verification',
  parity:'core digest parity',
  copy:'host-owned stage copy',
  rehash:'host-owned stage rehash',
  cleanup:'private scratch cleanup and output emission',
});
class SafeStageFailure extends Error {
  constructor(code, summary={}){
    const fields=[];
    if(Number.isSafeInteger(summary.files)&&summary.files>=0&&summary.files<=2000)fields.push('files='+summary.files);
    if(/^[a-f0-9]{64}$/.test(summary.observed??''))fields.push('observed='+summary.observed);
    if(/^[a-f0-9]{64}$/.test(summary.expected??''))fields.push('expected='+summary.expected);
    super('Protected Web preparation failed at '+STAGE_MESSAGES[code]+(fields.length?' ('+fields.join(', ')+')':'')+'.');
  }
}
const safeStage=(code,fn)=>{
  try{return fn();}
  catch(error){if(error instanceof SafeStageFailure)throw error;throw new SafeStageFailure(code);}
};
const DB='ea4637b0-5021-4f3e-9d8b-39c44366d30d';

// Preserve the old pilot module's signed blob and all its behavior. Change
// only the two reviewed SHA-valued container arguments, never generic env.
export function recurringDockerArgs(args,sourceSha){
  assert.match(sourceSha,/^[a-f0-9]{40}$/);
  const original=dockerArgs({...args,profile});
  if(args.kind==='bootstrap')return original;
  const expected=['GITHUB_SHA','SOURCE_SHA'];
  for(const key of expected){
    const old=key+'='+PROD_PILOT.sha;
    const indexes=original.flatMap((value,index)=>value===old&&original[index-1]==='--env'?[index]:[]);
    assert.equal(indexes.length,1,'Expected one reviewed SHA argument');
    original[indexes[0]]=key+'='+sourceSha;
  }
  return original;
}

export function inspectRecurringStage(root,sourceSha,verify=verifyBuiltRelease,diagnose=()=>{}){
  diagnose('stage-inventory');
  safeStage('inventory',()=>validateOutputTree(root));
  diagnose('manifest-and-source');
  const stage=safeStage('manifest',()=>verify(root,'prod',sourceSha));
  assert.equal(stage.sourceSha,sourceSha);
  assert.equal(stage.storybook,null,'Storybook cannot enter PROD');
  const read=rel=>JSON.parse(regular(join(root,rel)));
  diagnose('active-mcp-shape');
  safeStage('manifest',()=>verifyProdActivationShape({profile,web:read('dist/roteiva-build.json'),
    api:read('api/wrangler.jsonc').env.prod,issuer:read('mcp/issuer.wrangler.jsonc'),server:read('mcp/server.wrangler.jsonc')}));
  return stage;
}

export function compareRecurringBuilds(first,second){
  assert.deepEqual(second,first,'Independent production builds did not match exactly');
  return first;
}

function controllerJobLog(id,token){
  assert.ok(Number.isSafeInteger(id)&&id>0);
  const r=spawnSync('gh',['api','--allow-escape-sequences','/repos/'+CONTROLLER+'/actions/jobs/'+id+'/logs'],{
    env:{PATH:process.env.PATH,GH_TOKEN:token,GH_HOST:'github.com',GH_PROMPT_DISABLED:'1'},
    encoding:'utf8',timeout:25000,maxBuffer:16*1024*1024,stdio:['ignore','pipe','pipe']});
  assert.equal(r.status,0,'Could not read scoped admission job log');
  return r.stdout;
}

let phase='initial-context';
const mark=step=>{phase=step;console.log('WEB_CURRENT_PROD_REPRO_PHASE '+step);};

export async function runIsolatedProdRepro({builds=2,mode="rehearsal",inspect,emit=true}={}){
  const env=process.env;
  checkDevControllerContext(env);
  assert.equal(env.GITHUB_ACTOR,'EwertonMendes');
  assert.equal(env.GITHUB_RUN_ATTEMPT,'1');
  assert.ok(mode==='rehearsal'||mode==='firebase-readiness');
  assert.equal(builds,mode==='rehearsal'?2:1);
  assert.equal(emit,mode==='rehearsal');
  if(mode==='firebase-readiness')assert.equal(typeof inspect,'function');
  assert.equal(env.GITHUB_WORKFLOW_REF,CONTROLLER+'/.github/workflows/'+(mode==='rehearsal'?'web-prod-current-master-repro.yml':'firebase-release.yml')+'@refs/heads/master');
  assert.equal(env.GITHUB_WORKFLOW_SHA,env.GITHUB_SHA);
  assert.equal(env.EXPECTED_CONTROLLER_SHA,env.GITHUB_SHA);
  assert.equal(env.CONFIRMATION,mode==='rehearsal'?'REHEARSE EXACT ROTEIVA WEB PROD NO DEPLOY':'VERIFICAR FIREBASE PROD SEM PUBLICAR');
  assert.ok(!env.CLOUDFLARE_API_TOKEN&&!env.GOOGLE_APPLICATION_CREDENTIALS&&!env.ACTIONS_ID_TOKEN_REQUEST_TOKEN&&!env.ACTIONS_ID_TOKEN_REQUEST_URL&&
    !env.ACCESS_TOKEN&&!env.CLOUDSDK_AUTH_CREDENTIAL_FILE_OVERRIDE&&!env.GOOGLE_GHA_CREDS_PATH);
  assert.equal(process.platform,'linux');
  assert.ok(env.RUNNER_TEMP&&env.SOURCE_READ_TOKEN&&process.getuid()>0&&process.getgid()>0);
  const sourceApi=createFreshProdProofReader({scope:'source',token:env.SOURCE_READ_TOKEN});
  const api=createFreshProdProofReader({scope:'controller',token:env.GH_TOKEN});
  const args={api,sourceApi,logs:id=>controllerJobLog(id,env.GH_TOKEN),controllerSha:env.GITHUB_SHA,
    sourceSha:env.SOURCE_SHA,sourceCiRunId:env.SOURCE_CI_RUN_ID,sourceCiAttempt:env.SOURCE_CI_ATTEMPT,admissionRunId:env.ADMISSION_RUN_ID};
  mark('admission-proof');
  const admission=await verifyProdReproAdmission(args);
  const sha=admission.sourceSha;
  mark('public-build-config');
  const config=await readPublicBuildConfig(sourceApi,env.ROTEIVA_WEB_PUBLIC_BUILD_CONFIG);
  mark('source-archive-and-reviewed-package-metadata');
  const temp=mkdtempSync(join(realpathSync(env.RUNNER_TEMP),'web-recurring-prod-repro-'));
  const clone=join(temp,'clone');
  const gitEnv={PATH:env.PATH,HOME:temp,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',GIT_TERMINAL_PROMPT:'0'};
  const dockerEnv={PATH:env.PATH,HOME:env.HOME};
  try {
    mkdirSync(clone,{mode:0o700});
    silent('git',['init','--quiet',clone],{env:gitEnv},'git init');
    const auth=Buffer.from('x-access-token:'+env.SOURCE_READ_TOKEN).toString('base64');
    silent('git',['fetch','--quiet','--no-tags','--depth=1','https://github.com/'+SOURCE+'.git',sha],
      {cwd:clone,env:{...gitEnv,GIT_CONFIG_COUNT:'1',GIT_CONFIG_KEY_0:'http.https://github.com/.extraheader',
        GIT_CONFIG_VALUE_0:'AUTHORIZATION: basic '+auth}},'git fetch');
    assert.equal(silent('git',['rev-parse','FETCH_HEAD'],{cwd:clone,env:gitEnv},'exact checkout verification').toString().trim(),sha);
    const pinned=Object.entries(META).map(([rel,expected])=>{
      const data=silent('git',['show',sha+':'+rel],{cwd:clone,env:gitEnv},'lock read');
      safeStage('checkout',()=>assert.equal(blob(data),expected));
      if(!rel.endsWith('package.json'))return [rel,data];
      const pkg=JSON.parse(data);delete pkg.scripts;
      return [rel,JSON.stringify(pkg)];
    });
    const tree=silent('git',['ls-tree','-r',sha],{cwd:clone,env:gitEnv},'tree verification').toString().trim();
    assert.ok(tree.split('\n').every(line=>/^100(?:644|755) blob [0-9a-f]{40}\t/.test(line)));
    const archive=silent('git',['archive','--format=tar',sha],{cwd:clone,env:gitEnv,maxBuffer:tarLimit},'clean source export');
    rmSync(clone,{recursive:true,force:true});
    mark('pinned-toolchain-pull');
    silent('docker',['pull',IMAGE],{env:dockerEnv},'approved toolchain pull');
    const compile=suffix=>{
      const checked=step=>mark('build-'+suffix+'-'+step);
      checked('extract-reviewed-source');
      const source=join(temp,'source-'+suffix),metadata=join(temp,'metadata-'+suffix),cache=join(temp,'cache-'+suffix);
      for(const path of [source,metadata,cache])mkdirSync(path,{mode:0o700});
      for(const [rel,data] of pinned){
        const path=join(metadata,rel);mkdirSync(resolve(path,'..'),{recursive:true});
        writeFileSync(path,data,{mode:0o600,flag:'wx'});
      }
      const unpack=spawnSync('tar',['-xf','-','--no-same-owner','-C',source],{
        env:gitEnv,input:archive,stdio:['pipe','pipe','pipe'],timeout:60000,maxBuffer:6_000_000});
      assert.equal(unpack.status,0,'Private source extraction failed');
      const identity={uid:process.getuid(),gid:process.getgid(),cache};
      checked('metadata-only-prefetch');
      silent('docker',recurringDockerArgs({...identity,kind:'bootstrap',data:metadata},sha),{env:dockerEnv},'metadata-only dependency prefetch');
      rmSync(metadata,{recursive:true,force:true});
      checked('offline-compile');
      silent('docker',recurringDockerArgs({...identity,kind:'compile',data:source,env:config},sha),{env:dockerEnv},'isolated offline compile');
      checked('stage-root');
      const stage=safeStage('output',()=>physical(join(physical(join(source,'release-output')),'package')));
      const verified=inspectRecurringStage(stage,sha,verifyBuiltRelease,checked);
      checked('scoped-partition');
      const {receipt:partition}=releasePartitionFromFullStage(stage,{target:'prod',profile,sourceSha:sha,reviewedAggregate:verified.core.sha256});
      const digest={manifestSha256:verified.manifestSha256, files:verified.files, partition};
      const extra=inspect?.({stage,sha,admission,verified,digest});
      checked('stage-cleanup');
      rmSync(source,{recursive:true,force:true});rmSync(cache,{recursive:true,force:true});
      return {digest,extra};
    };
    const first=compile('a');
    const second=builds===2?compile('b'):first;
    mark('independent-byte-parity');
    const verified=compareRecurringBuilds(first.digest,second.digest);
    mark('final-provenance-reread');
    const after=await verifyProdReproAdmission(args);
    assert.deepEqual(after,admission);
    if(!emit)return {admission,verified,extra:first.extra};
    console.log('ROTEIVA_WEB_PROD_CURRENT_MASTER_REPRO_V1 '+JSON.stringify({
      schema:1,disposition:'verification-only-no-provider-authority',sourceSha:sha,controllerSha:env.GITHUB_SHA,
      sourceCiRunId:admission.sourceCiRunId,sourceCiAttempt:admission.sourceCiAttempt,sourceCiJob:admission.sourceCiJob,
      admissionRunId:admission.controllerRunId,admissionJob:admission.admissionJob,admissionDigest:admission.digest,
      profile,independentBuilds:2,manifestSha256:verified.manifestSha256,partition:verified.partition}));
  } finally { rmSync(temp,{recursive:true,force:true}); }
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)runIsolatedProdRepro().catch(error=>{
  const message=error instanceof SafeStageFailure||error instanceof ScopedProofReadError||['Controller master changed','Reviewed source master changed','Source master changed'].includes(error.message)||/^Private Web [a-zA-Z -]+ failed; command output suppressed$/.test(error.message)
    ||/^Public build variable read denied \(HTTP \d{3}\)\.$/.test(error.message)
    ? error.message:'Read-only production rehearsal stopped at '+phase+'; no proof emitted.';
  console.error(message);process.exitCode=1;
});
