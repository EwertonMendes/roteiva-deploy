import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {test} from 'node:test';
import {NPM_CONFIG_FLAGS, gitApi, readBuild, releaseBindings, selectDirectDev, validateRegistryLock, verifySourceRun} from './prepare-backoffice-direct.mjs';
import {needsPublication} from './select-backoffice-dev.mjs';

const sha = 'a'.repeat(40);
const other = 'b'.repeat(40);
const blob = '64e3f2ca2953b1a8e99e0c5ffcb8bdaf0b69dd45';
const repository = {id:1476869792, full_name:'EwertonMendes/roteiva-backoffice', private:true,
  owner:{id:33728924},default_branch:'master'};
const base={ref:'master', repo:{id:repository.id}};
const pr={number:1, state:'closed', base, head:{repo:{id:repository.id},ref:'branch',sha:other},
  merge_commit_sha:sha,merged_by:{id:33728924},merged:true};
const run={id:42, workflow_id:434837842,head_sha:sha,head_branch:'master',event:'push',
  repository,head_repository:repository,status:'completed',conclusion:'success',run_attempt:2};
const job={name:'validate',status:'completed',conclusion:'success',head_sha:sha,run_attempt:2};
function fixture(overrides = {}) {
  const fields = {
    '': repository,
    '/branches/master': {commit:{sha}},
    ['/commits/'+sha+'/pulls?per_page=30']: [pr],
    '/pulls/1':pr,
    '/actions/workflows/434837842':{id:434837842,path:'.github/workflows/ci.yml',state:'active'},
    ['/.unused']: {},
    ['/contents/.github/workflows/ci.yml?ref='+sha]:{sha:blob},
    '/actions/runs/42':run,
    '/actions/runs/42/jobs?filter=latest&per_page=100':{jobs:[job]},
    ['/actions/workflows/434837842/runs?branch=master&event=push&head_sha='+sha+'&per_page=10']:{workflow_runs:[run]},
    ...overrides,
  };
  return async path => {
    assert.ok(Object.hasOwn(fields,path),'Unexpected call: '+path);
    return fields[path];
  };
}
test('accepts exact successful reviewed CI without any artifact API',async()=>{
  const desired={sha,target:'dev',runId:'42',attempt:'2'};
  assert.deepEqual(await verifySourceRun({api:fixture(),sha,target:'dev',runId:42}),desired);
  assert.deepEqual(await selectDirectDev(fixture()),desired);
});
test('rejects unreviewed CI and wrong job attempt',async()=>{
  const opts={sha,target:'dev',runId:42};
  await assert.rejects(verifySourceRun({...opts,api:fixture({['/contents/.github/workflows/ci.yml?ref='+sha]:{sha:other}})}),/approved artifact-free/);
  await assert.rejects(verifySourceRun({...opts,api:fixture({'/actions/runs/42/jobs?filter=latest&per_page=100':{jobs:[{...job,run_attempt:1}]}})}),/validation job/);
});
test('never promotes an open PR to PROD',async()=>{
  await assert.rejects(verifySourceRun({api:fixture(),sha,target:'prod',runId:42,prNumber:'1'}),/DEV-only/);
});
test('will not resolve a release if source moved after CI verification',async()=>{
  let calls=0;
  const api=fixture();
  await assert.rejects(verifySourceRun({api:path=>path==='/branches/master'&&++calls>1?
    Promise.resolve({commit:{sha:other}}):api(path),sha,target:'dev',runId:42}),/not current master/);
});
test('uses distinct Cloudflare binding names; direct receipts cannot impersonate artifacts',()=>{
  const buildDigest='sha256:'+'a'.repeat(64);
  assert.deepEqual(releaseBindings({transport:'direct',runId:'42',buildDigest}),
    {BACKOFFICE_BUILD_RUN_ID:'42',BACKOFFICE_BUILD_DIGEST:buildDigest});
  assert.deepEqual(releaseBindings({artifactId:52,zipDigest:buildDigest}),
    {BACKOFFICE_ARTIFACT_ID:'52',BACKOFFICE_ARTIFACT_DIGEST:buildDigest});
  assert.throws(()=>releaseBindings({transport:'direct',artifactId:52,zipDigest:buildDigest}),/Invalid direct/);
  assert.throws(()=>releaseBindings({artifactId:0,zipDigest:buildDigest}),/Invalid artifact/);
});
test('skips publication only for the same active protected direct build',async()=>{
  const bindings=[
    {name:'BACKOFFICE_SOURCE_SHA',type:'plain_text',text:sha},
    {name:'BACKOFFICE_BUILD_RUN_ID',type:'plain_text',text:'42'},
    {name:'BACKOFFICE_BUILD_DIGEST',type:'plain_text',text:'sha256:'+'a'.repeat(64)},
  ];
  const api=async(path)=>({
    '/deployments':{deployments:[{versions:[{percentage:100,version_id:'v'}]}]},
    '/versions/v':{id:'v',resources:{bindings}},
    '/subdomain':{enabled:true,previews_enabled:false},
  })[path];
  assert.equal(await needsPublication(api,{transport:'direct',sha,runId:'42'}),false);
  assert.equal(await needsPublication(api,{transport:'direct',sha,runId:'43'}),true);
  bindings.pop();
  assert.equal(await needsPublication(api,{transport:'direct',sha,runId:'42'}),true);
});
test('rejects symlink and mismatched manifest before copy',()=>{
  const dir=mkdtempSync(join(tmpdir(),'direct-fixture-'));
  try {
    mkdirSync(join(dir,'dist')); symlinkSync('/etc/hosts',join(dir,'dist','index.html'));
    assert.throws(()=>readBuild(dir,{target:'dev',sha}),/Invalid Backoffice build file/);
    rmSync(join(dir,'dist','index.html'));
    writeFileSync(join(dir,'dist','index.html'),'private dummy');
    writeFileSync(join(dir,'manifest.json'),JSON.stringify({source:repository.full_name,sourceRepositoryId:repository.id,sourceSha:other,target:'dev',files:[]}));
    assert.throws(()=>readBuild(dir,{target:'dev',sha}),/Manifest identity mismatch/);
  }finally{rmSync(dir,{force:true,recursive:true})}
});
test('dependency install accepts only integrity-pinned HTTPS npm registry files',()=>{
  const entry={resolved:'https://registry.npmjs.org/pkg/-/pkg-1.0.0.tgz',integrity:'sha512-YQ=='};
  const lock=(e)=>({lockfileVersion:3,packages:{'':{},'node_modules/pkg':e}});
  assert.doesNotThrow(()=>validateRegistryLock(lock(entry)));
  for(const bad of [{...entry,resolved:'https://other.test/pkg.tgz'},{...entry,integrity:'no'},
    {...entry,link:true},{...entry,resolved:'https://name:secret@registry.npmjs.org/pkg.tgz'}])
    assert.throws(()=>validateRegistryLock(lock(bad)),/integrity-pinned/);
});

