import test from 'node:test';
import assert from 'node:assert/strict';
import {prepareAdmittedDevArchive} from './prepare-admitted-dev-archive.mjs';
const admission={mode:'benchmark-open-pr-dev',target:'dev',sourceSha:'b21d2a40d05f2c63e7c1a607d11856ae3a1c1425',
 expectedMaster:'f4d1ba0882de987ff38a9bd79253f34e54638c5b',runId:'49144967184',sourceJob:151178387258,
 attempt:1,gitRef:'refs/pull/352/head',prNumber:'352'};
const request={mode:admission.mode,sourceSha:admission.sourceSha,expectedMaster:admission.expectedMaster,runId:admission.runId};
function scenario({head=admission.sourceSha, gitMode='100644', two=admission}={}){
 const calls=[];let n=0;
 return {calls,opts:{request,admit:async()=>n++?two:admission,git:async cmd=>{
   calls.push(cmd);
   if(cmd[0]==='rev-parse')return head;
   if(cmd[0]==='ls-tree')return gitMode+' blob '+'a'.repeat(40)+'\tfixture.ts\0';
   if(cmd[0]==='archive')return Buffer.from('fixture data');
 }}};
}
test('extracts only exact same-repository open owner PR for non-deployable candidate',async()=>{
 const s=scenario(),out=await prepareAdmittedDevArchive(s.opts);
 assert.equal(s.calls[0].at(-1),'refs/pull/352/head');assert.equal(out.disposition,'non-deployable-open-pr');
 assert.equal(out.admission.sourceJob,151178387258);
});
test('rejects moved, symlink/nonregular or no-longer reviewed candidate',async()=>{
 await assert.rejects(()=>prepareAdmittedDevArchive(scenario({head:'a'.repeat(40)}).opts),/ref moved/);
 await assert.rejects(()=>prepareAdmittedDevArchive(scenario({gitMode:'120000'}).opts),/regular reviewed/);
 await assert.rejects(()=>prepareAdmittedDevArchive(scenario({two:{...admission,gitRef:'refs/tags/lookalike'}}).opts));
});
