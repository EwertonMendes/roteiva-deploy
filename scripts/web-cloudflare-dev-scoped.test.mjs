import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { ownerScopedDevInputs, canonicalMasterDevProof, cloudflareReadOnlyDev, requireExactDevLedger, promoteScopedDevExactly, ACCOUNT, DB } from './web-cloudflare-dev-scoped-guard.mjs';
import { reviewedOnlyNpmMetadata, devCloudflareScopeDockerArgs } from './prepare-web-dev-cloudflare-scope.mjs';
import { readDevScopedUpload } from './publish-web-cloudflare-dev-scoped.mjs';
const sha='a'.repeat(40),ctl='b'.repeat(40),h='c'.repeat(64);
const prev='11111111-1111-1111-1111-111111111111',candidate='22222222-2222-2222-2222-222222222222';
const oldDeployment='33333333-3333-3333-3333-333333333333',newDeployment='44444444-4444-4444-4444-444444444444';
const env={GITHUB_EVENT_NAME:'workflow_dispatch',GITHUB_REPOSITORY_ID:'1469367994',GITHUB_REPOSITORY:'EwertonMendes/roteiva-deploy',
 GITHUB_REF:'refs/heads/master',GITHUB_ACTOR_ID:'33728924',GITHUB_TRIGGERING_ACTOR:'EwertonMendes',
 RELEASE_TARGET:'dev',GITHUB_SHA:ctl,RELEASE_SHA:sha,SOURCE_CI_RUN:'1234',PARTITION_RUN:'5678',PREVIOUS_WORKER_VERSION:prev};
