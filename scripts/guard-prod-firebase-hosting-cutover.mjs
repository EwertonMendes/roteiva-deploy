import assert from 'node:assert/strict';
import { lstatSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { readFirebaseHostingRelease, verifyFirebaseHosting } from './guard-web-firebase-stage.mjs';
import { readFirebaseProdPublicConfig } from './verify-existing-firebase-prod-readiness.mjs';

const source='f4d1ba0882de987ff38a9bd79253f34e54638c5b';
const core='bccb39e508a347f2a609ce158d8f0b069d5319cba0f997d48ea3ac081033711e';
const baseline=Object.freeze({target:'prod',releaseId:'1797086196477000',versionId:'f40a8bd06acce7af',
  markerSha:'f25d10d0c1d5857422a65c94a457ec9b912bed1d'});
const sameRelease=(first,second)=>first?.releaseId===second?.releaseId && first?.versionId===second?.versionId &&
  first?.message===second?.message && first?.type===second?.type;

export async function classifyProdHostingCutover({receipt,snapshot,accessToken,
  readRelease=readFirebaseHostingRelease,readMarker=readFirebaseProdPublicConfig,verifyExactHttp=verifyFirebaseHosting}){
  assert.ok(receipt?.target==='prod' && receipt.sourceSha===source && receipt.core===core &&
    receipt.project==='roteiva-web-prod' && receipt.storybook===null && /^[a-f0-9]{64}$/.test(receipt.hostingDigest??''),
    'Unreviewed Firebase production Hosting candidate');
  assert.equal(snapshot?.target,'prod','Wrong Firebase worktree Hosting baseline');
  const params={target:'prod',accessToken};
  const first=await readRelease(params);
  const marker=await readMarker();
  assert.ok(sameRelease(snapshot,first) && snapshot.markerSha===marker,
    'Canonical live Hosting changed since preflight; stop before mutation');
  const expectedTag='roteiva-web-prod '+source+' '+core+' '+receipt.hostingDigest;
  if(marker===source){
    assert.ok(first.type==='DEPLOY' && first.message===expectedTag &&
      first.releaseId!==baseline.releaseId && first.versionId!==baseline.versionId,
    'Current candidate marker lacks an exact immutable production Hosting proof');
    await verifyExactHttp(receipt);
    assert.ok(sameRelease(first,await readRelease(params)),'Hosting release changed during exact no-op verification');
    return {mode:'already-live',releaseId:first.releaseId,versionId:first.versionId};
  }
  assert.ok(first.releaseId===baseline.releaseId && first.versionId===baseline.versionId && marker===baseline.markerSha,
    'Production Hosting rollback baseline differs from the separately verified readiness snapshot');
  assert.ok(sameRelease(first,await readRelease(params)),'Live release drifted before Firebase PROD publish');
  return {mode:'publish',releaseId:first.releaseId,versionId:first.versionId};
}

function verifiedFile(path){
  const stat=lstatSync(path);
  assert.ok(stat.isFile() && stat.nlink===1 && stat.size<64*1024,'Unsafe protected Hosting readiness record');
  return JSON.parse(readFileSync(path,'utf8'));
}

async function main(){
  const [receipt,snapshot]=process.argv.slice(2);
  const {ACCESS_TOKEN:accessToken,FIREBASE_PROJECT_ID,RELEASE_SHA}=process.env;
  assert.ok(accessToken && FIREBASE_PROJECT_ID==='roteiva-web-prod' && RELEASE_SHA===source,
    'Unexpected protected Firebase PROD cutover context');
  const decision=await classifyProdHostingCutover({receipt:verifiedFile(receipt),snapshot:verifiedFile(snapshot),accessToken});
  // Shell consumes this single action; no provider-write command exists in this guard.
  console.log(decision.mode);
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)
  main().catch(error=>{console.error(error.message);process.exitCode=1;});
