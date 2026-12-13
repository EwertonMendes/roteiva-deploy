import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { readFirebaseHostingRelease, readFirebaseHostingBuildMarker } from './guard-web-firebase-stage.mjs';

const repo = 'EwertonMendes/roteiva-deploy';
const repoId = 1469367994, owner=33728924;
const criteria = Object.freeze({
  runId:'49137491503', controllerSha:'f972b38a7b4d67007387c610526573252144e161',
  producerBlob:'65ffa3558c1fce9c068ba7b51e0f316a916bc960',
  source:'f4d1ba0882de987ff38a9bd79253f34e54638c5b',
  core:'cc01fe6434aabb643f9c1f5bb0210070d81f972a548c6d42a7a0a48005d97cab',
  firebaseDigest:'8ae3572a59ef2cc545e916923a17270f7e37e38f5ff2799b8864fca0e24c23f9',
  hostingDigest:'6a2e92053de730f0706f9cb49b944eb3968e823aa660406b34d1581400ad92bd',
  releaseId:'1797181246736000',versionId:'c15eeaf96f406e7c',
  previousReleaseId:'1797104107202000',previousVersionId:'ae544d2ba1534a0c'
});
const name='Publish exact Firebase DEV from isolated stage (trusted WIF)';
const gate='Publish only the canonical DEV Hosting site, then verify app and Storybook bytes';

function oneMarker(raw,prefix) {
  assert.ok(typeof raw==='string' && Buffer.byteLength(raw)<=16*1024*1024,'Unbounded Firebase producer output');
  const lines=raw.split(/\r?\n/).map(x=>x.replace(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z /,'')).filter(x=>x.startsWith(prefix+' '));
  assert.equal(lines.length,1,'Missing, mixed or duplicate trusted Firebase proof');
  return lines[0].split(' ').slice(1);
}

export async function requireReviewedFirebaseDevProducer({api,logs,runId,source}) {
  assert.ok(runId===criteria.runId && source===criteria.source,'Unsupported historical Firebase proof');
  const wf=await api('/actions/workflows/firebase-release.yml');
  assert.ok(wf.path==='.github/workflows/firebase-release.yml' && wf.state==='active' && Number.isSafeInteger(wf.id));
  // The complete reviewed controller commit pins the whole executed code tree, not just the visible YAML.
  const workflow=await api('/contents/.github/workflows/firebase-release.yml?ref='+criteria.controllerSha);
  assert.equal(workflow.sha,criteria.producerBlob,'Firebase producer workflow did not match the independently reviewed snapshot');
  const path='/actions/runs/'+runId;
  const run=await api(path);
  assert.ok(run.id===Number(runId) && run.workflow_id===wf.id && run.head_sha===criteria.controllerSha &&
    run.head_branch==='master' && run.event==='workflow_dispatch' && run.status==='completed' && run.conclusion==='success' &&
    run.repository?.id===repoId && run.head_repository?.id===repoId && run.actor?.id===owner &&
    run.triggering_actor?.id===owner && run.run_attempt===1,'Unexpected historical Firebase job provenance');
  const jobs=await api(path+'/attempts/1/jobs?per_page=25');
  const match=jobs.jobs?.filter(j=>j.name===name)??[];
  const job=match[0];
  assert.ok(match.length===1 && job.head_sha===criteria.controllerSha && job.status==='completed' && job.conclusion==='success' &&
    Number.isSafeInteger(job.id) && job.id>0,'Missing exact approved Firebase job');
  const step=job.steps?.filter(x=>x.name===gate)??[];
  assert.ok(step.length===1 && step[0].status==='completed' && step[0].conclusion==='success','Approved Hosting postflight did not pass');
  const raw=await logs(job.id);
  const stage=oneMarker(raw,'ROTEIVA_WEB_FIREBASE_DEV_V1');
  assert.deepEqual(stage,[criteria.source,criteria.core,criteria.firebaseDigest],'Wrong trusted Firebase staged proof');
  const hosting=oneMarker(raw,'ROTEIVA_WEB_FIREBASE_DEV_HOSTING_V1');
  assert.deepEqual(hosting,[criteria.source,criteria.releaseId,criteria.versionId,criteria.previousReleaseId,
    criteria.previousVersionId,criteria.hostingDigest],'Wrong trusted Firebase Hosting publication proof');
  assert.equal((await api(path)).run_attempt,1,'Historical release job attempt changed');
  return criteria;
}

