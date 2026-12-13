import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, linkSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { test } from 'node:test';
import { guardFirebaseStage, getFirebaseLane, safeFirebaseConfig, verifyFirebaseHosting, prepareFirebaseHostingCopy, verifyFirebaseHostingCopy, readFirebaseHostingRelease } from './guard-web-firebase-stage.mjs';
import { createOnlyMissingIndexes, firebaseReadClient, validateIndexCreate } from './prepare-web-firebase-indexes.mjs';

const sourceSha = 'a'.repeat(40);
const sha = x => createHash('sha256').update(x).digest('hex');
const markerPaths=['index.html','iframe.html','index.json','roteiva-storybook.json'];
function fixture(t,target='dev',extra={}) {
  const stage=mkdtempSync(join(tmpdir(),'firebase-stage-')), files=[];
  t.after(()=>rmSync(stage,{recursive:true,force:true}));
  const lane=getFirebaseLane(target);
  const inputs={
    'firebase.json': JSON.stringify({hosting:{public:'dist',site:lane.project},firestore:{rules:'firestore.rules',indexes:'firestore.indexes.json'}}),
    'firestore.rules': 'rules_version = "2";',
    'firestore.indexes.json': '{"indexes":[],"fieldOverrides":[]}',
    'dist/roteiva-build.json':JSON.stringify({sha:sourceSha,projectId:lane.project,environment:target,
      apiOrigin:lane.api,mode:target==='dev'?'firebase':'production'}),
    'dist/index.html':'app',
    ...(target==='dev'?Object.fromEntries(markerPaths.map(path=>['dist/storybook/'+path,path==='roteiva-storybook.json'?
      JSON.stringify({sha:sourceSha,stories:4,environment:'dev'}):'real-'+path])):{}),...extra};
  for(const [path,value] of Object.entries(inputs)){
    const abs=join(stage,...path.split('/'));
    mkdirSync(dirname(abs),{recursive:true});
    writeFileSync(abs,value);
    files.push({path,size:Buffer.byteLength(value),sha256:sha(value)});
  }
  files.sort((a,b)=>a.path.localeCompare(b.path));
  const manifest={source:'EwertonMendes/roteiva-web',sourceRepositoryId:1422595328,
    target,sourceSha,projectId:lane.project,files};
  writeFileSync(join(stage,'release-manifest.json'),JSON.stringify(manifest));
  const expectedCore=sha(JSON.stringify({...manifest,files:files.filter(f=>!f.path.startsWith('dist/storybook/'))}));
  return {stage,target,sourceSha,expectedCore};
}

test('requires independently confirmed homogeneous bytes; separates rules and Hosting config',t=>{
  const f=fixture(t);
  const receipt=guardFirebaseStage(f);
  assert.equal(receipt.project,'roteiva-web-dev');
  assert.deepEqual(safeFirebaseConfig(f.stage,'dev','rules'),{firestore:{rules:'firestore.rules'}});
  assert.deepEqual(safeFirebaseConfig(f.stage,'dev','hosting'),{hosting:{public:'dist',site:'roteiva-web-dev'}});
  assert.throws(()=>guardFirebaseStage({...f,expectedCore:'b'.repeat(64)}),/rehearsal/);
  writeFileSync(join(f.stage,'dist','index.html'),'changed');
  assert.throws(()=>guardFirebaseStage(f),/inventory/);
});

test('rejects a cross-target destination or hooks even when self-manifest matches',t=>{
  const f=fixture(t,'prod',{'firebase.json':'{"hosting":{"site":"roteiva-web-dev","public":"dist","predeploy":"no"},"firestore":{"rules":"firestore.rules","indexes":"firestore.indexes.json"}}'});
  assert.throws(()=>guardFirebaseStage(f),/lifecycle hook/);
});

test('production never receives a Storybook alias and physical hardlinks are blocked',t=>{
  const f=fixture(t,'prod',{'dist/StoryBook/index.html':'unexpected'});
  assert.throws(()=>guardFirebaseStage(f),/Storybook/);
  const d=fixture(t,'dev');
  linkSync(join(d.stage,'dist','index.html'),join(d.stage,'dist','extra'));
  assert.throws(()=>guardFirebaseStage(d),/Non-regular/);
});

