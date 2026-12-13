import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { verifyNoUploadDryReceipt, capturePrivateComparisonLog } from './verify-no-upload-source.mjs';
import { verifyBuiltRelease } from './verify-web-sealed-stage.mjs';

const SOURCE='EwertonMendes/roteiva-web', SOURCE_ID='1422595328';
export const PILOT=Object.freeze({ sha:'f4d1ba0882de987ff38a9bd79253f34e54638c5b',
  run:'49128602724', core:'cc01fe6434aabb643f9c1f5bb0210070d81f972a548c6d42a7a0a48005d97cab' });
export const IMAGE='node:22.23.5-bookworm@sha256:452a97b71465cc1dfb61eddf8e5f3b6f156bab7de21f37d25d8a61eaccc24844';
const META=Object.freeze({
  'package.json':'2a0afc6bbe1d2e95640480a7c93b8a6eed4e3ed7',
  'pnpm-lock.yaml':'e921c17a6eeff5573720f3ef17450c0a61d3f02c',
  'pnpm-workspace.yaml':'27a6ff50a6cda2dda0f61abdb23742226774e10c',
  '.npmrc':'9f274d6425b9792ae0a70cb0b96a29fd98ec6ed6',
  'api/package.json':'0f19675dca7d777cd4f196db314308a0fab889b0',
  'api/package-lock.json':'3ab1d3052c68b888d7f2a78c03c155e9f43b2280',
});
const BILLING=['PRODUCTION_BILLING_ENABLED','PRODUCTION_BILLING_CHECKOUT_ENABLED',
  'PRODUCTION_BILLING_PIX_ENABLED','PRODUCTION_BILLING_PUBLIC_ROLLOUT_ENABLED'];
const tarLimit=350*1024*1024;
const COMPILE_STAGES=Object.freeze({
  31:'isolated pnpm install',32:'isolated API dependency installation',
  33:'isolated frontend build',34:'isolated API build',
  35:'isolated static verification',36:'isolated environment verification',
  37:'isolated release staging before Storybook success',38:'isolated release staging after Storybook success',
  39:'isolated staged dependency comparison',40:'isolated staged Wrangler dry run',
  41:'isolated pnpm offline tarball',42:'isolated pnpm cached registry metadata',
  43:'isolated pnpm reviewed lockfile',44:'isolated pnpm package integrity',
  45:'isolated pnpm dependency build policy',46:'isolated pnpm path permissions',
});
export function isolateDiagnostic(status){
  return Object.hasOwn(COMPILE_STAGES,status)?COMPILE_STAGES[status]:'isolated offline compile';
}
const DEP_TOOL_FLAGS='--userconfig=/dev/null --globalconfig=/tmp/roteiva-global-empty.npmrc';
const blob = data => createHash('sha1').update('blob '+data.length+'\0').update(data).digest('hex');

export function publicBuildEnv(config) {
  const key=config.DEV_FIREBASE_KEY;
  assert.match(key??'',/^AIza[A-Za-z0-9_-]{30,}$/,'Expected approved public Firebase web key');
  const result={ CI:'true', HOME:'/tmp', XDG_CACHE_HOME:'/cache/xdg-cache', XDG_DATA_HOME:'/cache/xdg-data', GITHUB_REPOSITORY:SOURCE, GITHUB_REPOSITORY_ID:SOURCE_ID,
    GITHUB_SHA:PILOT.sha, SOURCE_SHA:PILOT.sha, VITE_FIREBASE_API_KEY:key,
    WRANGLER_SEND_METRICS:'false', WRANGLER_WRITE_LOGS:'false', PNPM_HOME:'/cache/tooling/node_modules/.bin' };
  for(const name of BILLING) {
    assert.ok(['','true','false'].includes(config[name]??''),'Unexpected public build flag');
    result[name]=config[name]??'';
  }
  result.VITE_PRODUCTION_BILLING_ENABLED=result.PRODUCTION_BILLING_ENABLED;
  return result;
}

export async function readPublicBuildConfig(api, maskedFallback='') {
  const allowed={ DEV_FIREBASE_KEY:'FIREBASE_DEV_WEB_API_KEY', ...Object.fromEntries(BILLING.map(key=>[key,key])) };
  if(maskedFallback){
    const configured=JSON.parse(maskedFallback);
    assert.deepEqual(Object.keys(configured).sort(),Object.keys(allowed).sort(),
      'Masked Web config must contain only the agreed public build keys');
    publicBuildEnv(configured);
    return configured;
  }
  const pairs=await Promise.all(Object.entries(allowed).map(async ([key,name])=>{
    const variable=await api('/actions/variables/'+name);
    assert.ok(variable.name===name&&typeof variable.value==='string','Unexpected source build variable response');
    return [key,variable.value];
  }));
  const config=Object.fromEntries(pairs);
  publicBuildEnv(config);
  return config;
}

