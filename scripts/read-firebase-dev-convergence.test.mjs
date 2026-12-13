import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { firebaseReadClient, observeFirebaseDev } from './read-firebase-dev-convergence.mjs';

const project='roteiva-web-dev';
const rules='rules_version = "2";\n';
const rulesSha=createHash('sha256').update(rules).digest('hex');
const root='projects/'+project;
const release=root+'/releases/cloud.firestore';
const ruleset=root+'/rulesets/reviewed1';
const fields=[{fieldPath:'status',order:'ASCENDING'},{fieldPath:'created',order:'DESCENDING'}];
const index={name:root+'/databases/(default)/collectionGroups/tickets/indexes/index1',
  queryScope:'COLLECTION', fields:[...fields,{fieldPath:'__name__',order:'DESCENDING'}],state:'READY'};
const desired={fieldOverrides:[],indexes:[{collectionGroup:'tickets',queryScope:'COLLECTION',fields}]};

function fixture() {
  const st={pages:0, activeReads:0, servedRules:rules, rulesetRef:ruleset, idx:{...index}, tokenCycle:false,
    releaseOnSecondRead: ruleset};
  return {st, args:{desired,expectedRulesSha256:rulesSha,request:async url=>{
    if (url.pathname.endsWith('/indexes')) {
      st.pages++;
      assert.equal(url.origin,'https://firestore.googleapis.com');
      assert.match(url.pathname,/roteiva-web-dev\/databases\/\(default\)\/collectionGroups\/tickets\/indexes$/);
      if (st.pages===1 || st.tokenCycle) return { indexes:[],nextPageToken:'second' };
      assert.equal(url.searchParams.get('pageToken'),'second');
      return { indexes:[st.idx, ...(st.unowned ?? [])] };
    }
    assert.equal(url.origin,'https://firebaserules.googleapis.com');
    if (url.pathname==='/v1/'+release) {
      return {name:release,rulesetName: ++st.activeReads === 1 ? st.rulesetRef : st.releaseOnSecondRead};
    }
    assert.equal(url.pathname,'/v1/'+ruleset);
    return {name:ruleset,source:{files:[{name:'firestore.rules',content:st.servedRules}]}};
  }}};
}

test('reads every index page and checks active rules source byte content',async()=>{
  const {st,args}=fixture(); const result=await observeFirebaseDev(args);
  assert.equal(st.pages,2); assert.equal(st.activeReads,2);
  assert.deepEqual(result.indexes,{ready:1,pending:0,missing:0,failed:0,converged:true});
  assert.equal(result.converged,true);
});
test('waits for intended index READY; creates no resources',async()=>{
  const {st,args}=fixture(); st.idx.state='CREATING';
  const result=await observeFirebaseDev(args);
  assert.equal(result.indexes.pending,1);
  assert.equal(result.converged,false);
});
test('rejects unexpected environment and repeated pagination tokens',async()=>{
  let f=fixture(); f.st.idx.name=index.name.replace(project,'roteiva-web-prod');
  await assert.rejects(()=>observeFirebaseDev(f.args),/Cross-environment/);
  f=fixture(); f.st.tokenCycle=true;
  await assert.rejects(()=>observeFirebaseDev(f.args),/repeated/);
});
test('detects unreviewed rules bytes, mismatched ruleset scope and concurrent release change',async()=>{
  let f=fixture(); f.st.servedRules += 'x';
  assert.equal((await observeFirebaseDev(f.args)).converged,false);
  f=fixture(); f.st.rulesetRef=ruleset.replace(project,'roteiva-web-prod');
  await assert.rejects(()=>observeFirebaseDev(f.args),/another project/);
  f=fixture(); f.st.releaseOnSecondRead=ruleset+'new';
  await assert.rejects(()=>observeFirebaseDev(f.args),/changed during/);
});
test('read client refuses prod/foreign host, redirects, and never sends a write',async()=>{
  const req=firebaseReadClient('fake-token-xxxxxxxxxxxxxxxxxxxx',async(url,init)=>{
    assert.equal(init.method,'GET'); assert.equal(init.redirect,'error');
    return {ok:true,json:async()=>({})};
  });
  await req(new URL('https://firebaserules.googleapis.com/v1/'+release));
  for(const url of ['https://firebaserules.googleapis.com/v1/projects/roteiva-web-prod/releases/cloud.firestore',
    'https://example.org/v1/'+release]) await assert.rejects(()=>req(new URL(url)),/Unexpected Firebase/);
});

test('does not claim authority over another live index in the same desired collection group',async()=>{
  const {st,args}=fixture(); st.unowned=[{...index,name:index.name+'other',
    fields:[{fieldPath:'different',order:'ASCENDING'},{fieldPath:'__name__',order:'ASCENDING'}]}];
  const result=await observeFirebaseDev(args);
  assert.equal(result.converged,true); assert.equal(result.indexes.ready,1);
});
