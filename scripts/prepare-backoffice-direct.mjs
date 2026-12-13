import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {appendFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync} from 'node:fs';
import {join, relative} from 'node:path';
import {pathToFileURL} from 'node:url';
import {verifyManifest} from './verify-backoffice-release.mjs';

const SOURCE = 'EwertonMendes/roteiva-backoffice';
const SOURCE_ID = 1476869792;
const OWNER_ID = 33728924;
const WORKFLOW_ID = 434837842;
const WORKFLOW_PATH = '.github/workflows/ci.yml';
const DIRECT_CI_BLOBS = new Set(['64e3f2ca2953b1a8e99e0c5ffcb8bdaf0b69dd45']);
const CONTROLS = '387146fb3009da5d2fca859cc63c373cc67700b981b4b9d3837440c7140012d8';
export const NPM_CONFIG_FLAGS = Object.freeze(['--userconfig=/dev/null', '--globalconfig=/tmp/roteiva-global-empty.npmrc']);
const IMAGE = 'node:22-bookworm@sha256:a9d1a8d55c021ed343f07bf360b214da01a663c00e1ea1ab925e64b296611a31';
const shaPattern = /^[a-f0-9]{40}$/;
const numberPattern = /^[1-9][0-9]*$/;
const digestPattern = /^sha256:[a-f0-9]{64}$/;
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const controls = ['package-lock.json', 'package.json', 'wrangler.jsonc'].sort((a, b) => a.localeCompare(b));
const check = (ok, message) => { if (!ok) throw new Error(message); };
const githubRoot = 'https://api.github.com/repos/' + SOURCE;

export function gitApi(token, {request = fetch, sleep = ms => new Promise(resolve => setTimeout(resolve, ms))} = {}) {
  check(token, 'Protected source read credential unavailable');
  return async path => {
    for (let attempt = 0; attempt < 3; attempt++) {
      let response;
      try {
        response = await request(githubRoot + path, {
          headers: {Accept: 'application/vnd.github+json', Authorization: 'Bearer ' + token, Connection: 'close'},
          redirect: 'error',
          signal: AbortSignal.timeout(12_000),
        });
      } catch (error) {
        const transportCode = error?.cause?.code;
        const retryable = error?.name === 'TimeoutError' || ['ECONNRESET','ETIMEDOUT','EAI_AGAIN','UND_ERR_CONNECT_TIMEOUT','UND_ERR_SOCKET','UND_ERR_HEADERS_TIMEOUT'].includes(transportCode);
        if (!retryable || attempt === 2) {
          throw Error('GitHub source transport unavailable (' + (retryable ? 'temporary network' : 'fetch rejected') + ')');
        }
        await sleep(400 * (attempt + 1));
        continue;
      }
      if ([502, 503, 504].includes(response.status) && attempt < 2) {
        await response.body?.cancel();
        await sleep(400 * (attempt + 1));
        continue;
      }
      check(response.ok, 'GitHub source verification failed: HTTP ' + response.status);
      return response.json();
    }
  };
}

async function verifySourceRef(api, sha, prNumber) {
  const source = await api('');
  check(source.id === SOURCE_ID && source.full_name === SOURCE && source.private === true &&
    source.owner?.id === OWNER_ID && source.default_branch === 'master', 'Unexpected private Backoffice source');
  if (prNumber) {
    const pr = await api('/pulls/' + prNumber);
    check(pr.state === 'open' && pr.base?.ref === 'master' &&
      pr.head?.repo?.id === SOURCE_ID && pr.base?.repo?.id === SOURCE_ID && pr.head?.sha === sha,
    'Backoffice PR ref mismatch');
    return pr.head.ref;
  }
  const master = await api('/branches/master');
  check(master.commit?.sha === sha, 'Backoffice SHA is not current master');
  const prs = await api('/commits/' + sha + '/pulls?per_page=30');
  const related = prs.find(p => p.merge_commit_sha === sha && p.base?.ref === 'master' &&
    p.head?.repo?.id === SOURCE_ID && p.base?.repo?.id === SOURCE_ID);
  check(related, 'No merged same-repository Backoffice PR');
  const pr = await api('/pulls/' + related.number);
  check(pr.merged === true && pr.merged_by?.id === OWNER_ID && pr.merge_commit_sha === sha, 'Backoffice merge policy mismatch');
  return 'master';
}