export function dockerArgs({ kind, cache, data, env={}, uid, gid }) {
  assert.ok(['bootstrap','compile'].includes(kind));
  assert.ok(Number.isSafeInteger(uid)&&uid>0&&Number.isSafeInteger(gid)&&gid>0,'Non-root runner required');
  for(const path of [cache,data]) assert.match(path,/^\/[a-zA-Z0-9._/-]+$/,'Unexpected isolation mount path');
  assert.notEqual(cache,data);
  const base=['run','--rm','--pull=never','--init','--user',uid+':'+gid,
    '--cap-drop=ALL','--security-opt=no-new-privileges','--read-only','--pids-limit=512',
    '--tmpfs','/tmp:rw,nosuid,nodev,size=1073741824',
    '--mount','type=bind,src='+cache+',dst=/cache',
    '--mount','type=bind,src='+data+',dst=/stage','--workdir','/stage'];
  if(kind==='compile') base.push('--network=none');
  else assert.deepEqual(env,{},'Dependency bootstrap must not receive private source inputs');
  const values=kind==='compile'?publicBuildEnv(env):{HOME:'/tmp',CI:'true',XDG_CACHE_HOME:'/cache/xdg-cache',XDG_DATA_HOME:'/cache/xdg-data'};
  for(const [key,val] of Object.entries(values)) base.push('--env',key+'='+val);
  const bootstrap=['set -eu',
    'npm install --prefix /cache/tooling --no-save --ignore-scripts --no-audit --no-fund --registry=https://registry.npmjs.org '+DEP_TOOL_FLAGS+' pnpm@11.25.0',
    'test "$(/cache/tooling/node_modules/.bin/pnpm --version)" = 11.25.0',
    '/cache/tooling/node_modules/.bin/pnpm install --frozen-lockfile --ignore-scripts --store-dir /cache/pnpm --registry=https://registry.npmjs.org',
    'npm ci --prefix api --ignore-scripts --no-audit --no-fund --cache /cache/npm --registry=https://registry.npmjs.org '+DEP_TOOL_FLAGS,
  ].join('; ');
  const compile=['set -eu','export PATH=/cache/tooling/node_modules/.bin:$PATH',
    'phase(){ code="$1"; shift; "$@" || exit "$code"; }',
    "if ! pnpm install --frozen-lockfile --offline --store-dir /cache/pnpm >/tmp/roteiva-pnpm.log 2>&1; then if grep -Eq '(ERR_PNPM_NO_OFFLINE_TARBALL|ERR_PNPM_NO_OFFLINE_PACKAGE)' /tmp/roteiva-pnpm.log; then exit 41; elif grep -Eq '(ERR_PNPM_META_FETCH_FAIL|ERR_PNPM_NO_OFFLINE_META|ERR_PNPM_MISSING_OFFLINE_METADATA|ERR_PNPM_OFFLINE_METADATA_NOT_FOUND)' /tmp/roteiva-pnpm.log; then exit 42; elif grep -Eq '(ERR_PNPM_OUTDATED_LOCKFILE|ERR_PNPM_LOCKFILE_CONFIG_MISMATCH|ERR_PNPM_UNEXPECTED_STORE)' /tmp/roteiva-pnpm.log; then exit 43; elif grep -Eq '(ERR_PNPM_TARBALL_INTEGRITY|ERR_PNPM_VERIFY_STORE_INTEGRITY)' /tmp/roteiva-pnpm.log; then exit 44; elif grep -Eq '(ERR_PNPM_IGNORED_BUILDS|ERR_PNPM_UNAPPROVED_BUILD)' /tmp/roteiva-pnpm.log; then exit 45; elif grep -Eq '(ERR_PNPM_EACCES|EACCES|EROFS)' /tmp/roteiva-pnpm.log; then exit 46; else exit 31; fi; fi",
    'phase 32 npm ci --prefix api --ignore-scripts --offline --no-audit --no-fund --cache /cache/npm '+DEP_TOOL_FLAGS,
    'phase 33 pnpm build','phase 34 npm run build --prefix api',
    'phase 35 node scripts/verify-static-build.mjs dist /',
    'phase 36 node scripts/verify-environment-build.mjs dev',
    "if ! node scripts/release/prepare-release.mjs dev >/tmp/roteiva-stage.log 2>&1; then if grep -qxF 'DEV-only Storybook verified and staged.' /tmp/roteiva-stage.log; then exit 38; else exit 37; fi; fi",
    'phase 39 cmp release-output/package/api/package.json api/package.json',
    'phase 39 cmp release-output/package/api/package-lock.json api/package-lock.json',
    'dry="$(mktemp -d /tmp/web-wrangler-check.XXXXXX)" || exit 40',
    'phase 40 cp -a release-output/package/api "$dry"',
    'phase 40 sh -euc \'cd "$1"; /stage/api/node_modules/.bin/wrangler deploy worker.js --no-bundle --env dev --config wrangler.jsonc --dry-run\' -- "$dry/api"',

  ].join('; ');
  return [...base,IMAGE,'sh','-euc',kind==='compile'?compile:bootstrap];
}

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
export function verifyPilotStage(root, verifiedDigest, verify=verifyBuiltRelease) {
  assert.equal(verifiedDigest,PILOT.core,'Unexpected core receipt from exact rehearsal');
  safeStage('inventory',()=>validateOutputTree(root));
  const stage=safeStage('manifest',()=>verify(root,'dev',PILOT.sha));
  assert.equal(stage.sourceSha,PILOT.sha);
  if(stage.core.sha256!==PILOT.core)
    throw new SafeStageFailure('parity',{files:stage.core.files,observed:stage.core.sha256,expected:PILOT.core});
  safeStage('manifest',()=>assert.ok(stage.storybook?.owner==='firebase-hosting' &&
    /^[a-f0-9]{64}$/.test(stage.storybook.sha256),'DEV Storybook payload was not independently sealed'));
  return stage;
}

