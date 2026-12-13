import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import {
  guardScopedFirebaseDevStage, prepareFirebaseHostingCopy, verifyFirebaseHostingCopy,
  readFirebaseHostingRelease, readFirebaseHostingBuildMarker, verifyFirebaseHosting
} from './guard-web-firebase-stage.mjs';
import { firebaseReadClient, observeFirebase } from './prepare-web-firebase-indexes.mjs';

const UUID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));

export async function withVerifiedScopedFirebaseDevHosting({
  stage,runnerTemp,masterProof,ownerStorybook,accessToken,verifier,writeHosting,
  guard=guardScopedFirebaseDevStage, readRelease=readFirebaseHostingRelease,
  readMarker=readFirebaseHostingBuildMarker, verifyHttp=verifyFirebaseHosting,
  readConvergence=observeFirebase, prepareCopy=prepareFirebaseHostingCopy,
  checkCopy=verifyFirebaseHostingCopy, pause=wait, phase=()=>{},readRequest=fetch
}){
  assert.equal(masterProof.admission.mode,'reviewed-master-dev');
  assert.ok(typeof verifier==='function'&&typeof writeHosting==='function');
  const requested=guard({stage,masterProof,ownerStorybook});
  const status=async()=>readConvergence({
    target:'dev',desired:JSON.parse(readFileSync(join(stage,'firestore.indexes.json'),'utf8')),
    expectedRulesSha256:requested.rulesDigest,request:firebaseReadClient('dev',accessToken,readRequest)
  });
  const requireConvergence=async()=>{
    const state=await status();
    assert.ok(state.converged,'Existing DEV Firestore rules/indexes differ; reviewed infra convergence required first');
  };
  const confirmWorker=async()=>{
    const proof=await verifier();
    assert.equal(proof.sourceSha,requested.sourceSha);
    assert.equal(proof.partitionRoot,requested.partitionRoot);
    assert.equal(proof.aggregateCore,requested.core);
    assert.match(proof.version??'',UUID);
    return proof;
  };
  phase('Cloudflare proof recheck');
  const firstProof=await confirmWorker();
  assert.deepEqual(guard({stage,masterProof,ownerStorybook}),requested,'Firebase scoped stage changed');
  phase('Firebase existing rules and indexes');
  await requireConvergence();
  phase('Firebase Hosting baseline');
  const old=await readRelease({target:'dev',accessToken});
  const current=await readMarker('dev');
  const message='roteiva-web-dev '+requested.sourceSha+' '+requested.core+' '+requested.hostingDigest;
  if(current===requested.sourceSha){
    assert.equal(old.message,message,'Current DEV SHA exists with different Hosting bytes; no publish');
    await verifyHttp(requested);
    assert.deepEqual(await readRelease({target:'dev',accessToken}),old,'Same-source live Hosting changed during readback');
    return {published:false,release:old,worker:firstProof.version};
  }
  const scratch=mkdtempSync(join(runnerTemp,'web-firebase-hosting-'));
  try{
    phase('Hosting scoped scratch verification');
    const copy={original:stage,scratch,runnerTemp,receipt:requested};
    prepareCopy(copy);
    checkCopy(copy);
    assert.deepEqual(await confirmWorker(),firstProof,'Cloudflare DEV proof changed');
    assert.deepEqual(guard({stage,masterProof,ownerStorybook}),requested,'Firebase scoped stage changed before publish');
    assert.deepEqual(await readRelease({target:'dev',accessToken}),old,'DEV rollback predecessor changed before publish');
    assert.equal(await readMarker('dev'),current,'DEV baseline source changed before publish');
    phase('Firebase Hosting write');
    await writeHosting({scratch,message});
    phase('Firebase Hosting app and Storybook readback');
    // Never repeat a provider write. Retry only public Hosting reads during propagation.
    checkCopy(copy);
    let last;
    for(const delay of [0,3000,6000,12000]){
      if(delay)await pause(delay);
      try{await verifyHttp(requested);last=undefined;break;}catch(error){last=error;}
    }
    if(last)throw Error('Firebase DEV Hosting write outcome needs provider readback; do not retry publication');
    phase('Firebase rules and indexes after Hosting');
    await requireConvergence();
    phase('Firebase immutable release readback');
    const live=await readRelease({target:'dev',accessToken});
    assert.ok(live.releaseId!==old.releaseId&&live.versionId!==old.versionId&&live.type==='DEPLOY'&&live.message===message,
      'New immutable DEV Hosting release does not match checked bytes');
    assert.deepEqual(await readRelease({target:'dev',accessToken}),live,'DEV Hosting changed during readback');
    assert.deepEqual(await confirmWorker(),firstProof,'Equivalent active Worker receipt changed after Hosting');
    return {published:true,sourceSha:requested.sourceSha,partitionRoot:requested.partitionRoot,hostingDigest:requested.hostingDigest,
      worker:firstProof.version,release:live,rollback:old};
  }finally{rmSync(scratch,{recursive:true,force:true});}
}
