import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

const owner = 'EwertonMendes';
const repo = owner + '/roteiva-deploy';
const repoId = '1469367994';
const dev = '71d7d72a003796ba12b6bf23d149916c';
const app = 'roteiva-api-dev';
const sha = /^[a-f0-9]{40}$/;

export function fixtureNames(nonce) {
  assert.match(nonce, /^[a-f0-9]{20}$/);
  const prefix = 'roteiva-ci-trigger-test-' + nonce;
  return {worker: prefix, queue: prefix + '-events', dlq: prefix + '-dlq'};
}

export async function verifyFixturePreflight({env, request = fetch}) {
  assert.equal(env.GITHUB_REPOSITORY, repo);
  assert.equal(env.GITHUB_REPOSITORY_ID, repoId);
  assert.equal(env.GITHUB_REF, 'refs/heads/master');
  assert.equal(env.GITHUB_ACTOR, owner);
  assert.equal(env.GITHUB_TRIGGERING_ACTOR, owner);
  assert.equal(env.GITHUB_EVENT_NAME, 'workflow_dispatch');
  assert.equal(env.GITHUB_RUN_ATTEMPT, '1');
  assert.match(env.GITHUB_SHA, sha);
  assert.equal(env.GITHUB_SHA, env.EXPECTED_CONTROLLER);
  assert.equal(env.CLOUDFLARE_ACCOUNT_ID, dev);
  const names = fixtureNames(env.FIXTURE_NONCE);

  async function get(url, key, statuses = [200]) {
    assert.ok(typeof key === 'string' && key.length > 0 && !/\s/.test(key));
    const res = await request(url, {
      method:'GET', redirect:'error', cache:'no-store', signal:AbortSignal.timeout(10000),
      headers:{Accept:'application/json',Authorization:'Bearer '+key},
    });
    assert.ok(statuses.includes(res.status),'Read-only endpoint denied or unavailable');
    return {status:res.status, body:await res.json()};
  }

  async function verifyCurrentMaster() {
    const gh = await get('https://api.github.com/repos/'+repo+'/git/ref/heads/master',env.GITHUB_TOKEN);
    assert.equal(gh.body.object?.type,'commit');
    assert.equal(gh.body.object?.sha,env.EXPECTED_CONTROLLER);
  }

  await verifyCurrentMaster();
  const base = 'https://api.cloudflare.com/client/v4/accounts/' + dev;
  const script = base+'/workers/scripts/';
  const cf = (url, states) => get(url,env.CLOUDFLARE_API_TOKEN,states);

  // A successful canonical read in the same account distinguishes a tolerated
  // name-not-found from a failed token or a role without script-read access.
  const active = await cf(script+app+'/deployments');
  assert.equal(active.body.success,true);
  const versions = active.body.result?.deployments?.[0]?.versions;
  assert.ok(versions?.length===1 && versions[0].percentage===100);
  assert.match(versions[0].version_id,/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/);

  const candidate = await cf(script+names.worker+'/settings',[404]);
  assert.equal(candidate.body.success,false);
  assert.ok(candidate.body.errors?.length>0, 'Not-found must be a Cloudflare response');
  for (const name of [names.queue,names.dlq]) {
    const queue = await cf(base+'/queues?name='+name);
    assert.equal(queue.body.success,true);
    assert.deepEqual(queue.body.result,[]);
    assert.ok((queue.body.result_info?.total_count??0)===0);
    assert.ok((queue.body.result_info?.total_pages??1)<=1);
  }
  const repeat = await cf(script+app+'/deployments');
  assert.equal(repeat.body.success,true);
  assert.deepEqual(repeat.body.result?.deployments?.[0]?.versions,versions);
  await verifyCurrentMaster();
  return {schema:1,target:'dev',controllerSha:env.EXPECTED_CONTROLLER,names,
    existingAppVersion:versions[0].version_id,observed:'read-only-preflight-no-write-permission-claimed'};
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  try {
    console.log('ROTEIVA_CF_TRIGGER_FIXTURE_PREFLIGHT_V1 '+JSON.stringify(await verifyFixturePreflight({env:process.env})));
  } catch {
    console.error('Fixture preflight did not prove exact DEV scope, absence or read permission. No writes were attempted.');
    process.exitCode=1;
  }
}