async function run(){
  assert.equal(process.platform,'linux','Only isolated Linux runner is supported');
  const {RUNNER_TEMP, SOURCE_READ_TOKEN, RELEASE_TARGET, RELEASE_SHA, REHEARSAL_RUN_ID}=process.env;
  assert.ok(RUNNER_TEMP&&SOURCE_READ_TOKEN&&process.getuid()>0&&process.getgid()>0,'Missing trusted build host prerequisites');
  assert.equal(RELEASE_TARGET,'dev'); assert.equal(RELEASE_SHA,PILOT.sha); assert.equal(REHEARSAL_RUN_ID,PILOT.run);
  const api=async path=>{
    const response=await fetch('https://api.github.com/repos/'+SOURCE+path,{
      redirect:'error',signal:AbortSignal.timeout(20000),headers:{Authorization:'Bearer '+SOURCE_READ_TOKEN,
        Accept:'application/vnd.github+json','X-GitHub-Api-Version':'2022-11-28'}});
    if(!response.ok && path.startsWith('/actions/variables/')){
      throw new Error('Source public build metadata read denied (HTTP '+response.status+').');
    }
    assert.ok(response.ok,'Private Web provenance check failed');
    return response.json();
  };
  const dry=await verifyNoUploadDryReceipt({api,jobLogs:id=>capturePrivateComparisonLog({id,token:SOURCE_READ_TOKEN}),
    requestedSha:RELEASE_SHA,rehearsalRunId:REHEARSAL_RUN_ID});
  safeStage('provenance',()=>assert.equal(dry.coreSha256,PILOT.core));
  let config;
  try {config=await readPublicBuildConfig(api,process.env.ROTEIVA_WEB_PUBLIC_BUILD_CONFIG);}
  catch (error) {
    if (/^Source public build metadata read denied \(HTTP \d{3}\)\.$/.test(error.message)) throw error;
    throw new SafeStageFailure('config');
  }
  console.log('WEB_PREPARE_PHASE source provenance and public variables verified');
  const temp=mkdtempSync(join(realpathSync(RUNNER_TEMP),'web-direct-dev-'));
  const clone=join(temp,'clone'), source=join(temp,'source'), metadata=join(temp,'metadata'), cache=join(temp,'cache');
  for(const path of [clone,source,metadata,cache]) mkdirSync(path,{mode:0o700});
  const gitEnv={PATH:process.env.PATH,HOME:temp,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',GIT_TERMINAL_PROMPT:'0'};
  const dockerEnv={PATH:process.env.PATH,HOME:process.env.HOME};
  let ready=false;
  try{
    silent('git',['init','--quiet',clone],{env:gitEnv},'git init');
    const auth=Buffer.from('x-access-token:'+SOURCE_READ_TOKEN).toString('base64');
    silent('git',['fetch','--quiet','--no-tags','--depth=1','https://github.com/'+SOURCE+'.git',RELEASE_SHA],
      {cwd:clone,env:{...gitEnv,GIT_CONFIG_COUNT:'1',GIT_CONFIG_KEY_0:'http.https://github.com/.extraheader',
        GIT_CONFIG_VALUE_0:'AUTHORIZATION: basic '+auth}},'git fetch');
    for(const [rel,expected] of Object.entries(META)){
      const data=silent('git',['show',RELEASE_SHA+':'+rel],{cwd:clone,env:gitEnv},'lock read');
      safeStage('checkout',()=>assert.equal(blob(data),expected,'Unreviewed dependency or configuration blob'));
      const path=join(metadata,rel); mkdirSync(resolve(path,'..'),{recursive:true});
      if(rel.endsWith('package.json')){
        const pkg=JSON.parse(data);
        delete pkg.scripts; // Networked isolated stage may see only pinned metadata, not execute source.
        writeFileSync(path,JSON.stringify(pkg),{mode:0o600,flag:'wx'});
      }else writeFileSync(path,data,{mode:0o600,flag:'wx'});
    }
    const tree=silent('git',['ls-tree','-r',RELEASE_SHA],{cwd:clone,env:gitEnv},'tree verification').toString().trim();
    assert.ok(tree.split('\n').every(line=>/^100(?:644|755) blob [0-9a-f]{40}\t/.test(line)),
      'Refusing source tree with links or submodules');
    const archive=silent('git',['archive','--format=tar',RELEASE_SHA],{cwd:clone,env:gitEnv,maxBuffer:tarLimit},'clean source export');
    const unpack=spawnSync('tar',['-xf','-','--no-same-owner','-C',source],{
      env:gitEnv,input:archive,stdio:['pipe','pipe','pipe'],timeout:60000,maxBuffer:6_000_000});
    assert.equal(unpack.status,0,'Private source extraction failed');
    rmSync(clone,{recursive:true,force:true});
    silent('docker',['pull',IMAGE],{env:dockerEnv},'approved toolchain pull');
    const identity={ uid:process.getuid(),gid:process.getgid(),cache };
    silent('docker',dockerArgs({...identity,kind:'bootstrap',data:metadata}),{env:dockerEnv},'metadata-only dependency prefetch');
    rmSync(metadata,{recursive:true,force:true});
    silent('docker',dockerArgs({...identity,kind:'compile',data:source,env:config}),{env:dockerEnv},'isolated offline compile');
    console.log('WEB_PREPARE_PHASE isolated offline compilation completed');
    const stage=safeStage('output',()=>physical(join(physical(join(source,'release-output')),'package')));
    const verified=verifyPilotStage(stage,dry.coreSha256);
    const folder=join(temp,'sealed-stage');
    // A host-owned copy will be rehashed again immediately before protected publishing.
    const transfer=(from,to)=>{
      mkdirSync(to,{mode:0o700});
      for(const n of readdirSync(from)){
        const input=join(from,n),out=join(to,n);
        const st=lstatSync(input);
        if(st.isDirectory()) transfer(input,out);
        else writeFileSync(out,regular(input,30_000_000),{mode:0o600,flag:'wx'});
      }
    };
    safeStage('copy',()=>transfer(stage,folder));
    safeStage('rehash',()=>assert.deepEqual(verifyPilotStage(folder,dry.coreSha256),verified,'Host sealed copy changed'));
    safeStage('cleanup',()=>{rmSync(source,{recursive:true,force:true});rmSync(cache,{recursive:true,force:true});});
    assert.match(folder,/^\/[a-zA-Z0-9._/-]+$/);
    appendFileSync(process.env.GITHUB_OUTPUT,
      'stage_path='+folder+'\ncore_sha256='+verified.core.sha256+'\nsource_sha='+verified.sourceSha+'\n');
    ready=true;
  }finally{if(!ready)rmSync(temp,{recursive:true,force:true});}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)run().catch(error=>{
  // assert.deepEqual on filesystem metadata may expose private staged paths. Emit only bounded contextual error.
  const message=error instanceof SafeStageFailure||typeof error.message==='string'&&/^Private Web [a-zA-Z -]+ failed; command output suppressed$/.test(error.message)
    || /^Source public build metadata read denied \(HTTP \d{3}\)\.$/.test(error.message)
    ? error.message : 'Protected Web preparation failed; no publication prerequisites were emitted.';
  console.error(message);
  process.exitCode=1;
});
