import test from 'node:test';
import assert from 'node:assert/strict';
import {inspectFirebaseRecurringProd} from './verify-web-firebase-recurring-prod-readiness.mjs';
const h='a'.repeat(64),sha='b'.repeat(40), project='roteiva-web-prod', name='projects/'+project+'/sites/'+project;
const plan={target:'prod',sourceSha:sha,root:h,core:h,hostingDigest:h,rulesSha256:h,indexes:Buffer.from(JSON.stringify({indexes:[{}],fieldOverrides:[]})).toString('base64')};
const publicReader=async(url,opts)=>{
 assert.equal(opts.method,'GET');
 return {url:url.href,status:200,json:async()=>({sha,projectId:project,environment:'prod',mode:'production',apiOrigin:'https://api.roteiva.com',mcpEnabled:true})};
};
const setup=(change=false)=>{
 let count=0;
 const provider=async(url,opts)=>{
  assert.equal(opts.method,'GET'); count++;
  return {url:url.href??url,status:200,ok:true,json:async()=>({name:name+'/channels/live',url:'https://roteiva-web-prod.web.app',release:{name:name+'/channels/live/releases/'+(change&&count>1?'1797189281146001':'1797189281146000'),version:{name:name+'/versions/8f9403847e7587a2'},type:'DEPLOY'}})};
 };
 return {provider,publicReader,plan,token:'test-access-token-1234567890'};
};
test('Firebase recurring readiness does GET only and refuses index drift',async()=>{
 const opts=setup();
 const proof=await inspectFirebaseRecurringProd({...opts,observe:async()=>({converged:true,rulesMatch:true,indexes:{ready:30}})});
 assert.equal(proof.disposition,'readiness-only-no-provider-write');
 assert.equal(proof.currentRelease,'1797189281146000');
 await assert.rejects(inspectFirebaseRecurringProd({...setup(),observe:async()=>({converged:false,rulesMatch:true,indexes:{ready:29}})}));
 await assert.rejects(inspectFirebaseRecurringProd({...setup(true),observe:async()=>({converged:true,rulesMatch:true,indexes:{ready:30}})}));
});

