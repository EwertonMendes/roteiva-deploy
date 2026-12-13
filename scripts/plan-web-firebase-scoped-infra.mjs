import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { getFirebaseLane } from './guard-web-firebase-stage.mjs';
import { verifyDevSourceAdmission } from './verify-dev-source-admission.mjs';
import { createOnlyMissingIndexes, firebaseReadClient, observeFirebase, validateIndexCreate } from './prepare-web-firebase-indexes.mjs';

const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const blob=bytes=>createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex');
const HEX=/^[a-f0-9]{40}$/;
const HASH=/^[a-f0-9]{64}$/;
const paths=['firestore.rules','firestore.indexes.json'];
const canonicalBytes=files=>Object.fromEntries(paths.map(path=>[path,sha(files[path])]));

export async function readScopedFirebaseInfraSource({sourceApi,sourceSha,ciRunId,target,admit=verifyDevSourceAdmission}){
  const {project}=getFirebaseLane(target);
  const req={sourceApi,mode:'reviewed-master-dev',sourceSha,expectedMaster:sourceSha,runId:ciRunId};
  const acceptance=await admit(req);
  assert.equal(acceptance.mode,'reviewed-master-dev');
  assert.equal(acceptance.gitRef,'refs/heads/master');
  assert.equal(acceptance.prNumber,'');
  assert.equal(acceptance.sourceSha,sourceSha);
  assert.equal(acceptance.expectedMaster,sourceSha);
  assert.equal(acceptance.runId,ciRunId);
  // Same owner master checks include exact Firestore emulator tests. The target
  // provider is selected separately from that common source admission.
  const git=await sourceApi('/git/commits/'+sourceSha);
  assert.equal(git.sha,sourceSha);assert.match(git.tree?.sha??'',HEX);
  const tree=await sourceApi('/git/trees/'+git.tree.sha);
  assert.equal(tree.sha,git.tree.sha);assert.equal(tree.truncated,false);
  const files={};
  for(const path of paths){
    const matching=tree.tree?.filter(x=>x.path===path)??[];
    assert.equal(matching.length,1,'Expected exact canonical Firebase input');
    const [entry]=matching;
    assert.equal(entry.type,'blob');assert.equal(entry.mode,'100644');assert.match(entry.sha,HEX);
    const file=await sourceApi('/contents/'+path+'?ref='+sourceSha);
    assert.equal(file.type,'file');assert.equal(file.path,path);assert.equal(file.sha,entry.sha);
    assert.equal(file.encoding,'base64');
    assert.ok(typeof file.content==='string'&&file.content.length<1_400_000);
    const bytes=Buffer.from(file.content,'base64');
    assert.ok(bytes.length>0&&bytes.length<1024*1024&&bytes.length===file.size&&blob(bytes)===entry.sha,
      'Canonical Firestore input differs from the reviewed commit blob');
    files[path]=bytes;
  }
  assert.deepEqual(await admit(req),acceptance,'Reviewed Firestore source CI changed while sealing inputs');
  return {target,project,sourceSha,sourceCiRun:ciRunId,attempt:acceptance.attempt,sourceJob:acceptance.sourceJob,
    hashes:canonicalBytes(files),files};
}
function validatePrepared(s){
  assert.equal(s.project,getFirebaseLane(s.target).project);
  assert.match(s.sourceSha,HEX);
  assert.ok(s.files&&paths.every(path=>Buffer.isBuffer(s.files[path])&&s.files[path].length<1024*1024));
  assert.deepEqual(canonicalBytes(s.files),s.hashes,'Sealed Firestore bytes changed');
  const desired=JSON.parse(s.files['firestore.indexes.json'].toString('utf8'));
  assert.deepEqual(Object.keys(desired).sort(),['fieldOverrides','indexes']);
  assert.ok(Array.isArray(desired.indexes)&&desired.indexes.length<=500);
  assert.deepEqual(desired.fieldOverrides,[],'Field overrides not approved by this lane');
  return desired;
}
async function readCurrentRules(project,read){
 const name='projects/'+project+'/releases/cloud.firestore';
 const host='https://firebaserules.googleapis.com',url=new URL('/v1/'+name,host);
 const live=await read(url);
 assert.equal(live.name,name);
 assert.match(live.rulesetName??'',new RegExp('^projects/'+project+'/rulesets/[A-Za-z0-9_-]+$'));
 const rules=await read(new URL('/v1/'+live.rulesetName,host));
 assert.equal(rules.name,live.rulesetName);
 assert.ok(rules.source?.files?.length===1&&rules.source.files[0].name==='firestore.rules'&&
    typeof rules.source.files[0].content==='string'&&rules.source.files[0].content.length<1024*1024);
 assert.equal((await read(url)).rulesetName,live.rulesetName,'Live rules changed while planning');
 return {liveRulesSha256:sha(Buffer.from(rules.source.files[0].content,'utf8')),liveRulesIdentity:sha(Buffer.from(live.rulesetName,'utf8'))};
}
export async function planScopedFirebaseInfra({sealed,token,request=fetch,observe=observeFirebase}){
  const desired=validatePrepared(sealed);
  const reader=firebaseReadClient(sealed.target,token,request);
  const opt={target:sealed.target,desired,expectedRulesSha256:sealed.hashes['firestore.rules'],request:reader};
  const rules=await observe(opt);
  const live=await readCurrentRules(sealed.project,reader);
  assert.equal(rules.rulesMatch,live.liveRulesSha256===sealed.hashes['firestore.rules'],'Rules changed while planning');
  const idx=await observe({...opt,includeRules:false});
  assert.deepEqual(rules.indexes,idx.indexState,'Index state changed during Firestore plan; observe again');
  const missing=idx.absent.map(validateIndexCreate).sort((a,b)=>JSON.stringify(a)<JSON.stringify(b)?-1:1);
  const counts={ready:idx.indexState.ready,pending:idx.indexState.pending,missing:idx.indexState.missing,failed:idx.indexState.failed};
  assert.ok(Object.values(counts).every(n=>Number.isSafeInteger(n)&&n>=0));
  assert.equal(counts.missing,missing.length);
  const details={target:sealed.target,project:sealed.project,sourceSha:sealed.sourceSha,
    sourceCiRun:sealed.sourceCiRun,attempt:sealed.attempt,sourceJob:sealed.sourceJob,rulesSha256:sealed.hashes['firestore.rules'],
    indexesSha256:sealed.hashes['firestore.indexes.json'],rulesMatch:rules.rulesMatch,indexes:counts,
    ...live,additiveOnly:true,planStateSha256:sha(Buffer.from(JSON.stringify({rulesMatch:rules.rulesMatch,counts,missing})))};
  return {...details,planDigest:sha(Buffer.from(JSON.stringify(details))),disposition:'read-only-plan'};
}
export async function applyScopedFirebaseInfra({
  sealed,token,phase,approvedPlan,readReviewedPlan,verifyDevInfra,beforeIndexApply=async()=>{},writeRules,request=fetch,readPlan=planScopedFirebaseInfra,create=createOnlyMissingIndexes
}){
  assert.ok(['prepare-index','publish-rules'].includes(phase),'Invalid Firebase infra phase');
  assert.ok(typeof readReviewedPlan==='function');
  const desired=validatePrepared(sealed);
  // The plan input is only a request to compare; the trusted read callback must
  // authenticate an independent canonical owner/controller read-only receipt.
  const reviewed=await readReviewedPlan();
  assert.deepEqual(reviewed,approvedPlan,'Expected authenticated DEV/PROD infra plan');
  const state=await readPlan({sealed,token,request});
  assert.deepEqual(state,reviewed,'Existing Firebase infra changed; prepare a fresh plan');
  assert.equal(state.disposition,'read-only-plan');assert.equal(state.sourceSha,sealed.sourceSha);
  assert.equal(state.project,sealed.project);assert.equal(state.target,sealed.target);
  assert.match(state.planDigest,HASH);
  assert.equal(state.indexes.failed,0,'Failed indexes must be inspected manually');
  if(sealed.target==='prod'){
    assert.ok(typeof verifyDevInfra==='function','Protected PROD infra needs independent corresponding confirmed DEV evidence');
    const dev=await verifyDevInfra();
    assert.ok(dev.target==='dev'&&dev.sourceSha===sealed.sourceSha&&dev.rulesSha256===state.rulesSha256&&
      dev.indexesSha256===state.indexesSha256&&dev.converged===true,'Corresponding DEV infra has not been independently confirmed');
  }
  if(phase==='prepare-index'){
    if(!state.indexes.missing)return {status:state.indexes.pending?'pending':'ready',submitted:0};
    const pending=await observeFirebase({target:sealed.target,desired,expectedRulesSha256:sealed.hashes['firestore.rules'],request:firebaseReadClient(sealed.target,token,request),includeRules:false});
    assert.deepEqual(pending.indexState,await observeFirebase({target:sealed.target,desired,expectedRulesSha256:sealed.hashes['firestore.rules'],
      request:firebaseReadClient(sealed.target,token,request),includeRules:false}).then(x=>x.indexState),'Live index state changed');
    for(const k of ['ready','pending','missing','failed'])assert.equal(state.indexes[k],pending.indexState[k],'Index counts changed');
    const desiredMissing=pending.absent.map(validateIndexCreate).sort((a,b)=>JSON.stringify(a)<JSON.stringify(b)?-1:1);
    const stateHash=sha(Buffer.from(JSON.stringify({rulesMatch:state.rulesMatch,counts:state.indexes,missing:desiredMissing})));
    assert.equal(stateHash,state.planStateSha256,'Index definitions changed before additive apply');
    await beforeIndexApply();
    const x=await create({target:sealed.target,missing:pending.absent,token,request});
    return {status:'pending',submitted:x.submitted};
  }
  assert.equal(state.indexes.pending+state.indexes.missing,0,'Wait until every reviewed index is ready');
  if(state.rulesMatch)return {status:'ready',published:false};
  assert.ok(typeof writeRules==='function');
  await writeRules({project:sealed.project,bytes:sealed.files['firestore.rules'],sha256:state.rulesSha256});
  const after=await readPlan({sealed,token,request});
  assert.ok(after.rulesMatch&&after.indexes.failed+after.indexes.pending+after.indexes.missing===0,
    'Rules apply not confirmed; inspect provider state before retry');
  return {status:'ready',published:true};
}
