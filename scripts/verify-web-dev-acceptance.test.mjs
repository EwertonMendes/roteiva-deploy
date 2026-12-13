import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyWebDevAcceptance } from './verify-web-dev-acceptance.mjs';

const controllerSha='c'.repeat(40),sourceSha='a'.repeat(40),core='b'.repeat(64),fdigest='d'.repeat(64);
const historical='f972b38a7b4d67007387c610526573252144e161';
const workerRun='49137249676', firebaseRun='49137491503';
const version='c15eeaf96f406e7c', uuid='12345678-0000-0000-1234-000000000abc';
const repo={id:1469367994,full_name:'EwertonMendes/roteiva-deploy',owner:{id:33728924},default_branch:'master'};
const source={id:1422595328,full_name:'EwertonMendes/roteiva-web',owner:{id:33728924},default_branch:'master',private:true};
const who={id:33728924};
const base={repo,source};
const specs=[
  [workerRun,'web-cloudflare-direct-dev.yml',31,'Roteiva Web direct Cloudflare DEV pilot','Publish sealed Cloudflare Web DEV',
    'Guard, publish and verify the approved DEV Worker from host-sealed bytes','ROTEIVA_WEB_CLOUDFLARE_DEV_V1 '+sourceSha+' '+core+' '+uuid],
  [firebaseRun,'firebase-release.yml',32,'DEV | Direct Firebase publish-hosting','Publish exact Firebase DEV from isolated stage (trusted WIF)',
    'Publish only the canonical DEV Hosting site, then verify app and Storybook bytes',
    'ROTEIVA_WEB_FIREBASE_DEV_V1 '+sourceSha+' '+core+' '+fdigest+'\nROTEIVA_WEB_FIREBASE_DEV_HOSTING_V1 '+sourceSha+' 1797181246736000 '+version+' 1797104107202000 ae544d2ba1534a0c '+fdigest],
  ['103','web-cloudflare-dev-live-readback.yml',33,'Read active Cloudflare Web DEV release','Read active Cloudflare Web DEV release (no writes)',
    'Verify exact live DEV Worker version and binding after publication','ROTEIVA_WEB_CLOUDFLARE_DEV_OBSERVED_V1 '+sourceSha+' '+core+' '+uuid],
  ['104','firebase-release.yml',32,'DEV | Observe exact Firebase DEV Hosting','Observe exact live Firebase DEV Hosting (trusted WIF)',
    'Read the active canonical Firebase DEV Hosting version without writes','ROTEIVA_WEB_FIREBASE_DEV_OBSERVED_V1 '+sourceSha+' '+core+' '+firebaseRun+' 1797181246736000 '+version+' '+fdigest],
];

