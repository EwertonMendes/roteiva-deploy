import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dockerArgs, IMAGE, isolateDiagnostic, PILOT, publicBuildEnv, readPublicBuildConfig, verifyPilotStage } from './prepare-web-dev-direct.mjs';
import { readCloudflareEnvironment, verifyCloudflareDevConfig, verifyCloudflareVersion, verifyPrivilegedTools, verifyQueueConsumerWorker } from './publish-web-cloudflare-direct-dev.mjs';

const id='12345678-1111-2222-3333-123456789abc';
const previous='12345678-1111-2222-3333-123456789aaa';
const db='4fa31040-0cde-45dc-8140-cd784b5463a0';
const account='71d7d72a003796ba12b6bf23d149916c';
const apiBase='https://roteiva-api-dev.roteiva-dev.workers.dev';
const firebase='AIza'+ 'A'.repeat(31);
const pure={DEV_FIREBASE_KEY:firebase, SOURCE_READ_TOKEN:'do-not-export',
  CLOUDFLARE_API_TOKEN:'do-not-export', ACTIONS_ID_TOKEN_REQUEST_TOKEN:'do-not-export',
  GITHUB_OUTPUT:'do-not-mount-secret-command',GITHUB_TOKEN:'do-not-export'};

test('offline container mounts only candidate and isolated cache; no inherited secrets',()=>{
  const args=dockerArgs({kind:'compile',cache:'/tmp/isolated-check/cache',data:'/tmp/isolated-check/source',
    uid:1001,gid:1001,env:pure});
  assert.ok(args.includes(IMAGE));assert.ok(args.includes('--network=none'));
  assert.ok(args.includes('--read-only'));assert.ok(args.includes('--security-opt=no-new-privileges'));assert.ok(args.includes('1001:1001'));
  const serialized=args.join(' ');
  assert.doesNotMatch(serialized,/do-not-|\/var\/run\/docker.sock|ID_TOKEN|GITHUB_OUTPUT|CLOUDFLARE_API_TOKEN/);
  assert.deepEqual(args.filter(x=>x.startsWith('type=bind')),[
    'type=bind,src=/tmp/isolated-check/cache,dst=/cache','type=bind,src=/tmp/isolated-check/source,dst=/stage']);
  assert.equal(publicBuildEnv(pure).VITE_FIREBASE_API_KEY,firebase);
});

test('bootstrap has only metadata and scripts disabled; reject root or invalid mounts',()=>{
  const settings={kind:'bootstrap',cache:'/tmp/isolated-check/cache',data:'/tmp/isolated-check/metadata',uid:1001,gid:1001};
  const args=dockerArgs(settings);
  assert.match(args.at(-1),/pnpm install --frozen-lockfile --ignore-scripts/);
  assert.match(args.at(-1),/npm ci --prefix api --ignore-scripts/);
  assert.doesNotMatch(args.join(' '),/\/source|github\.com|AIza|do-not-/);
  for(const x of [{uid:0},{data:'/tmp/dependent,target=inject'},{env:pure}])
    assert.throws(()=>dockerArgs({...settings,...x}));
});

