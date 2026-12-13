import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { GATE_WORKFLOW_PATH, INTEGRATED_GATE_JOB, isIntegratedGateWorkflow, isChecksOnlyGateWorkflow } from './verify-source.mjs';

const SOURCE = 'EwertonMendes/roteiva-web';
const OWNER_ID = 33_728_924;
const SOURCE_ID = 1_422_595_328;
const WORKFLOW = 'release-no-upload-rehearsal.yml';
const PATH = '.github/workflows/' + WORKFLOW;
// Pin the exact reviewed workflow proposed in Web #351. Review changes separately.
const WORKFLOW_BLOB = '957153d63d0794bef6274dcd909641992a54cd93';
const SHA = /^[0-9a-f]{40}$/;
const RUN_ID = /^[1-9][0-9]{0,14}$/;

const validTarget = target => target === 'dev' || target === 'prod';

export function readDigest(logs, requestedSha, target = 'dev') {
  assert.ok(validTarget(target), 'Invalid rehearsal target');
  assert.ok(typeof logs === 'string' && Buffer.byteLength(logs) <= 16 * 1024 * 1024,
    'Unavailable or oversized verification job log');
  const markers = logs.replace(/\r\n?/g, '\n').split('\n').filter(line =>
    /^(?:\d{4}-\d{2}-\d{2}T[\d:.]+Z )?ROTEIVA_NO_UPLOAD_DRY_V1 /.test(line));
  assert.equal(markers.length, 1, 'Expected exactly one core digest marker');
  const match = /^(?:\d{4}-\d{2}-\d{2}T[\d:.]+Z )?ROTEIVA_NO_UPLOAD_DRY_V1 (dev|prod) ([0-9a-f]{40}) ([0-9a-f]{64})$/.exec(markers[0]);
  assert.ok(match && match[1] === target && match[2] === requestedSha, 'Invalid core digest envelope');
  return match[3];
}

async function verifyMergedPrivateMaster(api, sha) {
  const repo = await api('');
  assert.ok(repo.id === SOURCE_ID && repo.full_name === SOURCE && repo.owner?.id === OWNER_ID &&
    repo.private === true && repo.default_branch === 'master', 'Unexpected private source');
  const master = await api('/branches/master');
  assert.equal(master.commit?.sha, sha, 'Requested SHA is not current master');
  const prs = await api('/commits/' + sha + '/pulls?per_page=30');
  const eligible = pr => pr.merge_commit_sha === sha && pr.base?.ref === 'master' &&
    pr.base?.repo?.id === SOURCE_ID && pr.head?.repo?.id === SOURCE_ID;
  const related = prs.find(eligible);
  assert.ok(Number.isSafeInteger(related?.number), 'No merged same-repository source PR');
  const pr = await api('/pulls/' + related.number);
  assert.ok(eligible(pr) && pr.merged === true && pr.merged_by?.id === OWNER_ID,
    'The source PR does not match the approved merge policy');
  const gate = await api('/contents/' + GATE_WORKFLOW_PATH + '?ref=' + sha);
  assert.ok(isIntegratedGateWorkflow(gate.sha) || isChecksOnlyGateWorkflow(gate.sha),
    'The reusable source quality workflow requires independent review');
  return isChecksOnlyGateWorkflow(gate.sha);
}