test('Firebase-owned Storybook smoke verifies all four exact deployed assets, no SPA fallback',async t=>{
  const f=fixture(t);
  const r=guardFirebaseStage(f);
  const request=async (url,opts)=>{
    assert.equal(url.origin,'https://roteiva-web-dev.web.app');
    assert.equal(opts.redirect,'error');
    const res=new Response(readFileSync(join(f.stage,'dist',...url.pathname.split('/').slice(1))));
    Object.defineProperty(res,'url',{value:url.href});
    return res;
  };
  assert.deepEqual(await verifyFirebaseHosting(r,request),['/roteiva-build.json',...markerPaths.map(x=>'/storybook/'+x)]);
  await assert.rejects(verifyFirebaseHosting(r,async (url,opts)=>{
    if(url.pathname.endsWith('iframe.html')){
      const res=new Response('SPA fallback');
      Object.defineProperty(res,'url',{value:url.href});
      return res;
    }
    return request(url,opts);
  }),/bytes do not match/);
});

test('index phase submits only canonical create, never deletes or retries ambiguous provider failures',async ()=>{
  const index = {collectionGroup:'synthetic',queryScope:'COLLECTION',fields:[
    {fieldPath:'one',order:'ASCENDING'},{fieldPath:'two',arrayConfig:'CONTAINS'}]};
  const calls=[];
  const token='synthetic-credential-only';
  const request=async (url,opts)=>{calls.push([url.href,opts.method,JSON.parse(opts.body)]);
    return new Response(null,{status:409});};
  assert.deepEqual(await createOnlyMissingIndexes({target:'prod',missing:[index],token,request}),{submitted:0,existing:1});
  assert.equal(calls.length,1);
  assert.match(calls[0][0],/projects\/roteiva-web-prod\/databases\/\(default\)\/collectionGroups\/synthetic\/indexes$/);
  assert.equal(calls[0][1],'POST');
  assert.equal(Object.hasOwn(calls[0][2],'collectionGroup'),false);
  assert.throws(()=>validateIndexCreate({...index,apiScope:'DATASTORE_MODE_API'}),/Unreviewed/);
  let invoked=0;
  await assert.rejects(createOnlyMissingIndexes({target:'dev',missing:[index],token,request:async ()=>{
    invoked++; return new Response(null,{status:503});
  }}),/not confirmed/);
  assert.equal(invoked,1);
  await assert.rejects(firebaseReadClient('dev',token,()=>assert.fail('cross-target GET sent'))(
    new URL('https://firebaserules.googleapis.com/v1/projects/roteiva-web-prod/releases/cloud.firestore')),/destination/);
});

test('Hosting requires same-source Worker receipt pinned to the same controller revision', async ()=>{
  const {requireWebDevWorker}=await import('./require-web-dev-worker.mjs');
  const core='b'.repeat(64), controllerSha='c'.repeat(40);
  const version='e1234567-1234-1234-1234-123456789abc';
  const run={id:31,workflow_id:12,head_sha:controllerSha,head_branch:'master',event:'workflow_dispatch',status:'completed',
    conclusion:'success',repository:{id:1469367994},head_repository:{id:1469367994},actor:{id:33728924},
    triggering_actor:{id:33728924},run_attempt:1};
  const methods={
    '/actions/workflows/web-cloudflare-direct-dev.yml':{id:12,path:'.github/workflows/web-cloudflare-direct-dev.yml',state:'active'},
    '/actions/workflows/12/runs?branch=master&event=workflow_dispatch&per_page=10':{workflow_runs:[run]},
    ['/contents/.github/workflows/web-cloudflare-direct-dev.yml?ref='+controllerSha]:{sha:'f5abc59b9999f21fdd891b37be4f01dcb1bc6ce5'},
    '/actions/runs/31':run,
    '/actions/runs/31/attempts/1/jobs?per_page=25':{jobs:[{id:9,name:'Publish sealed Cloudflare Web DEV',status:'completed',
      conclusion:'success',head_sha:controllerSha,steps:[{name:'Guard, publish and verify the approved DEV Worker from host-sealed bytes',status:'completed',conclusion:'success'}]}]},
  };
  const api=async path=>{assert.ok(methods[path]);return methods[path];};
  const logs=async()=> '2026-12-13T15:10:10.000Z ROTEIVA_WEB_CLOUDFLARE_DEV_V1 '+sourceSha+' '+core+' '+version+'\n';
  const input={api,logs,runId:'31',sourceSha,core,controllerSha};
  assert.equal(await requireWebDevWorker(input),version);
  methods['/contents/.github/workflows/web-cloudflare-direct-dev.yml?ref='+'e'.repeat(40)]={sha:'f5abc59b9999f21fdd891b37be4f01dcb1bc6ce5'};
  await assert.rejects(requireWebDevWorker({...input,controllerSha:'e'.repeat(40)}),/Invalid or stale/);
  await assert.rejects(requireWebDevWorker({...input,sourceSha:'d'.repeat(40)}),/exact Firebase candidate/);
  await assert.rejects(requireWebDevWorker({...input,logs:async()=> (await logs())+(await logs())}),/one trusted/);
  methods['/actions/workflows/12/runs?branch=master&event=workflow_dispatch&per_page=10'].workflow_runs.unshift({...run,id:32});
  await assert.rejects(requireWebDevWorker(input),/superseded/);
});