export async function verifySourceRun({api, sha, target, runId, prNumber = ''}) {
  check(shaPattern.test(sha ?? '') && ['dev', 'prod'].includes(target) && numberPattern.test(String(runId)),
    'Invalid Backoffice source selector');
  check(!prNumber || target === 'dev' && numberPattern.test(String(prNumber)), 'PR releases are DEV-only');
  const branch = await verifySourceRef(api, sha, prNumber);
  const workflow = await api('/actions/workflows/' + WORKFLOW_ID);
  check(workflow.id === WORKFLOW_ID && workflow.path === WORKFLOW_PATH && workflow.state === 'active', 'Unexpected CI workflow');
  const blob = await api('/contents/' + WORKFLOW_PATH + '?ref=' + sha);
  check(DIRECT_CI_BLOBS.has(blob.sha), 'No approved artifact-free CI at this Backoffice SHA');
  const run = await api('/actions/runs/' + runId);
  check(run.id === Number(runId) && run.workflow_id === WORKFLOW_ID && run.head_sha === sha &&
    run.head_branch === branch && run.event === (prNumber ? 'pull_request' : 'push') &&
    run.repository?.id === SOURCE_ID && run.head_repository?.id === SOURCE_ID &&
    run.status === 'completed' && run.conclusion === 'success' && numberPattern.test(String(run.run_attempt)),
  'Backoffice CI provenance or conclusion mismatch');
  const jobs = await api('/actions/runs/' + runId + '/jobs?filter=latest&per_page=100');
  const validate = jobs.jobs?.filter(job => job.name === 'validate') ?? [];
  check(validate.length === 1 && validate[0].status === 'completed' && validate[0].conclusion === 'success' &&
    validate[0].run_attempt === run.run_attempt && validate[0].head_sha === sha,
  'Required validation job did not succeed on this SHA and attempt');
  await verifySourceRef(api, sha, prNumber);
  return {sha, target, runId: String(runId), attempt: String(run.run_attempt)};
}

export async function selectDirectDev(api) {
  const sha = (await api('/branches/master')).commit?.sha;
  check(shaPattern.test(sha ?? ''), 'Invalid Backoffice master SHA');
  const blob = await api('/contents/' + WORKFLOW_PATH + '?ref=' + sha);
  if (!DIRECT_CI_BLOBS.has(blob.sha)) return null;
  const runs = await api('/actions/workflows/' + WORKFLOW_ID + '/runs?branch=master&event=push&head_sha=' + sha + '&per_page=10');
  const run = runs.workflow_runs?.find(r => r.head_sha === sha && r.head_branch === 'master' && r.event === 'push');
  if (!run || run.status !== 'completed' || run.conclusion !== 'success') return null;
  return verifySourceRun({api, sha, target: 'dev', runId: run.id});
}

export function directBindings(receipt) {
  check(receipt.transport === 'direct' && numberPattern.test(String(receipt.runId)) && digestPattern.test(receipt.buildDigest ?? ''),
    'Invalid direct build receipt');
  return {BACKOFFICE_BUILD_RUN_ID: String(receipt.runId), BACKOFFICE_BUILD_DIGEST: receipt.buildDigest};
}

export function releaseBindings(receipt) {
  if (receipt.transport === 'direct') return directBindings(receipt);
  check(!receipt.transport && Number.isSafeInteger(receipt.artifactId) && receipt.artifactId > 0 &&
    digestPattern.test(receipt.zipDigest ?? ''), 'Invalid artifact receipt');
  return {BACKOFFICE_ARTIFACT_ID: String(receipt.artifactId), BACKOFFICE_ARTIFACT_DIGEST: receipt.zipDigest};
}

function regular(path, limit) {
  const st = lstatSync(path);
  check(st.isFile() && !st.isSymbolicLink() && st.size <= limit, 'Invalid Backoffice build file');
  return readFileSync(path);
}

