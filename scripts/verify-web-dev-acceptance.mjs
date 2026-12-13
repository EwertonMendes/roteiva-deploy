import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const REPO='EwertonMendes/roteiva-deploy', REPO_ID=1469367994, OWNER_ID=33728924;
const SHA=/^[a-f0-9]{40}$/, DIGEST=/^[a-f0-9]{64}$/;
const HISTORICAL='f972b38a7b4d67007387c610526573252144e161';
const HISTORIC=Object.freeze({worker:{run:'49137249676',blob:'f5abc59b9999f21fdd891b37be4f01dcb1bc6ce5'},
  firebase:{run:'49137491503',blob:'65ffa3558c1fce9c068ba7b51e0f316a916bc960'}});
const RUN=/^[1-9][0-9]{0,14}$/, UUID=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const HOSTING_VERSION=/^[a-zA-Z0-9_-]{1,64}$/;
const GIT='https://api.github.com/repos/'+REPO;
const SOURCE='EwertonMendes/roteiva-web', SOURCE_ID=1422595328;
const MAX_LOG=16*1024*1024;

const contracts=Object.freeze({
  worker:{file:'web-cloudflare-direct-dev.yml',job:'Publish sealed Cloudflare Web DEV',
    step:'Guard, publish and verify the approved DEV Worker from host-sealed bytes',
    title:run=>run.display_title==='Roteiva Web direct Cloudflare DEV pilot'},
  firebase:{file:'firebase-release.yml',job:'Publish exact Firebase DEV from isolated stage (trusted WIF)',
    step:'Publish only the canonical DEV Hosting site, then verify app and Storybook bytes',
    title:run=>/Direct Firebase publish-hosting$/.test(run.display_title??'')},
  workerRead:{file:'web-cloudflare-dev-live-readback.yml',job:'Read active Cloudflare Web DEV release (no writes)',
    step:'Verify exact live DEV Worker version and binding after publication',
    title:run=>run.display_title==='Read active Cloudflare Web DEV release'},
  firebaseRead:{file:'firebase-release.yml',job:'Observe exact live Firebase DEV Hosting (trusted WIF)',
    step:'Read the active canonical Firebase DEV Hosting version without writes',
    title:run=>/Observe exact Firebase DEV Hosting$/.test(run.display_title??'')},
});

function fields(raw,prefix,count){
  assert.ok(typeof raw==='string'&&Buffer.byteLength(raw)<=MAX_LOG,'Invalid trusted build log');
  const candidates=raw.replace(/\r\n?/g,'\n').split('\n')
    .map(line=>line.replace(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z /,''))
    .filter(line=>line.startsWith(prefix+' '));
  assert.ok(candidates.length===1,'Expected one trusted proof envelope: '+prefix);
  const tokens=candidates[0].split(' ');
  assert.ok(tokens.length===count+1&&tokens[0]===prefix,'Malformed trusted proof envelope');
  return tokens.slice(1);
}

