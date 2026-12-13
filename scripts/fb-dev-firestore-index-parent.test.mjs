import { test } from 'node:test';
import assert from 'node:assert/strict';
import { observeFirebase, firebaseReadClient } from './prepare-web-firebase-indexes.mjs';

const project='roteiva-web-dev', database='(default)';
const target='dev',expectedRulesSha256='a'.repeat(64);
const fields=[{fieldPath:'one',order:'ASCENDING'},{fieldPath:'two',order:'DESCENDING'}];
const synthetic=collectionGroup=>({collectionGroup,queryScope:'COLLECTION',fields});
const desired={indexes:[synthetic('first'),synthetic('second'),synthetic('notYet')],fieldOverrides:[]};
const index=(group,id,state='READY',p=project)=>({
  name:'projects/'+p+'/databases/'+database+'/collectionGroups/'+group+'/indexes/'+id,
  queryScope:'COLLECTION', fields,state
});
const observe=request=>observeFirebase({target,desired,expectedRulesSha256,includeRules:false,request});

test('wildcard index list follows only returned pagination, partitioning desired groups',async()=>{
  const calls=[];
  const state=await observe(async url=>{
    calls.push(url);
    assert.equal(url.pathname,'/v1/projects/roteiva-web-dev/databases/(default)/collectionGroups/-/indexes');
    assert.equal(url.searchParams.has('pageSize'),false);
    const page=url.searchParams.get('pageToken');
    if(calls.length===1){
      assert.equal(page,null);
      return {indexes:[index('first','demo'),{name:index('unrelated','skip').name,unexpected:'ignore'}],
        nextPageToken:'+/= escaped cursor'};
    }
    assert.equal(page,'+/= escaped cursor');
    return {indexes:[index('second','pending','CREATING')]};
  });
  assert.equal(calls.length,2);
  assert.deepEqual(state.indexState,{ready:1,pending:1,missing:1,failed:0,converged:false});
  assert.deepEqual(state.absent,[synthetic('notYet')]);
});

test('rejects cross-project resources, duplicate indexes and provider cursor loops without writes',async()=>{
  await assert.rejects(observe(async()=>({indexes:[index('unrelated','wrong','READY','roteiva-web-prod')]})),/Cross-environment/);
  await assert.rejects(observe(async()=>({indexes:[index('first','duplicate'),index('first','duplicate')]})),/Duplicate/);
  await assert.rejects(observe(async()=>({nextPageToken:'same'})),/repeated/);
});

test('read credential allows only wildcard index list, errors disclose only safe phase label',async()=>{
  const token='synthetic-credential-1234';
  const read=firebaseReadClient(target,token,async()=>new Response('untrusted provider details',{status:400}));
  await assert.rejects(read(new URL('https://firestore.googleapis.com/v1/projects/roteiva-web-dev/databases/(default)/collectionGroups/-/indexes')),
    {message:'Firebase index list readback failed (HTTP 400)'});
  await assert.rejects(read(new URL('https://firestore.googleapis.com/v1/projects/roteiva-web-dev/databases/(default)/collectionGroups/first/indexes')),
    /destination/);
});
