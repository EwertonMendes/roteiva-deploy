import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { verifyRecurringCfProdAuthority } from './verify-web-cloudflare-recurring-prod-authority.mjs';
import { IMAGE, isolateDiagnostic, readPublicBuildConfig } from './prepare-web-prod-direct.mjs';
import { inspectRecurringStage, recurringDockerArgs } from './prepare-web-prod-current-master-repro.mjs';
import { releasePartitionFromFullStage } from './verify-web-provider-partition.mjs';

const SOURCE='EwertonMendes/roteiva-web';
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
// Build authority is re-derived from immutable GitHub proofs in a distinct step;
// build containers receive only the approved public frontend variables.
async function run(){
  const env=process.env;
  assert.ok(!env.CLOUDFLARE_API_TOKEN&&!env.GOOGLE_APPLICATION_CREDENTIALS&&!env.ACTIONS_ID_TOKEN_REQUEST_TOKEN);
  assert.equal(process.platform,'linux');
  assert.ok(env.RUNNER_TEMP&&env.SOURCE_READ_TOKEN&&env.GITHUB_OUTPUT&&process.getuid()>0&&process.getgid()>0);
  const review=await verifyRecurringCfProdAuthority(env);
  const sha=review.prod.sourceSha;
  const sourceApi=async path=>{
    const r=await fetch('https://api.github.com/repos/'+SOURCE+path,{method:'GET',redirect:'error',signal:AbortSignal.timeout(20000),
      headers:{Authorization:'Bearer '+env.SOURCE_READ_TOKEN,Accept:'application/vnd.github+json','X-GitHub-Api-Version':'2022-11-28'}});
    if(!r.ok)throw new Error('Public build variable read denied (HTTP '+r.status+').');
    return r.json();
  };
  const config=await readPublicBuildConfig(sourceApi,env.ROTEIVA_WEB_PUBLIC_BUILD_CONFIG);
  const temp=mkdtempSync(join(realpathSync(env.RUNNER_TEMP),'web-recurring-prod-publish-'));
  const clone=join(temp,'clone');
  const gitEnv={PATH:env.PATH,HOME:temp,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',GIT_TERMINAL_PROMPT:'0'};
  const dockerEnv={PATH:env.PATH,HOME:env.HOME};
  let retained=false;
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
      assert.equal(blob(data),expected,'Dependency metadata changed');
      if(!rel.endsWith('package.json'))return [rel,data];
      const pkg=JSON.parse(data);delete pkg.scripts;
      return [rel,JSON.stringify(pkg)];
    });
    const tree=silent('git',['ls-tree','-r',sha],{cwd:clone,env:gitEnv},'tree verification').toString().trim();
    assert.ok(tree.split('\n').every(line=>/^100(?:644|755) blob [0-9a-f]{40}\t/.test(line)));
    const archive=silent('git',['archive','--format=tar',sha],{cwd:clone,env:gitEnv,maxBuffer:tarLimit},'clean source export');
    rmSync(clone,{recursive:true,force:true});
    silent('docker',['pull',IMAGE],{env:dockerEnv},'approved toolchain pull');
    const compile=suffix=>{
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
      silent('docker',recurringDockerArgs({...identity,kind:'bootstrap',data:metadata},sha),{env:dockerEnv},'metadata-only dependency prefetch');
      rmSync(metadata,{recursive:true,force:true});
      silent('docker',recurringDockerArgs({...identity,kind:'compile',data:source,env:config},sha),{env:dockerEnv},'isolated offline compile');
      const stage=physical(join(physical(join(source,'release-output')),'package'));
      const verified=inspectRecurringStage(stage,sha);
      const {receipt:partition}=releasePartitionFromFullStage(stage,{target:'prod',profile,sourceSha:sha,reviewedAggregate:verified.core.sha256});
      assert.equal(verified.manifestSha256,review.manifestSha256);
      assert.deepEqual(partition,review.partition);
      rmSync(cache,{recursive:true,force:true});
      return stage;
    };

    const stage=compile('a');
    assert.deepEqual(await verifyRecurringCfProdAuthority(env),review);
    assert.match(stage,/^\/[a-zA-Z0-9._/-]+$/);
    appendFileSync(env.GITHUB_OUTPUT,'stage_path='+stage+'\n');
    retained=true;
  } finally { if(!retained)rmSync(temp,{recursive:true,force:true}); }
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)run().catch(error=>{
 const permitted=/^Private Web [a-zA-Z -]+ failed; command output suppressed$/.test(error.message)
   ||/^Public build variable read denied \(HTTP \d{3}\)\.$/.test(error.message);
 console.error(permitted?error.message:'Protected production stage did not prove exact reviewed bytes. No publication prerequisites emitted.');
 process.exitCode=1;
});
