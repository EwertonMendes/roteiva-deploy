import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { scopedDevDockerArgs } from './rehearse-web-dev-provider-open-pr.mjs';
import { IMAGE } from './prepare-web-dev-direct.mjs';
import { ownedScope } from './verify-web-provider-partition.mjs';

const sourceSha='b21d2a40d05f2c63e7c1a607d11856ae3a1c1425';
const common={cache:'/tmp/pinned-cache',data:'/tmp/private-source',out:'/tmp/check-output',
  helper:'/tmp/trusted/helper.mjs',uid:1001,gid:1001,sourceSha};
const env={DEV_FIREBASE_KEY:'AIza'+'a'.repeat(34),PRODUCTION_BILLING_ENABLED:'false'};
test('each prefetch network container only receives separately reviewed package metadata',()=>{
  const args=provider=>scopedDevDockerArgs({...common,data:'/tmp/manifest-only',provider,kind:'bootstrap'});
  for(const p of ['full','firebase','cloudflare']){
    const a=args(p);
    assert.ok(!a.some(x=>x.includes('/tmp/private-source')||x.includes('SOURCE_SHA=')));
    assert.ok(a.includes(IMAGE));assert.match(a.at(-1),/--ignore-scripts/);
  }
  assert.doesNotMatch(args('cloudflare').at(-1),/pnpm/);
  assert.doesNotMatch(args('firebase').at(-1),/npm ci --prefix api/);
});
test('full, Cloudflare-only and Firebase-only builds are offline and tied to the admitted SHA',()=>{
  const args=provider=>scopedDevDockerArgs({...common,provider,kind:'compile',env});
  for(const p of ['full','firebase','cloudflare']){
    const a=args(p);
    assert.ok(a.includes('--network=none')&&a.includes('--read-only')&&a.includes('SOURCE_SHA='+sourceSha));
    assert.ok(!a.some(x=>/TOKEN=|GOOGLE_APPLICATION_CREDENTIALS|docker\.sock|@elevated/.test(x)));
    assert.ok(a.includes('GITHUB_SHA='+sourceSha));
    assert.ok(a.includes('--cap-drop=ALL'));
  }
  assert.match(args('full').at(-1),/prepare-release\.mjs dev --stage-only/);
  assert.match(args('full').at(-1),/test ! -e release-output\/release-package\.tar\.gz/);
  assert.doesNotMatch(args('cloudflare').at(-1),/pnpm build|build:storybook|firebase deploy/);
  assert.match(args('cloudflare').at(-1),/wrangler deploy [^;]+ --dry-run/);
  assert.match(args('firebase').at(-1),/build:storybook:dev/);
  assert.doesNotMatch(args('firebase').at(-1),/--prefix api|wrangler|prod/);
  assert.equal(ownedScope('dist/storybook/roteiva-storybook.json','dev'),'firebase-storybook');
});
test('benchmark workflow has no provider environment, stage output, privileged job or production input',()=>{
  const text=readFileSync(new URL('../.github/workflows/web-dev-open-pr-provider-benchmark.yml',import.meta.url),'utf8');
  assert.match(text,/github\.actor_id == '33728924' && github\.triggering_actor == 'EwertonMendes'/);
  assert.match(text,/environment: source-read/);
  assert.match(text,/ROTEIVA_WEB_DEV_OPEN_PR_PROVIDER_BENCHMARK_ENABLED == 'true'/);
  assert.match(text,/ADMISSION_MODE: benchmark-open-pr-dev/);
  assert.match(text,/source_sha == 'b21d2a40d05f2c63e7c1a607d11856ae3a1c1425'/);
  assert.doesNotMatch(text,/id-token:|deployments:|upload-artifact|cloudflare-(?:development|production)|firebase-(?:development|production)|CLOUDFLARE_API_TOKEN|GOOGLE_APPLICATION_CREDENTIALS|outputs:/);
});


test('read retry is restricted to transient socket transport; never bypass GitHub authorization',async()=>{
  const {readDevBenchmarkApi}=await import('./rehearse-web-dev-provider-open-pr.mjs');
  let calls=0;
  const reader=readDevBenchmarkApi('EwertonMendes/roteiva-web','synthetic',async(url,opts)=>{
    assert.equal(opts.method,'GET'); assert.equal(opts.headers.Connection,'close');
    if(++calls===1)throw new TypeError('mock idle socket',{cause:{code:'UND_ERR_SOCKET'}});
    return {ok:true,json:async()=>({verified:true})};
  },async()=>{});
  assert.deepEqual(await reader('/git/ref/heads/master'),{verified:true});
  assert.equal(calls,2);
  calls=0;
  const denied=readDevBenchmarkApi('EwertonMendes/roteiva-web','synthetic',async()=>{
    calls++;return {ok:false,status:403};
  },async()=>{});
  await assert.rejects(denied('/git/ref/heads/master'),/HTTP 403/);
  assert.equal(calls,1);
});
