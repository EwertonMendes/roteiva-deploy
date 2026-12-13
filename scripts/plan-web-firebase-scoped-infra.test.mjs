import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {applyScopedFirebaseInfra,planScopedFirebaseInfra,readScopedFirebaseInfraSource} from './plan-web-firebase-scoped-infra.mjs';
const sourceSha='a'.repeat(40),tree='b'.repeat(40),runId='1234567890',token='synthetic_not_real_firebase_token';
const hash=b=>createHash('sha256').update(b).digest('hex');
const blob=b=>createHash('sha1').update('blob '+b.length+'\0').update(b).digest('hex');
const opts={queryScope:'COLLECTION',collectionGroup:'projects',
  fields:[{fieldPath:'ownerId',order:'ASCENDING'},{fieldPath:'status',order:'ASCENDING'},{fieldPath:'__name__',order:'ASCENDING'}]};
function source(target='dev'){
  const files={'firestore.rules':Buffer.from("rules_version = '2'; service cloud.firestore {}"),
    'firestore.indexes.json':Buffer.from(JSON.stringify({indexes:[opts],fieldOverrides:[]}))};
  const project='roteiva-web-'+target,accepted={mode:'reviewed-master-dev',gitRef:'refs/heads/master',prNumber:'',
    expectedMaster:sourceSha,sourceSha,attempt:1,sourceJob:1234,runId};
  const objects=Object.entries(files).map(([path,b])=>({path,mode:'100644',type:'blob',sha:blob(b)}));
  const api=async p=>{
    if(p==='/git/commits/'+sourceSha)return {sha:sourceSha,tree:{sha:tree}};
    if(p==='/git/trees/'+tree)return {sha:tree,truncated:false,tree:objects};
    const path=Object.keys(files).find(k=>p==='/contents/'+k+'?ref='+sourceSha);
    assert.ok(path,p);
    const bytes=files[path];return {path,type:'file',size:bytes.length,sha:blob(bytes),encoding:'base64',content:bytes.toString('base64')};
  };
  return {objects,files,accepted,project,args:{sourceApi:api,sourceSha,ciRunId:runId,target,admit:async()=>accepted}};
}
function live(f,{state='READY',different=false}={}){
 const requests=[];
 const rules=()=>different?f.files['firestore.rules'].toString()+'\n':f.files['firestore.rules'].toString();
 const base='projects/'+f.project, release=base+'/releases/cloud.firestore',ruleset=base+'/rulesets/qa';
 const request=async(url,opts)=>{
   requests.push([url.pathname,url.search,opts.method]);
   assert.equal(opts.method,'GET');
   if(url.pathname.endsWith('/collectionGroups/-/indexes'))return {ok:true,json:async()=>({indexes:state===null?[]:
     [{name:base+'/databases/(default)/collectionGroups/projects/indexes/abcdef',queryScope:'COLLECTION',fields:optsIndex(),state}]})};
   if(url.pathname==='/v1/'+release)return {ok:true,json:async()=>({name:release,rulesetName:ruleset})};
   if(url.pathname==='/v1/'+ruleset)return {ok:true,json:async()=>({name:ruleset,source:{files:[{name:'firestore.rules',content:rules()}]}})};
   throw Error('Unexpected Firebase GET');
 };
 return {requests,request,setDifferent:v=>different=v};
}
function optsIndex(){return opts.fields;}
test('seals only canonical versioned Firestore files after owner emulator-backed CI, rejects nonregular source',async()=>{
 const f=source();
 const x=await readScopedFirebaseInfraSource(f.args);
 assert.deepEqual(Object.keys(x.files),['firestore.rules','firestore.indexes.json']);
 assert.equal(x.hashes['firestore.rules'],hash(f.files['firestore.rules']));
 f.objects[0].mode='120000';
 await assert.rejects(readScopedFirebaseInfraSource(f.args));
 f.objects[0].mode='100644';f.accepted.mode='benchmark-open-pr-dev';
 await assert.rejects(readScopedFirebaseInfraSource(f.args));
});
test('read-only plan binds reviewed and actual rules bytes and wildcard exact provider state',async()=>{
 const f=source(),old=live(f),sealed=await readScopedFirebaseInfraSource(f.args);
 const x=await planScopedFirebaseInfra({sealed,token,request:old.request});
 assert.equal(x.disposition,'read-only-plan');assert.equal(x.indexes.ready,1);
 assert.equal(x.rulesSha256,x.liveRulesSha256);
 assert.ok(old.requests.some(([path,query])=>path.endsWith('/collectionGroups/-/indexes')&&query===''));
 old.setDifferent(true);
 const updated=await planScopedFirebaseInfra({sealed,token,request:old.request});
 assert.equal(updated.rulesMatch,false);
 assert.notEqual(updated.planDigest,x.planDigest);
});
test('existing matching DEV scope no-ops, changed or pending state refuses rules; PROD must have separate DEV convergence',async()=>{
 const f=source(),current=live(f),sealed=await readScopedFirebaseInfraSource(f.args);
 const reviewed=await planScopedFirebaseInfra({sealed,token,request:current.request});
 let writes=0;
 const common={sealed,token,approvedPlan:reviewed,readReviewedPlan:async()=>reviewed,request:current.request,
   writeRules:async()=>{writes++;}};
 assert.deepEqual(await applyScopedFirebaseInfra({...common,phase:'publish-rules'}),{status:'ready',published:false});
 current.setDifferent(true);
 await assert.rejects(applyScopedFirebaseInfra({...common,phase:'publish-rules'}),/fresh plan/);
 assert.equal(writes,0);
 const prod=source('prod'),p=live(prod),ps=await readScopedFirebaseInfraSource(prod.args);
 const pp=await planScopedFirebaseInfra({sealed:ps,token,request:p.request});
 await assert.rejects(applyScopedFirebaseInfra({...common,sealed:ps,approvedPlan:pp,readReviewedPlan:async()=>pp,
   phase:'publish-rules',request:p.request}),/corresponding confirmed DEV evidence/);
});
test('only approved absent index is submitted; ready is not claimed before provider convergence',async()=>{
 const f=source(),current=live(f,{state:null}),sealed=await readScopedFirebaseInfraSource(f.args);
 const plan=await planScopedFirebaseInfra({sealed,token,request:current.request});
 const seen=[];
 const out=await applyScopedFirebaseInfra({sealed,token,approvedPlan:plan,readReviewedPlan:async()=>plan,phase:'prepare-index',
  request:current.request,create:async ({missing,target})=>{seen.push([missing,target]);return {submitted:1};}});
 assert.deepEqual(out,{status:'pending',submitted:1});assert.deepEqual(seen,[[[opts],'dev']]);
});