const hash=o=>createHash('sha256').update(JSON.stringify(o)).digest('hex');
function proof(){
 const body={schema:1,sourceSha:sha,target:'dev',profile:'normal-dev',aggregateCore:h,
  parts:Object.fromEntries(['cloudflare','firebase','shared'].map(k=>[k,{files:3,sha256:h}])),sharedMetadataDigest:h};
 return {admission:{mode:'reviewed-master-dev',gitRef:'refs/heads/master',target:'dev',sourceSha:sha,expectedMaster:sha,prNumber:'',
  runId:'1234',attempt:1,sourceJob:45},partition:{...body,root:hash(body)},scopeVerified:true,disposition:'verification-only-no-provider-write'};
}
test('rejects wrong owner, trigger, repo, ref, source SHA, CI/run and any non-DEV target',()=>{
 const exact=ownerScopedDevInputs(env);assert.equal(exact.sourceSha,sha);
 for(const fields of [{GITHUB_ACTOR_ID:'4'},{GITHUB_TRIGGERING_ACTOR:'friend'},{GITHUB_REPOSITORY_ID:'13'},
  {GITHUB_EVENT_NAME:'pull_request_target'},{GITHUB_REF:'refs/pull/12/head'},{RELEASE_TARGET:'prod'},
  {RELEASE_SHA:'summary'},{PARTITION_RUN:'1234'},{PREVIOUS_WORKER_VERSION:'latest'}])assert.throws(()=>ownerScopedDevInputs({...env,...fields}));
 const p=proof();
 assert.equal(canonicalMasterDevProof(p,exact).partition.root,p.partition.root);
 for(const fields of [{mode:'benchmark-open-pr-dev'},{gitRef:'refs/tags/master'},{prNumber:'352'},{runId:'234'},
  {sourceSha:'d'.repeat(40)},{expectedMaster:'d'.repeat(40)}])
  assert.throws(()=>canonicalMasterDevProof({...p,admission:{...p.admission,...fields}},exact));
 assert.throws(()=>canonicalMasterDevProof({...p,partition:{...p.partition,root:'f'.repeat(64)}},exact),/mismatch/);
});
test('no networked dependency hooks or broad protocol, offline Cloudflare source, no Firebase/pnpm',()=>{
 const lock={lockfileVersion:3,packages:{'':{},'node_modules/example':{
  resolved:'https://registry.npmjs.org/example/-/example-1.0.0.tgz',integrity:'sha512-aabb=='
 }}};
 assert.equal(reviewedOnlyNpmMetadata({scripts:{postinstall:'do-not-run'},dependencies:{example:'^1.0.0'}},lock).scripts,undefined);
 assert.throws(()=>reviewedOnlyNpmMetadata({dependencies:{bad:'https://elsewhere.invalid/archive.tgz'}},lock),/protocol/);
 assert.throws(()=>reviewedOnlyNpmMetadata({}, {...lock,packages:{'':{},'node_modules/example':{resolved:'https://evil.invalid/thing.tgz',integrity:'sha512-ok'}}}),/origin/);
 const p={data:'/tmp/private',cache:'/tmp/cache',out:'/tmp/out',helper:'/tmp/helper',sourceSha:sha,uid:1001,gid:1001};
 const boot=devCloudflareScopeDockerArgs({...p,kind:'metadata',data:'/tmp/metadata'});
 assert.match(boot.at(-1),/--ignore-scripts/);assert.ok(!boot.includes('--network=none'));assert.doesNotMatch(boot.join(' '),/private|SOURCE_SHA|pnpm/);
 const build=devCloudflareScopeDockerArgs({...p,kind:'compile'});
 assert.ok(build.includes('--network=none')&&build.includes('--cap-drop=ALL')&&build.includes('--read-only'));
 assert.match(build.at(-1),/wrangler deploy .*--dry-run/);assert.doesNotMatch(build.at(-1),/firebase deploy|pnpm/);
 assert.throws(()=>devCloudflareScopeDockerArgs({...p,kind:'compile',uid:0}));
});
test('D1 provider POST limited to the fixed read-only ledger query, no extra/missing migration names',async()=>{
 const calls=[];
 const read=cloudflareReadOnlyDev('fixture',async(url,opts)=>{
  calls.push([url,opts]);return {ok:true,json:async()=>({success:true,result:[{success:true,results:[{name:'0001_init.sql'}]}]})};
 });
 await requireExactDevLedger(read,['0001_init.sql']);
 assert.equal(calls[0][1].method,'POST');
 assert.deepEqual(JSON.parse(calls[0][1].body),{sql:'SELECT name FROM d1_migrations ORDER BY name LIMIT 1001',params:[]});
 await assert.rejects(()=>requireExactDevLedger(read,['0001_other.sql']),/separately authorized/);
 await assert.rejects(()=>read('/client/v4/accounts/'+ACCOUNT+'/d1/database/'+DB+'/query?sql=DELETE'),/Unexpected/);
 await assert.rejects(()=>read('/client/v4/accounts/'+ACCOUNT+'/workers/scripts/roteiva-api-prod/deployments'),/Unexpected/);
});
test('single Cloudflare DEV promotion only from exact active predecessor; no blind retry or ambiguous upload',async()=>{
 const b={id:oldDeployment,versions:[{version_id:prev,percentage:100}]},a={id:newDeployment,strategy:'percentage',
  versions:[{version_id:candidate,percentage:100}]};
 let phase=0,sent=0;
 const ask=async(url,opts)=>{sent++;assert.match(url,/roteiva-api-dev\/deployments$/);assert.equal(opts.method,'POST');
  assert.deepEqual(JSON.parse(opts.body),{strategy:'percentage',versions:[{version_id:candidate,percentage:100}]});
  return {ok:true,json:async()=>{throw Error('Do not trust response shapes');}};
 };
 const read=async()=>({deployments:phase++?[a,b]:[b]});
 assert.deepEqual(await promoteScopedDevExactly({read,token:'fixture',previous:prev,candidate,request:ask}),{version:candidate,deploymentId:newDeployment,rollback:prev});
 assert.equal(sent,1);phase=0;
 await assert.rejects(()=>promoteScopedDevExactly({read:async()=>({deployments:[a]}),token:'fixture',previous:prev,candidate,request:ask}));
 assert.equal(sent,1);
 await assert.rejects(()=>promoteScopedDevExactly({read:async()=>({deployments:[b]}),token:'fixture',previous:prev,candidate,request:ask}));
 assert.equal(sent,2);
 const line=JSON.stringify({type:'version-upload',worker_name:'roteiva-api-dev',version_id:candidate});
 assert.equal(readDevScopedUpload(line,prev),candidate);
 assert.throws(()=>readDevScopedUpload(line+'\n'+line,prev));
});