export async function verifyNoUploadDryReceipt({ api, jobLogs, requestedSha, rehearsalRunId, target = 'dev' }) {
  assert.ok(validTarget(target), 'Invalid rehearsal target');
  assert.match(requestedSha, SHA, 'Supply the exact master SHA');
  assert.match(rehearsalRunId, RUN_ID, 'Supply the source rehearsal run ID');
  const checksOnly = await verifyMergedPrivateMaster(api, requestedSha);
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
    run.event === 'workflow_dispatch' && run.display_title === 'No-upload rehearsal (' + target + ')' &&
    run.status === 'completed' && run.conclusion === 'success' &&
    Number.isSafeInteger(run.run_attempt) && run.run_attempt > 0,
  'Expected a successful owner-dispatched ' + target.toUpperCase() + ' rehearsal for exact master');

  const attempt = run.run_attempt;
  const result = await api(runPath + '/attempts/' + attempt + '/jobs?per_page=100');
  assert.ok(result.total_count === 2 && result.jobs?.length === 2, 'Expected two reviewed source jobs');
  const requiredJob = name => {
    const matches = result.jobs.filter(job => job.name === name);
    const job = matches[0];
    assert.ok(matches.length === 1 && job.status === 'completed' && job.conclusion === 'success' &&
      Number.isSafeInteger(job.id) && job.id > 0, 'Missing trusted source job: ' + name);
    return job;
  };
  const stepStatus = (job, name, expected) => {
    const matched = job.steps?.filter(step => step.name === name);
    assert.ok(matched?.length === 1 && matched[0].status === 'completed' &&
      matched[0].conclusion === expected, 'Unexpected source rehearsal step result: ' + name);
  };
  const baseline = requiredJob('Reviewed source quality without packaging / ' + INTEGRATED_GATE_JOB);
  const scopeStep=checksOnly ? 'Verify source and select scoped local build checks' : 'Verify source and select allowed artifact targets';
  for (const name of [scopeStep, 'Type checks and isolated D1 migration rehearsal',
    'Isolated Firestore and essential browser smoke', 'Validate both builds when no release is authorized']) {
    stepStatus(baseline, name, 'success');
  }
  const legacySteps=['Build and seal the checked revision', 'Store immutable DEV artifact (private source)',
    'Store immutable PROD artifact (private source)'];
  if(checksOnly) {
    stepStatus(baseline, 'Compile and check provider configuration locally (no archive or upload)', 'skipped');
    stepStatus(baseline, 'Remove validation-only staging after checks', 'success');
    assert.ok(!baseline.steps.some(step=>legacySteps.includes(step.name)), 'Checks-only rehearsal included a legacy packaging step');
  } else {
    for (const name of legacySteps) stepStatus(baseline, name, 'skipped');
  }

  const job = requiredJob('compare');
  assert.notEqual(job.id, baseline.id);
  for (const name of ['Verify exact reviewed source', 'Validate packaging and provider assertions',
    'Build twice and verify both provider manifests without publishing']) stepStatus(job, name, 'success');
  const artifacts = await api(runPath + '/artifacts?per_page=1');
  assert.equal(artifacts.total_count, 0, 'Rehearsal must not upload GitHub artifacts');

  const coreSha256 = readDigest(await jobLogs(job.id), requestedSha, target);
  const after = await api(runPath);
  assert.equal(after.run_attempt, attempt, 'Source rehearsal was re-run during verification');
  assert.equal(after.conclusion, 'success');
  const master = await api('/branches/master');
  assert.equal(master.commit?.sha, requestedSha, 'Source master changed during verification');
  return { mode: 'dry-source-verification', target, SHA: requestedSha, coreSha256,
    sourceQualityJob: baseline.id, rehearsalRun: run.id, rehearsalAttempt: attempt };
}

export function capturePrivateComparisonLog({ id, token, capture = spawnSync }) {
  assert.ok(Number.isSafeInteger(id) && id > 0, 'Invalid comparison job ID');
  // GitHub runner logs can contain ANSI sequences. Permit capture in a bounded pipe only.
  // Neither stdout nor stderr is sent to the terminal; readDigest accepts only the exact envelope.
  const response = capture('gh', ['api', '--allow-escape-sequences',
    '/repos/' + SOURCE + '/actions/jobs/' + id + '/logs'], {
    env: { PATH: process.env.PATH, GH_TOKEN: token, GH_HOST: 'github.com', GH_PROMPT_DISABLED: '1' },
    encoding: 'utf8', timeout: 25_000, maxBuffer: 16 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'],
  });
  assert.equal(response.status, 0, 'Could not read private source comparison log');
  return response.stdout;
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
  const jobLogs = id => capturePrivateComparisonLog({ id, token });
  const result = await verifyNoUploadDryReceipt({ api, jobLogs, requestedSha: process.env.RELEASE_SHA,
    rehearsalRunId: process.env.REHEARSAL_RUN_ID, target: process.env.RELEASE_TARGET ?? 'dev' });
  console.log(JSON.stringify(result));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  run().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
