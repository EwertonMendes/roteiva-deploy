import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { observeFirebase, firebaseReadClient } from './prepare-web-firebase-indexes.mjs';
import { readFirebaseHostingRelease } from './guard-web-firebase-stage.mjs';

const sourceRepo='EwertonMendes/roteiva-web', sourceRepositoryId=1422595328, ownerId=33728924;
const prod='roteiva-web-prod';
const pilot='f4d1ba0882de987ff38a9bd79253f34e54638c5b';
const inputs=new Map([
  ['firestore.indexes.json','b7924144ead7b574b5285c944574e818c198312d'],
  ['firestore.rules','26c0b27afa43e5ff090d89bf3837d63f2c951b4c'],
]);
const sha256=value=>createHash('sha256').update(value).digest('hex');
function blob(bytes){
  return createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex');
}
function sourceFile(value,path){
  assert.ok(value?.type==='file' && value.path===path && value.encoding==='base64' &&
    value.sha===inputs.get(path) && typeof value.content==='string' && value.content.length<1_400_000,
    'Unexpected reviewed Firebase source object');
  const body=Buffer.from(value.content,'base64');
  assert.ok(body.length===value.size && blob(body)===inputs.get(path),'Firebase source content failed Git blob verification');
  return body;
}

export async function readExactApprovedFirebaseProdPlan({api,sourceSha}){
  assert.equal(sourceSha,pilot,'Unexpected source for Firebase PROD readiness');
  const metadata=await api('');
  assert.ok(metadata.id===sourceRepositoryId && metadata.owner?.id===ownerId &&
    metadata.private===true && metadata.full_name===sourceRepo && metadata.default_branch==='master','Wrong private source project');
  const ref='/branches/master';
  assert.equal((await api(ref)).commit?.sha,sourceSha,'Approved master has changed; re-review Firebase plan');
  const indexes=sourceFile(await api('/contents/firestore.indexes.json?ref='+sourceSha),'firestore.indexes.json');
  const rules=sourceFile(await api('/contents/firestore.rules?ref='+sourceSha),'firestore.rules');
  assert.equal((await api(ref)).commit?.sha,sourceSha,'Master changed while sealing reviewed Firebase plan');
  const desired=JSON.parse(indexes.toString('utf8'));
  assert.ok(Array.isArray(desired.indexes) && desired.indexes.length>0 &&
    Array.isArray(desired.fieldOverrides) && desired.fieldOverrides.length===0,'Unsupported reviewed index plan');
  return {project:prod,sourceSha,indexes:indexes.toString('base64'),rulesSha256:sha256(rules)};
}

function readOnlyRequests(fetchResponse){
  return async (url,opts)=>{
    assert.equal(opts.method,'GET','Production provider readiness permits only GET');
    return fetchResponse(url,opts);
  };
}

export async function readFirebaseProdPublicConfig(request=fetch){
  const url=new URL('/roteiva-build.json','https://app.roteiva.com');
  url.searchParams.set('preflight',String(Date.now()));
  const r=await request(url,{method:'GET',redirect:'error',cache:'no-store',
    headers:{'Cache-Control':'no-cache'},signal:AbortSignal.timeout(10_000)});
  assert.ok(r.status===200 && r.url===url.href,'Could not read canonical current PROD app marker');
  const data=await r.json();
  assert.ok(data?.projectId===prod && data.environment==='prod' && data.mode==='production' &&
    data.apiOrigin==='https://api.roteiva.com' && data.mcpEnabled===true &&
    /^[a-f0-9]{40}$/.test(data.sha??''),'Unexpected current PROD app environment or active MCP profile');
  return data.sha;
}

export async function proveFirebaseProdReadiness({plan,authority,providerRequest=fetch,publicRequest=fetch}){
  assert.ok(plan?.project===prod && plan.sourceSha===pilot && /^[a-f0-9]{64}$/.test(plan.rulesSha256??'') &&
    typeof plan.indexes==='string' && plan.indexes.length<1_400_000,'Invalid private reviewed readiness plan');
  const indexes=Buffer.from(plan.indexes,'base64');
  assert.equal(blob(indexes),inputs.get('firestore.indexes.json'),'Reviewed expected index plan changed');
  const desired=JSON.parse(indexes.toString('utf8'));
  const provider=readOnlyRequests(providerRequest), reader=readOnlyRequests(publicRequest);
  const params={target:'prod',accessToken:authority,request:provider};
  const before=await readFirebaseHostingRelease(params);
  const currentlyLive=await readFirebaseProdPublicConfig(reader);
  const firestore=await observeFirebase({target:'prod',desired,expectedRulesSha256:plan.rulesSha256,
    request:firebaseReadClient('prod',authority,provider)});
  const after=await readFirebaseHostingRelease(params);
  const finalMarker=await readFirebaseProdPublicConfig(reader);
  assert.ok(after.releaseId===before.releaseId && after.versionId===before.versionId && currentlyLive===finalMarker,
    'Firebase PROD Hosting changed during read-only readiness probe');
  return {candidate:plan.sourceSha,current:currentlyLive,hosting:{release:after.releaseId,version:after.versionId},
    exactRules:firestore.rulesMatch,indexes:firestore.indexes,converged:firestore.converged,disposition:'readiness-only-not-a-deploy'};
}

async function main(){
  const [mode,file]=process.argv.slice(2);
  const {RELEASE_SHA:sourceSha,SOURCE_READ_TOKEN:sourceToken,FIREBASE_PROJECT_ID,ACCESS_TOKEN:authority}=process.env;
  assert.equal(sourceSha,pilot);
  if(mode==='seal-source'){
    assert.ok(sourceToken,'Missing scoped private candidate source read token');
    const api=async suffix=>{
      const r=await fetch('https://api.github.com/repos/'+sourceRepo+suffix,{method:'GET',redirect:'error',
        headers:{Authorization:'Bearer '+sourceToken,Accept:'application/vnd.github+json',Connection:'close'},
        signal:AbortSignal.timeout(12_000)});
      assert.ok(r.ok,'Reviewed candidate read failed (HTTP '+r.status+')');
      return r.json();
    };
    return writeFileSync(file,JSON.stringify(await readExactApprovedFirebaseProdPlan({api,sourceSha})),{flag:'wx',mode:0o600});
  }
  assert.equal(mode,'inspect-live');
  assert.equal(FIREBASE_PROJECT_ID,prod,'Configured target is not canonical Firebase PROD');
  const stat=lstatSync(file);
  assert.ok(stat.isFile() && stat.nlink===1 && stat.size<1_500_000,'Invalid protected readiness receipt');
  const state=await proveFirebaseProdReadiness({plan:JSON.parse(readFileSync(file,'utf8')),authority});
  console.log('FIREBASE_PROD_READINESS_ONLY_V1 '+JSON.stringify(state));
  if(!state.converged)process.exitCode=2;
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)
  main().catch(error=>{console.error(error.message);process.exitCode=1;});
