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
    DI+'/workers/scripts/'+MCP+'/schedules',...([APP,ISSUER,MCP].flatMap(name=>[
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
export async function inspectProdRuntime({read,version,candidate,source,publicGet}){
  const runOne=async (name,id)=>{
    const r=await read(DI+'/workers/scripts/'+name+'/deployments'), v=r.deployments?.[0]?.versions;
    assert.ok(v?.length===1&&v[0].percentage===100&&v[0].version_id===id,'Active Worker version or traffic differs');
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
  const e=process.env, candidate=e.OBSERVATION_PHASE==='post-publish';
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
  const receipt=async()=>candidate?verifiedProdWorker({api,logs,workerRunId:e.WORKER_PROD_RUN,sourceSha:PROD_SHA,
    prodCore:PROD_CORE,controllerSha:e.GITHUB_SHA}):{version:PREVIOUS.app};
  if(!candidate)assert.equal(e.WORKER_PROD_RUN,'');
  const prior=await receipt();
  const publicGet=async url=>{
    const r=await fetch(url+'?release-observation='+Date.now(),{headers:{'Cache-Control':'no-cache'},
      redirect:'error',cache:'no-store',signal:AbortSignal.timeout(10000)});
    assert.equal(r.status,200);return r.json();
  };
  const digest=await inspectProdRuntime({read:prodObserveClient(e.CLOUDFLARE_API_TOKEN,prior.version),version:prior.version,candidate,source,publicGet});
  assert.deepEqual(await receipt(),prior);await head();
  if(candidate)console.log('ROTEIVA_WEB_CLOUDFLARE_PROD_OBSERVED_V1',PROD_SHA,PROD_CORE,e.WORKER_PROD_RUN,prior.version,digest);
  else console.log('ROTEIVA_WEB_CLOUDFLARE_PROD_BASELINE_V1',PROD_SHA,PROD_CORE,prior.version,digest);
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)main().catch(()=>{
  console.error('Cloudflare PROD observation did not verify exact active Workers and the D1 ledger. No write authority was used.');
  process.exitCode=1;
});
