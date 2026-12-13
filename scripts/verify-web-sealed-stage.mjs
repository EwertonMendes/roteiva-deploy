import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

const SOURCE = 'EwertonMendes/roteiva-web';
const SOURCE_ID = 1422595328;
const hash = input => createHash('sha256').update(input).digest('hex');
const json = path => JSON.parse(readFileSync(path, 'utf8'));

const STORYBOOK_ROOT = 'dist/storybook/';
const ENTRY_POINTS = ['index.html', 'iframe.html', 'index.json', 'roteiva-storybook.json'];
const digest = value => hash(JSON.stringify(value));
const isStorybook = path => path.startsWith(STORYBOOK_ROOT);

function assertStorybookRoots(root, target) {
  for (const folder of ['dist', 'dist-site']) {
    const dir = join(root, folder);
    if (folder === 'dist-site' && target === 'dev' && !readdirSync(root).includes(folder)) continue;
    for (const name of readdirSync(dir)) {
      if (name.normalize('NFC').replace(/[ .]+$/g, '').toLowerCase() !== 'storybook') continue;
      assert.ok(target === 'dev' && folder === 'dist' && name === 'storybook',
        'Unexpected Storybook deployment root');
      assert.ok(lstatSync(join(dir, name)).isDirectory(), 'Expected regular Storybook directory');
    }
  }
}

function storybookReceipt(root, files, sha) {
  const inventory = files.filter(file => isStorybook(file.path));
  const aliases = new Set();
  for (const file of inventory) {
    const parts = file.path.slice(STORYBOOK_ROOT.length).split('/');
    assert.ok(parts.every(part => /^[a-z0-9_@+.,()!-][a-z0-9_@+.,()!-]*$/i.test(part) &&
      !part.startsWith('.') && !part.endsWith('.') && part.toLowerCase() !== 'node_modules' &&
      !/^(con|aux|prn|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)), 'Unsafe Storybook filename');
    const lookup = parts.join('/').toLowerCase();
    assert.ok(!aliases.has(lookup), 'Ambiguous Storybook filename');
    aliases.add(lookup);
  }
  const entries = Object.fromEntries(ENTRY_POINTS.map(file => {
    const entry = inventory.find(candidate => candidate.path === STORYBOOK_ROOT + file);
    assert.ok(entry && entry.size > 0, 'Missing required Storybook file: ' + file);
    return [file, entry.sha256];
  }));
  const marker = json(join(root, STORYBOOK_ROOT, 'roteiva-storybook.json'));
  assert.equal(marker.environment, 'dev');
  assert.equal(marker.sha, sha);
  assert.ok(Number.isSafeInteger(marker.stories) && marker.stories > 0, 'Missing Storybook stories');
  return { owner: 'firebase-hosting', target: 'dev', sourceSha: sha,
    files: inventory.length, sha256: digest(inventory), entries };
}

function inventory(root, dir = root, files = []) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    const stat = lstatSync(path);
    assert.ok(stat.isDirectory() || stat.isFile(), 'Non-regular release filesystem entry');
    if (stat.isFile() && isStorybook(relative(root, path).split(sep).join('/'))) {
      assert.equal(stat.nlink, 1, 'Storybook files may not be hard linked');
    }
    if (stat.isDirectory()) inventory(root, path, files);
    else {
      const filename = relative(root, path).split(sep).join('/');
      if (filename !== 'release-manifest.json') {
        files.push({ path: filename, size: stat.size, sha256: hash(readFileSync(path)) });
      }
    }
  }
  return files;
}

