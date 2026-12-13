import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cpSync, lstatSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { assertScopedStage } from './verify-web-provider-partition.mjs';

const entries = ['index.html','iframe.html','index.json','roteiva-storybook.json'];
const docsRoot = 'dist/storybook/';
const sha = data => createHash('sha256').update(data).digest('hex');
const json = (root, path) => JSON.parse(readFileSync(join(root,...path.split('/')), 'utf8'));
const sourceId = 1422595328;
const sha1 = /^[a-f0-9]{40}$/;
const sha256 = /^[a-f0-9]{64}$/;
const controls = ['firebase.json','firestore.rules','firestore.indexes.json','dist/roteiva-build.json','dist/index.html'];
const lanes = {
  dev:{project:'roteiva-web-dev', hosting:'https://roteiva-web-dev.web.app', api:'https://roteiva-api-dev.roteiva-dev.workers.dev', env:'development'},
  prod:{project:'roteiva-web-prod', hosting:'https://app.roteiva.com', api:'https://api.roteiva.com', env:'production'},
};

export function getFirebaseLane(target) {
  assert.ok(Object.hasOwn(lanes,target),'Unexpected Firebase target');
  return lanes[target];
}

function inventory(root,target,startParts=[]) {
  const result = [], seen = new Set();
  let total = 0, count = 0;
  function walk(parts = []) {
    for (const name of readdirSync(join(root,...parts))) {
      assert.ok(++count <= 30_000 && parts.length < 28 &&
        name.length <= 220 && !/[\\\\:\u0000-\u001f]/.test(name) &&
        name !== '.' && name !== '..' && !name.endsWith('.') && !name.endsWith(' ') &&
        !/^(con|aux|prn|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name),
      'Unsafe Firebase stage path');
      const next = [...parts,name], path = next.join('/'), alias = path.normalize('NFC').toLowerCase();
      assert.ok(!seen.has(alias),'Ambiguous Firebase stage path');
      seen.add(alias);
      if (name.normalize('NFC').toLowerCase() === 'storybook' && ['dist','dist-site'].includes(next[0])) {
        assert.ok(target === 'dev' && path === 'dist/storybook','Unexpected Storybook tree');
      }
      const abs = join(root,...next), stat = lstatSync(abs);
      if (stat.isDirectory()) {
        if (path.startsWith(docsRoot)) assert.ok(!name.startsWith('.') && name.toLowerCase() !== 'node_modules', 'Unsafe Storybook tree');
        walk(next);
      } else {
        assert.ok(stat.isFile() && stat.nlink === 1 && stat.size <= 64*1024*1024,'Non-regular or oversized stage file');
        assert.ok((total += stat.size) <= 700*1024*1024,'Oversized Firebase stage');
        if (path.startsWith(docsRoot)) assert.ok(!name.startsWith('.'),'Unsafe Storybook file');
        if (path !== 'release-manifest.json') result.push({path,size:stat.size,sha256:sha(readFileSync(abs))});
        else assert.ok(stat.size <= 8*1024*1024, 'Oversized release manifest');
      }
    }
  }
  if(startParts.length) assert.ok(lstatSync(join(root,...startParts)).isDirectory(),'Non-physical Hosting payload directory');
  walk(startParts);
  return result.sort((a,b)=>a.path.localeCompare(b.path));
}

