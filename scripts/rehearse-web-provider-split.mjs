import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { verifyNoUploadDryReceipt, capturePrivateComparisonLog } from './verify-no-upload-source.mjs';
import { verifyBuiltRelease } from './verify-web-sealed-stage.mjs';
import { assertScopedStage, releasePartitionFromFullStage } from './verify-web-provider-partition.mjs';


const SOURCE='EwertonMendes/roteiva-web', SOURCE_ID='1422595328';
export const PROD_PILOT=Object.freeze({ sha:'f4d1ba0882de987ff38a9bd79253f34e54638c5b',
  run:'49130865017', core:'bccb39e508a347f2a609ce158d8f0b069d5319cba0f997d48ea3ac081033711e' });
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
  37:'isolated PROD release staging',38:'isolated PROD package verification',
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

export function publicBuildEnv(config,profile) {
  const key=config.PROD_FIREBASE_KEY;
  assert.match(key??'',/^AIza[A-Za-z0-9_-]{30,}$/,'Expected approved public Firebase web key');
  const result={ CI:'true', HOME:'/tmp', XDG_CACHE_HOME:'/cache/xdg-cache', XDG_DATA_HOME:'/cache/xdg-data', GITHUB_REPOSITORY:SOURCE, GITHUB_REPOSITORY_ID:SOURCE_ID,
    GITHUB_SHA:PROD_PILOT.sha, SOURCE_SHA:PROD_PILOT.sha, VITE_FIREBASE_API_KEY:key,
    WRANGLER_SEND_METRICS:'false', WRANGLER_WRITE_LOGS:'false', PNPM_HOME:'/cache/tooling/node_modules/.bin' };
  for(const name of BILLING) {
    assert.ok(['true','false'].includes(config[name]),'Unexpected public build flag');
    result[name]=config[name];
  }
  result.VITE_PRODUCTION_BILLING_ENABLED=result.PRODUCTION_BILLING_ENABLED;
  assert.ok(['default-parity','active-mcp-candidate'].includes(profile),'Unknown staged PROD profile');
  if(profile==='active-mcp-candidate')result.VITE_ROTEIVA_MCP_ENABLED='true';
  return result;
}

export async function readPublicBuildConfig(api, maskedFallback='') {
  const allowed={ PROD_FIREBASE_KEY:'PROD_FIREBASE_WEB_API_KEY', ...Object.fromEntries(BILLING.map(key=>[key,key])) };
  if(maskedFallback){
    const configured=JSON.parse(maskedFallback);
    assert.deepEqual(Object.keys(configured).sort(),Object.keys(allowed).sort(),
      'Masked Web config must contain only the agreed public build keys');
    publicBuildEnv(configured,'default-parity');
    return configured;
  }
  const pairs=await Promise.all(Object.entries(allowed).map(async ([key,name])=>{
    const variable=await api('/actions/variables/'+name);
    assert.ok(variable.name===name&&typeof variable.value==='string','Unexpected source build variable response');
    return [key,variable.value];
  }));
  const config=Object.fromEntries(pairs);
  publicBuildEnv(config,'default-parity');
  return config;
}

export function dockerArgs({ kind, cache, data, env={}, profile='default-parity', uid, gid }) {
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
  const values=kind==='compile'?publicBuildEnv(env,profile):{HOME:'/tmp',CI:'true',XDG_CACHE_HOME:'/cache/xdg-cache',XDG_DATA_HOME:'/cache/xdg-data'};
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
    'phase 33 pnpm build:prod','phase 34 npm run build:prod --prefix api',
    'phase 35 node scripts/stage-institutional-hosting.mjs',
    'phase 35 node scripts/verify-static-build.mjs dist /',
    'phase 36 node scripts/verify-environment-build.mjs prod',
    "phase 37 node scripts/release/prepare-release.mjs prod",
    'phase 39 cmp release-output/package/api/package.json api/package.json',
    'phase 39 cmp release-output/package/api/package-lock.json api/package-lock.json',
    'dry="$(mktemp -d /tmp/web-wrangler-check.XXXXXX)" || exit 40',
    'phase 40 cp -a release-output/package/api "$dry"',
    'phase 40 sh -euc \'cd "$1"; /stage/api/node_modules/.bin/wrangler deploy worker.js --no-bundle --env prod --config wrangler.jsonc --dry-run\' -- "$dry/api"',

  ].join('; ');
  return [...base,IMAGE,'sh','-euc',kind==='compile'?compile:bootstrap];
}