test('npm accepts the distinct empty config paths used by Docker', {skip:process.platform==='win32'},()=>{
  assert.equal(new Set(NPM_CONFIG_FLAGS.map(flag=>flag.split('=')[1])).size,2);
  assert.match(execFileSync('npm',[...NPM_CONFIG_FLAGS,'--version'],{encoding:'utf8',timeout:10_000}).trim(),/^\d+\.\d+\.\d+/);
});

test('protected GitHub reads reconnect on temporary transport failures and stop after three attempts', async () => {
  const pauses = [];
  let attempts = 0;
  const request = async (url, opts) => {
    assert.equal(new URL(url).origin, 'https://api.github.com');
    assert.equal(opts.headers.Connection, 'close');
    assert.equal(opts.redirect, 'error');
    assert.equal(opts.method, undefined);
    if (++attempts === 1) throw new TypeError('fetch failed', {cause: {code: 'UND_ERR_SOCKET'}});
    if (attempts === 2) return new Response('temporary gateway error', {status: 503});
    return new Response('{"verified":true}', {status: 200});
  };
  const sleep = async ms => { pauses.push(ms); };
  assert.deepEqual(await gitApi('fictional-test-only', {request, sleep})('/test'), {verified:true});
  assert.deepEqual(pauses, [400, 800]);
  attempts = 0;
  const reset = async () => { attempts++; throw new TypeError('not logged', {cause:{code:'ECONNRESET'}}); };
  await assert.rejects(gitApi('fictional-test-only', {request:reset,sleep})('/test'), /temporary network/);
  assert.equal(attempts,3);
});

test('protected GitHub reads never retry an authorization failure or log rejected request details', async () => {
  let attempts = 0;
  const request = async () => { attempts++; return new Response('not logged', {status: 403}); };
  const sleep = async () => assert.fail('403 and unknown fetch rejections are not retried');
  await assert.rejects(gitApi('fictional-test-only', {request, sleep})('/test'), /HTTP 403/);
  assert.equal(attempts,1);
  await assert.rejects(gitApi('fictional-test-only', {request: async () => { throw new Error('not logged'); },sleep})('/test'),
    {message:'GitHub source transport unavailable (fetch rejected)'});
});
