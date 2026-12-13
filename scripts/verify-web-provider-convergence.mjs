import assert from 'node:assert/strict';


function firebaseIndexKey(index, collectionGroup) {
  assert.ok(typeof collectionGroup === 'string' && collectionGroup.length > 0, 'Missing collection group');
  const scope = index.queryScope;
  assert.ok(['COLLECTION', 'COLLECTION_GROUP', 'COLLECTION_RECURSIVE'].includes(scope), 'Unsupported Firestore index scope');
  const fields = index.fields.map(field => {
    assert.ok(typeof field.fieldPath === 'string' && field.fieldPath.length > 0);
    assert.ok(!field.vectorConfig, 'Vector indexes require a separately reviewed normalizer');
    const mode = field.order || field.arrayConfig;
    assert.ok(['ASCENDING', 'DESCENDING', 'CONTAINS'].includes(mode), 'Unsupported Firestore index field mode');
    assert.ok(!(field.order && field.arrayConfig), 'Ambiguous Firestore index field mode');
    return [field.fieldPath, mode];
  });
  assert.ok(fields.length > 0);
  if (fields.at(-1)[0] !== '__name__') {
    const lastDirection = [...fields].reverse().find(([, mode]) => mode !== 'CONTAINS')?.[1] ?? 'ASCENDING';
    fields.push(['__name__', lastDirection]);
  }
  return JSON.stringify([collectionGroup, scope, fields]);
}

// Adapter must list all pages for each desired collection group; rejects scope/identity mismatch.
// Other existing indexes are not automatically deleted or treated as owned by this deployment.
export function compareFirestoreIndexes({ projectId, databaseId = '(default)', desired, pages }) {
  assert.ok(/^[a-z][a-z0-9-]{4,29}$/.test(projectId), 'Invalid Firestore project ID');
  assert.ok(Array.isArray(desired.fieldOverrides) && desired.fieldOverrides.length === 0,
    'Field overrides require a separately reviewed comparison');
  assert.ok(Array.isArray(desired.indexes) && Array.isArray(pages));
  const groupPattern = /^projects\/([^/]+)\/databases\/([^/]+)\/collectionGroups\/([^/]+)\/indexes\/[^/]+$/;
  const expected = new Map(desired.indexes.map(index => [firebaseIndexKey(index, index.collectionGroup), index.collectionGroup]));
  assert.equal(expected.size, desired.indexes.length, 'Duplicate desired index definitions');
  const covered = new Set();
  const observed = new Map();
  for (const page of pages) {
    assert.equal(page.projectId, projectId);
    assert.equal(page.databaseId, databaseId);
    assert.equal(page.complete, true, 'Incomplete Firestore index pagination');
    assert.ok(!covered.has(page.collectionGroup), 'Duplicate Firestore collection-group response');
    covered.add(page.collectionGroup);
    for (const index of page.indexes) {
      const names = groupPattern.exec(index.name);
      assert.ok(names, 'Unexpected Firestore resource name');
      assert.deepEqual(names.slice(1), [projectId, databaseId, page.collectionGroup], 'Cross-environment Firestore index response');
      const key = firebaseIndexKey(index, page.collectionGroup);
      if (!expected.has(key)) continue;
      assert.ok(!observed.has(key), 'Duplicate active index identity');
      observed.set(key, index.state);
    }
  }
  for (const group of expected.values()) assert.ok(covered.has(group), 'Missing Firestore collection-group response');
  const summary = { ready: 0, pending: 0, missing: 0, failed: 0 };
  for (const [key] of expected) {
    switch (observed.get(key)) {
      case 'READY': summary.ready++; break;
      case 'CREATING': summary.pending++; break;
      case undefined: summary.missing++; break;
      default: summary.failed++;
    }
  }
  return { ...summary, converged: summary.ready === expected.size };
}