export function verifyBuiltRelease(directory, target, sourceSha) {
  assert.ok(target === 'dev' || target === 'prod', 'Invalid deployment lane');
  assert.match(sourceSha, /^[a-f0-9]{40}$/, 'Invalid source commit');
  assert.ok(lstatSync(directory).isDirectory(), 'Expected physical package directory');
  const root = realpathSync(directory);
  const files = inventory(root).sort((a, b) => a.path.localeCompare(b.path));
  assertStorybookRoots(root, target);
  const manifest = json(join(root, 'release-manifest.json'));
  assert.deepEqual(manifest.files, files, 'Manifest differs from release payload');
  assert.equal(manifest.source, SOURCE);
  assert.equal(manifest.sourceRepositoryId, SOURCE_ID);
  assert.equal(manifest.target, target);
  assert.equal(manifest.sourceSha, sourceSha);
  assert.equal(manifest.projectId, 'roteiva-web-' + target);
  assert.equal(manifest.workerName, 'roteiva-api-' + target);
  assert.equal(manifest.d1DatabaseName, 'roteiva-drive-' + target);

  const paths = new Set(files.map(file => file.path));
  for (const file of [
    'api/worker.js', 'api/wrangler.jsonc', 'firebase.json', 'firestore.rules',
    'firestore.indexes.json', 'dist/roteiva-build.json', 'dist/index.html',
    ...(target === 'prod' ? ['firebase.site.prod.json', 'dist-site/index.html'] : []),
  ]) assert.ok(paths.has(file), 'Release missing required file: ' + file);
  const firebase = json(join(root, 'firebase.json'));
  assert.equal(firebase.hosting.site, manifest.projectId);
  assert.equal(firebase.hosting.public, 'dist');
  assert.deepEqual(firebase.firestore, { rules: 'firestore.rules', indexes: 'firestore.indexes.json' });
  if (target === 'prod') {
    const institutional = json(join(root, 'firebase.site.prod.json'));
    assert.equal(institutional.hosting.site, 'roteiva-site-prod');
    assert.equal(institutional.hosting.public, 'dist-site');
  }
  const worker = json(join(root, 'api/wrangler.jsonc')).env[target];
  assert.equal(worker.name, manifest.workerName);
  assert.equal(worker.vars.ENVIRONMENT, target);
  assert.equal(worker.vars.FIREBASE_PROJECT_ID, manifest.projectId);
  const app = json(join(root, 'dist/roteiva-build.json'));
  const primary = worker.d1_databases.filter(binding => binding.binding === 'DB');
  assert.equal(primary.length, 1, 'Expected one canonical application database binding');
  assert.equal(primary[0].database_name, manifest.d1DatabaseName);
  const extras = worker.d1_databases.filter(binding => binding.binding !== 'DB');
  if (target === 'prod' && app.mcpEnabled === true) {
    assert.deepEqual(extras.map(({ binding, database_name }) => ({ binding, database_name })),
      [{ binding: 'CONNECT_PROJECT_RENEWAL_DB', database_name: 'roteiva-mcp-prod' }],
      'Expected the separately approved production connector database binding');
  } else assert.equal(extras.length, 0, 'Unexpected additional D1 bindings');
  assert.equal(app.sha, sourceSha);
  assert.equal(app.environment, target);
  assert.equal(app.projectId, manifest.projectId);
  // Hash manifest bytes, including every staged file, runtime config and migration.
  // Do not hash the .tar.gz: archive metadata may differ between byte-identical staging trees.
  const storybook = target === 'dev' ? storybookReceipt(root, files, sourceSha) : null;
  const coreFiles = files.filter(file => !isStorybook(file.path));
  const core = { target, sourceSha, files: coreFiles.length,
    sha256: digest({ ...manifest, files: coreFiles }) };
  return { target, sourceSha, files: files.length, core, storybook,
    manifestSha256: hash(readFileSync(join(root, 'release-manifest.json'))) };
}

export function compareProviderBuilds(first, second) {
  assert.deepEqual(first.core, second.core, 'Independent builds produced different app/API/infra inputs');
  if (first.target === 'prod') assert.deepEqual(first, second, 'Independent PROD builds differ');
  else assert.ok(first.storybook && second.storybook, 'Both DEV rehearsals must compile Storybook');
  return first.core;
}

// actual must come from a fresh re-read of the Firebase owner's private staged tree immediately
// before publishing. expected must be pinned before cloud auth, not replaced with the later value.
export function assertFirebasePublishInputs(actual, expected, independentlyVerifiedCore) {
  assert.deepEqual(actual.core, independentlyVerifiedCore, 'Firebase app/API/infra inputs drifted');
  assert.deepEqual(actual, expected, 'Firebase-owned staged files changed after local validation');
  if (actual.target === 'dev') assert.ok(actual.storybook, 'Firebase DEV release requires Storybook');
  else assert.equal(actual.storybook, null, 'PROD cannot publish the Storybook payload');
}

// Caller must supply the real, redirect-free Hosting response bytes (not build output).
// Byte checks prevent the SPA fallback, old deployments and a mismatched iframe from counting.
export function assertFirebaseStorybookSmoke(expected, responseBodies) {
  assert.equal(expected.owner, 'firebase-hosting');
  assert.equal(expected.target, 'dev');
  assert.deepEqual(Object.keys(responseBodies).sort(), [...ENTRY_POINTS].sort(),
    'DEV Storybook smoke must cover each entry point');
  for (const file of ENTRY_POINTS) {
    assert.ok(Buffer.isBuffer(responseBodies[file]), 'Smoke requires raw response bytes');
    assert.equal(hash(responseBodies[file]), expected.entries[file], 'Storybook smoke differs: ' + file);
  }
  return { owner: expected.owner, target: expected.target, sourceSha: expected.sourceSha,
    storybookSha256: expected.sha256, status: 'passed' };
}

// The owner supplies the canonical DEV Hosting URL from approved target configuration;
// nothing in the staged package chooses the smoke destination.
export async function verifyFirebaseStorybookAtHosting(expected, fetchResponse = fetch) {
  const origin = 'https://roteiva-web-dev.web.app';
  const bodies = Object.fromEntries(await Promise.all(ENTRY_POINTS.map(async file => {
    const url = new URL('/storybook/' + file, origin);
    const response = await fetchResponse(url, { redirect: 'error', cache: 'no-store',
      headers: { 'Cache-Control': 'no-cache' }, signal: AbortSignal.timeout(10000) });
    assert.equal(response.url, url.href, 'Unexpected Firebase Hosting smoke URL');
    assert.equal(response.status, 200, 'Firebase Hosting smoke request failed: ' + file);
    return [file, Buffer.from(await response.arrayBuffer())];
  })));
  return assertFirebaseStorybookSmoke(expected, bodies);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  assert.equal(process.argv.length, 6, 'Expected target, SHA and two package directories');
  const [target, sha, left, right] = process.argv.slice(2);
  const first = verifyBuiltRelease(left, target, sha);
  const second = verifyBuiltRelease(right, target, sha);
  const core = compareProviderBuilds(first, second);
  assertFirebasePublishInputs(verifyBuiltRelease(left, target, sha), first, core);
  assertFirebasePublishInputs(verifyBuiltRelease(right, target, sha), second, core);
  console.log(JSON.stringify({ core, first, second }));
}
