import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {verifyDevSourceAdmission} from './verify-dev-source-admission.mjs';

const ID=/^[1-9][0-9]{0,14}$/;
const SHA=/^[a-f0-9]{40}$/;
const repo='EwertonMendes/roteiva-deploy', owner=33728924, repoId=1469367994;
const path='.github/workflows/web-prod-source-admission.yml';
const title='Web PROD source admission (read-only)';
const wfId=452660355, wfBlob='48a30231e75ef2ea196aefb0fc71a06bc1b61894';
const jobName='Admit exact current owner master for PROD rehearsal only';
const stepName='Prove owner merged source and exact successful package-free CI';
const marker='ROTEIVA_WEB_PROD_SOURCE_ADMISSION_V1 ';
const prior={controller:'a2eb93d61d1981fd21c5ab8539b31a2c16b7d090',
 source:'b99eb31fd1a74aa649dfe5d4586422cd7a2ea58d', run:'49160302794',job:151227378851,
 sourceCi:'49148743738',sourceJob:151190478877,sourceAttempt:1};

export async function verifyProdReproAdmission({api,sourceApi,logs,controllerSha,sourceSha,sourceCiRunId,sourceCiAttempt,admissionRunId}){
 for(const sha of [controllerSha,sourceSha])assert.match(sha??'',SHA);
 for(const id of [sourceCiRunId,sourceCiAttempt,admissionRunId])assert.match(id??'',ID);
 const root=await api('');
 assert.ok(root.id===repoId&&root.full_name===repo&&root.owner?.id===owner&&root.default_branch==='master');
 const checkController=async()=>assert.equal((await api('/git/ref/heads/master')).object?.sha,controllerSha,'Controller master changed');
 await checkController();
 const source=await verifyDevSourceAdmission({sourceApi,mode:'reviewed-master-dev',sourceSha,expectedMaster:sourceSha,runId:sourceCiRunId});
 assert.equal(source.attempt,Number(sourceCiAttempt));
 const past=admissionRunId===prior.run;
 if(past)assert.ok(sourceSha===prior.source&&sourceCiRunId===prior.sourceCi&&source.sourceJob===prior.sourceJob&&source.attempt===prior.sourceAttempt);
 const receiptController=past?prior.controller:controllerSha;
 const wf=await api('/actions/workflows/'+wfId);
 assert.ok(wf.id===wfId&&wf.path===path&&wf.state==='active');
 assert.equal((await api('/contents/'+path+'?ref='+receiptController)).sha,wfBlob);
 const url='/actions/runs/'+admissionRunId;
 const check=r=>assert.ok(r.id===Number(admissionRunId)&&r.workflow_id===wfId&&r.display_title===title&&
  r.head_sha===receiptController&&r.head_branch==='master'&&r.repository?.id===repoId&&r.head_repository?.id===repoId&&
  r.actor?.id===owner&&r.triggering_actor?.id===owner&&r.event==='workflow_dispatch'&&r.run_attempt===1&&
  r.status==='completed'&&r.conclusion==='success','Admission must be exact owner master on this controller');
 check(await api(url));
 const data=await api(url+'/attempts/1/jobs?per_page=20');
 assert.ok(data.total_count===2&&data.jobs?.length===2);
 const [job]=data.jobs.filter(x=>x.name===jobName);
 assert.ok(job?.status==='completed'&&job.conclusion==='success'&&job.head_sha===receiptController&&
  job.run_attempt===1&&Number.isSafeInteger(job.id));
 assert.ok(data.jobs.some(x=>x.name==='validate-admission-policy'&&x.status==='completed'&&x.conclusion==='skipped'));
 if(past)assert.equal(job.id,prior.job);
 const steps=job.steps.filter(x=>x.name===stepName);
 assert.ok(steps.length===1&&steps[0].status==='completed'&&steps[0].conclusion==='success');
 assert.equal((await api(url+'/artifacts?per_page=1')).total_count,0);
 const log=await logs(job.id);
 assert.ok(typeof log==='string'&&Buffer.byteLength(log)<=16*1024*1024);
 const lines=log.split(/\r?\n/).map(l=>l.replace(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z /,'')).filter(l=>l.startsWith(marker));
 assert.equal(lines.length,1);
 const body={schema:1,disposition:'verification-only-no-provider-authority',target:'prod',
  controllerSha:receiptController,controllerRunId:admissionRunId,sourceSha,sourceGitRef:'refs/heads/master',
  sourceCiRunId,sourceCiAttempt:source.attempt,sourceCiJob:source.sourceJob};
 const expected={...body,digest:createHash('sha256').update(JSON.stringify(body)).digest('hex')};
 assert.deepEqual(JSON.parse(lines[0].slice(marker.length)),expected);
 check(await api(url));
 await checkController();
 assert.equal((await sourceApi('/git/ref/heads/master')).object?.sha,sourceSha);
 return Object.freeze({...expected,admissionJob:job.id});
}
