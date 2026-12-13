import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const REPO='EwertonMendes/roteiva-deploy', SOURCE='EwertonMendes/roteiva-web', OWNER=33728924, REPO_ID=1469367994;
const SRC='f4d1ba0882de987ff38a9bd79253f34e54638c5b', CORE='cc01fe6434aabb643f9c1f5bb0210070d81f972a548c6d42a7a0a48005d97cab';
const PRODUCER='f972b38a7b4d67007387c610526573252144e161', RUN='49137249676';
const VERSION='cc1b310d-3a2c-47a8-a82d-1190ad0e7ea7';
const WORKFLOW='.github/workflows/web-cloudflare-direct-dev.yml';
const PROTECTED_STEP='Guard, publish and verify the approved DEV Worker from host-sealed bytes';
const FIXED=Object.freeze({
  [WORKFLOW]:'f5abc59b9999f21fdd891b37be4f01dcb1bc6ce5',
  'scripts/prepare-web-dev-direct.mjs':'268c5b5b3fa89c3b924fccaf587d59955e24db83',
  'scripts/publish-web-cloudflare-direct-dev.mjs':'42fbeeca6930aa77e66a4b1bebbba4baebd31c8d',
});
const WORKER='roteiva-api-dev', ACCOUNT='71d7d72a003796ba12b6bf23d149916c', DB='4fa31040-0cde-45dc-8140-cd784b5463a0';
const API='https://api.cloudflare.com';
const ROOT='/client/v4/accounts/'+ACCOUNT+'/workers/scripts/'+WORKER;
const MAX=16*1024*1024;

export async function verifyKnownDevPublish({api,logs,runId}){
  assert.equal(runId,RUN,'Only the externally reviewed historical producer is recognized');
  const repo=await api('');
  assert.ok(repo.id===REPO_ID&&repo.owner?.id===OWNER&&repo.full_name===REPO&&repo.default_branch==='master');
  const wf=await api('/actions/workflows/web-cloudflare-direct-dev.yml');
  assert.ok(wf.path===WORKFLOW&&wf.state==='active'&&Number.isSafeInteger(wf.id));
  for(const [path,sha] of Object.entries(FIXED))
    assert.equal((await api('/contents/'+path+'?ref='+PRODUCER)).sha,sha,'Unreviewed historical producer file');
  const rr='/actions/runs/'+runId, run=await api(rr);
  assert.ok(run.id===Number(runId)&&run.workflow_id===wf.id&&run.repository?.id===REPO_ID&&
   run.head_repository?.id===REPO_ID&&run.actor?.id===OWNER&&run.triggering_actor?.id===OWNER&&
   run.head_sha===PRODUCER&&run.head_branch==='master'&&run.event==='workflow_dispatch'&&
   run.status==='completed'&&run.conclusion==='success'&&Number.isSafeInteger(run.run_attempt),
   'Historical Cloudflare run is not the independently approved success');
  const attempt=run.run_attempt;
  const all=await api(rr+'/attempts/'+attempt+'/jobs?per_page=100');
  const [job]=all.jobs??[];
  assert.ok(all.total_count===1&&all.jobs.length===1&&job.name==='Publish sealed Cloudflare Web DEV'&&
   job.head_sha===PRODUCER&&job.run_attempt===attempt&&job.status==='completed'&&job.conclusion==='success'&&
   Number.isSafeInteger(job.id)&&job.id>0);
  const steps=job.steps?.filter(s=>s.name===PROTECTED_STEP);
  assert.ok(steps?.length===1&&steps[0].status==='completed'&&steps[0].conclusion==='success',
    'Protected Worker publish and verification did not succeed');
  assert.equal((await api(rr+'/artifacts?per_page=1')).total_count,0,'Unexpected artifact transport');
  const raw=await logs(job.id);
  assert.ok(typeof raw==='string'&&Buffer.byteLength(raw)<=MAX);
  const markers=raw.replace(/\r\n?/g,'\n').split('\n').map(l=>l.replace(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z /,''))
    .filter(l=>l.startsWith('ROTEIVA_WEB_CLOUDFLARE_DEV_V1 '));
  assert.deepEqual(markers,['ROTEIVA_WEB_CLOUDFLARE_DEV_V1 '+SRC+' '+CORE+' '+VERSION],
    'Unverified or conflicting Worker receipt');
  const current=await api(rr);
  assert.equal(current.run_attempt,attempt,'Historical publication was rerun during readback');
  assert.equal(current.conclusion,'success');
  return {sourceSha:SRC,coreSha256:CORE,version:VERSION};
}

