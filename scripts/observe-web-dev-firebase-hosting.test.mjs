import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { observeLiveFirebaseDev, requireReviewedFirebaseDevProducer } from './observe-web-dev-firebase-hosting.mjs';

const source='f4d1ba0882de987ff38a9bd79253f34e54638c5b', runId='49137491503';
const controller='f972b38a7b4d67007387c610526573252144e161';
const core='cc01fe6434aabb643f9c1f5bb0210070d81f972a548c6d42a7a0a48005d97cab';
const fd='8ae3572a59ef2cc545e916923a17270f7e37e38f5ff2799b8864fca0e24c23f9';
const hostingDigest='6a2e92053de730f0706f9cb49b944eb3968e823aa660406b34d1581400ad92bd';
const releaseId='1797181246736000',versionId='c15eeaf96f406e7c';

function github(){
  const path='/actions/runs/'+runId;
  const run={id:Number(runId), workflow_id:2, head_sha:controller,head_branch:'master',event:'workflow_dispatch',
    status:'completed',conclusion:'success',repository:{id:1469367994},head_repository:{id:1469367994},
    actor:{id:33728924},triggering_actor:{id:33728924},run_attempt:1};
  const r={'/actions/workflows/firebase-release.yml':{id:2,path:'.github/workflows/firebase-release.yml',state:'active'},
    ['/contents/.github/workflows/firebase-release.yml?ref='+controller]:{sha:'65ffa3558c1fce9c068ba7b51e0f316a916bc960'},
    [path]:run,
    [path+'/attempts/1/jobs?per_page=25']:{jobs:[{id:10,head_sha:controller,status:'completed',conclusion:'success',
      name:'Publish exact Firebase DEV from isolated stage (trusted WIF)',
      steps:[{name:'Publish only the canonical DEV Hosting site, then verify app and Storybook bytes',status:'completed',conclusion:'success'}]}],
    }
  };
  let body=[
    ['ROTEIVA_WEB_FIREBASE_DEV_V1',source,core,fd].join(' '),
    ['ROTEIVA_WEB_FIREBASE_DEV_HOSTING_V1',source,releaseId,versionId,'1797104107202000','ae544d2ba1534a0c',hostingDigest].join(' ')
  ].join('\n');
  return {run,r,body,input:{source,runId,api:async p=>{assert.ok(r[p]);return r[p];},
    logs:async id=>{assert.equal(id,10);return body;} }};
}

test('pins complete historical Firebase controller and requires both distinct protected receipts',async()=>{
  const f=github(), p=await requireReviewedFirebaseDevProducer(f.input);
  assert.equal(p.hostingDigest,hostingDigest);
  assert.equal(p.releaseId,releaseId);
  await assert.rejects(requireReviewedFirebaseDevProducer({...f.input,runId:'1234'}),/Unsupported historical/);
  await assert.rejects(requireReviewedFirebaseDevProducer({...f.input,logs:async()=>f.body+'\n'+f.body}),/duplicate/);
  f.run.head_sha='b'.repeat(40);
  await assert.rejects(requireReviewedFirebaseDevProducer(f.input),/provenance/);
});

test('provider and public observer use GET only, exact Hosting IDs, and reject drift',async()=>{
  const proof={source,core,runId,releaseId,versionId,hostingDigest};
  const input={proof,accessToken:'synthetic-only-access-token'};
  let calls=0;
  const providerRequest=async(url,opts)=>{
    assert.equal(opts.method,'GET');assert.equal(opts.redirect,'error');
    assert.equal(url.href,'https://firebasehosting.googleapis.com/v1beta1/projects/roteiva-web-dev/sites/roteiva-web-dev/channels/live');
    calls++;
    const base='projects/roteiva-web-dev/sites/roteiva-web-dev';
    return Response.json({url:'https://roteiva-web-dev.web.app',name:base+'/channels/live',
      release:{name:base+'/channels/live/releases/'+releaseId,version:{name:base+'/versions/'+versionId},
        type:'DEPLOY',message:'roteiva-web-dev '+source+' '+core+' '+hostingDigest}});
  };
  const publicRequest=async(url,opts)=>{
    assert.equal(opts.method,'GET');assert.equal(opts.redirect,'error');
    assert.equal(url.origin,'https://roteiva-web-dev.web.app');
    const html=url.pathname.endsWith('.html');
    const payload=url.pathname==='/roteiva-build.json'?{sha:source,mode:'firebase',projectId:'roteiva-web-dev',
      apiOrigin:'https://roteiva-api-dev.roteiva-dev.workers.dev',environment:'dev'}:{sha:source,environment:'dev',stories:124};
    const response=html?new Response('<!doctype html>',{headers:{'Content-Type':'text/html'}}):Response.json(payload);
    Object.defineProperty(response,'url',{value:url.href});
    return response;
  };
  assert.deepEqual(await observeLiveFirebaseDev({...input,providerRequest,publicRequest}),[source,core,runId,releaseId,versionId,hostingDigest]);
  assert.equal(calls,2);
  await assert.rejects(observeLiveFirebaseDev({...input,proof:{...proof,versionId:'deadbeef'},providerRequest,publicRequest}),/not serving/);
});

test('canonical workflow observer is default-off and contains no commands that publish',()=>{
  const wf=readFileSync(new URL('../.github/workflows/firebase-release.yml',import.meta.url),'utf8');
  const a=wf.indexOf('\n  observe-direct-dev-hosting:\n'), b=wf.indexOf('\n  preflight:\n',a);
  assert.ok(a>0 && b>a);
  const job=wf.slice(a,b);
  assert.match(job,/operation == 'observe-direct-dev-hosting' && inputs\.target == 'development'/);
  assert.match(job,/OBSERVATION_ENABLED == 'true'/);
  assert.match(job,/environment: firebase-development/);
  assert.match(job,/create_credentials_file: false[\s\S]*export_environment_variables: false/);
  assert.doesNotMatch(job,/firebase deploy|deployments: write|CLOUDFLARE_|SOURCE_READ_TOKEN|--force/);
});
