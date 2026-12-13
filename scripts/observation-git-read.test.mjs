import test from 'node:test';
import assert from 'node:assert/strict';
import {exactMasterRef,gitRead,safeObservationError} from './observation-git-read.mjs';
const sha='1'.repeat(40);
test('read requires exact branch ref, commit kind and 40-character SHA',async()=>{
 const known={ref:'refs/heads/master',object:{type:'commit',sha}};
 let n=0;
 const api=gitRead('controller','fixture',async(url,opts)=>{
   n++;
   assert.equal(url,'https://api.github.com/repos/EwertonMendes/roteiva-deploy/git/ref/heads/master');
   assert.equal(opts.cache,'no-store');assert.equal(opts.redirect,'error');
   return{status:200,ok:true,json:async()=>known};
 });
 await exactMasterRef(api,sha,'controller');assert.equal(n,1);
 await assert.rejects(()=>exactMasterRef(async()=>({...known,ref:'refs/tags/other'}),sha,'controller'),/identity-mismatch/);
 await assert.rejects(()=>exactMasterRef(async()=>({...known,object:{sha,type:'tag'}}),sha,'controller'),/identity-mismatch/);
 await assert.rejects(()=>exactMasterRef(api,'2'.repeat(40),'controller'),/identity-mismatch/);
});
test('diagnostics carry only fixed route and status; never HTTP body or credentials',async()=>{
 const api=gitRead('source','private fixture',async()=>({status:403,ok:false,json:async()=>{throw Error('body should not be read')}}));
 await assert.rejects(()=>api('/contents/private-file?ref=hidden'),/source-contents HTTP 403/);
 const broken=gitRead('source','private fixture',async()=>{throw Error('private fixture endpoint')});
 await assert.rejects(()=>broken('/actions/xyz'),/source-actions transport/);
 assert.equal(safeObservationError(Error('private fixture'),'bounded stage'),'stage bounded stage');
});
