import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { verifyFreshProdCloudflareObservation } from './verify-firebase-prod-observation.mjs';

function fixture(){
  const sourceSha='a'.repeat(40),controllerSha='b'.repeat(40),prodCore='c'.repeat(64),digest='d'.repeat(64);
  const workerRunId='14',observationRunId='15', now=Date.parse('2026-12-13T17:01:00Z');
  const workerVersion='00000000-dddd-eeee-ffff-111111111111';
  const job={id:31,head_sha:controllerSha,status:'completed',conclusion:'success',completed_at:'2026-12-13T17:00:00Z',
    name:'Read active Cloudflare Web PROD release (no writes)',steps:[{name:'Verify exact live PROD Worker version and approved D1 ledger without writes',
      status:'completed',conclusion:'success'}]};
  const run={id:15,workflow_id:20,head_sha:controllerSha,head_branch:'master',event:'workflow_dispatch',
    status:'completed',conclusion:'success',run_attempt:1,repository:{id:1469367994},head_repository:{id:1469367994},
    actor:{id:33728924},triggering_actor:{id:33728924}};
  const writer={id:14,conclusion:'success',updated_at:'2026-12-13T16:59:00Z'};
  const reply={
    '/actions/workflows/web-cloudflare-prod-live-readback.yml':{id:20,path:'.github/workflows/web-cloudflare-prod-live-readback.yml',state:'active'},
    ['/contents/.github/workflows/web-cloudflare-prod-live-readback.yml?ref='+controllerSha]:{sha:'b6aa9f526a7381e1fb71528518a589f4b34d8a8f'},
    '/actions/runs/15':run,'/actions/runs/15/attempts/1/jobs?per_page=25':{jobs:[job]},
    '/actions/workflows/web-cloudflare-direct-prod.yml/runs?branch=master&event=workflow_dispatch&per_page=10':{workflow_runs:[writer]},
  };
  const raw=['ROTEIVA_WEB_CLOUDFLARE_PROD_OBSERVED_V1',sourceSha,prodCore,workerRunId,workerVersion,digest].join(' ');
  const input={sourceSha,prodCore,workerRunId,observationRunId,now,controllerSha,workerVersion,
    api:async key=>{assert.ok(reply[key],key);return reply[key];},logs:async id=>{assert.equal(id,31);return raw;}};
  return {job,run,writer,input,digest,raw};
}

test('only fresh exact protected Cloudflare Worker and D1 observation can authorize Firebase PROD phase',async()=>{
  const f=fixture();
  assert.deepEqual(await verifyFreshProdCloudflareObservation(f.input),{workerVersion:f.input.workerVersion,ledgerDigest:f.digest});
  await assert.rejects(verifyFreshProdCloudflareObservation({...f.input,now:f.input.now+20*60_000}),/too old/);
  await assert.rejects(verifyFreshProdCloudflareObservation({...f.input,logs:async()=>f.raw+'\n'+f.raw}),/duplicate/);
  await assert.rejects(verifyFreshProdCloudflareObservation({...f.input,workerVersion:'other'}),/does not match/);
  f.run.head_sha='e'.repeat(40);
  await assert.rejects(verifyFreshProdCloudflareObservation(f.input),/provenance/);
  f.run.head_sha=f.input.controllerSha;
  f.writer.updated_at='2026-12-13T17:00:30Z';
  await assert.rejects(verifyFreshProdCloudflareObservation(f.input),/state changed/);
});

test('direct Firebase PROD workflow requires manual exact inputs, fresh proof and in-scope read before write',()=>{
  const wf=readFileSync(new URL('../.github/workflows/firebase-release.yml',import.meta.url),'utf8');
  const a=wf.indexOf('\n  direct-firebase-prod-evidence:\n'), b=wf.indexOf('\n  direct-firebase-prod:\n',a);
  assert.ok(a>0 && b>a);
  const stop=wf.indexOf('\n  verify-direct-prod-readiness:\n',b);
  assert.ok(stop>b);
  const pre=wf.slice(a,b), write=wf.slice(b,stop);
  assert.match(pre,/github\.event_name == 'workflow_dispatch'/);
  assert.match(pre,/inputs\.operation == 'direct-firebase-prod' && inputs\.target == 'production'/);
  assert.match(pre,/inputs\.confirmation == 'DEPLOY ROTEIVA PROD'/);
  assert.match(pre,/ROTEIVA_WEB_FIREBASE_DIRECT_PROD_ENABLED == 'true'/);
  assert.doesNotMatch(pre,/firebase deploy|id-token: write|uses: google-github-actions\/auth/);
  assert.match(write,/needs: direct-firebase-prod-evidence/);
  assert.match(write,/environment: firebase-production/);
  assert.match(write,/RELEASE_PROFILE: active-mcp-candidate/);
  assert.ok(write.indexOf('verify-firebase-prod-observation.mjs')<write.indexOf('uses: google-github-actions/auth'));
  assert.match(pre,/inputs\.direct_firebase_phase == 'publish-hosting'/);
  assert.match(write,/inputs\.direct_firebase_phase == 'publish-hosting'/);
  assert.doesNotMatch(write,/prepare-index|publish-rules|--only firestore/);
  assert.ok(write.indexOf('guard-prod-firebase-hosting-cutover.mjs')<write.indexOf('--only hosting:roteiva-web-prod'));
  assert.match(write,/if \[ "\$decision" = already-live \]; then/);
  assert.match(write,/--only hosting:roteiva-web-prod --project roteiva-web-prod/);
  assert.doesNotMatch(write,/--force|CLOUDFLARE_API_TOKEN|upload-artifact|hosting:roteiva-site/);
});

import { RECOVERED_WORKER } from './verify-web-firebase-prod-transition.mjs';

test('recovery requires the exact failed writer, new marker, immutable ledger, and freshest same-revision observation',async()=>{
  const f=fixture(), pin=RECOVERED_WORKER;
  const digest='afe3604a0e078eecc17826defc90ac7a8dcab5842fee36e447e1636dac30dcf9';
  Object.assign(f.writer,{id:Number(pin.runId),head_sha:pin.controller,run_attempt:1,conclusion:'failure'});
  const fields=[pin.source,pin.core,pin.runId,pin.version,digest].join(' ');
  const marker='ROTEIVA_WEB_CLOUDFLARE_PROD_RECOVERED_V1 '+fields;
  const input={...f.input,sourceSha:pin.source,prodCore:pin.core,workerRunId:pin.runId,workerVersion:pin.version,
    historicalFailure:true,logs:async()=>marker};
  assert.deepEqual(await verifyFreshProdCloudflareObservation(input),{workerVersion:pin.version,ledgerDigest:digest});
  await assert.rejects(verifyFreshProdCloudflareObservation({...input,historicalFailure:false}),/Wrong independent observation type/);
  await assert.rejects(verifyFreshProdCloudflareObservation({...input,logs:async()=> 'ROTEIVA_WEB_CLOUDFLARE_PROD_OBSERVED_V1 '+fields}),/Wrong independent observation type/);
  await assert.rejects(verifyFreshProdCloudflareObservation({...input,logs:async()=>marker.replace(digest,'9'.repeat(64))}),/inventory differs/);
  await assert.rejects(verifyFreshProdCloudflareObservation({...input,now:input.now+900_000}),/too old/);
  f.writer.run_attempt=2;
  await assert.rejects(verifyFreshProdCloudflareObservation(input),/state changed/);
});
