import test from 'node:test';
import assert from 'node:assert/strict';
import {runCanonicalRecurringHosting} from './publish-web-firebase-recurring-prod.mjs';
const sha='a'.repeat(40),h='1'.repeat(64);
const receipt={target:'prod',project:'roteiva-web-prod',sourceSha:sha,core:h,hostingDigest:h,storybook:null};
const current={releaseId:'1797189281146000',versionId:'a'.repeat(16),message:'roteiva-web-prod '+sha+' '+h+' '+h};
const baseline={current:sha,currentRelease:current.releaseId,currentVersion:current.versionId};
test('matching canonical prod release is a read-verified no-op',async()=>{
 let inspections=0;
 const result=await runCanonicalRecurringHosting({receipt,baseline,latest:async()=>{},live:async()=>current,notify:()=>{},
  smoke:async()=>{},inspect:async()=>{inspections++;},write:async()=>{throw Error('must not write');}});
 assert.equal(result.published,false);assert.equal(inspections,1);
});
test('same source without correct bytes and drift or stale proof cannot write',async()=>{
 const write=async()=>{assert.fail('must not write');};
 const setup={receipt,baseline,latest:async()=>{},live:async()=>({...current,message:'wrong'}),notify:()=>{},write};
 await assert.rejects(runCanonicalRecurringHosting(setup),/different bytes/);
 await assert.rejects(runCanonicalRecurringHosting({...setup,live:async()=>({...current,releaseId:'1797189281146001'})}));
 await assert.rejects(runCanonicalRecurringHosting({...setup,latest:async()=>{throw Error('proof expired');}}),/proof expired/);
});

