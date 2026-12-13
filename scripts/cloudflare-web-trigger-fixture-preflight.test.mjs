import test from 'node:test';
import assert from 'node:assert/strict';
import {fixtureNames,verifyFixturePreflight} from './cloudflare-web-trigger-fixture-preflight.mjs';
const a='a'.repeat(40), v='afef7220-0001-4d55-aaaa-8888b2ab0001';
const base={GITHUB_REPOSITORY:'EwertonMendes/roteiva-deploy',GITHUB_REPOSITORY_ID:'1469367994',
  GITHUB_REF:'refs/heads/master',GITHUB_ACTOR:'EwertonMendes',GITHUB_TRIGGERING_ACTOR:'EwertonMendes',
  GITHUB_EVENT_NAME:'workflow_dispatch',GITHUB_RUN_ATTEMPT:'1',GITHUB_SHA:a,EXPECTED_CONTROLLER:a,
  CLOUDFLARE_ACCOUNT_ID:'71d7d72a003796ba12b6bf23d149916c',FIXTURE_NONCE:'f'.repeat(32),
  GITHUB_TOKEN:'fixture-read',CLOUDFLARE_API_TOKEN:'fixture-cloud'};
function fixture({github=a, workerStatus=404, queues=[], drift=false}={}) {
  const seen=[];let n=0;
  const request=async (url, {method})=>{
    assert.equal(method,'GET');seen.push(url);
    if(url.startsWith('https://api.github.com/')) return Response.json({object:{type:'commit',sha:github}});
    assert.ok(url.startsWith('https://api.cloudflare.com/client/v4/accounts/'+base.CLOUDFLARE_ACCOUNT_ID+'/'));
    if (url.endsWith('/roteiva-api-dev/deployments')) return Response.json({success:true,result:{deployments:[{versions:[{percentage:100,version_id:++n===2&&drift?'afef7220-0001-4d55-aaaa-8888b2ab0002':v}]}]}});
    if (url.endsWith('/'+fixtureNames(base.FIXTURE_NONCE).worker+'/settings')) return Response.json({success:false,errors:[{code:10007}]},{status:workerStatus});
    assert.match(url,/\/queues\?name=roteiva-ci-trigger-test/);
    return Response.json({success:true,result:queues});
  };return {request,seen};
}
test('approved owner and exact current master only call read endpoints',async()=>{
  const f=fixture();const out=await verifyFixturePreflight({env:base,request:f.request});
  assert.deepEqual(out.names,fixtureNames(base.FIXTURE_NONCE));
  assert.equal(out.existingAppVersion,v); assert.equal(f.seen.length,7);
});
test('wrong ref, immutable SHA, owner or controller repository, source or case-sensitive nonce denied before any read',async()=>{
  for(const patch of [{GITHUB_REF:'refs/tags/master'},{GITHUB_REF:'refs/pull/133/head'},{GITHUB_SHA:'b'.repeat(40)},
    {GITHUB_ACTOR:'other'},{GITHUB_TRIGGERING_ACTOR:'other'},{GITHUB_REPOSITORY:'EwertonMendes/roteiva-web'},
    {GITHUB_EVENT_NAME:'pull_request'},{GITHUB_RUN_ATTEMPT:'2'},{FIXTURE_NONCE:'F'.repeat(32)},
    {CLOUDFLARE_ACCOUNT_ID:'836f81609b80e6b75be8e33d80c59dd5'}]) {
    const f=fixture();await assert.rejects(verifyFixturePreflight({env:{...base,...patch},request:f.request}));
    assert.equal(f.seen.length,0);
  }
});
test('stale master proves no Cloudflare access',async()=>{
  const f=fixture({github:'b'.repeat(40)});await assert.rejects(verifyFixturePreflight({env:base,request:f.request}));assert.equal(f.seen.length,1);
});
test('provider refusal, existing worker or queue, and application baseline drift cannot produce success',async()=>{
  for(const options of [{workerStatus:403},{workerStatus:200},{queues:[{queue_name:'existing'}]},{drift:true}]){
    const f=fixture(options);await assert.rejects(verifyFixturePreflight({env:base,request:f.request}));
  }
});
