import {test} from 'node:test';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {verifiedDevAcceptance,verifiedProdWorker} from './verify-web-firebase-prod-transition.mjs';

function fixture(){
  const sourceSha='e'.repeat(40),controllerSha='d'.repeat(40),dev='a'.repeat(64),prodCore='b'.repeat(64),digest='c'.repeat(64);
  const version='11112222-aaaa-bbbb-cccc-000000001111';
  const methods={}, jobLogs={};
  const history='f972b38a7b4d67007387c610526573252144e161', hostingRunId=49137491503;
  const hostingDigest='6a2e92053de730f0706f9cb49b944eb3968e823aa660406b34d1581400ad92bd';
  function record(id,workflowFile,jobName,step,log,head=controllerSha){
    const workflowId=id+500, jobId=id+1000, path='/actions/runs/'+id;
    methods['/actions/workflows/'+workflowFile]={state:'active',id:workflowId,path:'.github/workflows/'+workflowFile};
    methods[path]={id,workflow_id:workflowId,head_sha:head,head_branch:'master',event:'workflow_dispatch',
      status:'completed',conclusion:'success',repository:{id:1469367994},head_repository:{id:1469367994},
      run_attempt:1,actor:{id:33728924},triggering_actor:{id:33728924}};
    methods[path+'/attempts/1/jobs?per_page=25']={jobs:[{id:jobId,name:jobName,status:'completed',conclusion:'success',
      head_sha:head,steps:[{name:step,status:'completed',conclusion:'success'}]}]};
    jobLogs[jobId]='2026-12-13T16:00:00.000Z '+log+'\n';
  }
  record(11,'web-dev-direct-acceptance.yml','Authenticated Web DEV acceptance',
    'Record owner acceptance only after the live exact Worker and Hosting checks',
    ['ROTEIVA_WEB_DEV_ACCEPTED_V1',sourceSha,dev,String(hostingRunId),version].join(' '));
  record(hostingRunId,'firebase-release.yml','Publish exact Firebase DEV from isolated stage (trusted WIF)',
    'Publish only the canonical DEV Hosting site, then verify app and Storybook bytes',
    ['ROTEIVA_WEB_FIREBASE_DEV_V1',sourceSha,dev,digest].join(' ')+'\n'+
    ['ROTEIVA_WEB_FIREBASE_DEV_HOSTING_V1',sourceSha,'1797181246736000','c15eeaf96f406e7c','1797104107202000','ae544d2ba1534a0c',hostingDigest].join(' '),history);
  methods['/contents/.github/workflows/firebase-release.yml?ref='+history]={sha:'65ffa3558c1fce9c068ba7b51e0f316a916bc960'};
  record(13,'web-cloudflare-direct-prod.yml','Publish sealed Cloudflare Web PROD',
    'Verify approved D1 ledger, exact live Cloudflare PROD version and Worker health',
    ['ROTEIVA_WEB_CLOUDFLARE_PROD_V1',sourceSha,prodCore,version].join(' '));
  return {sourceSha,controllerSha,dev,prodCore,digest,version,methods,jobLogs,history,hostingRunId,hostingDigest,
    input:{api:async p=>{assert.ok(methods[p]);return methods[p];},logs:async id=>jobLogs[id],sourceSha,controllerSha}};
}

test('DEV acceptance is linked to exact Firebase success and PROD digest is independent',async()=>{
  const f=fixture();
  const d=await verifiedDevAcceptance({...f.input,acceptRunId:'11'});
  assert.equal(d.devCore,f.dev);
  assert.equal(d.devFirebaseDigest,f.digest);
  assert.equal(d.devHostingDigest,f.hostingDigest);
  assert.equal(d.devHostingRelease,'1797181246736000');
  assert.equal(d.devHostingVersion,'c15eeaf96f406e7c');
  assert.notEqual(d.devCore,f.prodCore);
  assert.equal((await verifiedProdWorker({...f.input,workerRunId:'13',prodCore:f.prodCore})).version,f.version);
  await assert.rejects(verifiedProdWorker({...f.input,workerRunId:'13',prodCore:f.dev}),/target-specific/);
});

