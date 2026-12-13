import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { withVerifiedScopedFirebaseDevHosting } from './publish-web-firebase-dev-scoped.mjs';

const sourceSha='a'.repeat(40),version='00000000-1111-2222-3333-444444444444';
function fixture(t){
  const root=mkdtempSync(join(tmpdir(),'fb-scoped-'));t.after(()=>rmSync(root,{recursive:true,force:true}));
  const old={releaseId:'12345678',versionId:'00000000'},live={releaseId:'12345679',versionId:'11111111',type:'DEPLOY'};
  const receipt={sourceSha,partitionRoot:'a'.repeat(64),core:'b'.repeat(64),hostingDigest:'c'.repeat(64),rulesDigest:'d'.repeat(64)};
  const events=[];let deployed=false;
  writeFileSync(join(root,'firestore.indexes.json'),'{}');
  const args={stage:root,runnerTemp:root,masterProof:{admission:{mode:'reviewed-master-dev'}},ownerStorybook:{},
    accessToken:'synthetic_not_a_real_access_token',guard:()=>receipt,
    verifier:async()=>({sourceSha,partitionRoot:receipt.partitionRoot,aggregateCore:receipt.core,version}),
    writeHosting:async({message})=>{events.push('write');live.message=message;deployed=true;},
    readRelease:async()=>{events.push('release');return deployed?live:old;},
    readMarker:async()=>{events.push('marker');return deployed?sourceSha:'f'.repeat(40);},
    verifyHttp:async()=>{events.push('checked exact app and Storybook');},readConvergence:async()=>{events.push('rules and indices');return {converged:true};},
    prepareCopy:()=>{events.push('scratch prepared');},checkCopy:()=>{events.push('scratch rechecked');},pause:async()=>{}};
  return {args,events,root};
}
test('DEV Hosting exactly once only after authenticated Cloudflare identity and existing rules/indexes converge',async t=>{
  const f=fixture(t),proof=await withVerifiedScopedFirebaseDevHosting(f.args);
  assert.equal(proof.published,true);
  assert.equal(proof.rollback.releaseId,'12345678');
  assert.equal(proof.release.versionId,'11111111');
  assert.equal(proof.worker,version);
  assert.equal(f.events.filter(x=>x==='write').length,1);
  assert.ok(f.events.indexOf('rules and indices')<f.events.indexOf('write'));
  assert.ok(f.events.indexOf('checked exact app and Storybook')>f.events.indexOf('write'));
  assert.deepEqual(readdirSync(f.root),['firestore.indexes.json']);
});
test('refuses PR authorizations, foreign Worker, unready Firestore and changed Hosting baseline before write',async t=>{
  let f=fixture(t);
  await assert.rejects(withVerifiedScopedFirebaseDevHosting({...f.args,masterProof:{admission:{mode:'benchmark-open-pr-dev'}}}));
  await assert.rejects(withVerifiedScopedFirebaseDevHosting({...f.args,verifier:async()=>({sourceSha:'f'.repeat(40)})}));
  await assert.rejects(withVerifiedScopedFirebaseDevHosting({...f.args,readConvergence:async()=>({converged:false})}),/infra convergence/);
  let calls=0;
  await assert.rejects(withVerifiedScopedFirebaseDevHosting({...f.args,readRelease:async()=>({releaseId:String(++calls)})}),/predecessor changed/);
  assert.ok(!f.events.includes('write'));
});
test('on ambiguous Hosting outcome stops after one attempted provider write',async t=>{
  const f=fixture(t);
  await assert.rejects(withVerifiedScopedFirebaseDevHosting({...f.args,verifyHttp:async()=>{throw Error('not active');}}),/do not retry publication/);
  assert.equal(f.events.filter(x=>x==='write').length,1);
});


test('canonical scoped DEV route reuses WIF only after exact isolated scope and never writes Firestore',async()=>{
  const {readFileSync}=await import('node:fs');
  const y=readFileSync(new URL('../.github/workflows/firebase-release.yml',import.meta.url),'utf8').replace(/\r\n/g,'\n');
  const i=y.indexOf('\n  direct-firebase-dev-scoped:\n'),j=y.indexOf('\n  verify:\n',i);
  assert.ok(i>0&&j>i);
  const inputs=y.slice(y.indexOf('    inputs:'),y.indexOf('permissions: {}'));
  assert.ok((inputs.match(/^      [a-z_]+:/gm)||[]).length<=25,'GitHub dispatch supports at most 25 top-level inputs');
  const job=y.slice(i,j);
  assert.match(job,/inputs\.operation == 'direct-firebase-dev-scoped' && inputs\.target == 'development'/);
  assert.match(job,/github\.actor_id == '33728924'[\s\S]+github\.triggering_actor == 'EwertonMendes'/);
  assert.match(job,/environment: firebase-development/);
  assert.match(job,/ROTEIVA_WEB_SCOPED_FIREBASE_DEV_ENABLED == 'true'/);
  assert.ok(job.indexOf('run-web-firebase-dev-scoped.mjs prepare')<job.indexOf('google-github-actions/auth'));
  assert.ok(job.indexOf('Install locked controller Firebase CLI before WIF')<job.indexOf('google-github-actions/auth'));
  assert.doesNotMatch(job,/firebase-production|CONSOLE_LOGIN|CLOUDFLARE_API_TOKEN|upload-artifact|--only firestore/);
  const cli=readFileSync(new URL('./run-web-firebase-dev-scoped.mjs',import.meta.url),'utf8');
  assert.match(cli,/verifyScopedDevCloudflareObservation/);
  assert.match(cli,/d215b7dc550b1b33876c157f9d6fa358a8c2b5eb/);
  assert.match(cli,/'--only','hosting:roteiva-web-dev'/);
  assert.doesNotMatch(cli,/--only.*firestore|firebase-production|upload-artifact/);
});


test('scoped Hosting uses existing canonical wildcard Firestore GET before any write',async t=>{
 const f=fixture(t), requests=[];
 writeFileSync(join(f.root,'firestore.indexes.json'),JSON.stringify({indexes:[{collectionGroup:'projects',queryScope:'COLLECTION',fields:[{fieldPath:'status',order:'ASCENDING'},{fieldPath:'ownerId',order:'ASCENDING'}]}],fieldOverrides:[]}));
 await assert.rejects(withVerifiedScopedFirebaseDevHosting({...f.args,readConvergence:undefined,
  readRequest:async(url,opts)=>{requests.push({path:url.pathname,query:url.search,method:opts.method});
   return {ok:false,status:400};}}),/HTTP 400/);
 assert.deepEqual(requests,[{path:'/v1/projects/roteiva-web-dev/databases/(default)/collectionGroups/-/indexes',query:'',method:'GET'}]);
 assert.ok(!f.events.includes('write'));
});