function checkHostingSettings(hosting) {
  const record = (value, keys) => value && Object.getPrototypeOf(value) === Object.prototype &&
    Object.keys(value).every(k=>keys.includes(k));
  const string = value => typeof value === 'string' && value.length > 0 && value.length <= 3000;
  const staticPath = value => string(value) && value.startsWith('/') && !value.startsWith('//') && !value.includes('\\');
  const source = item => string(item.source ?? item.regex) && (item.source===undefined)!==(item.regex===undefined);
  for(const key of ['ignore','redirects','rewrites','headers']){
    if(hosting[key]!==undefined) assert.ok(Array.isArray(hosting[key]) && hosting[key].length<=200,
      'Unsupported nested Firebase Hosting configuration');
  }
  assert.ok((hosting.ignore??[]).every(string), 'Unreviewed Firebase Hosting ignore setting');
  assert.ok((hosting.rewrites??[]).every(item=>record(item,['source','regex','destination']) &&
    source(item) && staticPath(item.destination)),
  'Only local static Hosting rewrites are allowed; functions, Cloud Run, dynamic links and nested hooks are forbidden');
  assert.ok((hosting.redirects??[]).every(item=>record(item,['source','regex','destination','type']) &&
    source(item) && string(item.destination) && [301,302].includes(item.type)),
  'Unreviewed Firebase Hosting redirect setting');
  assert.ok((hosting.headers??[]).every(item=>record(item,['source','regex','headers']) && source(item) &&
    Array.isArray(item.headers) && item.headers.length<=100 &&
    item.headers.every(header=>record(header,['key','value']) && string(header.key) && string(header.value))),
  'Unreviewed Firebase Hosting nested header or hook');
}

export function guardFirebaseStage({stage,target,sourceSha,expectedCore}) {
  const lane = getFirebaseLane(target);
  assert.match(sourceSha,sha1,'Invalid staged source SHA');
  assert.match(expectedCore,sha256,'Independent core digest required');
  assert.ok(lstatSync(stage).isDirectory(),'Expected a physical release directory');
  const files = inventory(stage,target), manifest = json(stage,'release-manifest.json');
  assert.ok(manifest.source === 'EwertonMendes/roteiva-web' && manifest.sourceRepositoryId === sourceId &&
    manifest.target === target && manifest.sourceSha === sourceSha && manifest.projectId === lane.project,
  'Release staging identity mismatch');
  assert.deepEqual(manifest.files,files,'Release inventory does not match files on disk');
  const core = sha(JSON.stringify({...manifest,files:files.filter(f=>!f.path.startsWith(docsRoot))}));
  assert.equal(core,expectedCore,'Fresh staging differs from reviewed target-mode rehearsal');
  return checkedFirebaseBytes({stage,target,sourceSha,core,files});
}

export function guardScopedFirebaseDevStage({stage,masterProof,ownerStorybook}){
  const target='dev', {admission,partition}=masterProof;
  assert.equal(admission.mode,'reviewed-master-dev');
  assert.equal(admission.gitRef,'refs/heads/master');
  assert.equal(admission.prNumber,'');
  assert.equal(admission.sourceSha,admission.expectedMaster);
  assert.equal(masterProof.scopeVerified,true);
  assert.equal(masterProof.disposition,'verification-only-no-provider-write');
  assert.equal(partition.target,target);
  assert.equal(partition.profile,'normal-dev');
  assert.equal(partition.sourceSha,admission.sourceSha);
  assert.ok(lstatSync(stage).isDirectory(),'Expected a physical scoped staging directory');
  const sourceSha=admission.sourceSha;
  const meta={source:'EwertonMendes/roteiva-web',sourceRepositoryId:sourceId,sourceSha,target,
    projectId:'roteiva-web-dev',workerName:'roteiva-api-dev',d1DatabaseName:'roteiva-drive-dev',billing:null};
  const scope=assertScopedStage(stage,{provider:'firebase',expectedScope:'firebase',receipt:partition,meta,pinnedStorybook:ownerStorybook});
  const guarded=checkedFirebaseBytes({stage,target,sourceSha,core:partition.aggregateCore,files:inventory(stage,target)});
  return {...guarded,partitionRoot:scope.root,ownerStorybook};
}