export function readBuild(directory, receipt) {
  const files = new Map();
  let bytes = 0;
  function walk(path) {
    const st = lstatSync(path);
    check(st.isDirectory() && !st.isSymbolicLink(), 'Invalid Backoffice build directory');
    for (const name of readdirSync(path)) {
      const child = join(path, name), rel = relative(directory, child);
      if (rel === 'manifest.json') continue;
      const info = lstatSync(child);
      if (info.isDirectory() && !info.isSymbolicLink()) { walk(child); continue; }
      const data = regular(child, 10_000_000);
      bytes += data.length;
      check(files.size < 499 && bytes <= 50_000_000, 'Backoffice built output exceeds limit');
      files.set(rel, data);
    }
  }
  walk(directory);
  const manifest = JSON.parse(regular(join(directory, 'manifest.json'), 200_000));
  const observed = [...files].map(([path, data]) => ({path, size: data.length, sha256: digest(data)}));
  const fingerprint = verifyManifest(manifest, observed, receipt);
  check(fingerprint === CONTROLS, 'Backoffice package, dependency lock or Wrangler config requires controller review');
  const payload = [...files].filter(([path]) => path === 'worker.js' || path.startsWith('dist/'));
  const buildDigest = 'sha256:' + digest(JSON.stringify(payload.map(([path, data]) => [path, digest(data)])
    .sort((a, b) => a[0].localeCompare(b[0]))));
  return {payload, buildDigest, controlFingerprint: fingerprint};
}

function controlDigest(path) {
  return digest(JSON.stringify(controls.map(name => [name, digest(regular(join(path, name), 10_000_000))])));
}

function privateRun(command, args, options, stage) {
  try {
    return execFileSync(command, args, {...options, stdio: ['ignore', 'pipe', 'pipe'],
      encoding: 'utf8', timeout: 240_000, maxBuffer: 6_000_000}).trim();
  } catch {
    throw new Error('Private Backoffice ' + stage + ' failed; source/build output was suppressed');
  }
}

function checkout(path, sha, token) {
  const env = {PATH: process.env.PATH, HOME: path, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_TERMINAL_PROMPT: '0'};
  privateRun('git', ['init', '--quiet', path], {env}, 'checkout initialization');
  const auth = Buffer.from('x-access-token:' + token).toString('base64');
  privateRun('git', ['fetch', '--quiet', '--no-tags', '--depth=1', 'https://github.com/' + SOURCE + '.git', sha],
    {cwd: path, env: {...env, GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'http.https://github.com/.extraheader',
      GIT_CONFIG_VALUE_0: 'AUTHORIZATION: basic ' + auth}}, 'source fetch');
  privateRun('git', ['checkout', '--quiet', '--detach', sha], {cwd: path, env}, 'checkout');
  check(privateRun('git', ['rev-parse', 'HEAD'], {cwd: path, env}, 'revision check') === sha, 'Private checkout SHA mismatch');
}

export function validateRegistryLock(lock) {
  check(lock?.lockfileVersion === 3 && lock.packages && Object.hasOwn(lock.packages, ''), 'Invalid reviewed Backoffice dependency lock');
  for (const [name, entry] of Object.entries(lock.packages)) {
    if (name === '') continue;
    let url;
    try { url = new URL(entry.resolved); } catch { throw Error('Backoffice dependency lacks reviewed registry origin'); }
    check(url.origin === 'https://registry.npmjs.org' && !url.username && !url.password &&
      !url.search && !url.hash && /^sha512-[a-zA-Z0-9+/]+={0,2}$/.test(entry.integrity ?? '') && entry.link !== true,
    'Backoffice dependency is not an integrity-pinned npm registry file');
  }
}

