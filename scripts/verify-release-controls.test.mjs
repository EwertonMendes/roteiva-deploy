import assert from 'node:assert/strict';
import test from 'node:test';
import {releaseControlFingerprint, verifyReleaseControls} from './verify-release-controls.mjs';

const file = (path, sha256 = 'a'.repeat(64)) => ({path, sha256});

test('keeps approved runtime files separate from deployment controls', () => {
  const controls = [file('api/package-lock.json'), file('api/scripts/guard-secrets.mjs'), file('firebase.json')];
  const content = [file('api/worker.js'), file('api/migrations/0045_additive.sql'), file('dist/assets/application.js')];
  assert.equal(releaseControlFingerprint([...content, ...controls], 'dev'), releaseControlFingerprint(controls.reverse(), 'dev'));
  assert.notEqual(releaseControlFingerprint(controls.slice(1), 'dev'), releaseControlFingerprint(controls, 'dev'));
});

test('rejects hidden executables, changed controls and production-only content in DEV', () => {
  for (const path of ['api/.npmrc', 'api/node_modules/wrangler/x.js', 'shared/private.mjs', 'firebase.site.prod.json', 'dist-site/index.html']) {
    assert.throws(() => releaseControlFingerprint([file(path)], 'dev'), /Unexpected file/);
  }
  for (const target of ['dev', 'prod']) {
    assert.throws(() => verifyReleaseControls([file('firebase.json', 'b'.repeat(64))], target), /independent review/);
  }
});

// Only path/hash metadata, recomputed from private artifact 15278071064.
// Source SHA a36d418156b6038d73adfc86044b1411e8a92253; no private payload is stored here.
const deletionDispatchControls = [
  ["api/package-lock.json","be06e63a69ee63bbd768fc94e9257209163792a4923594566c42895f6a396f41"],
  ["api/package.json","d2dded46fcda3a9b5f4ca1fed68e007062ac47f4753b635aa88953c32e7e412d"],
  ["api/scripts/apply-worker-log-redaction.mjs","022effa98eaf5bf46382b79d29bbc9d477815cc21d812ffe94f4eefe11864f0f"],
  ["api/scripts/check-access-migration.mjs","9d64e86c9882ca256552747f66fdc258f33000e5ee8b6d2c89b261f1140bd9a5"],
  ["api/scripts/check-trial-secret.mjs","b0ee8faf6abeb2ad69729a919804e47c5b95d3a16f3620f307914b2409aa1d7e"],
  ["api/scripts/ci-security-audit.mjs","0394601ef5868035c1bc76226d801ea75285b7eb62b3cfc4955335e7ff83b6d8"],
  ["api/scripts/environment.mjs","37fd6457bf6dcc0ad6df49a8c74778bb856dc1fd30ba5956c12798b3da080c0f"],
  ["api/scripts/guard-environment.mjs","c77e21e9becec87de69f89b87b589fdcebf4bc99f5df5df4e5b5f392e5635511"],
  ["api/scripts/guard-migrations.mjs","945a72824e3ff4809534b3821edaba08454f88201e4b44113ba04de2bc7a9dac"],
  ["api/scripts/guard-secrets.mjs","a8111c2593fc0640525fdaa1f8cbc4a851ab3358b6b2b6d091e23a3370c89db7"],
  ["api/scripts/guard-token-scope.mjs","b311455d5c887b6774e813d621ae1a56108e6532b4733825d5b5da8f42c13175"],
  ["api/scripts/prepare-worker-secrets.mjs","317db41f48eb2b4b0471b443542ed3a383ac9f242d6bafe4b18f684ff701efed"],
  ["api/scripts/qa-free-tier-live.mjs","88f3c0aaab88aaf0a346c582e3b1a84f6bb858ce549306be3e3140ae2f8ed895"],
  ["api/scripts/qa-prod-access.mjs","82237e703d8506af516e01ffa6c56e9ad02eec6dc2c0370e2ea8c31f52562bd7"],
  ["api/scripts/review-courtesy.mjs","75d7df206313fe6a53563c361e84f1d419f44f38509e077dbd7fa4d9021db6b3"],
  ["api/scripts/reviewed-additive-migrations.mjs","b754be1fa1328fc45c94c6ec26690b713b12029f29a191800624e5c8f96450ec"],
  ["api/wrangler.jsonc","e02f96f609a0167082378e1dfa5eee2ba4ee3c67c52bd422eba12f273616f462"],
  ["firebase.json","207e8cb0e1b55a30a540d8afbb6c85f32f53440b528e0052ccdae689f35132f9"],
  ["scripts/check-access-worker.mjs","aedd62efc3784c63d4fe52249b15fa84618e892e096b36d308ad388e5f18d48a"],
  ["scripts/smoke-environment.mjs","3321bc1dd2347a9bfdf01539b87125a9e6623795c33cf4795f9cf25196d027d7"],
  ["scripts/verify-domain-app.mjs","1505a21f34f204d21f9d5ea2d4d6de689f4584a1aa23adf54ec1ff83cd6fcf4e"],
  ["scripts/verify-hosting-cache.mjs","f3260761ed2aacbc5999f062f3d111b4e8df24a53c06a0653fdf3706bf37cb4c"],
  ["scripts/verify-institutional-hosting.mjs","80369e628f9937ca63eb240af14b239367a9c3bc3f10e136f05bf497655e753c"],
  ["scripts/wait-for-hosting-release.mjs","e6b8ecfb2e61da8317f33eae4167fdf090b118f5a06b85c4a0f165264b9c2714"],
  ["shared/environments.ts","6e010d0a0bd7911238eb7a183d7d694578ca44bab1f4f8151a7899dccd1dde2f"],
].map(([path, sha256]) => ({path, sha256}));