export function providerScopeDockerArgs({provider,kind,cache,data,out,helper,env={},profile='active-mcp-candidate',uid,gid}){
  assert.ok(['cloudflare','firebase'].includes(provider));
  const existing=dockerArgs({kind,cache,data,env,profile,uid,gid});
  const base=existing.slice(0,-4);
  // Same isolated image/container, no candidate source online, only vetted metadata.
  if(kind==='bootstrap'){
    const all=existing.at(-1).split('; ');
    const fragments=all.filter(cmd=>provider==='cloudflare'?(cmd==='set -eu'||cmd.startsWith('npm ci --prefix api ')):
      !cmd.startsWith('npm ci --prefix api '));
    assert.ok(fragments[0]==='set -eu'&&fragments.length===(provider==='cloudflare'?2:4));
    return [...base,IMAGE,'sh','-euc',fragments.join('; ')];
  }
  for(const p of [out,helper])assert.match(p,/^\/[a-zA-Z0-9._/-]+$/);
  assert.notEqual(out,data);assert.notEqual(out,cache);assert.notEqual(helper,data);
  base.push('--mount','type=bind,src='+out+',dst=/scope-out');
  base.push('--mount','type=bind,src='+helper+',dst=/scope-helper.mjs,readonly');
  const init=['set -eu','phase(){ code="$1"; shift; "$@" || exit "$code"; }'];
  const scope=provider==='cloudflare'?[...init,
    'phase 32 npm ci --prefix api --ignore-scripts --offline --no-audit --no-fund --cache /cache/npm '+DEP_TOOL_FLAGS,
    'phase 34 npm run build:prod --prefix api',
    'phase 37 node /scope-helper.mjs prod "$SOURCE_SHA" /scope-out',
    'dry="$(mktemp -d /tmp/web-wrangler-check.XXXXXX)" || exit 40',
    'phase 40 cp -a /scope-out/cloudflare/api "$dry"',
    'phase 40 sh -euc \'cd "$1"; /stage/api/node_modules/.bin/wrangler deploy worker.js --no-bundle --env prod --config wrangler.jsonc --dry-run\' -- "$dry/api"',
  ]:[...init,'export PATH=/cache/tooling/node_modules/.bin:$PATH',
    'phase 31 pnpm install --frozen-lockfile --offline --store-dir /cache/pnpm',
    'phase 33 pnpm build:prod',
    'phase 35 node scripts/stage-institutional-hosting.mjs',
    'phase 35 node scripts/verify-static-build.mjs dist /',
    'phase 36 node scripts/verify-environment-build.mjs prod',
    'phase 37 node /scope-helper.mjs prod "$SOURCE_SHA" /scope-out',
  ];
  return [...base,IMAGE,'sh','-euc',scope.join('; ')];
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
const DB='ea4637b0-5021-4f3e-9d8b-39c44366d30d';
export function verifyProdActivationShape({profile, web, api, issuer, server}){
  assert.equal(web.environment,'prod');
  assert.equal(web.projectId,'roteiva-web-prod');
  assert.equal(web.apiOrigin,'https://api.roteiva.com');
  assert.equal(api.name,'roteiva-api-prod');
  assert.equal(api.account_id,'836f81609b80e6b75be8e33d80c59dd5');
  assert.equal(api.d1_databases?.[0]?.binding,'DB');
  assert.equal(api.d1_databases[0].database_name,'roteiva-drive-prod');
  assert.equal(api.d1_databases[0].database_id,'082ca9da-af45-4162-a581-ed2c8c1938cb');
  for(const [config,name] of [[issuer,'roteiva-mcp-issuer-prod'],[server,'roteiva-mcp-prod']]){
    assert.equal(config.name,name);
    assert.equal(config.vars?.ENVIRONMENT,'prod');
    assert.equal(config.workers_dev,false); assert.equal(config.preview_urls,false);
  }
  if(profile==='default-parity'){
    assert.notEqual(web.mcpEnabled,true);
    assert.notEqual(api.vars?.ROTEIVA_MCP_ENABLED,'true');
    assert.notEqual(api.vars?.CONNECT_FULL_RENEWAL_ENABLED,'true');
    assert.equal(api.d1_databases?.length,1);
    assert.ok(!(api.services??[]).some(b=>b.binding==='CONNECT_FULL_ISSUER'));
    assert.equal(issuer.vars.ROTEIVA_MCP_ENABLED,'false');
    assert.equal(server.vars.ROTEIVA_MCP_ENABLED,'false');
    assert.equal(server.routes,undefined);
    return;
  }
  assert.equal(profile,'active-mcp-candidate');
  assert.equal(web.mcpEnabled,true);
  assert.equal(api.vars?.ROTEIVA_MCP_ENABLED,'true');
  assert.equal(api.vars?.CONNECT_FULL_RENEWAL_ENABLED,'true');
  assert.equal(api.d1_databases?.length,2);
  const [app,connector]=api.d1_databases;
  assert.equal(app.binding,'DB'); assert.equal(app.database_name,'roteiva-drive-prod');
  assert.match(app.database_id??'',/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/);
  assert.notEqual(app.database_id,DB);
  assert.deepEqual(connector,{binding:'CONNECT_PROJECT_RENEWAL_DB',database_name:'roteiva-mcp-prod',database_id:DB});
  assert.deepEqual((api.services??[]).filter(x=>x.binding==='CONNECT_FULL_ISSUER'),
    [{binding:'CONNECT_FULL_ISSUER',service:'roteiva-mcp-issuer-prod',entrypoint:'ConnectTechnicalFullIssuer'}]);
  assert.equal(issuer.vars.ROTEIVA_MCP_ENABLED,'true');
  assert.equal(server.vars.ROTEIVA_MCP_ENABLED,'true');
  assert.equal(issuer.routes,undefined);
  assert.deepEqual(server.routes,[{pattern:'mcp.roteiva.com',custom_domain:true}]);
  assert.deepEqual(server.d1_databases,[{binding:'MCP_DB',database_name:'roteiva-mcp-prod',database_id:DB}]);
  assert.deepEqual(server.services,[
    {binding:'ROTEIVA_API_SERVICE',service:'roteiva-api-prod'},
    {binding:'ROTEIVA_GRANT_AUTHORITY',service:'roteiva-api-prod',entrypoint:'RoteivaConnectFullRenewal'},
  ]);
}

export function verifyProdCandidate(root, profile, verifiedRehearsalBaseline, verify=verifyBuiltRelease){
  assert.equal(verifiedRehearsalBaseline,PROD_PILOT.core,'Reviewed source PROD evidence is required');
  safeStage('inventory',()=>validateOutputTree(root));
  const stage=safeStage('manifest',()=>verify(root,'prod',PROD_PILOT.sha));
  assert.equal(stage.sourceSha,PROD_PILOT.sha);
  assert.equal(stage.storybook,null,'Storybook cannot enter PROD');
  if(profile==='default-parity'&&stage.core.sha256!==PROD_PILOT.core)
    throw new SafeStageFailure('parity',{files:stage.core.files,observed:stage.core.sha256,expected:PROD_PILOT.core});
  const read=rel=>JSON.parse(regular(join(root,rel)));
  safeStage('manifest',()=>verifyProdActivationShape({profile,web:read('dist/roteiva-build.json'),
    api:read('api/wrangler.jsonc').env.prod,issuer:read('mcp/issuer.wrangler.jsonc'),server:read('mcp/server.wrangler.jsonc')}));
  return stage;
}

async function run(){
  assert.equal(process.platform,'linux','Only isolated Linux runner is supported');
  for(const key of ['CLOUDFLARE_API_TOKEN','FIREBASE_TOKEN','GOOGLE_APPLICATION_CREDENTIALS','ACTIONS_ID_TOKEN_REQUEST_TOKEN','ACTIONS_ID_TOKEN_REQUEST_URL'])
    assert.ok(!process.env[key],'Partition benchmarks may not receive provider authority');
  const {RUNNER_TEMP, SOURCE_READ_TOKEN, RELEASE_TARGET, RELEASE_SHA, REHEARSAL_RUN_ID, RELEASE_PROFILE:profile}=process.env;
  assert.ok(RUNNER_TEMP&&SOURCE_READ_TOKEN&&process.getuid()>0&&process.getgid()>0,'Missing trusted build host prerequisites');
  assert.equal(RELEASE_TARGET,'prod'); assert.equal(RELEASE_SHA,PROD_PILOT.sha); assert.equal(REHEARSAL_RUN_ID,PROD_PILOT.run);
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
    requestedSha:RELEASE_SHA,rehearsalRunId:REHEARSAL_RUN_ID,target:'prod'});
  safeStage('provenance',()=>assert.equal(dry.coreSha256,PROD_PILOT.core));
  assert.equal(profile,'active-mcp-candidate','The reviewed source already builds the active MCP profile; inactive PROD is not allowed here.');
  let config;
  try {config=await readPublicBuildConfig(api,process.env.ROTEIVA_WEB_PUBLIC_BUILD_CONFIG);}
  catch (error) {
    if (/^Source public build metadata read denied \(HTTP \d{3}\)\.$/.test(error.message)) throw error;
    throw new SafeStageFailure('config');
  }
  console.log('WEB_PREPARE_PHASE source provenance and public variables verified');
  const temp=mkdtempSync(join(realpathSync(RUNNER_TEMP),'web-direct-prod-rehearsal-'));
  const clone=join(temp,'clone');
  mkdirSync(clone,{mode:0o700});
  const gitEnv={PATH:process.env.PATH,HOME:temp,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',GIT_TERMINAL_PROMPT:'0'};
  const dockerEnv={PATH:process.env.PATH,HOME:process.env.HOME};
  try{
    silent('git',['init','--quiet',clone],{env:gitEnv},'git init');
    const auth=Buffer.from('x-access-token:'+SOURCE_READ_TOKEN).toString('base64');
    silent('git',['fetch','--quiet','--no-tags','--depth=1','https://github.com/'+SOURCE+'.git',RELEASE_SHA],
      {cwd:clone,env:{...gitEnv,GIT_CONFIG_COUNT:'1',GIT_CONFIG_KEY_0:'http.https://github.com/.extraheader',
        GIT_CONFIG_VALUE_0:'AUTHORIZATION: basic '+auth}},'git fetch');
    const pinned=Object.entries(META).map(([rel,expected])=>{
      const data=silent('git',['show',RELEASE_SHA+':'+rel],{cwd:clone,env:gitEnv},'lock read');
      safeStage('checkout',()=>assert.equal(blob(data),expected,'Unreviewed dependency or configuration blob'));
      if(!rel.endsWith('package.json'))return [rel,data];
      const pkg=JSON.parse(data);
      delete pkg.scripts; // Networked stage may see only pinned metadata.
      return [rel,JSON.stringify(pkg)];
    });
    const tree=silent('git',['ls-tree','-r',RELEASE_SHA],{cwd:clone,env:gitEnv},'tree verification').toString().trim();
    assert.ok(tree.split('\n').every(line=>/^100(?:644|755) blob [0-9a-f]{40}\t/.test(line)),
      'Refusing source tree with links or submodules');
    const archive=silent('git',['archive','--format=tar',RELEASE_SHA],{cwd:clone,env:gitEnv,maxBuffer:tarLimit},'clean source export');
    rmSync(clone,{recursive:true,force:true});
    silent('docker',['pull',IMAGE],{env:dockerEnv},'approved toolchain pull');

    const compile=(suffix,providerProof,provider)=>{
      const started=performance.now();
      const scoped=Boolean(providerProof);assert.ok(!scoped||['cloudflare','firebase'].includes(provider));
      const out=join(temp,'scope-out-'+suffix);
      if(scoped)mkdirSync(out,{mode:0o700});
      const source=join(temp,'source-'+suffix), metadata=join(temp,'metadata-'+suffix),cache=join(temp,'cache-'+suffix);
      for(const path of [source,metadata,cache])mkdirSync(path,{mode:0o700});
      try {
        for(const [rel,data] of pinned){
          const path=join(metadata,rel); mkdirSync(resolve(path,'..'),{recursive:true});
          writeFileSync(path,data,{mode:0o600,flag:'wx'});
        }
        const unpack=spawnSync('tar',['-xf','-','--no-same-owner','-C',source],{
          env:gitEnv,input:archive,stdio:['pipe','pipe','pipe'],timeout:60000,maxBuffer:6_000_000});
        assert.equal(unpack.status,0,'Private source extraction failed');
        const identity={uid:process.getuid(),gid:process.getgid(),cache};
        const dockerCommand=scoped?providerScopeDockerArgs:dockerArgs;
        silent('docker',dockerCommand({...identity,provider,kind:'bootstrap',data:metadata}),{env:dockerEnv},'metadata-only dependency prefetch');
        rmSync(metadata,{recursive:true,force:true});
        const helper=resolve(new URL('./stage-web-'+provider+'-scoped.mjs',import.meta.url).pathname);
        silent('docker',dockerCommand({...identity,provider,kind:'compile',data:source,env:config,profile,out,helper}),{env:dockerEnv},'isolated offline compile');
        if(scoped){
          const actual=safeStage('parity',()=>assertScopedStage(join(out,provider),{
            provider,expectedScope:provider,receipt:providerProof.receipt,meta:providerProof.meta,
          }));
          return {actual,ms:Math.round(performance.now()-started)};
        }
        const stage=safeStage('output',()=>physical(join(physical(join(source,'release-output')),'package')));
        const verified=verifyProdCandidate(stage,profile,dry.coreSha256);
        {
          const partition=safeStage('parity',()=>releasePartitionFromFullStage(stage,{sourceSha:RELEASE_SHA,target:'prod',profile,reviewedAggregate:dry.coreSha256}));
          return {...verified,partition,ms:Math.round(performance.now()-started)};
        }
      }finally{for(const path of [source,metadata,cache,out])rmSync(path,{recursive:true,force:true});}
    };
    const first=compile('a');
    const second=compile('b');
    if(second.core.sha256!==first.core.sha256||second.manifestSha256!==first.manifestSha256||
      second.files!==first.files||second.sourceSha!==first.sourceSha)
      throw new SafeStageFailure('parity',{files:second.core.files,observed:second.core.sha256,expected:first.core.sha256});
    assert.deepEqual(first.partition.receipt,second.partition.receipt,'Full scoped proofs are not independently reproducible');
    const cf=compile('c',first.partition,'cloudflare'),fb=compile('d',first.partition,'firebase');
    assert.equal(cf.actual.root,first.partition.receipt.root);assert.equal(fb.actual.root,first.partition.receipt.root);
    console.log('ROTEIVA_WEB_PROVIDER_PARTITION_V1 '+JSON.stringify(first.partition.receipt));
    console.log('ROTEIVA_WEB_PROVIDER_PARTITION_BENCHMARK_V1 '+JSON.stringify({
      sourceSha:RELEASE_SHA,target:'prod',fullMs:[first.ms,second.ms],cloudflareMs:cf.ms,firebaseMs:fb.ms,
      cloudflareFiles:cf.actual.part.files,firebaseFiles:fb.actual.part.files,scopeVerified:true,disposition:'verification-only-not-deployable',
    }));
  }finally{rmSync(temp,{recursive:true,force:true});}

}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)(async()=>{
  assert.equal(process.argv.length,2,'Only the non-deployable scoped benchmark is supported');
  await run();
})().catch(error=>{
  // assert.deepEqual on filesystem metadata may expose private staged paths. Emit only bounded contextual error.
  const message=error instanceof SafeStageFailure||typeof error.message==='string'&&/^Private Web [a-zA-Z -]+ failed; command output suppressed$/.test(error.message)
    || /^Source public build metadata read denied \(HTTP \d{3}\)\.$/.test(error.message)
    ? error.message : 'Protected Web preparation failed; no publication prerequisites were emitted.';
  console.error(message);
  process.exitCode=1;
});