test('canonical infra operation keeps existing protected environment and is not a Hosting or artifact job',async()=>{
 const {readFileSync}=await import('node:fs');
 const text=readFileSync(new URL('../.github/workflows/firebase-release.yml',import.meta.url),'utf8').replace(/\r\n/g,'\n');
 const i=text.indexOf('\n  direct-firebase-infra:\n'),j=text.indexOf('\n  direct-firebase-dev-scoped:\n',i);
 assert.ok(i>0&&j>i);
 const job=text.slice(i,j);
 assert.match(job,/inputs\.operation == 'direct-firebase-infra'/);
 assert.match(job,/github\.actor_id == '33728924'[\s\S]+github\.triggering_actor == 'EwertonMendes'/);
 assert.match(job,/environment: firebase-\$\{\{ inputs\.target \}\}/);
 assert.match(job,/ROTEIVA_FIRESTORE_INFRA_PLAN_ENABLED == 'true'/);
 assert.match(job,/ROTEIVA_FIRESTORE_INFRA_APPLY_ENABLED == 'true'/);
 assert.match(job,/inputs\.target == 'production' && inputs\.confirmation == 'APLICAR FIRESTORE ROTEIVA PROD' && inputs\.dev_accept_run_id != ''/);
 assert.ok(job.indexOf('scoped-infra.mjs preflight')<job.indexOf('google-github-actions/auth'));
 assert.doesNotMatch(job,/upload-artifact|CLOUDFLARE_API_TOKEN|--only hosting|deployments:\s*write/);
 const inputs=text.slice(text.indexOf('    inputs:'),text.indexOf('permissions: {}'));
 assert.ok((inputs.match(/^      [a-z_]+:/gm)||[]).length<=25);
 const impl=readFileSync(new URL('./run-web-firebase-scoped-infra.mjs',import.meta.url),'utf8');
 assert.match(impl,/'--only','firestore:rules'/);
 assert.doesNotMatch(impl,/hosting:|createOnlyMissingIndexes|cloudflare\.com/);
});