export async function observeLiveFirebaseDev({proof,accessToken,providerRequest=fetch,publicRequest=fetch}){
  const options={target:'dev',accessToken,request:providerRequest};
  const first=await readFirebaseHostingRelease(options);
  const same=release=>release.releaseId===proof.releaseId && release.versionId===proof.versionId &&
    release.type==='DEPLOY' && release.message==='roteiva-web-dev '+proof.source+' '+proof.core+' '+proof.hostingDigest;
  assert.ok(same(first),'Firebase DEV is not serving the approved immutable Hosting release');
  assert.equal(await readFirebaseHostingBuildMarker('dev',publicRequest),proof.source,'Public Web DEV source drift');
  const origin='https://roteiva-web-dev.web.app';
  for(const path of ['index.html','iframe.html','index.json','roteiva-storybook.json']){
    const url=new URL('/storybook/'+path,origin);
    url.searchParams.set('accept',proof.source);
    const response=await publicRequest(url,{method:'GET',redirect:'error',cache:'no-store',
      headers:{'Cache-Control':'no-cache'},signal:AbortSignal.timeout(10_000)});
    assert.ok(response.status===200 && response.url===url.href,'Canonical Storybook DEV entry not available');
    const type=response.headers.get('content-type')??'';
    if(path.endsWith('.json')) assert.match(type,/application\/json/i,'Wrong Storybook JSON content type');
    else assert.match(type,/text\/html/i,'Wrong Storybook document content type');
    if(path==='roteiva-storybook.json'){
      const {sha,environment,stories}=await response.json();
      assert.ok(sha===proof.source && environment==='dev' && Number.isSafeInteger(stories) && stories>0,'Storybook candidate source drift');
    }else await response.body?.cancel();
  }
  assert.ok(same(await readFirebaseHostingRelease(options)),'Firebase Hosting release changed during observation');
  return [proof.source,proof.core,proof.runId,proof.releaseId,proof.versionId,proof.hostingDigest];
}

async function main() {
  const {GH_TOKEN:token,ACCESS_TOKEN:accessToken,RELEASE_SHA:source,HOSTING_PUBLISH_RUN:runId,FIREBASE_PROJECT_ID}=process.env;
  assert.ok(token && FIREBASE_PROJECT_ID==='roteiva-web-dev','Missing DEV read-only context');
  const prefix='/repos/'+repo;
  const api=async route=>{
    const r=await fetch('https://api.github.com'+prefix+route,{method:'GET',redirect:'error',
      headers:{Authorization:'Bearer '+token,Accept:'application/vnd.github+json',Connection:'close'},signal:AbortSignal.timeout(12_000)});
    assert.ok(r.ok,'GitHub Firebase receipt read failed (HTTP '+r.status+')');
    return r.json();
  };
  const logs=async id=>{
    const q=spawnSync('gh',['api','--allow-escape-sequences',prefix+'/actions/jobs/'+id+'/logs'],
      {env:{PATH:process.env.PATH,GH_TOKEN:token,GH_HOST:'github.com',GH_PROMPT_DISABLED:'1'},
       encoding:'utf8',timeout:25000,maxBuffer:16*1024*1024,stdio:['ignore','pipe','pipe']});
    assert.equal(q.status,0,'Unable to read the original bounded Firebase proof');
    return q.stdout;
  };
  const proof=await requireReviewedFirebaseDevProducer({api,logs,runId,source});
  console.log('ROTEIVA_WEB_FIREBASE_DEV_OBSERVED_V1',...(await observeLiveFirebaseDev({proof,accessToken})));
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)
  main().catch(error=>{console.error(error.message);process.exitCode=1;});