function compile(path, receipt) {
  try {
    lstatSync(join(path, '.npmrc'));
    throw Error('Project npm configuration requires independent controller review');
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  validateRegistryLock(JSON.parse(regular(join(path, 'package-lock.json'), 10_000_000)));
  const common = ['run', '--rm', '--user', process.getuid() + ':' + process.getgid(), '--cap-drop=ALL',
    '--security-opt=no-new-privileges', '--mount', 'type=bind,src=' + path + ',dst=/source', '--workdir', '/source',
    '--env', 'HOME=/tmp', '--env', 'CI=true', '--env', 'WRANGLER_SEND_METRICS=false',
    '--env', 'GITHUB_REPOSITORY=' + SOURCE, '--env', 'GITHUB_REPOSITORY_ID=' + SOURCE_ID, '--env', 'SOURCE_SHA=' + receipt.sha];
  const options = {env: {PATH: process.env.PATH, HOME: process.env.HOME}};
  privateRun('docker', [...common, IMAGE, 'npm', 'ci', '--ignore-scripts', '--no-audit', '--no-fund',
    '--registry=https://registry.npmjs.org', ...NPM_CONFIG_FLAGS], options, 'dependency install');
  const targets = receipt.target === 'prod' ? ' && node scripts/package-release.mjs prod' : '';
  privateRun('docker', [...common, '--network=none', IMAGE, 'sh', '-euc',
    'npm test && npm run build && npm run build:worker && node scripts/package-release.mjs dev' + targets], options, 'isolated build');
}

function publishFiles(tmp, pieces, receipt) {
  const payload = join(tmp, 'backoffice-private-payload');
  mkdirSync(payload, {mode: 0o700});
  for (const [name, data] of pieces) {
    const target = join(payload, name === 'worker.js' ? 'worker/index.js' : name);
    mkdirSync(join(target, '..'), {recursive: true});
    writeFileSync(target, data, {mode: 0o600, flag: 'wx'});
  }
  writeFileSync(join(payload, 'receipt.json'), JSON.stringify(receipt), {mode: 0o600, flag: 'wx'});
}

function output(value) {
  const path = process.env.GITHUB_OUTPUT;
  if (path) appendFileSync(path, Object.entries(value).map(([key, val]) => key + '=' + val + '\n').join(''));
}

async function main() {
  const {BACKOFFICE_SOURCE_READ_TOKEN: token, RUNNER_TEMP: tmp, RELEASE_SHA: sha, RELEASE_TARGET: target,
    RELEASE_RUN_ID: runId, PR_NUMBER: prNumber, ACCEPTED_BUILD_DIGEST: acceptedDigest} = process.env;
  check(tmp, 'Missing private build scratch directory');
  const api = gitApi(token), mode = process.argv[2];
  if (mode === '--select') {
    const receipt = await selectDirectDev(api);
    if (!receipt) return output({ready: 'false'});
    return output({ready: 'true', sha: receipt.sha, run_id: receipt.runId});
  }
  const receipt = await verifySourceRun({api, sha, target, runId, prNumber})
    .catch(error => { throw Error('Before isolated build: ' + error.message); });
  if (mode === '--verify') return output({sha, run_id: receipt.runId});
  check(['--prepare','--verify-build'].includes(mode), 'Unrecognized direct build mode');
  const path = mkdtempSync(join(tmp, 'backoffice-source-'));
  try {
    checkout(path, sha, token);
    check(controlDigest(path) === CONTROLS, 'Backoffice build controls need independent review before running');
    compile(path, receipt);
    const root = join(path, '.wrangler');
    const rootStat = lstatSync(root);
    check(rootStat.isDirectory() && !rootStat.isSymbolicLink(), 'Unexpected Backoffice build root');
    const dev = readBuild(join(root, 'release-dev'), {...receipt, target: 'dev'});
    let candidate = dev;
    if (target === 'prod') {
      candidate = readBuild(join(root, 'release-prod'), receipt);
      check(candidate.buildDigest === dev.buildDigest, 'Rebuilt PROD and DEV payloads differ');
      if (mode === '--prepare') check(digestPattern.test(acceptedDigest ?? '') &&
        dev.buildDigest === acceptedDigest, 'Rebuilt PROD payload does not match accepted live DEV');
    }
    const verified = await verifySourceRun({api, sha, target, runId, prNumber})
      .catch(error => { throw Error('After isolated build: ' + error.message); });
    check(receipt.attempt === verified.attempt, 'Backoffice CI attempt changed during build');
    if (mode === '--prepare') publishFiles(tmp, candidate.payload, {...receipt, transport: 'direct',
      controlFingerprint: candidate.controlFingerprint, buildDigest: candidate.buildDigest});
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY,
      'Backoffice verified private build: `' + sha + '` / ' + target + '\n\nPayload: `' + candidate.buildDigest + '`\n');
    output({build_digest: candidate.buildDigest});
  } finally {
    rmSync(path, {force: true, recursive: true});
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
