import {test} from 'node:test';
import assert from 'node:assert/strict';
import {selectDevRelease} from './select-dev-release.mjs';
const sha='a'.repeat(40),old='b'.repeat(40);
function fixture(options={}){
 const calls=[];
 const api=async path=>{
  calls.push(path);
  if(path==='')return {id:1422595328,full_name:'EwertonMendes/roteiva-web',default_branch:'master',private:options.private??true};
  if(path==='/branches/master')return {commit:{sha}};
  if(path.startsWith('/commits/')&&path.endsWith('/pulls?per_page=100'))return options.livePrs??[];
  if(path.startsWith('/contents/.github/workflows/qa-production-gates.yml?ref='))return {sha:options.integrated?'3b0629efe2dea388da02cb14bd57729a1c562cb4':options.gateBlob||'9ca5ebbc1c6efbf2a3910efd65e853c4b4af4d1d'};
  if(path.startsWith('/actions/workflows/'+(options.integrated?'428216408':'428402383')+'/runs?'))return {workflow_runs:[{id:100001,head_sha:sha,head_branch:'master',status:'completed',conclusion:'success',event:options.event||(options.integrated?'push':'workflow_run')}]};
  if(path.startsWith('/actions/runs/100001/artifacts'))return {artifacts:[{name:'roteiva-release-'+(options.target||'dev')+'-'+sha,expired:options.expired??false}]};
  throw Error('Unexpected API request');
 };
 const verify=async args=>{calls.push('verify');assert.equal(args.target,'dev');assert.equal(args.requestedSha,sha);return {sha,packageRunId:args.packageRunId}};
 const liveIdentity={environment:'dev',projectId:'roteiva-web-dev',sha:options.liveSha||old};
 return {api,verify,liveIdentity,calls};
}
test('selects a completed automatic DEV package and calls full verifier',async()=>{
 const f=fixture();
 assert.deepEqual(await selectDevRelease(f),{sha,packageRunId:100001});
 assert.equal(f.calls.at(-1),'verify');
});
test('public source scheduled execution never deploys',async()=>{
 const f=fixture({private:false});
 assert.equal(await selectDevRelease(f),null);assert.deepEqual(f.calls,['']);
});
test('skips already published source SHA',async()=>{
 const f=fixture({liveSha:sha});
 assert.equal(await selectDevRelease(f),null);assert.ok(!f.calls.includes('verify'));
});
test('never selects PROD, expired packages or manually dispatched scheduled releases',async()=>{
 for(const opts of [{target:'prod'},{expired:true},{event:'workflow_dispatch'}]){
  const f=fixture(opts);assert.equal(await selectDevRelease(f),null);assert.ok(!f.calls.includes('verify'));
 }
});
test('explicit rehearsal accepts a verified manual DEV package',async()=>{
 const f=fixture({private:false,event:'workflow_dispatch'});
 assert.deepEqual(await selectDevRelease({...f,manual:true}),{sha,packageRunId:100001});
});

test('scheduled controller never overwrites an explicitly promoted PR after master was processed',async()=>{
 const f=fixture();
 assert.equal(await selectDevRelease({...f,alreadyAttempted:async s=>s===sha}),null);
 assert.ok(!f.calls.includes('verify'));
 const manual=fixture();
 assert.deepEqual(await selectDevRelease({...manual,manual:true,alreadyAttempted:async()=>true}),{sha,packageRunId:100001});
});

test('scheduled DEV must not overwrite an open PR even when a newer master package exists',async()=>{
 const pr={state:'open',base:{ref:'master',repo:{id:1422595328}},head:{repo:{id:1422595328}}};
 const f=fixture({livePrs:[pr]});
 assert.equal(await selectDevRelease(f),null);
 assert.ok(!f.calls.some(p=>p.startsWith('/actions/')));
 const closed=fixture({livePrs:[{...pr,state:'closed'}]});
 assert.deepEqual(await selectDevRelease(closed),{sha,packageRunId:100001});
 const manual=fixture({livePrs:[pr]});
 assert.deepEqual(await selectDevRelease({...manual,manual:true}),{sha,packageRunId:100001});
});
test('malformed live identity fails closed for automated publication',async()=>{
 const f=fixture();
 await assert.rejects(()=>selectDevRelease({...f,liveIdentity:{environment:'prod',projectId:'roteiva-web-dev',sha:old}}),/current DEV identity/);
});

test('selects integrated push on the existing quality workflow, with no legacy package fallback',async()=>{
 const f=fixture({integrated:true});
 assert.deepEqual(await selectDevRelease(f),{sha,packageRunId:100001});
 assert.ok(f.calls.some(p=>p.startsWith('/actions/workflows/428216408/runs?')));
 assert.ok(!f.calls.some(p=>p.includes('428402383')));
 const stale=fixture({integrated:true,event:'workflow_run'});
 assert.equal(await selectDevRelease(stale),null);
});
test('integrated manual dispatch requires an explicit DEV rehearsal instead of a scheduled run',async()=>{
 const f=fixture({integrated:true,event:'workflow_dispatch'});
 assert.equal(await selectDevRelease(f),null);
 assert.deepEqual(await selectDevRelease({...f,manual:true}),{sha,packageRunId:100001});
});
test('unreviewed source quality workflow is never selected for automatic deployment',async()=>{
 const f=fixture({gateBlob:'d'.repeat(40)});
 await assert.rejects(selectDevRelease(f),/controller review/);
 assert.ok(!f.calls.some(p=>p.startsWith('/actions/')));
});

test('reviewed checks-only SHA never enters scheduled legacy package lookup',async()=>{
 const f=fixture({gateBlob:'3dde4361db436f9ed25ff785deb6cb1ad7fd328d',event:'workflow_dispatch'});
 assert.equal(await selectDevRelease(f),null);
 assert.ok(!f.calls.some(path=>path.includes('/actions/workflows/')));
 assert.deepEqual(await selectDevRelease({...f,manual:true}),{sha,packageRunId:100001});
});
