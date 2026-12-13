import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const wf=readFileSync(new URL('../.github/workflows/firebase-release.yml',import.meta.url),'utf8');
function job(name,next){
  const start=wf.indexOf('\n  '+name+':\n'), end=wf.indexOf('\n  '+next+':\n',start+1);
  assert.ok(start>0 && end>start);
  return wf.slice(start,end);
}

test('direct Firebase identity probe is off by default and cannot select a legacy release',()=>{
  const probe=job('verify-direct-dev-identity','direct-firebase-dev');
  const selector=job('preflight','worker');
  assert.match(probe,/github\.event_name == 'workflow_dispatch'/);
  assert.match(probe,/github\.repository_id == '1469367994'/);
  assert.match(probe,/github\.ref == 'refs\/heads\/master'/);
  assert.match(probe,/github\.actor_id == '33728924'/);
  assert.match(probe,/github\.triggering_actor == 'EwertonMendes'/);
  assert.match(probe,/inputs\.operation == 'verify-direct-dev-identity' && inputs\.target == 'development'/);
  assert.match(probe,/vars\.ROTEIVA_WEB_FIREBASE_DIRECT_DEV_IDENTITY_PROBE_ENABLED == 'true'/);
  assert.match(probe,/inputs\.confirmation == ''/);
  assert.match(probe,/!inputs\.billing_schema/);
  assert.doesNotMatch(selector,/verify-direct-dev-identity|ROTEIVA_WEB_FIREBASE_DIRECT_DEV_IDENTITY_PROBE_ENABLED/);
});

test('approved WIF reference retains DEV environment and cannot export cloud credentials or run a provider write',()=>{
  const probe=job('verify-direct-dev-identity','direct-firebase-dev');
  assert.match(probe,/environment: firebase-development/);
  assert.match(probe,/contents: read[\s\S]*id-token: write/);
  assert.match(probe,/google-github-actions\/auth@7c6bc770dae815cd3e89ee6cdf493a5fab2cc093/);
  assert.match(probe,/create_credentials_file: false[\s\S]*export_environment_variables: false/);
  assert.ok(probe.indexOf('test "$FIREBASE_PROJECT_ID" = roteiva-web-dev') < probe.indexOf('uses: google-github-actions/auth'));
  assert.deepEqual([...probe.matchAll(/^[ \t]+run: node (.+)$/gm)].map(x=>x[1]),['scripts/verify-direct-firebase-identity.mjs']);
  assert.doesNotMatch(probe,/firebase deploy|firebase hosting:|CLOUDFLARE_|deployments: write|npm (?:ci|install)|SOURCE_READ_TOKEN|firestore:indexes/);
});

test('direct Firebase writes are separately owner-confirmed, locked to DEV and excluded from legacy dispatch',()=>{
  const direct=job('direct-firebase-dev','preflight');
  const selector=job('preflight','worker');
  assert.match(direct,/inputs\.operation == 'direct-firebase-dev' && inputs\.target == 'development'/);
  assert.match(direct,/github\.triggering_actor == 'EwertonMendes'/);
  assert.match(direct,/github\.ref == 'refs\/heads\/master'/);
  assert.match(direct,/vars\.ROTEIVA_WEB_FIREBASE_DIRECT_DEV_ENABLED == 'true'/);
  assert.match(direct,/inputs\.confirmation == 'PUBLICAR FIREBASE DEV'/);
  assert.match(direct,/!inputs\.billing_schema[\s\S]*environment: firebase-development/);
  assert.doesNotMatch(selector,/'direct-firebase-dev'/);
  assert.doesNotMatch(direct,/deployments: write|--force|firebase-production|workers\/scripts|cloudflare\.com/);
  assert.match(direct,/inputs\.direct_firebase_phase != 'prepare-index'/);
});

test('every phase requires same controller protected Worker evidence and rehash before WIF and exact provider checks',()=>{
  const direct=job('direct-firebase-dev','preflight');
  const p=fragment=>{ const i=direct.indexOf(fragment); assert.ok(i>0,fragment); return i; };
  assert.ok(p('git hash-object scripts/prepare-web-dev-direct.mjs')<p('run: node scripts/prepare-web-dev-direct.mjs'));
  const seal=p('guard-web-firebase-stage.mjs seal');
  const evidence=p('run: node scripts/require-web-dev-worker.mjs');
  const auth=p('uses: google-github-actions/auth');
  assert.ok(seal<evidence && evidence<auth);
  const iam=p('run: node scripts/verify-direct-firebase-identity.mjs');
  assert.ok(auth<iam && iam<p('prepare-web-firebase-indexes.mjs prepare-index'));
  assert.ok(p('prepare-web-firebase-indexes.mjs inspect-index')<p('--only firestore:rules --project roteiva-web-dev'));
  assert.match(direct,/test "\$convergence" = 2/);
  const host=direct.slice(p('name: Publish only the canonical DEV Hosting site'));
  assert.ok(host.indexOf('prepare-web-firebase-indexes.mjs verify-all')<host.indexOf('--only hosting --project roteiva-web-dev'));
    assert.ok(host.indexOf('prepare-hosting-copy')<host.indexOf('--only hosting --project roteiva-web-dev'));
  assert.ok(host.indexOf('hosting-baseline')<host.indexOf('--only hosting --project roteiva-web-dev'));
  assert.ok(host.lastIndexOf('verify-hosting-copy')>host.indexOf('--only hosting --project roteiva-web-dev'));
  assert.ok(host.indexOf('hosting-postflight')<host.indexOf('ROTEIVA_WEB_FIREBASE_DEV_V1'));
  assert.match(host,/--config "\$scratch\/firebase\.controller\.json"/);
  assert.doesNotMatch(direct,/npm install|actions\/upload-artifact|npx\s|firebase deploy.*--force/);
});