function checkedFirebaseBytes({stage,target,sourceSha,core,files}){
  const lane=getFirebaseLane(target);
  const hashByPath=new Map(files.map(f=>[f.path,f.sha256]));
  assert.ok(controls.every(path=>hashByPath.has(path)),'Missing Firebase stage inputs');
  const config = json(stage,'firebase.json');
  assert.ok(Object.keys(config).every(k=>['hosting','firestore',target === 'dev' ? 'emulators' : 'auth'].includes(k)) &&
    Object.keys(config.hosting??{}).every(k=>['public','ignore','redirects','rewrites','headers','site'].includes(k)) &&
    config.hosting?.public === 'dist' && config.hosting?.site === lane.project,
  'Unexpected Firebase Hosting project, lifecycle hook or config');
  checkHostingSettings(config.hosting);
  assert.deepEqual(config.firestore,{rules:'firestore.rules',indexes:'firestore.indexes.json'},'Unexpected Firestore paths or hooks');
  const app = json(stage,'dist/roteiva-build.json');
  assert.ok(app.sha === sourceSha && app.environment === target && app.projectId === lane.project &&
    app.mode === (target === 'dev' ? 'firebase' : 'production'),'Unexpected application build metadata');
  assert.equal(app.apiOrigin,lane.api,'Unexpected API for Firebase build');
  const storybook = Object.fromEntries(entries.map(path=>[path,hashByPath.get(docsRoot+path)]));
  if (target === 'dev') {
    assert.ok(entries.every(path=>storybook[path]),'Missing DEV Storybook content');
    const marker = json(stage,docsRoot+'roteiva-storybook.json');
    assert.ok(marker.sha === sourceSha && marker.environment === 'dev' && Number.isSafeInteger(marker.stories) &&
      marker.stories > 0,'Unexpected DEV Storybook build marker');
  } else assert.ok(entries.every(path=>!storybook[path]),'PROD cannot publish Storybook');
  const firebaseBytes = files.filter(f=>f.path.startsWith('dist/')||controls.includes(f.path));
  return {target,sourceSha,core,project:lane.project,
    firebaseDigest:sha(JSON.stringify(firebaseBytes)),
    hostingDigest:sha(JSON.stringify(files.filter(f=>f.path.startsWith('dist/')))),
    rulesDigest:hashByPath.get('firestore.rules'),
    buildMarkerDigest:hashByPath.get('dist/roteiva-build.json'),
    storybook:target==='dev'?storybook:null};
}

export function safeFirebaseConfig(stage,target,mode) {
  const {hosting} = json(stage,'firebase.json'), lane = getFirebaseLane(target);
  if(mode==='rules') return {firestore:{rules:'firestore.rules'}};
  assert.equal(mode,'hosting','Unexpected deployment phase');
  assert.equal(hosting.site,lane.project);
  checkHostingSettings(hosting);
  return {hosting};
}

export function selectHostingTargets(receipt) {
  const primary = [['/roteiva-build.json',receipt.buildMarkerDigest]];
  if (receipt.storybook) primary.push(...entries.map(path=>['/storybook/'+path,receipt.storybook[path]]));
  return primary;
}

function checkedHostingScratch(scratch, runnerTemp, original) {
  const base=realpathSync(runnerTemp);
  const local=resolve(scratch);
  const prefix=base+'/web-firebase-hosting-';
  assert.ok(local.startsWith(prefix) && /^[A-Za-z0-9]+$/.test(local.slice(prefix.length)) &&
    local!==realpathSync(original) && lstatSync(local).isDirectory() && realpathSync(local)===local,
    'Expected private controller-owned Hosting scratch');
  return local;
}

export function verifyFirebaseHostingCopy({original,scratch,runnerTemp,receipt}) {
  const local=checkedHostingScratch(scratch,runnerTemp,original);
  const payload=inventory(local,receipt.target,['dist']);
  assert.equal(sha(JSON.stringify(payload)),receipt.hostingDigest,'Hosting scratch payload differs from sealed app');
  return local;
}