export function devReadClient(token,request=fetch){
  assert.ok(token&&!/\s/.test(token));
  return async path=>{
    const allowed=path===ROOT+'/deployments'||path===ROOT+'/versions/'+VERSION;
    assert.ok(allowed,'Only exact DEV Workers deployments and version metadata may be requested');
    const url=new URL(path,API);
    const r=await request(url,{method:'GET',redirect:'error',signal:AbortSignal.timeout(15_000),
      headers:{Authorization:'Bearer '+token,Accept:'application/json'}});
    assert.ok(r.ok,'Cloudflare DEV read-only identity unavailable');
    const value=await r.json();
    assert.equal(value.success,true);
    return value.result;
  };
}

export async function observeExactDevWorker({read,published,health}){
  assert.deepEqual(published,{sourceSha:SRC,coreSha256:CORE,version:VERSION});
  const checkActive=async()=>{
    const state=await read(ROOT+'/deployments');
    const active=state.deployments?.[0]?.versions;
    assert.ok(active?.length===1&&active[0].percentage===100&&active[0].version_id===VERSION,
      'Cloudflare DEV no longer serves only the authoritative Worker version');
  };
  await checkActive();
  const version=await read(ROOT+'/versions/'+VERSION);
  assert.equal(version.id,VERSION);
  assert.equal(version.annotations?.['workers/message'],'roteiva-web-dev '+SRC+' '+CORE,
    'Live Worker source and digest annotation differ');
  const bindings=version.resources?.bindings;
  assert.ok(Array.isArray(bindings));
  const d1=bindings.filter(b=>b.type==='d1');
  assert.ok(d1.length===1&&d1[0].name==='DB'&&d1[0].id===DB,'Unexpected DEV D1 identity');
  for(const [name,wanted] of [['ENVIRONMENT','dev'],['FIREBASE_PROJECT_ID','roteiva-web-dev']]){
    const m=bindings.filter(b=>b.name===name);
    assert.ok(m.length===1&&m[0].type==='plain_text'&&m[0].text===wanted,'Dev scope changed');
  }
  assert.deepEqual(await health(),{status:'ok',environment:'dev'});
  await checkActive();
  return published;
}

async function main(){
  const e=process.env;
  assert.equal(e.WORKER_RUN,RUN);assert.equal(e.RELEASE_SHA,SRC);assert.equal(e.CONFIRMATION,'VERIFICAR WORKER DEV SEM PUBLICAR');
  assert.ok(e.GH_TOKEN&&e.SOURCE_READ_TOKEN&&e.CLOUDFLARE_API_TOKEN&&/^[a-f0-9]{40}$/.test(e.GITHUB_SHA??''));
  assert.equal(e.CLOUDFLARE_ACCOUNT_ID,ACCOUNT); assert.equal(e.CLOUDFLARE_D1_DATABASE_ID,DB);
  const git=(repo,token)=>async path=>{
    const r=await fetch('https://api.github.com/repos/'+repo+path,{redirect:'error',signal:AbortSignal.timeout(20000),
      headers:{Authorization:'Bearer '+token,Accept:'application/vnd.github+json'}});
    assert.ok(r.ok,'Trusted GitHub metadata unavailable');return r.json();
  };
  const api=git(REPO,e.GH_TOKEN),src=git(SOURCE,e.SOURCE_READ_TOKEN);
  const current=async()=>{
    assert.equal((await api('/branches/master')).commit?.sha,e.GITHUB_SHA);
    assert.equal((await src('/branches/master')).commit?.sha,SRC);
  };
  await current();
  const logs=id=>{
    const r=spawnSync('gh',['api','--allow-escape-sequences','/repos/'+REPO+'/actions/jobs/'+id+'/logs'],{
      env:{PATH:e.PATH,GH_HOST:'github.com',GH_TOKEN:e.GH_TOKEN,GH_PROMPT_DISABLED:'1'},encoding:'utf8',
      timeout:25000,maxBuffer:MAX,stdio:['ignore','pipe','pipe'],
    });
    assert.equal(r.status,0,'Trusted publication logs unavailable');return r.stdout;
  };
  const published=await verifyKnownDevPublish({api,logs,runId:e.WORKER_RUN});
  const read=devReadClient(e.CLOUDFLARE_API_TOKEN);
  const health=async()=>{
    const url=new URL('https://roteiva-api-dev.roteiva-dev.workers.dev/health');url.searchParams.set('observe',String(Date.now()));
    const r=await fetch(url,{redirect:'error',cache:'no-store',signal:AbortSignal.timeout(10000)});
    assert.equal(r.status,200,'Public runtime check failed');
    return r.json();
  };
  const observed=await observeExactDevWorker({read,published,health});
  await current();
  console.log('ROTEIVA_WEB_CLOUDFLARE_DEV_OBSERVED_V1',observed.sourceSha,observed.coreSha256,observed.version);
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)main().catch(()=>{
  console.error('Cloudflare DEV observation failed. No acceptance evidence emitted; no write was attempted.');
  process.exitCode=1;
});
