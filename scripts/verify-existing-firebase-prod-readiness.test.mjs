import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readExactApprovedFirebaseProdPlan, readFirebaseProdPublicConfig, proveFirebaseProdReadiness } from './verify-existing-firebase-prod-readiness.mjs';

const pilot='f4d1ba0882de987ff38a9bd79253f34e54638c5b';
const current='f25d10d0c1d5857422a65c94a457ec9b912bed1d';

test('readiness public configuration requires canonical PROD and active MCP, not candidate publication',async()=>{
  const config={mode:'production',environment:'prod',projectId:'roteiva-web-prod',
    apiOrigin:'https://api.roteiva.com',mcpEnabled:true,sha:current};
  const request=async(url,opts)=>{
    assert.equal(url.origin,'https://app.roteiva.com');
    assert.equal(url.pathname,'/roteiva-build.json');
    assert.equal(opts.method,'GET');
    assert.equal(opts.redirect,'error');
    const r=Response.json(config);
    Object.defineProperty(r,'url',{value:url.href});
    return r;
  };
  assert.notEqual(current,pilot);
  assert.equal(await readFirebaseProdPublicConfig(request),current);
  config.projectId='roteiva-web-dev';
  await assert.rejects(readFirebaseProdPublicConfig(request),/environment or active MCP/);
  config.projectId='roteiva-web-prod';config.mcpEnabled=false;
  await assert.rejects(readFirebaseProdPublicConfig(request),/environment or active MCP/);
});

test('readiness never compares a different source tree or altered plan',async()=>{
  await assert.rejects(readExactApprovedFirebaseProdPlan({sourceSha:current,api:async()=>assert.fail('source query avoided')}),/Unexpected source/);
  const read=async suffix=> suffix===''?{id:1422595328,owner:{id:33728924},private:true,
    full_name:'EwertonMendes/roteiva-web',default_branch:'master'}:{commit:{sha:current}};
  await assert.rejects(readExactApprovedFirebaseProdPlan({sourceSha:pilot,api:read}),/master has changed/);
  const shape=await Promise.allSettled([proveFirebaseProdReadiness({plan:{
    project:'roteiva-web-prod',sourceSha:pilot,rulesSha256:'a'.repeat(64),indexes:Buffer.from('{"indexes":[]}').toString('base64')},
    providerRequest:async()=>assert.fail('no provider calls')})]);
  assert.match(shape[0].reason.message,/expected index plan changed/);
});

test('the predecessor readiness job is manual default-off, protected and independent of deployment or Cloudflare',()=>{
  const wf=readFileSync(new URL('../.github/workflows/firebase-release.yml',import.meta.url),'utf8');
  const a=wf.indexOf('\n  verify-direct-prod-readiness:\n');
  assert.ok(a>0);
  const job=wf.slice(a);
  assert.match(job,/inputs\.operation == 'verify-direct-prod-readiness' && inputs\.target == 'production'/);
  assert.match(job,/inputs\.prod_worker_run_id == '' && inputs\.prod_worker_observer_run_id == ''/);
  assert.match(job,/vars\.ROTEIVA_WEB_FIREBASE_PROD_READINESS_ENABLED == 'true'/);
  assert.match(job,/environment: firebase-production/);
  assert.match(job,/create_credentials_file: false[\s\S]*export_environment_variables: false/);
  assert.ok(job.indexOf('seal-source')<job.indexOf('uses: google-github-actions/auth'));
  assert.doesNotMatch(job,/prepare-protected-prod|prepare-index|firebase deploy|CLOUDFLARE_API_TOKEN|deployments: write|ROTEIVA_WEB_FIREBASE_DIRECT_PROD_ENABLED/);
});
