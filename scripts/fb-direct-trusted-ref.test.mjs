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
  const probe=job('verify-direct-dev-identity','preflight');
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
  const probe=job('verify-direct-dev-identity','preflight');
  assert.match(probe,/environment: firebase-development/);
  assert.match(probe,/contents: read[\s\S]*id-token: write/);
  assert.match(probe,/google-github-actions\/auth@7c6bc770dae815cd3e89ee6cdf493a5fab2cc093/);
  assert.match(probe,/create_credentials_file: false[\s\S]*export_environment_variables: false/);
  assert.ok(probe.indexOf('test "$FIREBASE_PROJECT_ID" = roteiva-web-dev') < probe.indexOf('uses: google-github-actions/auth'));
  assert.deepEqual([...probe.matchAll(/^[ \t]+run: node (.+)$/gm)].map(x=>x[1]),['scripts/verify-direct-firebase-identity.mjs']);
  assert.doesNotMatch(probe,/firebase deploy|firebase hosting:|CLOUDFLARE_|deployments: write|npm (?:ci|install)|SOURCE_READ_TOKEN|firestore:indexes/);
});
