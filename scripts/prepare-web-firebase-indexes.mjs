import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { getFirebaseLane } from './guard-web-firebase-stage.mjs';
import { compareFirestoreIndexes } from './verify-web-provider-convergence.mjs';

const DATABASE = '(default)';
const RULES_HOST = 'https://firebaserules.googleapis.com';
const FIRESTORE_HOST = 'https://firestore.googleapis.com';
const SHA256 = /^[a-f0-9]{64}$/;
const sha = data => createHash('sha256').update(data).digest('hex');
const component = value => encodeURIComponent(value);

export async function observeFirebase({ target, desired, expectedRulesSha256, request, includeRules = true }) {
  const PROJECT = getFirebaseLane(target).project;
  const RELEASE = 'projects/' + PROJECT + '/releases/cloud.firestore';
  assert.match(expectedRulesSha256, SHA256, 'Missing staged Firestore rules digest');
  assert.ok(Array.isArray(desired?.indexes) && desired.indexes.length <= 500);
  assert.ok(Array.isArray(desired.fieldOverrides) && desired.fieldOverrides.length === 0,
    'Field overrides require a separately reviewed verifier');
  const groups = [...new Set(desired.indexes.map(index => index.collectionGroup))];
  assert.ok(groups.every(group => typeof group === 'string' && /^[\w-]{1,120}$/.test(group)),
    'Unexpected Firestore collection-group name');

  const byGroup = new Map(groups.map(group => [group, []]));
  const path = '/v1/projects/' + PROJECT + '/databases/' + DATABASE + '/collectionGroups/-/indexes';
  const canonical = /^projects\/([^/]+)\/databases\/([^/]+)\/collectionGroups\/([^/]+)\/indexes\/([^/]+)$/;
  const seenNames = new Set();
  const seenTokens = new Set();
  let next, requests = 0;
  // Firestore expects its wildcard parent for list, while create uses a named group.
  // Leave pageSize absent (Firebase CLI behavior); follow only provider-supplied cursors.
  if (groups.length) do {
    assert.ok(++requests <= 25, 'Too many Firestore index pages');
    const url = new URL(path, FIRESTORE_HOST);
    if (next) url.searchParams.set('pageToken', next);
    const body = await request(url);
    assert.ok(body && (body.indexes === undefined || Array.isArray(body.indexes)), 'Malformed Firestore index listing');
    for (const index of body.indexes ?? []) {
      const name = canonical.exec(index?.name ?? '');
      assert.ok(name && name[1] === PROJECT && name[2] === DATABASE, 'Cross-environment or malformed Firestore index response');
      assert.ok(!seenNames.has(index.name) && seenNames.size < 10_000, 'Duplicate or oversized Firestore index response');
      seenNames.add(index.name);
      if (byGroup.has(name[3])) byGroup.get(name[3]).push(index);
    }
    next = body.nextPageToken;
    if (next !== undefined && next !== '') {
      assert.ok(typeof next === 'string' && next.length <= 4096 &&
        !seenTokens.has(next), 'Invalid or repeated Firestore next page token');
      seenTokens.add(next);
    }
  } while (next);
  const pages = [...byGroup].map(([collectionGroup,indexes]) =>
    ({projectId:PROJECT,databaseId:DATABASE,collectionGroup,complete:true,indexes}));
  const indexState = compareFirestoreIndexes({ projectId: PROJECT, databaseId: DATABASE, desired, pages });

  const absent = desired.indexes.filter(index => compareFirestoreIndexes({ projectId: PROJECT, databaseId: DATABASE,
    desired:{indexes:[index],fieldOverrides:[]}, pages }).missing === 1);
  if (!includeRules) return {projectId:PROJECT,databaseId:DATABASE,indexState,absent};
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

export function firebaseReadClient(target, token, fetchResponse = fetch) {
  const PROJECT = getFirebaseLane(target).project;
  const RELEASE = 'projects/' + PROJECT + '/releases/cloud.firestore';
  assert.ok(typeof token === 'string' && token.length > 20 && !/\s/.test(token),
    'Missing Firebase read credential');
  return async url => {
    assert.ok([FIRESTORE_HOST, RULES_HOST].includes(url.origin) && !url.username && !url.password &&
      (url.pathname === '/v1/projects/' + PROJECT + '/databases/' + DATABASE + '/collectionGroups/-/indexes' ||
        url.pathname.startsWith('/v1/projects/' + PROJECT + '/rulesets/') ||
        url.pathname === '/v1/' + RELEASE), 'Unexpected Firebase observer destination');
    const response = await fetchResponse(url, { method: 'GET', redirect: 'error',
      headers: { Authorization: 'Bearer ' + token, Accept: 'application/json' },
      signal: AbortSignal.timeout(12_000) });
    const phase = url.origin === FIRESTORE_HOST ? 'index list' : url.pathname.endsWith('/cloud.firestore') ? 'rules release' : 'ruleset';
    assert.ok(response.ok, 'Firebase ' + phase + ' readback failed (HTTP ' + response.status + ')');
    return response.json();
  };
}


export function validateIndexCreate(index) {
  const {collectionGroup,queryScope,fields} = index;
  assert.ok(/^[\w-]{1,120}$/.test(collectionGroup) &&
    ['COLLECTION','COLLECTION_GROUP'].includes(queryScope) &&
    Array.isArray(fields) && fields.length >= 2 && fields.length <= 100,
  'Unsupported Firestore composite index');
  assert.ok(Object.keys(index).every(k=>['collectionGroup','queryScope','fields'].includes(k)),
    'Unreviewed Firestore index option');
  for(const field of fields){
    assert.ok(typeof field.fieldPath==='string' && field.fieldPath.length > 0 &&
      Object.keys(field).length===2 && ['ASCENDING','DESCENDING','CONTAINS'].includes(field.order??field.arrayConfig) &&
      (field.order === undefined) !== (field.arrayConfig === undefined),'Unreviewed Firestore index field option');
  }
  return {collectionGroup, body:{queryScope,fields}};
}

export async function createOnlyMissingIndexes({target, missing, token, request = fetch}) {
  const {project} = getFirebaseLane(target);
  assert.ok(Array.isArray(missing) && missing.length <= 100,'Excessive Firestore index changes');
  assert.ok(typeof token==='string' && token.length > 20 && !/\s/.test(token),'Missing Firebase write credential');
  // Validate the entire plan before the first write. No updating/deleting other indexes.
  const plans = missing.map(validateIndexCreate);
  let submitted=0, existing=0;
  for (const {collectionGroup,body} of plans) {
    const url = new URL('/v1/projects/'+project+'/databases/'+DATABASE+
      '/collectionGroups/'+component(collectionGroup)+'/indexes',FIRESTORE_HOST);
    const response = await request(url,{method:'POST',redirect:'error',headers:{Authorization:'Bearer '+token,
      'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(15_000)});
    if(response.status===409){existing++;await response.body?.cancel();continue;}
    assert.ok(response.ok,'Firebase index creation was not confirmed (HTTP '+response.status+')');
    await response.body?.cancel();
    submitted++;
  }
  return {submitted,existing};
}

async function run() {
  const [operation,stage,receiptPath] = process.argv.slice(2);
  assert.ok(['inspect-index','prepare-index','verify-all'].includes(operation));
  const {FIREBASE_PROJECT_ID,RELEASE_SHA,RELEASE_TARGET,ACCESS_TOKEN} = process.env;
  const {project} = getFirebaseLane(RELEASE_TARGET);
  assert.equal(FIREBASE_PROJECT_ID,project,'Firebase identity project mismatch');
  assert.ok(stage && lstatSync(stage).isDirectory(),'Physical staged release required');
  const receipt = JSON.parse(readFileSync(receiptPath,'utf8'));
  assert.ok(receipt.target===RELEASE_TARGET && receipt.sourceSha===RELEASE_SHA && receipt.project===project);
  // The caller freshly verifies the sealed immutable stage before invoking this script.
  const bytes = readFileSync(join(stage,'firestore.rules'));
  assert.equal(sha(bytes),receipt.rulesDigest,'Firebase rule bytes drifted');
  const desired = JSON.parse(readFileSync(join(stage,'firestore.indexes.json'),'utf8'));
  const request = firebaseReadClient(RELEASE_TARGET,ACCESS_TOKEN);
  const observe = includeRules => observeFirebase({target:RELEASE_TARGET,desired,expectedRulesSha256:receipt.rulesDigest,
    request,includeRules});
  if(operation==='verify-all') {
    const state=await observe(true);
    console.log(JSON.stringify(state));
    if(!state.converged) process.exitCode=2;
    return;
  }
  let state=await observe(false);
  if(operation==='prepare-index' && state.indexState.failed===0 && state.absent.length>0){
    const submission=await createOnlyMissingIndexes({target:RELEASE_TARGET,missing:state.absent,token:ACCESS_TOKEN});
    console.log(JSON.stringify(submission));
    state=await observe(false);
  }
  console.log(JSON.stringify(state.indexState));
  if(!state.indexState.converged) process.exitCode=2;
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  run().catch(error=>{console.error(error.message);process.exitCode=1;});
}
