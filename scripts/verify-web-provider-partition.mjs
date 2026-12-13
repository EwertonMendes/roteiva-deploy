import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { verifyBuiltRelease } from './verify-web-sealed-stage.mjs';

const SCOPES=Object.freeze(['cloudflare','firebase','shared']);
const HASH=/^[a-f0-9]{64}$/, SHA=/^[a-f0-9]{40}$/;
const NAME=/^[a-zA-Z0-9_@+.,()!-]+$/;
const BILLING=['PRODUCTION_BILLING_ENABLED','PRODUCTION_BILLING_CHECKOUT_ENABLED',
  'PRODUCTION_BILLING_PIX_ENABLED','PRODUCTION_BILLING_PUBLIC_ROLLOUT_ENABLED'];
const SHARED=new Set(['shared/environments.ts','scripts/smoke-environment.mjs']);
const FIREBASE=new Set(['firebase.json','firestore.rules','firestore.indexes.json','firebase.site.prod.json',
  'scripts/verify-domain-app.mjs','scripts/wait-for-hosting-release.mjs','scripts/verify-hosting-cache.mjs',
  'scripts/verify-institutional-hosting.mjs','scripts/check-access-worker.mjs']);
const CF_ROOT_FILES=new Set(['api/worker.js','api/wrangler.jsonc','api/package.json','api/package-lock.json']);
const hash=x=>createHash('sha256').update(x).digest('hex');
const digest=x=>hash(JSON.stringify(x));
function safeName(path){
  assert.ok(typeof path==='string'&&path.length<1024&&!isAbsolute(path)&&!path.includes('\\'));
  const parts=path.split('/');
  assert.ok(parts.every((p,i)=>(p==='.nojekyll'&&i===1&&(parts[0]==='dist'||parts[0]==='dist-site'))||
    (NAME.test(p)&&!p.startsWith('.')&&!p.endsWith('.')&&p.toLowerCase()!=='node_modules'&&
      !/^(con|aux|prn|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(p))), 'Unsafe staged path');
}
export function ownedScope(path,target){
  safeName(path);
  const folded=path.split('/').map(x=>x.toLowerCase());
  if(folded.includes('storybook')){
    assert.ok(target==='dev'&&path.startsWith('dist/storybook/')&&folded.slice(2).every(x=>x!=='storybook'),'Unexpected Storybook path');
    return 'firebase-storybook';
  }
  if(SHARED.has(path))return 'shared';
  if(CF_ROOT_FILES.has(path)||path.startsWith('api/migrations/')||path.startsWith('api/scripts/'))return 'cloudflare';
  if(path.startsWith('mcp/')){assert.equal(target,'prod');return 'cloudflare';}
  if(path.startsWith('dist-site/')||path==='firebase.site.prod.json'){assert.equal(target,'prod');return 'firebase';}
  if(path.startsWith('dist/')||FIREBASE.has(path))return 'firebase';
  throw Error('Unowned provider release path');
}
const order=(a,b)=>a.path<b.path?-1:a.path>b.path?1:0;
const fixed=(a,b)=>assert.deepEqual(Object.keys(a).sort(),[...b].sort(),'Unexpected scope receipt fields');
const requested=(sourceSha,target,profile)=>{
  assert.match(sourceSha??'',SHA);
  assert.ok((target==='prod'&&profile==='active-mcp-candidate')||(target==='dev'&&profile==='normal-dev'),'Unknown release scope');
};
const bit=x=>assert.ok(['true','false'].includes(x),'Invalid reviewed billing/build flag');
function metadata(manifest,target,sourceSha){
  const keys=['source','sourceRepositoryId','sourceSha','target','projectId','workerName','d1DatabaseName','files',
    ...(target==='prod'?['billing']:[])];
  fixed(manifest,keys);
  assert.equal(manifest.source,'EwertonMendes/roteiva-web');assert.equal(manifest.sourceRepositoryId,1422595328);
  assert.equal(manifest.target,target);assert.equal(manifest.sourceSha,sourceSha);
  assert.equal(manifest.projectId,'roteiva-web-'+target);assert.equal(manifest.workerName,'roteiva-api-'+target);
  assert.equal(manifest.d1DatabaseName,'roteiva-drive-'+target);
  let billing=null;
  if(target==='prod'){
    fixed(manifest.billing,BILLING);
    billing=Object.fromEntries(BILLING.map(key=>{bit(manifest.billing[key]);return [key,manifest.billing[key]];}));
  }
  return {source:manifest.source,sourceRepositoryId:manifest.sourceRepositoryId,sourceSha,target,
    projectId:manifest.projectId,workerName:manifest.workerName,d1DatabaseName:manifest.d1DatabaseName,billing};
}
function inventory(root,dir='',out=[],limits={bytes:0,count:0}){
  const here=join(root,dir);
  assert.ok(lstatSync(here).isDirectory(),'Expected physical directory');
  const names=readdirSync(here);
  if(dir)assert.ok(names.length,'Unexpected empty directory');
  for(const name of names){
    const path=dir?dir+'/'+name:name;safeName(path);
    const entry=join(root,path),st=lstatSync(entry);
    if(st.isDirectory()){inventory(root,path,out,limits);continue;}
    assert.ok(st.isFile()&&st.nlink===1&&st.size<=30_000_000,'Nonregular or oversized release file');
    limits.bytes+=st.size;limits.count++;
    assert.ok(limits.bytes<=180_000_000&&limits.count<=2001,'Provider release inventory exceeds limits');
    out.push({path,size:st.size,sha256:hash(readFileSync(entry))});
  }
  if(!dir)out.sort(order);
  return out;
}
export function splitRows(rows,target){
  const sets={cloudflare:[],firebase:[],shared:[],'firebase-storybook':[]},seen=new Set();
  for(const row of rows){
    fixed(row,['path','size','sha256']);
    assert.ok(Number.isSafeInteger(row.size)&&row.size>=0&&row.size<=30_000_000);assert.match(row.sha256,HASH);
    const scope=ownedScope(row.path,target), alias=row.path.toLowerCase();
    assert.ok(!seen.has(alias),'Aliased provider path');
    seen.add(alias);
    sets[scope].push(row);
  }
  return sets;
}
function summarize(rows){const ordered=[...rows].sort(order);return{files:ordered.length,sha256:digest(ordered)};}
function envelope({sourceSha,target,profile,aggregateCore,parts,sharedMetadataDigest}){
 return {schema:1,sourceSha,target,profile,aggregateCore,parts,sharedMetadataDigest};
}
export function verifyPartitionEnvelope(receipt,{sourceSha,target,profile,aggregateCore=receipt?.aggregateCore}){
  requested(sourceSha,target,profile);
  fixed(receipt,['schema','sourceSha','target','profile','aggregateCore','parts','sharedMetadataDigest','root']);
  assert.equal(receipt.schema,1);assert.equal(receipt.sourceSha,sourceSha);assert.equal(receipt.target,target);assert.equal(receipt.profile,profile);
  assert.equal(receipt.aggregateCore,aggregateCore);assert.match(aggregateCore,HASH);assert.match(receipt.sharedMetadataDigest,HASH);
  fixed(receipt.parts,SCOPES);
  const parts={};
  for(const scope of SCOPES){
    const p=receipt.parts[scope];fixed(p,['files','sha256']);
    assert.ok(Number.isSafeInteger(p.files)&&p.files>0&&p.files<=2000);assert.match(p.sha256,HASH);
    parts[scope]={files:p.files,sha256:p.sha256};
  }
  assert.match(receipt.root,HASH);
  const body=envelope({sourceSha,target,profile,aggregateCore,parts,sharedMetadataDigest:receipt.sharedMetadataDigest});
  assert.equal(receipt.root,digest(body),'Scoped receipt root mismatch');
  return {...body,root:receipt.root};
}
export function releasePartitionFromFullStage(directory,{target,profile,sourceSha,reviewedAggregate}){
  requested(sourceSha,target,profile);assert.match(reviewedAggregate??'',HASH);
  const base=verifyBuiltRelease(directory,target,sourceSha);
  assert.equal(base.core.sha256,reviewedAggregate,'Full rehearsal does not match reviewed aggregate receipt');
  if(target==='prod')assert.equal(JSON.parse(readFileSync(join(directory,'dist','roteiva-build.json'),'utf8')).mcpEnabled,true);
  const manifest=JSON.parse(readFileSync(join(directory,'release-manifest.json'),'utf8'));
  const meta=metadata(manifest,target,sourceSha);
  const scanned=inventory(directory).filter(x=>x.path!=='release-manifest.json');
  assert.deepEqual(scanned,[...manifest.files].sort(order),'Stage changed while forming scoped receipt');
  const sets=splitRows(scanned,target), parts=Object.fromEntries(SCOPES.map(scope=>[scope,summarize(sets[scope])]));
  if(target==='dev')assert.ok(base.storybook&&sets['firebase-storybook'].length===base.storybook.files);
  else assert.equal(sets['firebase-storybook'].length,0);
  const body=envelope({sourceSha,target,profile,aggregateCore:reviewedAggregate,parts,sharedMetadataDigest:digest(meta)});
  const receipt=verifyPartitionEnvelope({...body,root:digest(body)},{sourceSha,target,profile,aggregateCore:reviewedAggregate});
  return {receipt,meta,sets,storybook:base.storybook};
}
// Scope-built bytes and canonical small metadata are supplied by the sealed provider build,
// not read from the logged proof. Full owner/attempt/commit verification occurs before calling.
export function sealFirebaseDevStorybook(directory){
  const sets=splitRows(inventory(directory),'dev');
  assert.equal(sets.cloudflare.length,0,'Only Firebase-owned stage may seal DEV Storybook');
  assert.ok(sets.firebase.length>0&&sets['firebase-storybook'].length>0,'Missing Firebase-owned DEV Storybook');
  const markerPath='dist/storybook/roteiva-storybook.json';
  assert.ok(sets['firebase-storybook'].some(file=>file.path===markerPath),'Missing DEV Storybook release marker');
  return summarize(sets['firebase-storybook']);
}



export function assertScopedStage(directory,{provider,receipt,meta,expectedScope,pinnedStorybook}){
  assert.ok(['cloudflare','firebase'].includes(provider));assert.equal(provider,expectedScope);
  const trusted=verifyPartitionEnvelope(receipt,receipt);
  assert.equal(digest(meta),trusted.sharedMetadataDigest,'Provider identity/flags drifted');
  const rows=inventory(directory),sets=splitRows(rows,trusted.target);
  assert.equal(sets[provider==='firebase'?'cloudflare':'firebase'].length,0,'Other provider material may not enter scoped release');
  for(const scope of [provider,'shared'])
    assert.deepEqual(summarize(sets[scope]),trusted.parts[scope],'Scoped release bytes differ');
  const story=summarize(sets['firebase-storybook']);
  if(provider==='firebase'&&trusted.target==='dev'){
    assert.ok(sets['firebase-storybook'].length>0&&pinnedStorybook,'DEV Firebase Storybook must first be sealed by its owner');
    assert.deepEqual(story,pinnedStorybook,'DEV Firebase-owned Storybook drifted within provider release');
  }else{
    assert.equal(story.files,0,'Unexpected scoped Storybook');
    assert.equal(pinnedStorybook,undefined,'Unexpected Storybook digest');
  }
  return {sourceSha:trusted.sourceSha,target:trusted.target,provider,root:trusted.root,part:trusted.parts[provider]};
}
