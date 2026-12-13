import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { compareFirestoreIndexes } from './verify-web-provider-convergence.mjs';

const PROJECT = 'roteiva-web-dev';
const DATABASE = '(default)';
const RELEASE = 'projects/' + PROJECT + '/releases/cloud.firestore';
const RULES_HOST = 'https://firebaserules.googleapis.com';
const FIRESTORE_HOST = 'https://firestore.googleapis.com';
const SHA256 = /^[a-f0-9]{64}$/;
const sha = data => createHash('sha256').update(data).digest('hex');
const component = value => encodeURIComponent(value);

export async function observeFirebaseDev({ desired, expectedRulesSha256, request }) {
  assert.match(expectedRulesSha256, SHA256, 'Missing staged Firestore rules digest');
  assert.ok(Array.isArray(desired?.indexes) && desired.indexes.length <= 500);
  assert.ok(Array.isArray(desired.fieldOverrides) && desired.fieldOverrides.length === 0,
    'Field overrides require a separately reviewed verifier');
  const groups = [...new Set(desired.indexes.map(index => index.collectionGroup))];
  assert.ok(groups.every(group => typeof group === 'string' && /^[\w-]{1,120}$/.test(group)),
    'Unexpected Firestore collection-group name');

  const pages = [];
  let requests = 0;
  for (const group of groups) {
    const path = '/v1/projects/' + PROJECT + '/databases/' + DATABASE +
      '/collectionGroups/' + component(group) + '/indexes';
    const indexes = [];
    const seenTokens = new Set();
    let next;
    do {
      assert.ok(++requests <= 100 && seenTokens.size < 25, 'Too many Firestore index pages');
      const url = new URL(path, FIRESTORE_HOST);
      url.searchParams.set('pageSize', '100');
      if (next) url.searchParams.set('pageToken', next);
      const body = await request(url);
      assert.ok(body.indexes === undefined || Array.isArray(body.indexes), 'Malformed Firestore index listing');
      indexes.push(...(body.indexes ?? []));
      next = body.nextPageToken;
      if (next !== undefined && next !== '') {
        assert.ok(typeof next === 'string' && next.length <= 4096 &&
          !seenTokens.has(next), 'Invalid or repeated Firestore next page token');
        seenTokens.add(next);
      }
    } while (next);
    pages.push({ projectId: PROJECT, databaseId: DATABASE, collectionGroup: group, complete: true, indexes });
  }
  const indexState = compareFirestoreIndexes({ projectId: PROJECT, databaseId: DATABASE, desired, pages });

  const releaseUrl = new URL('/v1/' + RELEASE, RULES_HOST);
  const release = await request(releaseUrl);
  assert.equal(release.name, RELEASE, 'Unexpected active Firestore rules release');
  const rulesetName = release.rulesetName;
  assert.ok(new RegExp('^projects/' + PROJECT + '/rulesets/[A-Za-z0-9_-]+$').test(rulesetName),
    'Rules release refers to another project or an invalid ruleset');
  const ruleset = await request(new URL('/v1/' + rulesetName, RULES_HOST));
  assert.equal(ruleset.name, rulesetName, 'Unexpected deployed Firestore ruleset');
  const files = ruleset.source?.files;
  assert.ok(Array.isArray(files) && files.length === 1 && files[0].name === 'firestore.rules' &&
    typeof files[0].content === 'string', 'Unsupported Firestore rules source-bundle shape');
  const rulesMatch = sha(Buffer.from(files[0].content, 'utf8')) === expectedRulesSha256;
  // Reject a release switch while the ruleset was being read.
  const after = await request(releaseUrl);
  assert.ok(after.name === RELEASE && after.rulesetName === rulesetName,
    'Firestore rules release changed during verification');
  return { projectId: PROJECT, databaseId: DATABASE, rulesMatch, indexes: indexState,
    converged: rulesMatch && indexState.converged };
}

export function firebaseReadClient(token, fetchResponse = fetch) {
  assert.ok(typeof token === 'string' && token.length > 20 && !/\s/.test(token),
    'Missing DEV read credential');
  return async url => {
    assert.ok([FIRESTORE_HOST, RULES_HOST].includes(url.origin) && !url.username && !url.password &&
      (url.pathname.startsWith('/v1/projects/' + PROJECT + '/databases/' + DATABASE + '/collectionGroups/') ||
        url.pathname.startsWith('/v1/projects/' + PROJECT + '/rulesets/') ||
        url.pathname === '/v1/' + RELEASE), 'Unexpected Firebase observer destination');
    const response = await fetchResponse(url, { method: 'GET', redirect: 'error',
      headers: { Authorization: 'Bearer ' + token, Accept: 'application/json' },
      signal: AbortSignal.timeout(12_000) });
    assert.ok(response.ok, 'Firebase DEV readback failed (HTTP ' + response.status + ')');
    return response.json();
  };
}

async function run() {
  assert.equal(process.env.FIREBASE_PROJECT_ID, PROJECT, 'Unexpected Firebase project');
  const stage = process.argv[2];
  assert.ok(stage && lstatSync(stage).isDirectory(), 'Physical staged release required');
  const read = filename => {
    const path = join(stage, filename);
    const stat = lstatSync(path);
    assert.ok(stat.isFile() && stat.size < 1024 * 1024, 'Unsafe staged provider input');
    return readFileSync(path);
  };
  const manifest = JSON.parse(read('release-manifest.json'));
  assert.equal(manifest.target, 'dev');
  assert.equal(manifest.projectId, PROJECT);
  assert.match(manifest.sourceSha, /^[a-f0-9]{40}$/);
  assert.equal(manifest.sourceSha, process.env.RELEASE_SHA, 'Wrong staged source SHA');
  const config = JSON.parse(read('firebase.json'));
  assert.equal(config.hosting?.site, PROJECT);
  assert.deepEqual(config.firestore, { rules: 'firestore.rules', indexes: 'firestore.indexes.json' });
  const rules = read('firestore.rules'), indexBytes = read('firestore.indexes.json');
  for (const [path, bytes] of [['firestore.rules', rules], ['firestore.indexes.json', indexBytes]]) {
    const [entry, duplicate] = manifest.files?.filter(file => file.path === path) ?? [];
    assert.ok(entry && !duplicate && entry.size === bytes.length && entry.sha256 === sha(bytes),
      'Firebase owned input changed after the staged manifest was verified');
  }
  const state = await observeFirebaseDev({ desired: JSON.parse(indexBytes),
    expectedRulesSha256: sha(rules), request: firebaseReadClient(process.env.ACCESS_TOKEN) });
  console.log(JSON.stringify(state));
  if (!state.converged) process.exitCode = 2;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  run().catch(error => { console.error(error.message); process.exitCode = 1; });
}
