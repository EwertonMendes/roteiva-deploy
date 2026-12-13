import test from 'node:test';
import assert from 'node:assert/strict';
import {providerScopeDockerArgs} from './rehearse-web-provider-split.mjs';

const env={PROD_FIREBASE_KEY:'AIza'+'x'.repeat(35),
 PRODUCTION_BILLING_ENABLED:'false',PRODUCTION_BILLING_CHECKOUT_ENABLED:'false',
 PRODUCTION_BILLING_PIX_ENABLED:'false',PRODUCTION_BILLING_PUBLIC_ROLLOUT_ENABLED:'false'};
const mount={cache:'/tmp/cache',data:'/tmp/stage',out:'/tmp/provider-out',helper:'/tmp/provider-helper.mjs',uid:1001,gid:1001};
const args=(provider,kind)=>providerScopeDockerArgs({provider,kind,...mount,env:kind==='compile'?env:{}});
test('Cloudflare dependency and compile phases never install or build frontend',()=>{
 const dep=args('cloudflare','bootstrap'),comp=args('cloudflare','compile');
 assert.match(dep.at(-1),/npm ci --prefix api.*--ignore-scripts/);assert.doesNotMatch(dep.at(-1),/pnpm/);
 assert.match(comp.at(-1),/npm ci --prefix api.*--offline/);assert.match(comp.at(-1),/build:prod --prefix api/);
 assert.doesNotMatch(comp.at(-1),/pnpm|firebase deploy/);
 assert.match(comp.at(-1),/wrangler deploy .*--dry-run/);
 assert.ok(comp.includes('--network=none'));assert.ok(comp.includes('--read-only'));assert.ok(comp.some(x=>x.endsWith('/scope-helper.mjs,readonly')));
});
test('Firebase dependency and compile phases never install or build API',()=>{
 const dep=args('firebase','bootstrap'),comp=args('firebase','compile');
 assert.match(dep.at(-1),/pnpm install .*--ignore-scripts/);assert.doesNotMatch(dep.at(-1),/--prefix api/);
 assert.match(comp.at(-1),/pnpm install .*--offline/);assert.match(comp.at(-1),/pnpm build:prod/);
 assert.doesNotMatch(comp.at(-1),/--prefix api|wrangler|firebase deploy/);
 assert.ok(comp.includes('--network=none'));assert.ok(comp.includes('--read-only'));
 assert.throws(()=>providerScopeDockerArgs({provider:'new',kind:'compile',...mount,env}));
 assert.throws(()=>providerScopeDockerArgs({provider:'firebase',kind:'compile',...mount,uid:0,env}));
});