test('reject owner lookalikes, skipped evidence gate and duplicate receipts',async()=>{
  const f=fixture();
  f.methods['/actions/runs/11'].triggering_actor.id=1;
  await assert.rejects(verifiedDevAcceptance({...f.input,acceptRunId:'11'}),/provenance/);
  f.methods['/actions/runs/11'].triggering_actor.id=33728924;
  f.methods['/actions/runs/'+f.hostingRunId+'/attempts/1/jobs?per_page=25'].jobs[0].steps[0].conclusion='skipped';
  await assert.rejects(verifiedDevAcceptance({...f.input,acceptRunId:'11'}),/did not pass/);
  f.methods['/actions/runs/'+f.hostingRunId+'/attempts/1/jobs?per_page=25'].jobs[0].steps[0].conclusion='success';
  f.jobLogs[f.hostingRunId+1000]+=f.jobLogs[f.hostingRunId+1000];
  await assert.rejects(verifiedDevAcceptance({...f.input,acceptRunId:'11'}),/exactly one/);
});

test('Firebase PROD design remains an inactive trusted-ref fragment without automatic publication',()=>{
  const template=readFileSync(new URL('../docs/templates/web-firebase-direct-production.yml',import.meta.url),'utf8');
  assert.doesNotMatch(template,/^(on|schedule|workflow_dispatch):/m);
  assert.match(template,/false && inputs\.operation == 'direct-firebase-prod' && inputs\.target == 'production'/);
  assert.match(template,/inputs\.confirmation == 'DEPLOY ROTEIVA PROD'/);
  assert.match(template,/environment: firebase-production/);
  assert.match(template,/ROTEIVA_WEB_FIREBASE_DIRECT_PROD_ENABLED == 'true'/);
  assert.match(template,/prepare-web-prod-direct\.mjs --prepare-protected-prod/);
  assert.match(template,/RELEASE_PROFILE: active-mcp-candidate/);
  assert.match(template,/REVIEWED_PROD_CORE: bccb39e508a347f2a609ce158d8f0b069d5319cba0f997d48ea3ac081033711e/);
  assert.match(template,/hosting-baseline/);
  assert.ok(template.indexOf('verify-web-firebase-prod-transition.mjs "$phase"')<template.indexOf('uses: google-github-actions/auth'));
  assert.match(template,/FUTURE_REVIEWED_LIVE_PROD_WORKER_AND_LEDGER_READBACK\.mjs/);
  assert.doesNotMatch(template,/actions\/upload-artifact|--force|firebase deploy.*hosting:roteiva-site/);
});

test('the historical Firebase publisher pins its entire approved commit and current versions',async()=>{
  const f=fixture();
  const p='/contents/.github/workflows/firebase-release.yml?ref='+f.history;
  f.methods[p].sha='e'.repeat(40);
  await assert.rejects(verifiedDevAcceptance({...f.input,acceptRunId:'11'}),/workflow blob changed/);
  f.methods[p].sha='65ffa3558c1fce9c068ba7b51e0f316a916bc960';
  f.methods['/actions/runs/'+f.hostingRunId].head_sha=f.controllerSha;
  await assert.rejects(verifiedDevAcceptance({...f.input,acceptRunId:'11'}),/provenance/);
  f.methods['/actions/runs/'+f.hostingRunId].head_sha=f.history;
  f.jobLogs[f.hostingRunId+1000]=f.jobLogs[f.hostingRunId+1000].replace('c15eeaf96f406e7c','deadbeef');
  await assert.rejects(verifiedDevAcceptance({...f.input,acceptRunId:'11'}),/Immutable Firebase DEV Hosting evidence/);
});