test('host rejects staged alias or independently different digest',t=>{
  const root=mkdtempSync(join(tmpdir(),'web-stage-test-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  writeFileSync(join(root,'worker.js'),'export default {}');
  const receipt={sourceSha:PILOT.sha,core:{sha256:PILOT.core},storybook:{owner:'firebase-hosting',sha256:'a'.repeat(64)}};
  assert.equal(verifyPilotStage(root,PILOT.core,()=>receipt),receipt);
  assert.throws(()=>verifyPilotStage(root,'b'.repeat(64),()=>receipt),/Unexpected core receipt/);
  assert.throws(()=>verifyPilotStage(root,PILOT.core,()=>({...receipt,core:{sha256:'b'.repeat(64)}})),/core digest parity/);
  symlinkSync(join(root,'worker.js'),join(root,'alias.js'));
  assert.throws(()=>verifyPilotStage(root,PILOT.core,()=>receipt),/staged symbolic link/);
});

const env={CLOUDFLARE_ACCOUNT_ID:account,CLOUDFLARE_D1_DATABASE_ID:db,API_BASE_URL:apiBase};
const stage={name:'roteiva-api-dev',account_id:account,d1_databases:[{database_id:db,database_name:'roteiva-drive-dev',binding:'DB'}],
  workers_dev:true,preview_urls:false,vars:{ENVIRONMENT:'dev',FIREBASE_PROJECT_ID:'roteiva-web-dev'},triggers:{crons:['* * * * *']},
  queues:{producers:[{binding:'QUEUE',queue:'queue-dev'}],consumers:[{queue:'queue-dev',dead_letter_queue:'queue-dlq-dev',
    max_batch_size:1,max_batch_timeout:1,max_concurrency:1,max_retries:4}]}};
const message='roteiva-web-dev '+PILOT.sha+' '+PILOT.core;
const version={id, annotations:{'workers/message':message},
  resources:{bindings:[{name:'ENVIRONMENT',type:'plain_text',text:'dev'},
    {name:'FIREBASE_PROJECT_ID',type:'plain_text',text:'roteiva-web-dev'},
    {name:'DB',type:'d1',id:db},{name:'QUEUE',type:'queue',queue_name:'queue-dev'},
    {name:'ALLOWED_EXISTING_SECRET',type:'secret_text'}]}};

test('approved DEV config rejects project, route, preview and account drift',()=>{
  const cfg={main:'worker.js',env:{dev:stage}};
  assert.equal(verifyCloudflareDevConfig(cfg,env),stage);
  assert.throws(()=>verifyCloudflareDevConfig(cfg,{...env,CLOUDFLARE_ACCOUNT_ID:'wrong'}));
  for(const diff of [{preview_urls:true},{routes:['api.production.example/*']},{name:'roteiva-api-prod'}]){
    assert.throws(()=>verifyCloudflareDevConfig({...cfg,env:{dev:{...stage,...diff}}},env));
  }
});

test('post deployment requires tagged new exact version and no accidental binding',()=>{
  verifyCloudflareVersion({version,expected:stage,published:true,previous});
  assert.throws(()=>verifyCloudflareVersion({version,expected:stage,published:true,previous:id}),/prior Worker/);
  assert.throws(()=>verifyCloudflareVersion({version:{...version,annotations:{}},expected:stage,published:true,previous}),/approved SHA/);
  const extra={bindings:[...version.resources.bindings,{name:'OTHER',type:'r2_bucket',bucket_name:'foreign'}]};
  assert.throws(()=>verifyCloudflareVersion({version:{...version,resources:extra},expected:stage}),/unreviewed Worker binding/);
});

test('checks active single Worker, DEV settings, existing queue and cron readback; no mutation',async()=>{
  const queueId='a'.repeat(32); const relative=path=>path.split('/workers/scripts/roteiva-api-dev/')[1];
  const fake=async path=>{
    switch(relative(path)){
      case 'deployments':return {deployments:[{versions:[{percentage:100,version_id:id}]}]};
      case 'versions/'+id:return version;
      case 'subdomain':return {enabled:true,previews_enabled:false};
      case 'schedules':return {schedules:[{cron:'* * * * *'}]};
    }
    if(path.endsWith('/workers/domains?service=roteiva-api-dev'))return [];
    if(path.endsWith('/queues?name=queue-dev'))return [{queue_name:'queue-dev',queue_id:queueId}];
    if(path.endsWith('/queues?name=queue-dlq-dev'))return [{queue_name:'queue-dlq-dev',queue_id:'b'.repeat(32)}];
    if(path.endsWith('/queues/'+queueId+'/consumers'))return [{script:'roteiva-api-dev',dead_letter_queue:'queue-dlq-dev',
      settings:{batch_size:1,max_wait_time_ms:1000,max_concurrency:1,max_retries:4}}];
    assert.fail('Unexpected API read');
  };
  assert.equal(await readCloudflareEnvironment(fake,stage,{published:true,previous}),id);
  const bad=async path=>path.endsWith('/schedules')?{schedules:[]}:fake(path);
  await assert.rejects(()=>readCloudflareEnvironment(bad,stage),/cron triggers/);
});

test('an altered privileged guard cannot be treated as approved executable tooling', t=>{
  const root=mkdtempSync(join(tmpdir(),'web-guards-test-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  mkdirSync(join(root,'api','scripts'),{recursive:true});
  writeFileSync(join(root,'api','scripts','environment.mjs'),'unreviewed');
  assert.throws(()=>verifyPrivilegedTools(root),/independent controller review/);
});

test('allows only the existing core-hashed dist/.nojekyll marker, not other dot paths',t=>{
  const root=mkdtempSync(join(tmpdir(),'web-dot-test-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  mkdirSync(join(root,'dist'));
  writeFileSync(join(root,'dist','.nojekyll'),'');
  const receipt={sourceSha:PILOT.sha,core:{sha256:PILOT.core},storybook:{owner:'firebase-hosting',sha256:'c'.repeat(64)}};
  assert.equal(verifyPilotStage(root,PILOT.core,()=>receipt),receipt);
  writeFileSync(join(root,'dist','.env'),'UNSAFE');
  assert.throws(()=>verifyPilotStage(root,PILOT.core,()=>receipt),/staged core hidden path/);
});

test('reads exactly five public build keys privately and rejects extra masked fields',async()=>{
  const requests=[];
  const config=await readPublicBuildConfig(async path=>{
    requests.push(path);
    const name=path.split('/').at(-1);
    return {name,value:name==='FIREBASE_DEV_WEB_API_KEY'?firebase:'false'};
  });
  assert.equal(config.DEV_FIREBASE_KEY,firebase);
  assert.equal(requests.length,5);
  assert.ok(requests.every(p=>p.startsWith('/actions/variables/')));
  assert.deepEqual(await readPublicBuildConfig(()=>assert.fail('no API when explicit approved fallback'),
    JSON.stringify(config)),config);
  await assert.rejects(()=>readPublicBuildConfig(async()=>({}),JSON.stringify({...config,CLOUDFLARE_API_TOKEN:'x'})),
    /only the agreed public/);
});

test('offline preparation reports only trusted bounded phase codes and suppresses raw build text',()=>{
  assert.equal(isolateDiagnostic(31),'isolated pnpm install');
  assert.equal(isolateDiagnostic(34),'isolated API build');
  assert.equal(isolateDiagnostic(40),'isolated staged Wrangler dry run');
  assert.equal(isolateDiagnostic('untrusted stdout'),'isolated offline compile');
  const flags=dockerArgs({kind:'compile',cache:'/tmp/test/cache',data:'/tmp/test/source',uid:1001,gid:1001,env:pure});
  assert.match(flags.at(-1),/phase 33 pnpm build/);
  assert.match(flags.at(-1),/\/tmp\/roteiva-stage\.log 2>&1/);
});

test('only scoped XDG caches persist between metadata bootstrap and offline build',()=>{
  const common={cache:'/tmp/test/cache',uid:1001,gid:1001};
  const boot=dockerArgs({...common,kind:'bootstrap',data:'/tmp/test/metadata'});
  const offline=dockerArgs({...common,kind:'compile',data:'/tmp/test/source',env:pure});
  for(const args of [boot,offline]){
    assert.ok(args.includes('HOME=/tmp'));
    assert.ok(args.includes('XDG_CACHE_HOME=/cache/xdg-cache'));
    assert.ok(args.includes('XDG_DATA_HOME=/cache/xdg-data'));
  }
  assert.match(offline.at(-1),/pnpm install --frozen-lockfile --offline/);
  assert.equal(isolateDiagnostic(42),'isolated pnpm cached registry metadata');
  assert.equal(isolateDiagnostic(44),'isolated pnpm package integrity');
});

test('host reports only bounded stage/category plus core count and hashes on parity failure',t=>{
  const root=mkdtempSync(join(tmpdir(),'web-core-mismatch-test-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  writeFileSync(join(root,'secret-candidate-path.txt'),'test');
  assert.throws(()=>verifyPilotStage(root,PILOT.core,()=>({
    sourceSha:PILOT.sha,core:{files:186,sha256:'d'.repeat(64)},
  })),error=>/core digest parity.*files=186.*observed=d{64}.*expected=[a-f0-9]{64}/.test(error.message)&&
    !error.message.includes('secret-candidate-path'));
});

test('classifies the exact unapproved Storybook dot marker without printing paths',t=>{
  const root=mkdtempSync(join(tmpdir(),'web-storybook-hidden-test-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  mkdirSync(join(root,'dist','storybook'),{recursive:true});
  writeFileSync(join(root,'dist','storybook','.nojekyll'),'');
  assert.throws(()=>verifyPilotStage(root,PILOT.core,()=>assert.fail()),error=>
    /known dot marker not yet approved/.test(error.message)&&!error.message.includes('.nojekyll'));
});

test('Wrangler dry-run checks identical payload bytes in disposable scratch, never in the sealed stage',()=>{
  const args=dockerArgs({kind:'compile',cache:'/tmp/test/cache',data:'/tmp/test/source',uid:1001,gid:1001,env:pure});
  const command=args.at(-1);
  assert.match(command,/cmp release-output\/package\/api\/package-lock.json api\/package-lock.json/);
  assert.match(command,/mktemp -d \/tmp\/web-wrangler-check/);
  assert.match(command,/cp -a release-output\/package\/api "\$dry"/);
  assert.match(command,/\/stage\/api\/node_modules\/\.bin\/wrangler deploy worker\.js.*--dry-run/);
  assert.doesNotMatch(command,/cd release-output\/package\/api/);
});

test('live queue response supports script, backward script_name and rejects conflicting identities',()=>{
  for (const worker of [{script:'roteiva-api-dev'},{script_name:'roteiva-api-dev'},
    {script:'roteiva-api-dev',script_name:'roteiva-api-dev'}])
    assert.equal(verifyQueueConsumerWorker([worker]),worker);
  for(const input of [[],[{},{}],[{}],[{script:null}],[{script:'roteiva-api-prod'}],
    [{script:'roteiva-api-dev',script_name:'roteiva-api-prod'}],[{script:'other',script_name:'roteiva-api-dev'}]])
    assert.throws(()=>verifyQueueConsumerWorker(input),/existing queue consumer|approved existing DEV target/);
});