export function prepareFirebaseHostingCopy({original,scratch,runnerTemp,receipt}) {
  const local=checkedHostingScratch(scratch,runnerTemp,original);
  assert.equal(readdirSync(local).length,0,'Hosting scratch was not empty');
  cpSync(join(original,'dist'),join(local,'dist'),{recursive:true,force:false,errorOnExist:true,dereference:false});
  verifyFirebaseHostingCopy({original,scratch:local,runnerTemp,receipt});
  writeFileSync(join(local,'firebase.controller.json'),JSON.stringify(safeFirebaseConfig(original,receipt.target,'hosting')),
    {flag:'wx',mode:0o600});
}

export async function readFirebaseHostingRelease({target,accessToken,request=fetch}) {
  const lane=getFirebaseLane(target);
  assert.ok(typeof accessToken==='string' && accessToken.length>20 && !/\s/.test(accessToken),'Missing Hosting readback credential');
  const site='sites/'+lane.project;
  const project='projects/'+lane.project+'/';
  const url=new URL('/v1beta1/'+project+site+'/channels/live','https://firebasehosting.googleapis.com');
  const result=await request(url,{method:'GET',redirect:'error',cache:'no-store',headers:{Authorization:'Bearer '+accessToken,
    Accept:'application/json'},signal:AbortSignal.timeout(15_000)});
  assert.ok(result.ok,'Firebase live Hosting release read failed (HTTP '+result.status+')');
  const channel=await result.json();
  const nativeName=value=>typeof value==='string' && value.startsWith(project) ? value.slice(project.length) : undefined;
  const allowedHosts=target==='dev'?[lane.hosting]:[lane.hosting,'https://roteiva-web-prod.web.app'];
  assert.equal(nativeName(channel.name),site+'/channels/live','Unexpected canonical Hosting channel');
  assert.ok(allowedHosts.includes(channel.url),'Unexpected canonical Hosting project URL');
  const release=nativeName(channel.release?.name)??'';
  const version=nativeName(channel.release?.version?.name)??'';
  const fullReleasePrefix=site+'/channels/live/releases/';
  const versionPrefix=site+'/versions/';
  const altReleasePrefix=site+'/releases/';
  const releaseId=release.startsWith(fullReleasePrefix)?release.slice(fullReleasePrefix.length):
    release.startsWith(altReleasePrefix)?release.slice(altReleasePrefix.length):'';
  const versionId=version.startsWith(versionPrefix)?version.slice(versionPrefix.length):'';
  assert.match(releaseId,/^[0-9]{5,40}$/,'Unexpected immutable Hosting release name');
  assert.match(versionId,/^[a-f0-9]{8,64}$/,'Unexpected immutable Hosting version name');
  return {target,releaseId,versionId,type:channel.release?.type,message:channel.release?.message};
}

export async function readFirebaseHostingBuildMarker(target, request=fetch) {
  const lane=getFirebaseLane(target);
  const url=new URL('/roteiva-build.json',lane.hosting);
  url.searchParams.set('probe',String(Date.now()));
  const response=await request(url,{method:'GET',redirect:'error',cache:'no-store',
    headers:{'Cache-Control':'no-cache'},signal:AbortSignal.timeout(10_000)});
  assert.equal(response.url,url.href,'Unexpected live Hosting marker response URL');
  assert.equal(response.status,200,'Cannot read the current live Hosting marker');
  const marker=await response.json();
  assert.ok(marker && /^[a-f0-9]{40}$/.test(marker.sha??'') && marker.projectId===lane.project &&
    marker.environment===target && marker.apiOrigin===lane.api &&
    marker.mode===(target==='dev'?'firebase':'production'),'Current live Hosting marker identity mismatch');
  return marker.sha;
}