test('production convergence reads only canonical live rules and keeps creation pending', async ()=>{
  const {observeFirebase}=await import('./prepare-web-firebase-indexes.mjs');
  const project='roteiva-web-prod';
  const rule='rules_version = "2";';
  const release='projects/'+project+'/releases/cloud.firestore';
  const ruleset='projects/'+project+'/rulesets/synthetic-only';
  const fields=[{fieldPath:'one',order:'ASCENDING'},{fieldPath:'two',order:'DESCENDING'}];
  const desired={indexes:[{collectionGroup:'synthetic',queryScope:'COLLECTION',fields}],fieldOverrides:[]};
  const seen=[];
  const request=async url=>{
    seen.push(url.href);
    assert.match(url.pathname,/^\/v1\/projects\/roteiva-web-prod\//);
    if(url.hostname==='firestore.googleapis.com'){
      return {indexes:[{name:'projects/'+project+'/databases/(default)/collectionGroups/synthetic/indexes/demo',
        queryScope:'COLLECTION',fields,state:'CREATING'}]};
    }
    if(url.pathname==='/v1/'+release)return {name:release,rulesetName:ruleset};
    if(url.pathname==='/v1/'+ruleset)return {name:ruleset,source:{files:[{name:'firestore.rules',content:rule}]}};
    assert.fail('unexpected request');
  };
  const state=await observeFirebase({target:'prod',desired,expectedRulesSha256:sha(rule),request});
  assert.equal(state.rulesMatch,true);
  assert.equal(state.indexes.pending,1);
  assert.equal(state.indexes.missing,0);
  assert.equal(state.converged,false);
  assert.equal(seen.length,4);
});

test('rejects nested pre/post-deploy hooks, Cloud Run and extension config before credentials',t=>{
  const hosting={site:'roteiva-web-dev',public:'dist'};
  const firestore={rules:'firestore.rules',indexes:'firestore.indexes.json'};
  for(const extra of [
    {rewrites:[{source:'**',run:{serviceId:'unexpected'}}]},
    {rewrites:[{source:'**',destination:'/index.html',postdeploy:'unexpected'}]},
    {headers:[{source:'**',headers:[{key:'X-Test',value:'a',predeploy:'unexpected'}]}]},
    {source:'.'},
  ]){
    const f=fixture(t,'dev',{'firebase.json':JSON.stringify({hosting:{...hosting,...extra},firestore})});
    assert.throws(()=>guardFirebaseStage(f),/hook|Hosting/);
  }
  const f=fixture(t,'dev',{'firebase.json':JSON.stringify({hosting,firestore,extensions:{unreviewed:'mock'}})});
  assert.throws(()=>guardFirebaseStage(f),/lifecycle hook/);
});

test('protected Firebase identity checks actual Rules readback and cross-project isolation without provider mutations',async()=>{
  const {verifyDirectFirebaseIdentity}=await import('./verify-direct-firebase-identity.mjs');
  let mode='valid';
  const request=async (value, opts)=>{
    const url=new URL(value);
    assert.equal(url.origin,'https://cloudresourcemanager.googleapis.com');
    assert.match(url.pathname,/^\/v1\/projects\/roteiva-web-(?:dev|prod):testIamPermissions$/);
    const permissions=JSON.parse(opts.body).permissions;
    assert.equal(opts.method,'POST');
    assert.equal(opts.redirect,'error');
    if(url.pathname.includes('-prod:')) return Response.json({permissions:mode==='foreign'?['firebaserules.rulesets.get']:[]});
    return Response.json({permissions:permissions.filter(x=>!x.includes('.delete') &&
      !(mode==='missing' && x==='firebaserules.rulesets.get'))});
  };
  const input={target:'development',projectId:'roteiva-web-dev',accessToken:'synthetic',request};
  await verifyDirectFirebaseIdentity(input);
  mode='missing';
  await assert.rejects(verifyDirectFirebaseIdentity(input),/Missing Firebase.*rulesets.get/);
  mode='foreign';
  await assert.rejects(verifyDirectFirebaseIdentity(input),/other release environment/);
  await assert.rejects(verifyDirectFirebaseIdentity({...input,projectId:'roteiva-web-prod'}),/Unexpected Firebase target/);
});

test('Firebase Hosting CLI cache stays in the disposable project, and payload is rehashed both sides',t=>{
  const f=fixture(t);
  const r=guardFirebaseStage(f);
  const runnerTemp=mkdtempSync(join(tmpdir(),'firebase-runner-'));
  t.after(()=>rmSync(runnerTemp,{recursive:true,force:true}));
  const scratch=mkdtempSync(join(runnerTemp,'web-firebase-hosting-'));
  const args={original:f.stage,scratch,runnerTemp,receipt:r};
  prepareFirebaseHostingCopy(args);
  assert.equal(readFileSync(join(scratch,'firebase.controller.json'),'utf8'),JSON.stringify({hosting:{public:'dist',site:'roteiva-web-dev'}}));
  mkdirSync(join(scratch,'.firebase'));
  writeFileSync(join(scratch,'.firebase','hosting.ZGlzdA.cache'),'trusted CLI scratch');
  assert.equal(verifyFirebaseHostingCopy(args),scratch);
  assert.deepEqual(guardFirebaseStage(f),r);
  writeFileSync(join(scratch,'dist','index.html'),'drift');
  assert.throws(()=>verifyFirebaseHostingCopy(args),/payload differs/);
  assert.throws(()=>verifyFirebaseHostingCopy({...args,scratch:f.stage}),/controller-owned/);
});

test('Hosting live readback permits only the canonical channel and extracts immutable provider IDs',async()=>{
  const job={target:'dev',accessToken:'synthetic-credential-do-not-use'};
  const channel={url:'https://roteiva-web-dev.web.app',name:'projects/roteiva-web-dev/sites/roteiva-web-dev/channels/live',
    release:{name:'projects/roteiva-web-dev/sites/roteiva-web-dev/channels/live/releases/1797104107202000',
      version:{name:'projects/roteiva-web-dev/sites/roteiva-web-dev/versions/ae544d2ba1534a0c'},
      type:'DEPLOY',message:'exact test'}};
  const request=async (url,opt)=>{
    assert.equal(url.href,'https://firebasehosting.googleapis.com/v1beta1/projects/roteiva-web-dev/sites/roteiva-web-dev/channels/live');
    assert.equal(opt.method,'GET');
    assert.equal(opt.redirect,'error');
    return Response.json(channel);
  };
  assert.deepEqual(await readFirebaseHostingRelease({...job,request}),{
    target:'dev',releaseId:'1797104107202000',versionId:'ae544d2ba1534a0c',type:'DEPLOY',message:'exact test'});
  channel.release.version.name=channel.release.version.name.replace('roteiva-web-dev','roteiva-web-prod');
  await assert.rejects(readFirebaseHostingRelease({...job,request}),/immutable Hosting version/);
});
