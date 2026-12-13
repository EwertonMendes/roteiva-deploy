import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';

const SOURCE='EwertonMendes/roteiva-web';
const SHA=/^[a-f0-9]{40}$/;
const EXACT_OPEN_PR=Object.freeze({number:'352',head:'b21d2a40d05f2c63e7c1a607d11856ae3a1c1425',
  master:'f4d1ba0882de987ff38a9bd79253f34e54638c5b',runId:'49144967184',sourceJob:151178387258,attempt:1});
const assertAdmission=(d,request)=>{
  assert.ok(d.target==='dev'&&d.mode===request.mode&&SHA.test(d.sourceSha??'')&&d.sourceSha===request.sourceSha&&
    SHA.test(d.expectedMaster??'')&&d.expectedMaster===request.expectedMaster&&
    /^\d+$/.test(String(d.runId??''))&&String(d.runId)===String(request.runId)&&
    Number.isSafeInteger(d.sourceJob)&&d.sourceJob>0&&Number.isSafeInteger(d.attempt)&&d.attempt>0);
  if(d.mode==='benchmark-open-pr-dev'){
    const p=EXACT_OPEN_PR;
    assert.equal(String(d.prNumber),p.number);
    assert.equal(d.gitRef,'refs/pull/'+p.number+'/head');
    assert.equal(d.sourceSha,p.head);assert.equal(d.expectedMaster,p.master);
    assert.equal(String(d.runId),p.runId);assert.equal(d.sourceJob,p.sourceJob);assert.equal(d.attempt,p.attempt);
    return 'non-deployable-open-pr';
  }
  assert.equal(d.mode,'reviewed-master-dev');assert.equal(d.gitRef,'refs/heads/master');
  assert.equal(d.sourceSha,d.expectedMaster);assert.equal(d.prNumber,'');
  return 'no-write-master-proof';
};
// Verify only, never chooses a release environment or cloud action. 'git' is a trusted host
// runner executable adapter bound to a newly made private temp Git repository, not source code.
export async function prepareAdmittedDevArchive({request,admit,git}){
  const before=await admit(request), disposition=assertAdmission(before,request);
  await git(['fetch','--quiet','--no-tags','--depth=1','https://github.com/'+SOURCE+'.git',before.gitRef]);
  const head=String(await git(['rev-parse','FETCH_HEAD^{commit}'])).trim();
  assert.equal(head,before.sourceSha,'Admitted Git ref moved during snapshot');
  const tree=String(await git(['ls-tree','-r','-z',head])).split('\u0000').filter(Boolean);
  assert.ok(tree.length>0&&tree.every(row=>/^100(?:644|755) blob [a-f0-9]{40}\t/.test(row)),'Only regular reviewed Git blobs are allowed');
  const bytes=await git(['archive','--format=tar',head]);
  assert.ok(Buffer.isBuffer(bytes)&&bytes.length>0&&bytes.length<=350*1024*1024,'Invalid bounded Git source archive');
  const after=await admit(request);
  assertAdmission(after,request);assert.deepEqual(after,before,'Source admission changed during isolation');
  return {bytes,admission:before,disposition};
}
