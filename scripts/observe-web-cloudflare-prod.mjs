import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { ACCOUNT, APP, MCP, ISSUER, PREVIOUS, PROD_SHA, PROD_CORE, UUID, productionTag } from './verify-web-prod-preservation.mjs';
import { verifiedProdWorker } from './verify-web-firebase-prod-transition.mjs';

const CF='https://api.cloudflare.com', DI='/client/v4/accounts/'+ACCOUNT;
export const DB='082ca9da-af45-4162-a581-ed2c8c1938cb';
const LEDGER=DI+'/d1/database/'+DB+'/query';
const SQL='SELECT name FROM d1_migrations ORDER BY name LIMIT 1001';
const MIGRATION=/^\d{4}_[a-zA-Z0-9_-]+\.sql$/;
const MAX=8*1024*1024;
const REPO='EwertonMendes/roteiva-deploy', SOURCE='EwertonMendes/roteiva-web';
export const RECOVERY=Object.freeze({
  mode:'recover-exact-f270586b',run:'49140069421',job:151162765852,auth:151162689210,
  controller:'e4d995e276c5b15f727f3b9dcceebc1dc34a94a4',version:'f270586b-6d12-4c28-afc1-accd087f067a',
  deployment:'7e641648-474d-41b4-b0a1-37491740fa4c',oldDeployment:'effe110b-5956-48aa-a943-b8aec0641a98',
  versionTime:'2026-12-13T17:26:33.684953Z',deployTime:'2026-12-13T17:26:43.885897Z',
});
const PROMOTE_FAILURE='Cloudflare PROD stopped at approved single-version app traffic promotion; no successful PROD receipt. Check current live state before any separately approved action.';
export async function recoverExactPromotion({api,logs,runId}){
  assert.equal(runId,RECOVERY.run);
  const root='/actions/runs/'+runId, run=await api(root), wf=await api('/actions/workflows/web-cloudflare-direct-prod.yml');
  assert.ok(wf.path==='.github/workflows/web-cloudflare-direct-prod.yml'&&run.workflow_id===wf.id&&
    run.id===Number(runId)&&run.repository?.id===1469367994&&run.head_repository?.id===1469367994&&
    run.actor?.id===33728924&&run.triggering_actor?.id===33728924&&run.event==='workflow_dispatch'&&
    run.head_branch==='master'&&run.head_sha===RECOVERY.controller&&run.status==='completed'&&run.conclusion==='failure'&&run.run_attempt===1);
  const jobs=await api(root+'/attempts/1/jobs?per_page=100');
  assert.equal(jobs.total_count,2);assert.equal(jobs.jobs?.length,2);
  const writer=jobs.jobs.find(j=>j.id===RECOVERY.job), auth=jobs.jobs.find(j=>j.id===RECOVERY.auth);
  const check=(j,name,result)=>assert.ok(j?.name===name&&j.head_sha===RECOVERY.controller&&
    j.status==='completed'&&j.run_attempt===1&&j.conclusion===result);
  check(writer,'Publish sealed Cloudflare Web PROD','failure');
  check(auth,'Verify exact active-PROD source and accepted DEV without cloud access','success');
  const step=(name,conclusion)=>{
    const rows=writer.steps.filter(x=>x.name===name);
    assert.ok(rows.length===1&&rows[0].status==='completed'&&rows[0].conclusion===conclusion);
    return rows[0];
  };
  const rebuilt=step('Rebuild exact active PROD stage with no provider authority in the candidate','success');
  const promoted=step('Verify approved D1 ledger, exact live Cloudflare PROD version and Worker health','failure');
  assert.ok(Date.parse(rebuilt.completed_at)<=Date.parse(promoted.started_at)&&
    Date.parse(promoted.started_at)<=Date.parse(RECOVERY.versionTime)&&Date.parse(RECOVERY.versionTime)<=Date.parse(RECOVERY.deployTime)&&
    Date.parse(RECOVERY.deployTime)<=Date.parse(promoted.completed_at),'Provider promotion is not attributable to original guarded phase');
  assert.equal((await api(root+'/artifacts?per_page=1')).total_count,0);
  const raw=await logs(writer.id);
  assert.ok(typeof raw==='string'&&Buffer.byteLength(raw)<=MAX);
  const lines=raw.replace(/\r\n?/g,'\n').split('\n').map(l=>l.replace(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z /,''));
  assert.deepEqual(lines.filter(l=>l.startsWith('Cloudflare PROD stopped at ')),[PROMOTE_FAILURE]);
  assert.ok(!lines.some(l=>l.startsWith('ROTEIVA_WEB_CLOUDFLARE_PROD_V1 ')),'Do not attest a historical success');
  const after=await api(root);
  assert.ok(after.conclusion==='failure'&&after.head_sha===RECOVERY.controller&&after.run_attempt===1);
  return {version:RECOVERY.version};
}

