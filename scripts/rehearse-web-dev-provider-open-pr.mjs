import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { prepareAdmittedDevArchive } from './prepare-admitted-dev-archive.mjs';
import { checkDevControllerContext, verifyDevSourceAdmission } from './verify-dev-source-admission.mjs';
import { dockerArgs, IMAGE, isolateDiagnostic, readPublicBuildConfig } from './prepare-web-dev-direct.mjs';
import { verifyBuiltRelease } from './verify-web-sealed-stage.mjs';
import { assertScopedStage, releasePartitionFromFullStage, sealFirebaseDevStorybook } from './verify-web-provider-partition.mjs';

const SOURCE='EwertonMendes/roteiva-web', CONTROLLER='EwertonMendes/roteiva-deploy';
const SHA=/^[a-f0-9]{40}$/;
const LOCKS=Object.freeze({
  'package.json':'2a0afc6bbe1d2e95640480a7c93b8a6eed4e3ed7',
  'pnpm-lock.yaml':'e921c17a6eeff5573720f3ef17450c0a61d3f02c',
  'pnpm-workspace.yaml':'27a6ff50a6cda2dda0f61abdb23742226774e10c',
  '.npmrc':'9f274d6425b9792ae0a70cb0b96a29fd98ec6ed6',
  'api/package.json':'0f19675dca7d777cd4f196db314308a0fab889b0',
  'api/package-lock.json':'3ab1d3052c68b888d7f2a78c03c155e9f43b2280',
});
const blob=b=>createHash('sha1').update('blob '+b.length+'\0').update(b).digest('hex');
const DIAGNOSTIC_STAGES=new Set(['source proof and public build variables','admitted snapshot and reviewed dependency metadata',
  'full source stamp and file parity','full sealed manifest verification','full provider partition inventory','scoped Cloudflare byte parity','scoped Firebase byte parity','Firebase owner Storybook seal',
  'final source reread','source identity comparison','final controller ref reread','receipt emission']);
let activeStage='source proof and public build variables';
const note=stage=>{
  assert.ok(DIAGNOSTIC_STAGES.has(stage));
  activeStage=stage;
  console.log('DEV benchmark phase: '+stage);
};
const SAFE_PATH=/^\/[a-zA-Z0-9._/-]+$/;
export function scopedDevDockerArgs({provider,kind,sourceSha,cache,data,out,helper,env={},uid,gid}){
  assert.ok(['full','cloudflare','firebase'].includes(provider));assert.match(sourceSha,SHA);
  const base=dockerArgs({kind,cache,data,env,uid,gid});
  const fragments=base.at(-1).split('; ');
  if(kind==='bootstrap'){
    const use=fragments.filter(cmd=>provider==='cloudflare'?cmd==='set -eu'||cmd.startsWith('npm ci --prefix api '):
      provider==='firebase'?!cmd.startsWith('npm ci --prefix api '):true);
    assert.equal(use.length,provider==='cloudflare'?2:provider==='firebase'?4:5);
    return [...base.slice(0,-1),use.join('; ')];
  }
  assert.ok(base.includes('--network=none'),'Private source must compile offline');
  const args=base.slice(0,-4).map(arg=>arg.startsWith('SOURCE_SHA=') ? 'SOURCE_SHA='+sourceSha :
    arg.startsWith('GITHUB_SHA=') ? 'GITHUB_SHA='+sourceSha : arg);
  assert.ok(args.includes('SOURCE_SHA='+sourceSha)&&args.includes('GITHUB_SHA='+sourceSha));
  const find=prefix=>{
    const found=fragments.filter(cmd=>cmd.startsWith(prefix));
    assert.equal(found.length,1,'Changed reviewed offline build command');
    return found[0];
  };
  // The existing offline install diagnostic shell includes semicolons; keep this whole span.
  const whole=base.at(-1), begin=whole.indexOf('if ! pnpm install'), end=whole.indexOf('; phase 32 npm ci',begin);
  assert.ok(begin>0&&end>begin);
  const install=whole.slice(begin,end), init=whole.slice(0,begin);
  if(provider==='full'){
    const command=whole.replace('scripts/release/prepare-release.mjs dev >','scripts/release/prepare-release.mjs dev --stage-only >');
    assert.notEqual(command,whole);
    return [...args,IMAGE,'sh','-euc',command+'; test ! -e release-output/release-package.tar.gz'];
  }
  for(const path of [out,helper])assert.match(path??'',SAFE_PATH);
  assert.ok(![cache,data].includes(out)&&![cache,data,out].includes(helper));
  args.push('--mount','type=bind,src='+out+',dst=/scope-out','--mount','type=bind,src='+helper+',dst=/scope-helper.mjs,readonly');
  const cmds=provider==='cloudflare'?[
    find('phase 32 npm ci'),find('phase 34 npm run build'),
    'phase 37 node /scope-helper.mjs dev "$SOURCE_SHA" /scope-out',
    'dry="$(mktemp -d /tmp/web-wrangler-check.XXXXXX)" || exit 40',
    'phase 40 cp -a /scope-out/cloudflare/api "$dry"',
    'phase 40 sh -euc \'cd "$1"; /stage/api/node_modules/.bin/wrangler deploy worker.js --no-bundle --env dev --config wrangler.jsonc --dry-run\' -- "$dry/api"',
  ]:[
    install,find('phase 33 pnpm build'),find('phase 35 node scripts/verify-static-build'),find('phase 36 node scripts/verify-environment-build'),
    'phase 37 pnpm run build:storybook:dev','phase 38 node /scope-helper.mjs dev "$SOURCE_SHA" /scope-out',
  ];
  return [...args,IMAGE,'sh','-euc',init+cmds.join('; ')];
}