async function readProof({api,logs,controllerSha,id,kind}){
  assert.match(id??'',RUN,'Invalid trusted workflow run ID');
  const contract=contracts[kind], historical=HISTORIC[kind], pinned=historical?HISTORICAL:controllerSha;
  if(historical){
    assert.equal(id,historical.run,'Unreviewed historical provider publication run');
    const wf=await api('/contents/.github/workflows/'+contract.file+'?ref='+pinned);
    assert.equal(wf.sha,historical.blob,'Historical producer workflow no longer matches its exact pin');
  }
  const meta=await api('/actions/workflows/'+contract.file);
  assert.ok(meta.path==='.github/workflows/'+contract.file&&meta.state==='active'&&Number.isSafeInteger(meta.id),
    'Unexpected trusted owner workflow');
  const root='/actions/runs/'+id, run=await api(root);
  assert.ok(run.id===Number(id)&&run.repository?.id===REPO_ID&&run.head_repository?.id===REPO_ID&&
    run.actor?.id===OWNER_ID&&run.triggering_actor?.id===OWNER_ID&&run.workflow_id===meta.id&&
    run.head_sha===pinned&&run.head_branch==='master'&&run.event==='workflow_dispatch'&&
    run.status==='completed'&&run.conclusion==='success'&&Number.isSafeInteger(run.run_attempt)&&run.run_attempt>=1&&
    contract.title(run),'Unverified, stale or unsuccessful trusted workflow: '+kind);
  const attempt=run.run_attempt;
  const res=await api(root+'/attempts/'+attempt+'/jobs?per_page=100');
  assert.ok(res.total_count<=100&&res.jobs?.length===res.total_count,'Incomplete trusted job inventory');
  const chosen=res.jobs.filter(job=>job.name===contract.job);
  const job=chosen[0];
  assert.ok(chosen.length===1&&job.head_sha===pinned&&job.run_attempt===attempt&&
    job.status==='completed'&&job.conclusion==='success'&&Number.isSafeInteger(job.id)&&job.id>0,
    'Missing exact successful trusted job: '+kind);
  const step=job.steps?.filter(step=>step.name===contract.step);
  assert.ok(step?.length===1&&step[0].status==='completed'&&step[0].conclusion==='success',
    'The required trusted verification step did not succeed: '+kind);
  assert.equal((await api(root+'/artifacts?per_page=1')).total_count,0,'Acceptance cannot use GitHub artifact transport');
  const text=await logs(job.id);
  const fresh=await api(root);
  assert.ok(fresh.run_attempt===attempt&&fresh.conclusion==='success'&&fresh.head_sha===pinned,
    'Trusted workflow was replaced during evidence collection');
  const begin=Date.parse(job.started_at), end=Date.parse(job.completed_at);
  assert.ok(Number.isFinite(begin)&&Number.isFinite(end)&&begin<=end,'Missing trusted proof time');
  return {text,begin,end};
}

export async function verifyWebDevAcceptance({api,sourceApi,logs,publicGet,sourceSha,controllerSha,workerRun,
  firebaseRun,workerReadRun,firebaseReadRun,now=Date.now()}){
  assert.match(sourceSha??'',SHA); assert.match(controllerSha??'',SHA);
  assert.equal(new Set([workerRun,firebaseRun,workerReadRun,firebaseReadRun]).size,4,'Distinct write/read proof runs required');
  const repo=await api('');
  assert.ok(repo.id===REPO_ID&&repo.owner?.id===OWNER_ID&&repo.full_name===REPO&&repo.default_branch==='master',
    'Unexpected release controller');
  const master=async()=>assert.equal((await api('/branches/master')).commit?.sha,controllerSha,
    'Release controller moved during DEV acceptance');
  const source=await sourceApi('');
  assert.ok(source.id===SOURCE_ID&&source.full_name===SOURCE&&source.owner?.id===OWNER_ID&&
    source.private===true&&source.default_branch==='master','Unexpected private release source');
  const currentSource=async()=>assert.equal((await sourceApi('/branches/master')).commit?.sha,sourceSha,
    'Private release source moved during DEV acceptance');
  await master(); await currentSource();
  const proof=kind=>readProof({api,logs,controllerSha,kind,id:({worker:workerRun,firebase:firebaseRun,workerRead:workerReadRun,
    firebaseRead:firebaseReadRun})[kind]});
  const [worker,fb,workerObserved,fbObserved]=await Promise.all(['worker','firebase','workerRead','firebaseRead'].map(proof));
  const [wsha,core,uuid]=fields(worker.text,'ROTEIVA_WEB_CLOUDFLARE_DEV_V1',3);
  assert.equal(wsha,sourceSha); assert.match(core,DIGEST); assert.match(uuid,UUID);
  const [fsha,fcore,fdigest]=fields(fb.text,'ROTEIVA_WEB_FIREBASE_DEV_V1',3);
  assert.equal(fsha,sourceSha); assert.equal(fcore,core); assert.match(fdigest,DIGEST);
  const [hostingSha,release,version,oldRelease,oldVersion,hostingDigest]=fields(fb.text,'ROTEIVA_WEB_FIREBASE_DEV_HOSTING_V1',6);
  assert.equal(hostingSha,sourceSha,'Firebase result and immutable release version disagree');
  for(const id of [release,oldRelease])assert.match(id,/^[1-9][0-9]{15}$/);
  for(const id of [version,oldVersion])assert.match(id,HOSTING_VERSION);
  assert.notEqual(release,oldRelease);assert.notEqual(version,oldVersion);assert.match(hostingDigest,DIGEST);
  assert.deepEqual(fields(workerObserved.text,'ROTEIVA_WEB_CLOUDFLARE_DEV_OBSERVED_V1',3),[sourceSha,core,uuid],
    'Live Worker moved or does not match its approved publication');
  assert.deepEqual(fields(fbObserved.text,'ROTEIVA_WEB_FIREBASE_DEV_OBSERVED_V1',6),[sourceSha,core,firebaseRun,release,version,hostingDigest],
    'Live Hosting moved or does not match its approved publication');
  for(const observed of [workerObserved,fbObserved]){
    assert.ok(observed.begin>=Math.max(worker.end,fb.end)&&observed.end<=now&&now-observed.end<=15*60*1000,
      'Live provider observation must be after both publications and within 15 minutes');
  }
  const origin='https://roteiva-web-dev.web.app', apiOrigin='https://roteiva-api-dev.roteiva-dev.workers.dev';
  const [build,story,health]=await Promise.all([
    publicGet(origin+'/roteiva-build.json'), publicGet(origin+'/storybook/roteiva-storybook.json'),publicGet(apiOrigin+'/health'),
  ]);
  assert.ok(build.sha===sourceSha&&build.environment==='dev'&&build.projectId==='roteiva-web-dev'&&
    build.mode==='firebase'&&build.apiOrigin===apiOrigin,'Canonical DEV Hosting identity differs');
  assert.ok(story.sha===sourceSha&&story.environment==='dev'&&Number.isSafeInteger(story.stories)&&story.stories>0,
    'DEV Storybook identity differs');
  assert.deepEqual(health,{status:'ok',environment:'dev'},'DEV Worker runtime smoke failed');
  await master(); await currentSource();
  return {sourceSha,core,firebaseRun,workerVersion:uuid};
}

