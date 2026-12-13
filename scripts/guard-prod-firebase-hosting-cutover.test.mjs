import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyProdHostingCutover } from './guard-prod-firebase-hosting-cutover.mjs';

const oldSha='f25d10d0c1d5857422a65c94a457ec9b912bed1d';
const source='f4d1ba0882de987ff38a9bd79253f34e54638c5b';
const core='bccb39e508a347f2a609ce158d8f0b069d5319cba0f997d48ea3ac081033711e';
const digest='d'.repeat(64);
const receipt={target:'prod',project:'roteiva-web-prod',sourceSha:source,core,hostingDigest:digest,storybook:null};
const baseline={target:'prod',releaseId:'1797086196477000',versionId:'f40a8bd06acce7af',type:'DEPLOY',markerSha:oldSha};
function input(snapshot,marker){return {receipt,snapshot,accessToken:'synthetic',readRelease:async()=>({...snapshot}),
  readMarker:async()=>marker,verifyExactHttp:async()=>assert.fail('no-op verification not expected')};}

test('requires the exact reviewed rollback IDs and old public source before permitting first write',async()=>{
  const result=await classifyProdHostingCutover(input(baseline,oldSha));
  assert.equal(result.mode,'publish');
  await assert.rejects(classifyProdHostingCutover(input({...baseline,versionId:'bad'},oldSha)),/rollback baseline differs/);
  await assert.rejects(classifyProdHostingCutover({...input(baseline,oldSha),readRelease:async()=>({...baseline,releaseId:'bad'})}),
    /since preflight/);
});

test('already-live only yields no-op with exact immutable provider digest and exact app bytes',async()=>{
  const live={target:'prod',releaseId:'1797123456789000',versionId:'abcdef1234567890',type:'DEPLOY',markerSha:source,
    message:['roteiva-web-prod',source,core,digest].join(' ')};
  let checks=0;
  const pre={...input(live,source),verifyExactHttp:async candidate=>{assert.equal(candidate,receipt);checks++;}};
  assert.equal((await classifyProdHostingCutover(pre)).mode,'already-live');
  assert.equal(checks,1);
  await assert.rejects(classifyProdHostingCutover(input({...live,message:'ambient release'},source)),/immutable/);
  await assert.rejects(classifyProdHostingCutover({...pre,verifyExactHttp:async()=>{throw Error('exact HTTP drift');}}),/HTTP drift/);
  let calls=0;
  await assert.rejects(classifyProdHostingCutover({...pre,readRelease:async()=>++calls===1?live:{...live,releaseId:'bad'}}),/during exact no-op/);
});