export async function verifyFirebaseHosting(receipt, request = fetch) {
  const lane = getFirebaseLane(receipt.target);
  assert.equal(receipt.project,lane.project);
  const status = await Promise.all(selectHostingTargets(receipt).map(async ([path,hash])=>{
    assert.match(hash,sha256);
    const url = new URL(path,lane.hosting);
    url.searchParams.set('candidate', receipt.sourceSha);
    const response = await request(url,{redirect:'error',cache:'no-store',headers:{'Cache-Control':'no-cache'},
      signal:AbortSignal.timeout(12_000)});
    assert.equal(response.url,url.href,'Hosting smoke redirect or wrong project');
    assert.equal(response.status,200,'Hosting smoke request failed');
    const size = Number(response.headers.get('content-length')??'0');
    assert.ok(size <= 10*1024*1024,'Hosting marker response too large');
    assert.equal(sha(Buffer.from(await response.arrayBuffer())),hash,'Hosting response bytes do not match the current build');
    return path;
  }));
  return status;
}

async function main(){
  const [mode,stageFile,receiptFile,configFile] = process.argv.slice(2);
  const stage = resolve(stageFile);
  const actual = guardFirebaseStage({stage,target:process.env.RELEASE_TARGET,sourceSha:process.env.RELEASE_SHA,
    expectedCore:process.env.EXPECTED_CORE});
  if(mode==='seal') return writeFileSync(receiptFile,JSON.stringify(actual),{flag:'wx',mode:0o600});
  const expected = JSON.parse(readFileSync(receiptFile,'utf8'));
  assert.deepEqual(actual,expected,'Firebase-stage bytes changed after verification');
  if(mode==='recheck') return;
  const copy={original:stage,scratch:configFile,runnerTemp:process.env.RUNNER_TEMP,receipt:expected};
  if(mode==='prepare-hosting-copy') return prepareFirebaseHostingCopy(copy);
  if(mode==='verify-hosting-copy') return verifyFirebaseHostingCopy(copy);
  if(mode==='hosting-baseline'){
    const params={target:actual.target,accessToken:process.env.ACCESS_TOKEN};
    const release=await readFirebaseHostingRelease(params);
    const markerSha=await readFirebaseHostingBuildMarker(actual.target);
    const again=await readFirebaseHostingRelease(params);
    assert.ok(release.releaseId===again.releaseId && release.versionId===again.versionId,
      'Hosting changed while capturing the rollback baseline');
    return writeFileSync(configFile,JSON.stringify({...release,markerSha}),{flag:'wx',mode:0o600});
  }
  if(mode==='hosting-postflight'){
    const params={target:actual.target,accessToken:process.env.ACCESS_TOKEN};
    const liveBefore=await readFirebaseHostingRelease(params);
    await verifyFirebaseHosting(expected);
    const current=await readFirebaseHostingRelease(params);
    const previous=JSON.parse(readFileSync(configFile,'utf8'));
    assert.ok(previous.target===actual.target && sha1.test(previous.markerSha??'') &&
      previous.releaseId!==current.releaseId && current.releaseId===liveBefore.releaseId &&
      current.versionId===liveBefore.versionId && current.type==='DEPLOY' &&
      current.message==='roteiva-web-'+actual.target+' '+actual.sourceSha+' '+actual.core+' '+actual.hostingDigest,
    'Live Hosting release is not the new exact reviewed publication');
    console.log('ROTEIVA_WEB_FIREBASE_'+actual.target.toUpperCase()+'_HOSTING_V1',
      actual.sourceSha,current.releaseId,current.versionId,previous.releaseId,previous.versionId,actual.hostingDigest);
    return;
  }
  if(mode==='smoke') return verifyFirebaseHosting(expected);
  assert.ok(['rules','hosting'].includes(mode));
  assert.ok(configFile && resolve(configFile) === join(stage,'firebase.controller.json'));
  writeFileSync(configFile,JSON.stringify(safeFirebaseConfig(stage,actual.target,mode)),{flag:'wx',mode:0o600});
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  main().catch(error=>{console.error(error.message);process.exitCode=1;});
}