function hidden(command,args,{env,cwd,timeout=360000,maxBuffer=6_000_000,stage}){
  try{return execFileSync(command,args,{env,cwd,timeout,maxBuffer,stdio:['ignore','pipe','pipe']});}
  catch(error){
    const point=stage==='isolated offline compilation'?isolateDiagnostic(error.status):stage;
    throw new Error('DEV benchmark failed at '+point+'. No private command output emitted.');
  }
}
const RETRYABLE=new Set(['UND_ERR_SOCKET','UND_ERR_CONNECT_TIMEOUT','ECONNRESET','EPIPE','ETIMEDOUT','EAI_AGAIN']);
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
export function readDevBenchmarkApi(repo,token,request=fetch,wait=pause){
  assert.ok([SOURCE,CONTROLLER].includes(repo)&&token);
  return async path=>{
    let response;
    for(let attempt=1;attempt<=2;attempt++){
      try{
        response=await request('https://api.github.com/repos/'+repo+path,{
          method:'GET',redirect:'error',signal:AbortSignal.timeout(20_000),
          headers:{Authorization:'Bearer '+token,Accept:'application/vnd.github+json','X-GitHub-Api-Version':'2022-11-28',
            Connection:'close'}});
        break;
      }catch(error){
        const transient=RETRYABLE.has(error?.cause?.code)||error?.name==='TimeoutError';
        if(attempt===2||!transient) throw new Error(transient?'DEV benchmark GitHub read transport unavailable.':
          'DEV benchmark GitHub read request invalid.');
        await wait(300);
      }
    }
    if(!response.ok&&path.startsWith('/actions/variables/'))
      throw new Error('DEV benchmark public build metadata read denied (HTTP '+response.status+').');
    assert.ok(response.ok,'DEV benchmark GitHub read denied (HTTP '+response.status+').');
    return response.json();
  };
}
export async function runProviderDevRehearsal(expectedMode){
  checkDevControllerContext();
  assert.equal(process.platform,'linux');assert.ok(process.getuid()>0&&process.getgid()>0);
  for(const key of ['CLOUDFLARE_API_TOKEN','FIREBASE_TOKEN','GOOGLE_APPLICATION_CREDENTIALS',
    'ACTIONS_ID_TOKEN_REQUEST_TOKEN','ACTIONS_ID_TOKEN_REQUEST_URL']) assert.ok(!process.env[key],'Provider authority forbidden');
  const e=process.env;
  assert.ok(['benchmark-open-pr-dev','reviewed-master-dev'].includes(expectedMode));
  assert.equal(e.ADMISSION_MODE,expectedMode);
  const master=expectedMode==='reviewed-master-dev';
  const req={mode:e.ADMISSION_MODE,sourceSha:e.SOURCE_SHA,expectedMaster:e.EXPECTED_MASTER,
    runId:e.CHECK_RUN_ID,prNumber:e.NOMINATED_PR||''};
  const sourceApi=readDevBenchmarkApi(SOURCE,e.SOURCE_READ_TOKEN), own=readDevBenchmarkApi(CONTROLLER,e.GH_TOKEN);
  const current=async()=>assert.equal((await own('/git/ref/heads/master')).object?.sha,e.GITHUB_SHA,'Controller changed');
  await current();
  const admit=request=>verifyDevSourceAdmission({sourceApi,...request});
  const config=await readPublicBuildConfig(sourceApi,e.ROTEIVA_WEB_PUBLIC_BUILD_CONFIG);
  note('admitted snapshot and reviewed dependency metadata');
  const temp=mkdtempSync(join(realpathSync(e.RUNNER_TEMP),'web-dev-benchmark-'));
  const clone=join(temp,'clone');
  const gitEnv={PATH:e.PATH,HOME:temp,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',GIT_TERMINAL_PROMPT:'0'};
  const dockerEnv={PATH:e.PATH,HOME:e.HOME};
  try {
    mkdirSync(clone,{mode:0o700});
    hidden('git',['init','--quiet'],{env:gitEnv,cwd:clone,stage:'isolated Git initialization'});
    const auth=Buffer.from('x-access-token:'+e.SOURCE_READ_TOKEN).toString('base64');
    const snapshot=await prepareAdmittedDevArchive({request:req,admit,git:async args=>
      hidden('git',args,{cwd:clone,env:args[0]==='fetch'?{...gitEnv,GIT_CONFIG_COUNT:'1',
        GIT_CONFIG_KEY_0:'http.https://github.com/.extraheader',GIT_CONFIG_VALUE_0:'AUTHORIZATION: basic '+auth}:gitEnv,
        maxBuffer:350*1024*1024,stage:'admitted private Git snapshot'})});
    assert.equal(snapshot.disposition,master?'no-write-master-proof':'non-deployable-open-pr');
    const pinned=Object.entries(LOCKS).map(([rel,expected])=>{
      const data=hidden('git',['show',req.sourceSha+':'+rel],{cwd:clone,env:gitEnv,stage:'reviewed dependency metadata'});
      assert.equal(blob(data),expected,'Unreviewed dependency metadata');
      if(!rel.endsWith('package.json'))return [rel,data];
      const pkg=JSON.parse(data);delete pkg.scripts;return [rel,JSON.stringify(pkg)];
    });
    rmSync(clone,{recursive:true,force:true});
    hidden('docker',['pull',IMAGE],{env:dockerEnv,stage:'approved toolchain pull'});
    const build=(provider,partition)=>{
      const start=performance.now();
      const source=join(temp,provider+'-source'), meta=join(temp,provider+'-meta'), cache=join(temp,provider+'-cache');
      const out=join(temp,provider+'-out');
      for(const p of [source,meta,cache,out])mkdirSync(p,{mode:0o700});
      try{
        for(const [rel,data] of pinned.filter(([path])=>provider==='cloudflare'?path.startsWith('api/'):
          provider==='firebase'?!path.startsWith('api/'):true)){
          const dst=join(meta,rel);mkdirSync(dirname(dst),{recursive:true});writeFileSync(dst,data,{mode:0o600,flag:'wx'});
        }
        const unpack=spawnSync('tar',['-xf','-','--no-same-owner','-C',source],{
          env:gitEnv,input:snapshot.bytes,stdio:['pipe','pipe','pipe'],timeout:60000,maxBuffer:6_000_000});
        assert.equal(unpack.status,0,'Admitted snapshot extraction failed');
        const opts={provider,sourceSha:req.sourceSha,cache,uid:process.getuid(),gid:process.getgid()};
        hidden('docker',scopedDevDockerArgs({...opts,kind:'bootstrap',data:meta}),{env:dockerEnv,stage:'locked metadata prefetch'});
        rmSync(meta,{recursive:true,force:true});
        const helper=fileURLToPath(new URL('./stage-web-'+provider+'-scoped.mjs',import.meta.url));
        hidden('docker',scopedDevDockerArgs({...opts,kind:'compile',data:source,out,helper,env:config}),
          {env:dockerEnv,stage:'isolated offline compilation'});
        const time=()=>Math.round(performance.now()-start);
        if(provider==='full'){
          const dir=join(source,'release-output','package');
          note('full sealed manifest verification');
          const v=verifyBuiltRelease(dir,'dev',req.sourceSha);
          note('full provider partition inventory');
          return {partition:releasePartitionFromFullStage(dir,{target:'dev',profile:'normal-dev',
            sourceSha:req.sourceSha,reviewedAggregate:v.core.sha256}),ms:time()};
        }
        const dir=join(out,provider);
        if(provider==='firebase')note('Firebase owner Storybook seal');
        const storybook=provider==='firebase'?sealFirebaseDevStorybook(dir):undefined;
        if(provider==='firebase')note('scoped Firebase byte parity');
        const result=assertScopedStage(dir,{provider,expectedScope:provider,receipt:partition.receipt,meta:partition.meta,pinnedStorybook:storybook});
        return {result,storybook,ms:time()};
      }finally{for(const p of [source,meta,cache,out])rmSync(p,{recursive:true,force:true});}
    };
    note('full source stamp and file parity');
    const full=build('full');
    note('scoped Cloudflare byte parity');
    const cf=build('cloudflare',full.partition);
    note('scoped Firebase byte parity');
    const fb=build('firebase',full.partition);
    assert.equal(cf.result.root,full.partition.receipt.root);assert.equal(fb.result.root,full.partition.receipt.root);
    note('final source reread');
    const lastAdmission=await admit(req);
    note('source identity comparison');
    assert.deepEqual(lastAdmission,snapshot.admission);
    note('final controller ref reread');
    await current();
    note('receipt emission');
    const product={admission:snapshot.admission,partition:full.partition.receipt,firebaseStorybook:fb.storybook,
      scopeVerified:true,disposition:master?'verification-only-no-provider-write':'non-deployable-open-pr'};
    const times={fullMs:full.ms,cloudflareMs:cf.ms,firebaseMs:fb.ms};
    if(master){
      console.log('ROTEIVA_WEB_PROVIDER_DEV_MASTER_V1 '+JSON.stringify(product));
      console.log('ROTEIVA_WEB_PROVIDER_DEV_MASTER_TIMES_V1 '+JSON.stringify(times));
    }else{
      console.log('ROTEIVA_WEB_PROVIDER_OPEN_PR_BENCHMARK_V1 '+JSON.stringify({...product,...times}));
    }
  } finally {rmSync(temp,{recursive:true,force:true});}
}
export function reportSafeDevRehearsalFailure(error){
    // Do not print filesystem paths, private compiler logs, or assert payloads.
    console.error(/^DEV benchmark (?:failed at [a-zA-Z -]+\. No private command output emitted\.|(?:public build metadata|GitHub) read denied \(HTTP \d{3}\)\.|GitHub read (?:transport unavailable|request invalid)\.)$/.test(error.message)?
      error.message:'DEV benchmark stopped at '+activeStage+' before issuing any receipt; no provider writes.');
    process.exitCode=1;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)
  runProviderDevRehearsal('benchmark-open-pr-dev').catch(reportSafeDevRehearsalFailure);