function getLogs(id,token){
  const read=spawnSync('gh',['api','--allow-escape-sequences','/repos/'+REPO+'/actions/jobs/'+id+'/logs'],{
    env:{PATH:process.env.PATH,GH_HOST:'github.com',GH_TOKEN:token,GH_PROMPT_DISABLED:'1'},
    encoding:'utf8',maxBuffer:MAX_LOG,timeout:25000,stdio:['ignore','pipe','pipe'],
  });
  assert.equal(read.status,0,'Trusted controller log unavailable');
  return read.stdout;
}
async function main(){
  const e=process.env;
  assert.ok(e.GH_TOKEN&&e.SOURCE_READ_TOKEN,'Existing read-only GitHub credentials required');
  assert.equal(e.CONFIRMATION,'ACEITO ESTA VERSAO ROTEIVA WEB DEV');
  const githubRead=(origin,token)=>async path=>{
    const r=await fetch(origin+path,{headers:{Authorization:'Bearer '+token,Accept:'application/vnd.github+json'},
      signal:AbortSignal.timeout(20000),redirect:'error'});
    assert.ok(r.ok,'Trusted GitHub read failed (HTTP '+r.status+')');return r.json();
  };
  const publicGet=async path=>{
    const url=new URL(path);
    url.searchParams.set('acceptance',String(Date.now()));
    const r=await fetch(url,{headers:{'Cache-Control':'no-cache'},redirect:'error',cache:'no-store',signal:AbortSignal.timeout(10000)});
    assert.equal(r.status,200,'Live public DEV read unavailable');return r.json();
  };
  const result=await verifyWebDevAcceptance({api:githubRead(GIT,e.GH_TOKEN),
    sourceApi:githubRead('https://api.github.com/repos/'+SOURCE,e.SOURCE_READ_TOKEN),
    logs:id=>getLogs(id,e.GH_TOKEN),publicGet,
    controllerSha:e.GITHUB_SHA,sourceSha:e.RELEASE_SHA,workerRun:e.WORKER_RUN,firebaseRun:e.FIREBASE_RUN,
    workerReadRun:e.WORKER_READ_RUN,firebaseReadRun:e.FIREBASE_READ_RUN});
  console.log('ROTEIVA_WEB_DEV_ACCEPTED_V1',result.sourceSha,result.core,result.firebaseRun,result.workerVersion);
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)main().catch(()=>{
  console.error('WEB DEV acceptance refused: trusted, fresh, exact live proof is missing. No PROD handoff.');
  process.exitCode=1;
});