function fixture(){
  const github={'':base.repo,'/branches/master':{commit:{sha:controllerSha}}}, logs={}, bodies={};
  const when=Date.parse('2026-12-13T14:00:00Z');
  const date=(minutes)=>new Date(when+minutes*60000).toISOString();
  github['/contents/.github/workflows/web-cloudflare-direct-dev.yml?ref='+historical]={sha:'f5abc59b9999f21fdd891b37be4f01dcb1bc6ce5'};
  github['/contents/.github/workflows/firebase-release.yml?ref='+historical]={sha:'65ffa3558c1fce9c068ba7b51e0f316a916bc960'};
  let i=0;
  for(const [id,file,wid,title,name,step,log] of specs){
    github['/actions/workflows/'+file]={id:wid,path:'.github/workflows/'+file,state:'active'};
    const prefix='/actions/runs/'+id;
    const head=i<2?historical:controllerSha;
    github[prefix]={id:Number(id),workflow_id:wid,head_sha:head,head_branch:'master',event:'workflow_dispatch',
      actor:who,triggering_actor:who,repository:repo,head_repository:repo,status:'completed',conclusion:'success',
      display_title:title,run_attempt:1};
    const job={id:900+i,name,head_sha:head,run_attempt:1,status:'completed',conclusion:'success',
      started_at:date(i),completed_at:date(i+1),steps:[{name:step,status:'completed',conclusion:'success'}]};
    github[prefix+'/attempts/1/jobs?per_page=100']={total_count:1,jobs:[job]};
    github[prefix+'/artifacts?per_page=1']={total_count:0};
    logs[job.id]=log;
    i++;
  }
  const hosting='https://roteiva-web-dev.web.app', api='https://roteiva-api-dev.roteiva-dev.workers.dev';
  bodies[hosting+'/roteiva-build.json']={environment:'dev',projectId:'roteiva-web-dev',sha:sourceSha,
    mode:'firebase',apiOrigin:api};
  bodies[hosting+'/storybook/roteiva-storybook.json']={environment:'dev',sha:sourceSha,stories:99};
  bodies[api+'/health']={status:'ok',environment:'dev'};
  return {github,logs,bodies, args:{sourceSha,controllerSha,workerRun,firebaseRun,workerReadRun:'103',
    firebaseReadRun:'104',now:when+6*60000,api:async path=>github[path],
    sourceApi:async path=>({'':base.source,'/branches/master':{commit:{sha:sourceSha}}})[path],
    logs:async id=>logs[id],publicGet:async url=>bodies[url]}};
}
test('accepts only matching fresh exact controlled dual-provider live evidence',async()=>{
  const f=fixture();
  assert.deepEqual(await verifyWebDevAcceptance(f.args),{sourceSha,core,firebaseRun,workerVersion:uuid});
});
test('legacy Firebase digest alone or an out-of-band Hosting release is insufficient',async()=>{
  let f=fixture(); f.logs[901]=f.logs[901].split('\n')[0];
  await assert.rejects(()=>verifyWebDevAcceptance(f.args),/HOSTING_V1/);
  f=fixture(); f.logs[903]=f.logs[903].replace(version,'other');
  await assert.rejects(()=>verifyWebDevAcceptance(f.args),/Live Hosting moved/);
});
test('rejects old or wrong-controller work, additional artifact or ambiguous output',async()=>{
  let f=fixture(); f.args.now+=16*60*1000;
  await assert.rejects(()=>verifyWebDevAcceptance(f.args),/within 15 minutes/);
  f=fixture();f.github['/actions/runs/'+firebaseRun+''].head_sha='9'.repeat(40);
  await assert.rejects(()=>verifyWebDevAcceptance(f.args),/stale/);
  f=fixture();f.github['/actions/runs/'+firebaseRun+'/artifacts?per_page=1'].total_count=1;
  await assert.rejects(()=>verifyWebDevAcceptance(f.args),/cannot use GitHub artifact/);
  f=fixture();f.logs[900]+='\n'+f.logs[900];
  await assert.rejects(()=>verifyWebDevAcceptance(f.args),/Expected one/);
});
test('rejects mismatched live Cloudflare Worker, public Firebase build, source movement and skipped smoke',async()=>{
  let f=fixture();f.logs[902]=f.logs[902].replace(uuid,'12345678-0000-0000-1234-000000000aaa');
  await assert.rejects(()=>verifyWebDevAcceptance(f.args),/Live Worker moved/);
  f=fixture();f.bodies['https://roteiva-web-dev.web.app/roteiva-build.json'].sha='d'.repeat(40);
  await assert.rejects(()=>verifyWebDevAcceptance(f.args),/Canonical DEV Hosting identity/);
  f=fixture();const original=f.args.sourceApi;let calls=0;
  f.args.sourceApi=async path=>path==='/branches/master'&&++calls===2?{commit:{sha:'d'.repeat(40)}}:original(path);
  await assert.rejects(()=>verifyWebDevAcceptance(f.args),/Private release source moved/);
  f=fixture();f.github['/actions/runs/'+firebaseRun+'/attempts/1/jobs?per_page=100'].jobs[0].steps[0].conclusion='skipped';
  await assert.rejects(()=>verifyWebDevAcceptance(f.args),/verification step did not succeed/);
});
