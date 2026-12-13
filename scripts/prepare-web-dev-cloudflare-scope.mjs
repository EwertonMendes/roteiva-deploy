import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { prepareAdmittedDevArchive } from './prepare-admitted-dev-archive.mjs';
import { assertScopedStage } from './verify-web-provider-partition.mjs';
import { authenticatedScopedDevMaster } from './web-cloudflare-dev-scoped-guard.mjs';

const IMAGE='node:22.23.5-bookworm@sha256:452a97b71465cc1dfb61eddf8e5f3b6f156bab7de21f37d25d8a61eaccc24844';
const PATH=/^\/[a-zA-Z0-9._/-]+$/;
const SHA=/^[a-f0-9]{40}$/;
const NPM='--registry=https://registry.npmjs.org --userconfig=/dev/null --globalconfig=/tmp/roteiva-npm-empty --cache=/cache/npm';
const RUNNER_TOOL_KEYS=['CLOUDFLARE_API_TOKEN','FIREBASE_TOKEN','GOOGLE_APPLICATION_CREDENTIALS','ACTIONS_ID_TOKEN_REQUEST_TOKEN','ACTIONS_ID_TOKEN_REQUEST_URL'];
const API_METADATA=['api/package.json','api/package-lock.json'];
export function reviewedOnlyNpmMetadata(manifest,lock){
 assert.equal(lock.lockfileVersion,3);assert.ok(lock.packages&&Object.hasOwn(lock.packages,''));
 for(const [path,p] of Object.entries(lock.packages)){
  if(!path)continue;
  assert.ok(/^node_modules\//.test(path)&&!path.startsWith('.')&&!path.split('/').some(x=>x==='..')&&!p.link);
  assert.match(p.resolved??'',/^https:\/\/registry\.npmjs\.org\/[A-Za-z0-9_@+.%/-]+\.tgz$/,'Unexpected online dependency origin');
  assert.match(p.integrity??'',/^sha(?:512|256)-[a-zA-Z0-9+/=]+$/,'Online dependency must use a pinned integrity');
 }
 for(const map of [manifest.dependencies,manifest.devDependencies,manifest.optionalDependencies]){
  for(const range of Object.values(map??{}))
   assert.ok(/^[v0-9~^*<=> |.\-xX+]+$/.test(range)||/^[~^]?v?\d+\.\d+\.\d+-[a-zA-Z0-9.-]+(?:\+[a-zA-Z0-9.-]+)?$/.test(range),
    'Unexpected dependency protocol for networked bootstrap');
 }
 const {scripts:unused,config:ignored,...publicOnly}=manifest;
 return publicOnly;
}
export function devCloudflareScopeDockerArgs({kind,data,cache,out,helper,sourceSha,uid,gid}){
 assert.ok(kind==='metadata'||kind==='compile');
 assert.ok(Number.isSafeInteger(uid)&&uid>0&&Number.isSafeInteger(gid)&&gid>0);
 assert.match(sourceSha,SHA);assert.match(data,PATH);assert.match(cache,PATH);
 assert.notEqual(data,cache);
 const args=['run','--rm','--pull=never','--init','--user',uid+':'+gid,'--cap-drop=ALL',
  '--security-opt=no-new-privileges','--read-only','--pids-limit=512','--tmpfs','/tmp:rw,nosuid,nodev,size=1073741824',
  '--mount','type=bind,src='+data+',dst=/stage','--mount','type=bind,src='+cache+',dst=/cache','--workdir','/stage',
  '--env','HOME=/tmp','--env','CI=true','--env','WRANGLER_SEND_METRICS=false','--env','WRANGLER_WRITE_LOGS=false'];
 if(kind==='metadata')return [...args,IMAGE,'sh','-euc','npm ci --prefix api --ignore-scripts --no-audit --no-fund '+NPM];
 for(const x of [out,helper])assert.match(x,PATH);
 assert.equal(new Set([data,cache,out,helper]).size,4);
 const command=[
  'set -eu','phase(){ code="$1"; shift; "$@" || exit "$code"; }',
  'phase 31 npm ci --prefix api --offline --ignore-scripts --no-audit --no-fund '+NPM,
  'phase 32 npm run build --prefix api',
  'phase 33 node /scope-helper.mjs dev "$SOURCE_SHA" /scope-out',
  'dry="$(mktemp -d /tmp/roteiva-cf.XXXXXX)" || exit 34',
  'phase 34 cp -a /scope-out/cloudflare/api "$dry"',
  'phase 34 sh -euc \'cd "$1"; /stage/api/node_modules/.bin/wrangler deploy worker.js --no-bundle --env dev --config wrangler.jsonc --dry-run\' -- "$dry/api"',
 ].join('; ');
 return [...args,'--network=none','--env','SOURCE_SHA='+sourceSha,'--env','GITHUB_SHA='+sourceSha,
  '--mount','type=bind,src='+out+',dst=/scope-out','--mount','type=bind,src='+helper+',dst=/scope-helper.mjs,readonly',
  IMAGE,'sh','-euc',command];
}
function execute(bin,args,env,{input,timeout=360000,limit=8*1024*1024,stage}={}){
 try{return execFileSync(bin,args,{env,input,stdio:[input?'pipe':'ignore','pipe','pipe'],timeout,maxBuffer:limit});}
 catch(error){
  if(stage==='scoped compile'){
   const phase={31:'offline dependency restore',32:'Cloudflare Worker build',33:'Cloudflare-only staging',34:'Wrangler dry run'};
   throw Error('Scoped credential-free DEV build stopped at '+(phase[error.status]??'build isolation')+'.');
  }
  throw Error('Scoped credential-free DEV build stopped at '+stage+'.');
 }
}
export async function prepareScopedCloudflareDev(env=process.env){
 assert.equal(process.platform,'linux');assert.ok(process.getuid()>0&&process.getgid()>0);
 for(const key of RUNNER_TOOL_KEYS)assert.ok(!env[key],'Scoped build may not receive provider credentials');
 const approved=await authenticatedScopedDevMaster(env);
 const {admission,partition,meta}=approved;
 const scratch=realpathSync(env.RUNNER_TEMP),temp=mkdtempSync(join(scratch,'roteiva-dev-cf-scoped-'));
 const source=join(temp,'source'),gitRepo=join(temp,'git'),metadata=join(temp,'metadata'),cache=join(temp,'cache'),out=join(temp,'scope');
 for(const p of [source,gitRepo,metadata,cache,out])mkdirSync(p,{mode:0o700});
 let retained=false;
 try{
  const gitEnv={PATH:env.PATH,HOME:temp,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',GIT_TERMINAL_PROMPT:'0'};
  execute('git',['init','--quiet',gitRepo],gitEnv,{stage:'private git initialization'});
  const authorization=Buffer.from('x-access-token:'+env.SOURCE_READ_TOKEN).toString('base64');
  const fetchEnv={...gitEnv,GIT_CONFIG_COUNT:'1',GIT_CONFIG_KEY_0:'http.https://github.com/.extraheader',
    GIT_CONFIG_VALUE_0:'AUTHORIZATION: basic '+authorization};
  const request={mode:admission.mode,sourceSha:admission.sourceSha,expectedMaster:admission.expectedMaster,runId:admission.runId};
  const archive=await prepareAdmittedDevArchive({request,admit:async()=> (await authenticatedScopedDevMaster(env)).admission,
    git:args=>execute('git',['-C',gitRepo,...args],args[0]==='fetch'?fetchEnv:gitEnv,
      {stage:'admitted Git source acquisition',limit:args[0]==='archive'?350*1024*1024:8*1024*1024})});
  assert.equal(archive.disposition,'no-write-master-proof');
  assert.deepEqual(archive.admission,admission);
  const raw=API_METADATA.map(p=>execute('git',['-C',gitRepo,'show',admission.sourceSha+':'+p],gitEnv,{stage:'reviewed API lock read'}));
  const manifest=reviewedOnlyNpmMetadata(JSON.parse(raw[0]),JSON.parse(raw[1]));
  mkdirSync(join(metadata,'api'),{mode:0o700});
  writeFileSync(join(metadata,API_METADATA[0]),JSON.stringify(manifest),{mode:0o600,flag:'wx'});
  writeFileSync(join(metadata,API_METADATA[1]),raw[1],{mode:0o600,flag:'wx'});
  rmSync(gitRepo,{recursive:true,force:true});
  execute('tar',['-xf','-','--no-same-owner','-C',source],gitEnv,{input:archive.bytes,stage:'admitted source extraction'});
  const dockerEnv={PATH:env.PATH,HOME:env.HOME};
  execute('docker',['pull',IMAGE],dockerEnv,{stage:'verified container image pull'});
  const args={cache,uid:process.getuid(),gid:process.getgid(),sourceSha:admission.sourceSha};
  execute('docker',devCloudflareScopeDockerArgs({...args,kind:'metadata',data:metadata}),dockerEnv,{stage:'API lock-only dependency prefetch'});
  rmSync(metadata,{recursive:true,force:true});
  const helper=fileURLToPath(new URL('./stage-web-cloudflare-scoped.mjs',import.meta.url));
  execute('docker',devCloudflareScopeDockerArgs({...args,kind:'compile',data:source,out,helper}),dockerEnv,{stage:'scoped compile'});
  const stage=join(out,'cloudflare');
  assert.ok(lstatSync(stage).isDirectory());assert.equal(realpathSync(stage),stage);
  assertScopedStage(stage,{provider:'cloudflare',expectedScope:'cloudflare',receipt:partition,meta});
  assert.deepEqual(await authenticatedScopedDevMaster(env),approved,'Reviewed proof changed during scoped preparation');
  assert.match(stage,PATH);
  appendFileSync(env.GITHUB_OUTPUT,'stage_path='+stage+'\npartition_root='+partition.root+'\n');
  retained=true;
 }finally{
  if(!retained)rmSync(temp,{recursive:true,force:true});
  else for(const name of [source,cache])rmSync(name,{recursive:true,force:true});
 }
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)
 prepareScopedCloudflareDev().catch(e=>{
  console.error(/^Scoped credential-free DEV build stopped at [a-zA-Z -]+\.$/.test(e.message)?e.message:
   'Scoped DEV build refused by immutable admission or stage parity. No provider authority used.');
  process.exitCode=1;
 });