test('admits exactly the reviewed 0051 control set in DEV, not PROD', () => {
  const current = deletionDispatchControls;
  const prior = current.map(f => f.path === 'api/scripts/reviewed-additive-migrations.mjs'
    ? {...f, sha256: '29ee5eca4dc92bb190ce134fd72e5958b5fe3ecd2ff83b3d82462e789270649f'} : f);
  assert.equal(current.length, 25);
  assert.equal(releaseControlFingerprint(prior, 'dev'), '4000ef5fd3b376c0d70d91d51aab637e85c1375f89afe6ce143b668067e11120');
  assert.doesNotThrow(() => verifyReleaseControls(prior, 'dev'));
  assert.equal(releaseControlFingerprint(current, 'dev'), '946682433ffd9b528a0e4f808aa6a0f391672b18e2758e2ceba64526d9888392');
  assert.doesNotThrow(() => verifyReleaseControls(current, 'dev'));
  assert.throws(() => verifyReleaseControls(current, 'prod'), /independent review/);
  for (const original of current) {
    const changed = current.map(f => f === original ? {...f, sha256: '0'.repeat(64)} : f);
    assert.throws(() => verifyReleaseControls(changed, 'dev'), /independent review/, original.path);
    assert.throws(() => verifyReleaseControls(current.filter(f => f !== original), 'dev'), /independent review/, original.path);
  }
  assert.throws(() => verifyReleaseControls([...current, file('api/scripts/unreviewed.mjs')], 'dev'), /independent review/);
});

// Candidate reconstructed from approved 0051 control metadata and exact source SHA 9b576f0d366303d184eefe6b9325afd9c9840718.
test('admits the exact 0052 control set in DEV, not PROD', () => {
  const candidate = deletionDispatchControls.map(f => f.path === 'api/scripts/reviewed-additive-migrations.mjs'
    ? {...f, sha256: 'dea1061cf3c70b56fd75a837904141db926c08e20bd28e6fd84bc99cb57b87d5'} : f);
  assert.equal(releaseControlFingerprint(candidate, 'dev'), '25c5d938a5902965a430bac45da4d0328d0f6fb8b36157ef32c171d50221b068');
  assert.doesNotThrow(() => verifyReleaseControls(deletionDispatchControls, 'dev'));
  assert.doesNotThrow(() => verifyReleaseControls(candidate, 'dev'));
  assert.throws(() => verifyReleaseControls(candidate, 'prod'), /independent review/);
  for (const original of candidate) {
    assert.throws(() => verifyReleaseControls(candidate.map(f => f === original ? {...f, sha256: '0'.repeat(64)} : f), 'dev'), /independent review/, original.path);
    assert.throws(() => verifyReleaseControls(candidate.filter(f => f !== original), 'dev'), /independent review/, original.path);
  }
  assert.throws(() => verifyReleaseControls([...candidate, file('api/scripts/unreviewed.mjs')], 'dev'), /independent review/);
});

 
// Only path/hash metadata; source PR #267 head 966d0439cca8c2b2415673a8689e40318dbc0014.
test('admits only the exact reviewed 0052 production control set', () => {
  const candidate = deletionDispatchControls.map(f => {
    if (f.path === 'api/scripts/reviewed-additive-migrations.mjs') return {...f, sha256: 'dea1061cf3c70b56fd75a837904141db926c08e20bd28e6fd84bc99cb57b87d5'};
    if (f.path === 'firebase.json') return {...f, sha256: 'c126e972f8e9cbbdbada0bf53b678a39fd2ac2d12f0af04a263d7214c1f68fe0'};
    return f;
  }).concat(file('firebase.site.prod.json', '0afdf3bb6fd56d45bf826b9217c84cc8e0517638900b1499e4da7043d42a54fb'));
  const prior = candidate.map(f => f.path === 'api/scripts/reviewed-additive-migrations.mjs'
    ? {...f, sha256: '29ee5eca4dc92bb190ce134fd72e5958b5fe3ecd2ff83b3d82462e789270649f'} : f);
  assert.equal(candidate.length, 26);
  assert.equal(releaseControlFingerprint(prior, 'prod'), '91da2268789961837d72c3b5746bc7a414f9a1e7b6408924f22e63a8d20ff4e9');
  assert.doesNotThrow(() => verifyReleaseControls(prior, 'prod'));
  assert.equal(releaseControlFingerprint(candidate, 'prod'), 'fce5965aab0d7c9cd88ed9379a59eb4514bf04299083b4500b195860b7b6fa40');
  assert.doesNotThrow(() => verifyReleaseControls(candidate, 'prod'));
  assert.throws(() => verifyReleaseControls(candidate, 'dev'), /Unexpected file/);
  for (const original of candidate) {
    assert.throws(() => verifyReleaseControls(candidate.map(f => f === original ? {...f, sha256: '0'.repeat(64)} : f), 'prod'), /independent review/, original.path);
    assert.throws(() => verifyReleaseControls(candidate.filter(f => f !== original), 'prod'), /independent review/, original.path);
  }
  assert.throws(() => verifyReleaseControls([...candidate, file('api/scripts/unreviewed.mjs')], 'prod'), /independent review/);
});
