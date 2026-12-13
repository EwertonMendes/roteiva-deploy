import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { lstatSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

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

function inventory(root,target) {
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
  walk();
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
  const hashByPath = new Map(files.map(f=>[f.path,f.sha256]));
  assert.ok(controls.every(path=>hashByPath.has(path)),'Missing Firebase stage inputs');
  const core = sha(JSON.stringify({...manifest,files:files.filter(f=>!f.path.startsWith(docsRoot))}));
  assert.equal(core,expectedCore,'Fresh staging differs from reviewed target-mode rehearsal');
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
  if(mode==='smoke') return verifyFirebaseHosting(expected);
  assert.ok(['rules','hosting'].includes(mode));
  assert.ok(configFile && resolve(configFile) === join(stage,'firebase.controller.json'));
  writeFileSync(configFile,JSON.stringify(safeFirebaseConfig(stage,actual.target,mode)),{flag:'wx',mode:0o600});
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  main().catch(error=>{console.error(error.message);process.exitCode=1;});
}
