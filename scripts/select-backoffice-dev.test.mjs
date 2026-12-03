import {test} from 'node:test';
import assert from 'node:assert/strict';
import {selectCandidate,needsPublication} from './select-backoffice-dev.mjs';
const sha='a'.repeat(40),candidate={sha,target:'dev',runId:7,artifactId:8,zipDigest:'sha256:'+'b'.repeat(64)};
test('selects only successful current master push and delegates immutable verification',async()=>{
 const good={head_sha:sha,head_branch:'master',event:'push',status:'completed',conclusion:'success',id:7};let run={...good};
 let artifacts=[{name:'roteiva-backoffice-dev-'+sha,expired:false}];
 const api=async p=>p==='/branches/master'?{commit:{sha}}:p.endsWith('/artifacts?per_page=100')?{artifacts}:{workflow_runs:[run]};
 assert.deepEqual(await selectCandidate(api,async a=>{assert.equal(a.sha,sha);assert.equal(a.runId,7);assert.equal(a.prNumber,'');return candidate}),candidate);
 for(const changed of [{status:'in_progress'},{conclusion:'failure'},{head_sha:'b'.repeat(40)},{event:'pull_request'}]){run={...good,...changed};assert.equal(await selectCandidate(api,()=>assert.fail('must not verify')),null);}
 run={...good};artifacts[0].expired=true;assert.equal(await selectCandidate(api,()=>assert.fail('must not verify expired artifact')),null);
 artifacts=[];assert.equal(await selectCandidate(api,()=>assert.fail('must not verify missing artifact')),null);
});
test('live digest and artifact ID make auto-dev idempotent, unsafe exposure fails closed',async()=>{
 const version='v',bindings=[['BACKOFFICE_SOURCE_SHA',sha],['BACKOFFICE_ARTIFACT_ID','8'],['BACKOFFICE_ARTIFACT_DIGEST',candidate.zipDigest]].map(([name,text])=>({name,text,type:'plain_text'}));
 let enabled=true;
 const api=async p=>p==='/deployments'?{deployments:[{versions:[{version_id:version,percentage:100}]}]}:p==='/subdomain'?{enabled,previews_enabled:false}:{id:version,resources:{bindings}};
 assert.equal(await needsPublication(api,candidate),false);
 assert.equal(await needsPublication(api,{...candidate,artifactId:9}),true);
 enabled=false;await assert.rejects(needsPublication(api,candidate),/not safely exposed/);
});
test('only exact live open same-repository DEV head holds scheduled master deployment',async()=>{
 const live='c'.repeat(40),version='v',repo={id:1476869792};
 const good={state:'open',base:{ref:'master',repo},head:{sha:live,repo}};
 const api=async path=>path==='/deployments'?{deployments:[{versions:[{version_id:version,percentage:100}]}]}:path==='/subdomain'?{enabled:true,previews_enabled:false}:{id:version,resources:{bindings:[{name:'BACKOFFICE_SOURCE_SHA',type:'plain_text',text:live}]}};
 let prs=[good];const upstream=async p=>{assert.equal(p,'/commits/'+live+'/pulls?per_page=100');return prs};
 assert.equal(await needsPublication(api,candidate,upstream),false);
 for(const unheld of [{...good,state:'closed'},{...good,head:{sha:'d'.repeat(40),repo}},{...good,head:{sha:live,repo:{id:12}}},{...good,base:{ref:'feature',repo}}]){
  prs=[unheld];assert.equal(await needsPublication(api,candidate,upstream),true);
 }
 prs=[];assert.equal(await needsPublication(api,candidate,upstream),true);
 prs={};await assert.rejects(needsPublication(api,candidate,upstream),/Cannot verify/);
});
