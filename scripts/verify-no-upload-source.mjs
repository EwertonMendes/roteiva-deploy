import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { verifySource } from './verify-source.mjs';

const SOURCE = 'EwertonMendes/roteiva-web';
const OWNER_ID = 33_728_924;
const SOURCE_ID = 1_422_595_328;
const WORKFLOW = 'release-no-upload-rehearsal.yml';
const PATH = '.github/workflows/' + WORKFLOW;
// Pin the exact reviewed workflow proposed in Web #351. Review changes separately.
const WORKFLOW_BLOB = '2accdd93c56bda0f1692518e1ddbccac4d2fde18';
const SHA = /^[0-9a-f]{40}$/;
const RUN_ID = /^[1-9][0-9]{0,14}$/;

export function readDigest(logs) {
  assert.ok(typeof logs === 'string' && Buffer.byteLength(logs) <= 16 * 1024 * 1024,
    'Unavailable or oversized verification job log');
  const markers = logs.replace(/\r\n?/g, '\n').split('\n').filter(line =>
    /^(?:\d{4}-\d{2}-\d{2}T[\d:.]+Z )?Verified dev core digest: /.test(line));
  assert.equal(markers.length, 1, 'Expected exactly one DEV core digest marker');
  const match = /^.*Verified dev core digest: ([0-9a-f]{64})$/.exec(markers[0]);
  assert.ok(match, 'Invalid DEV core digest marker');
  return match[1];
}

export async function verifyNoUploadDryReceipt({ api, jobLogs, requestedSha, rehearsalRunId,
  verifyReleaseSource = verifySource }) {
  assert.match(requestedSha, SHA, 'Supply the exact master SHA');
  assert.match(rehearsalRunId, RUN_ID, 'Supply the source rehearsal run ID');
  const checked = await verifyReleaseSource({ api, requestedSha });
  assert.equal(checked.sha, requestedSha);
  assert.equal(checked.privateSource, true, 'Expected private source');
  const metadata = await api('/actions/workflows/' + WORKFLOW);
  assert.equal(metadata.path, PATH);
  assert.equal(metadata.state, 'active');
  assert.ok(Number.isSafeInteger(metadata.id));
  const file = await api('/contents/' + PATH + '?ref=' + requestedSha);
  assert.equal(file.sha, WORKFLOW_BLOB, 'The source rehearsal workflow requires independent review');

  const runPath = '/actions/runs/' + rehearsalRunId;
  const run = await api(runPath);
  assert.ok(run.id === Number(rehearsalRunId) && run.workflow_id === metadata.id &&
    run.repository?.id === SOURCE_ID && run.head_repository?.id === SOURCE_ID &&
    run.actor?.id === OWNER_ID && run.triggering_actor?.id === OWNER_ID &&
    run.head_branch === 'master' && run.head_sha === requestedSha &&
    run.event === 'workflow_dispatch' && run.display_title === 'No-upload rehearsal (dev)' &&
    run.status === 'completed' && run.conclusion === 'success' &&
    Number.isSafeInteger(run.run_attempt) && run.run_attempt > 0,
  'Expected a successful owner-dispatched DEV rehearsal for exact master');

  const attempt = run.run_attempt;
  const result = await api(runPath + '/attempts/' + attempt + '/jobs?per_page=100');
  const [job] = result.jobs ?? [];
  assert.ok(result.total_count === 1 && result.jobs.length === 1 &&
    job.name === 'compare' && job.status === 'completed' && job.conclusion === 'success' &&
    Number.isSafeInteger(job.id) && job.id > 0, 'Missing trusted comparison job');
  for (const name of ['Verify exact reviewed source', 'Validate packaging and provider assertions',
    'Build twice and verify both provider manifests without publishing']) {
    const matched = job.steps?.filter(step => step.name === name);
    assert.ok(matched?.length === 1 && matched[0].status === 'completed' &&
      matched[0].conclusion === 'success', 'Missing successful source rehearsal step: ' + name);
  }
  const artifacts = await api(runPath + '/artifacts?per_page=1');
  assert.equal(artifacts.total_count, 0, 'Rehearsal must not upload GitHub artifacts');

  const coreSha256 = readDigest(await jobLogs(job.id));
  const after = await api(runPath);
  assert.equal(after.run_attempt, attempt, 'Source rehearsal was re-run during verification');
  assert.equal(after.conclusion, 'success');
  const master = await api('/branches/master');
  assert.equal(master.commit?.sha, requestedSha, 'Source master changed during verification');
  return { mode: 'dry-source-verification', target: 'dev', SHA: requestedSha, coreSha256,
    sourceGateRun: checked.gateRun, rehearsalRun: run.id, rehearsalAttempt: attempt };
}

async function run() {
  const token = process.env.SOURCE_READ_TOKEN;
  assert.ok(token, 'SOURCE_READ_TOKEN is missing from the protected environment');
  const repoPath = '/repos/' + SOURCE;
  const api = async path => {
    const response = await fetch('https://api.github.com' + repoPath + path, {
      redirect: 'error', signal: AbortSignal.timeout(20_000),
      headers: { Authorization: 'Bearer ' + token, Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28' },
    });
    assert.ok(response.ok, 'GitHub source verification failed (HTTP ' + response.status + ')');
    return response.json();
  };
  const jobLogs = id => {
    // Do not print private logs or stderr. gh handles GitHub's short-lived log redirect.
    const response = spawnSync('gh', ['api', repoPath + '/actions/jobs/' + id + '/logs'], {
      env: { PATH: process.env.PATH, GH_TOKEN: token, GH_HOST: 'github.com', GH_PROMPT_DISABLED: '1' },
      encoding: 'utf8', timeout: 25_000, maxBuffer: 16 * 1024 * 1024,
    });
    assert.equal(response.status, 0, 'Could not read private source comparison log');
    return response.stdout;
  };
  const result = await verifyNoUploadDryReceipt({ api, jobLogs, requestedSha: process.env.RELEASE_SHA,
    rehearsalRunId: process.env.REHEARSAL_RUN_ID });
  console.log(JSON.stringify(result));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  run().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