export function reportLedger(source,rows){
  assert.ok(Array.isArray(source)&&Array.isArray(rows)&&source.length>0&&source.length<=1000&&rows.length===source.length,
    'Incomplete D1 release inventory');
  const names=items=>items.map(x=>x.name).sort();
  const expected=names(source),live=names(rows);
  assert.ok(source.every(x=>x.type==='file')&&expected.every(n=>MIGRATION.test(n))&&
    live.every(n=>MIGRATION.test(n))&&new Set(live).size===live.length&&new Set(expected).size===expected.length);
  assert.deepEqual(live,expected,'D1 ledger differs from immutable reviewed source');
  return createHash('sha256').update(JSON.stringify(live)).digest('hex');
}
export function prodObserveClient(token,version,request=fetch){
  assert.ok(token&&!/\s/.test(token)&&UUID.test(version));
  const paths=new Set([DI+'/workers/scripts/'+APP+'/versions/'+version,
    DI+'/workers/scripts/'+MCP+'/schedules',DI+'/workers/scripts/'+APP+'/versions/'+PREVIOUS.app,...([APP,ISSUER,MCP].flatMap(name=>[
      DI+'/workers/scripts/'+name+'/deployments',DI+'/workers/domains?service='+name,
    ]))]);
  return async key=>{
    assert.ok(paths.has(key)||key===LEDGER,'Unexpected read-only access target');
    const query=key===LEDGER;
    const headers={Authorization:'Bearer '+token,Accept:'application/json'};
    if(query)headers['Content-Type']='application/json';
    // The D1 query API requires POST even for a fixed SELECT with no write expressions.
    const r=await request(CF+key,{headers,method:query?'POST':'GET',
      ...(query?{body:JSON.stringify({sql:SQL,params:[]})}:{}),redirect:'error',signal:AbortSignal.timeout(15000)});
    assert.ok(r.ok,'Authoritative Cloudflare read unavailable');
    const j=await r.json();
    assert.equal(j.success,true);
    if(query){
      assert.ok(j.result?.length===1&&j.result[0].success===true&&Array.isArray(j.result[0].results));
      return j.result[0].results;
    }
    return j.result;
  };
}
export async function inspectProdRuntime({read,version,candidate,source,publicGet,recovery=false}){
  const runOne=async (name,id)=>{
    const r=await read(DI+'/workers/scripts/'+name+'/deployments'), v=r.deployments?.[0]?.versions;
    assert.ok(v?.length===1&&v[0].percentage===100&&v[0].version_id===id,'Active Worker version or traffic differs');
    if(recovery&&name===APP){
      const [active,previous]=r.deployments;
      assert.ok(active.id===RECOVERY.deployment&&active.source==='api'&&active.strategy==='percentage'&&active.created_on===RECOVERY.deployTime);
      assert.equal(previous.id,RECOVERY.oldDeployment);
      assert.deepEqual(previous.versions,[{version_id:PREVIOUS.app,percentage:100}]);
    }
  };
  const readings=async()=>{
    for(const [name,id,domains] of [[APP,version,['api.roteiva.com']],[ISSUER,PREVIOUS.issuer,[]],[MCP,PREVIOUS.mcp,['mcp.roteiva.com']]]){
      await runOne(name,id);
      const claims=await read(DI+'/workers/domains?service='+name);
      assert.ok(Array.isArray(claims)&&claims.every(x=>x.service===name));
      assert.deepEqual(claims.map(x=>x.hostname).sort(),domains);
    }
    const schedule=await read(DI+'/workers/scripts/'+MCP+'/schedules');
    assert.deepEqual(schedule.schedules?.map(x=>x.cron),['17 3 * * *']);
    const metadata=await read(DI+'/workers/scripts/'+APP+'/versions/'+version);
    assert.equal(metadata.id,version);
    if(candidate)assert.equal(metadata.annotations?.['workers/message'],productionTag());
    const bindings=metadata.resources?.bindings;
    assert.ok(Array.isArray(bindings));
    if(recovery){
      assert.equal(metadata.metadata?.created_on,RECOVERY.versionTime);
      const old=await read(DI+'/workers/scripts/'+APP+'/versions/'+PREVIOUS.app);
      assert.equal(old.id,PREVIOUS.app);
      const sort=rows=>[...rows].sort((a,b)=>a.name.localeCompare(b.name));
      assert.deepEqual(sort(bindings),sort(old.resources.bindings),'Existing Worker bindings changed');
      assert.deepEqual(metadata.resources.script_runtime,old.resources.script_runtime,'Existing Worker runtime settings changed');
    }
    assert.deepEqual(bindings.filter(b=>b.type==='d1').map(b=>[b.name,b.id]).sort(),
      [['CONNECT_PROJECT_RENEWAL_DB','ea4637b0-5021-4f3e-9d8b-39c44366d30d'],['DB',DB]]);
    for(const [name,value] of [['ENVIRONMENT','prod'],['FIREBASE_PROJECT_ID','roteiva-web-prod'],
      ['ROTEIVA_MCP_ENABLED','true'],['CONNECT_FULL_RENEWAL_ENABLED','true']]){
      const list=bindings.filter(b=>b.name===name);assert.ok(list.length===1&&list[0].type==='plain_text'&&list[0].text===value);
    }
    const issuer=bindings.filter(b=>b.name==='CONNECT_FULL_ISSUER');
    assert.ok(issuer.length===1&&issuer[0].type==='service'&&issuer[0].service===ISSUER&&
      issuer[0].entrypoint==='ConnectTechnicalFullIssuer'&&issuer[0].environment==='production');
    return reportLedger(source,await read(LEDGER));
  };
  const prior=await readings();
  assert.deepEqual(await publicGet('https://api.roteiva.com/health'),{status:'ok',environment:'prod'});
  assert.equal((await publicGet('https://mcp.roteiva.com/.well-known/oauth-protected-resource')).resource,'https://mcp.roteiva.com/mcp');
  assert.equal(await readings(),prior);
  return prior;
}
async function main(){
  const e=process.env, recovery=e.OBSERVATION_PHASE===RECOVERY.mode;
  const candidate=recovery||e.OBSERVATION_PHASE==='post-publish';
  assert.ok(candidate||e.OBSERVATION_PHASE==='baseline');
  assert.equal(e.CONFIRMATION,'VERIFICAR CLOUDFLARE PROD SEM PUBLICAR');
  assert.equal(e.RELEASE_SHA,PROD_SHA);assert.equal(e.CLOUDFLARE_ACCOUNT_ID,ACCOUNT);assert.equal(e.CLOUDFLARE_D1_DATABASE_ID,DB);
  assert.ok(e.GH_TOKEN&&e.SOURCE_READ_TOKEN&&/^[a-f0-9]{40}$/.test(e.GITHUB_SHA??''));
  const github=(repo,token)=>async suffix=>{
    const r=await fetch('https://api.github.com/repos/'+repo+suffix,{redirect:'error',signal:AbortSignal.timeout(20000),
      headers:{Authorization:'Bearer '+token,Accept:'application/vnd.github+json','Cache-Control':'no-cache'}});
    assert.ok(r.ok,'Trusted read metadata unavailable');return r.json();
  };
  const api=github(REPO,e.GH_TOKEN), src=github(SOURCE,e.SOURCE_READ_TOKEN);
  const source=(await src('/contents/api/migrations?ref='+PROD_SHA)).filter(x=>MIGRATION.test(x.name));
  const head=async()=>{
    assert.equal((await api('/branches/master')).commit?.sha,e.GITHUB_SHA);
    assert.equal((await src('/branches/master')).commit?.sha,PROD_SHA);
  };
  await head();
  const logs=id=>{
    const result=spawnSync('gh',['api','--allow-escape-sequences','/repos/'+REPO+'/actions/jobs/'+id+'/logs'],{
      env:{PATH:e.PATH,GH_TOKEN:e.GH_TOKEN,GH_HOST:'github.com',GH_PROMPT_DISABLED:'1'},encoding:'utf8',
      maxBuffer:MAX,timeout:25000,stdio:['ignore','pipe','pipe']});
    assert.equal(result.status,0,'Authoritative publisher receipt unavailable');return result.stdout;
  };
  const receipt=async()=>recovery?recoverExactPromotion({api,logs,runId:e.WORKER_PROD_RUN}):candidate?verifiedProdWorker({api,logs,workerRunId:e.WORKER_PROD_RUN,sourceSha:PROD_SHA,
    prodCore:PROD_CORE,controllerSha:e.GITHUB_SHA}):{version:PREVIOUS.app};
  if(!candidate)assert.equal(e.WORKER_PROD_RUN,'');
  const prior=await receipt();
  const publicGet=async url=>{
    const r=await fetch(url+'?release-observation='+Date.now(),{headers:{'Cache-Control':'no-cache'},
      redirect:'error',cache:'no-store',signal:AbortSignal.timeout(10000)});
    assert.equal(r.status,200);return r.json();
  };
  const digest=await inspectProdRuntime({read:prodObserveClient(e.CLOUDFLARE_API_TOKEN,prior.version),version:prior.version,candidate,source,publicGet,recovery});
  assert.deepEqual(await receipt(),prior);await head();
  if(recovery)console.log('ROTEIVA_WEB_CLOUDFLARE_PROD_RECOVERED_V1',PROD_SHA,PROD_CORE,e.WORKER_PROD_RUN,prior.version,digest);
  else if(candidate)console.log('ROTEIVA_WEB_CLOUDFLARE_PROD_OBSERVED_V1',PROD_SHA,PROD_CORE,e.WORKER_PROD_RUN,prior.version,digest);
  else console.log('ROTEIVA_WEB_CLOUDFLARE_PROD_BASELINE_V1',PROD_SHA,PROD_CORE,prior.version,digest);
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)main().catch(()=>{
  console.error('Cloudflare PROD observation did not verify exact active Workers and the D1 ledger. No write authority was used.');
  process.exitCode=1;
});
