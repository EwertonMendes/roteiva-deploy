import {createHash} from 'node:crypto';

// Independently reviewed deploy executables, lockfiles and provider configs.
const approved = {
  dev: [
    // Web #347 / #348 / #349 final combined controls in DEV (exact canonical Hosting config).
    '32b6238589ba0c5e1d5cbfcc5190d28dac4ff043352d57bacfbca16408822125',
    // Web #340: exact reviewed migration-policy update, run 48833441635, DEV artifact 16550541676.
    '99a994ec6112da2b24e5fd82a65fa787c1077085f02f58b5b9000b06a70e40c2',
    // Web #338: exact staged source controls from immutable release 48818677202, DEV artifact 16541165749.
    '7a64f979ca58b72a9fc5afbe660201bd490d305c2c1d5f2a68abd2f34d7e880d',
    // DEV-only Web #334 candidate with DEV Connect flags; independently review artifact 16356484228 before merging.
    'e3f1e16ddba96de9d14f1a5d0790cba689e759c1ced239cd4cfc5cbab2ea008b',
    // DEV-only Roteiva Connect Team review; exact web #332 artifact in controller PR #77.
    '7b725fcba1f43fa4f48f67e128ee6a076f6ad33a37df94e9764feeac416d3bf2',
    // DEV only: pin the exact package with the reviewed Hosting response headers.
    '20aae937e847d5da4685eb401fe79810551c16bc9d1fca9bd9f7ae51270dc7af',
    // Team schema review: exact controls; confirm against immutable source artifact before merge.
    'caaaf8d3b3bd11a4cd6d3594a65a35694b7c96e949eaeee6f1871bc5bb291948',
    // DEV rehearsal only: integrates previously reviewed R2 bindings and exact additive migration pins.
    '625973d48c0be7431b450239f00537c0693994cb4d2ad96785db71d0e402bba1',
    // Exact DEV-only control set after owner review of migration 0085.
    'a198889f4ba0241d3d5e0283ed5c8c87ce8dd54b43ee35fc35bf48ceeded393a',
    // Web #313: controls byte-identical to the existing master DEV artifact 15913391382.
    '16a0d7057648ac667c0042760ff80537d226ec328996b83042bfae4cc116dddf',
    // DEV rehearsal: exact independently reviewed additive table and trigger control set.
    '957cbe2b99289250d660abfe70855794a24b2a011f313241e1ea7ad5aa748262',
    // DEV rehearsal: exact reviewed control set for one additive nullable schema migration.
    '66f082a993e3495b3161267752e82b04c6cdfa74555dafcddc549c3dee382e3d',
    // Web #308: exact DEV-only private workspace image binding and additive team-avatar table.
    '3069339b4a74b58fab5addf7f35df2f98eb8391ce6cc82bddc1b5643925bdb71',
    // Web #307: additive welcome tables, exact DEV preview route and isolated R2 bindings.
    '574ca9d31ab6f5044d5966fa5df770ff24fad8f378f6db68483c6a4bb0aeeb7a',
    'e2c0c05001622065d798a97d51c514a055c4522c0e6ec46a8ae45dc28b73ca09',
    // Adds the exact review-list revision migration to the additive migration guard.
    '01897cbb0a4538c4c096de37446e4a49d9d0a14757445529f05728fc0a8026f7',
    // DEV-only: exact additive migration guard revision, pending independent review.
    '8768ff1460c8651b1532945641e246b8413c2f2cb32fcf39c5ac661afe95943d',
    // Source PR #245: only two /review Hosting rewrites changed; all other controls match the previous reviewed release.
    '4b5b511328b4b319aad34f9dccc6f0ccf185295082a78d7dceba3f81c171a170',
    // Source PR #250: DEV project deletion Queue and DLQ bindings only.
    '1e0ca9b9c6e271105ae79fbea2f708f89b722456b56d25ee1610f788e9ced1ad',
    // Adds isolated PROD Queue bindings and pins the additive deletion checkpoint/budget migration.
    '5aa99e06691964172ac4a4b5603de56196d30923a83077f57ba80274f9c3a1a9',
    // Source PR #257: invocation logs at 100%, query-string redaction and traces sampled at 1%.
    'a5d1d5b44756cbddc17b6f646575eef0577529da9a500e5e3ef55f40737bed40',
    // Source PR #261 DEV only: exact additive migration guard for 0049_client_deletion.sql.
    'c88d52b547f651d9901d74b0a149e8c999430aa4dfb5e25dae58a529378392ed',
    // Source PR #262 DEV only: exact additive migration guard for 0050.
    '4000ef5fd3b376c0d70d91d51aab637e85c1375f89afe6ce143b668067e11120',
    // Source PR #265 DEV only: exact 0051 additive migration guard; artifact 15278071064.
    '946682433ffd9b528a0e4f808aa6a0f391672b18e2758e2ceba64526d9888392',
    // Source PR #267 DEV only: proposed exact 0052 additive migration guard, independent artifact review required.
    '25c5d938a5902965a430bac45da4d0328d0f6fb8b36157ef32c171d50221b068',
    // DEV-only: Web PR #268, private artifact 15324930435; exact four Backoffice Access vars.
    '7edda5d6d1c03f61a36af90ac587b7f6e68d55124e1af091b4f558973b76a778',
    // Web #268: exact DEV package controls reconstructed from verified artifact 15324930435, adding only four PROD Access vars.
    'c2a8f42791d363201758c069518f8b44b328f3700f8726bc95b613e3ddd838af',
    // Web #276 DEV: exact 0053–0057 migration guard and default-off PROD admin/identity flags; verified against the prior reviewed control set.
    '1f7c72b684095dcef0665fa665d5f28c47b574a53935e72cda92c9b68fdbd0eb',
    // Web #278: only PROD admin and identity rollout variables change to true; DEV unchanged.
    '45b2b9e5d70fbe1a5e4d0f95deaa41d8cf733f400f32c0e6854c9f6abb2cb70b',
    // DEV only: web #280; exact ws 8.23.1 security override and lockfile, all other controls unchanged.
    'd14ab84e670a6aa65de2ae54b4fb42f1d9f30e60886b19078d1ae65ea7a355a2',
    // Web #303 DEV only: exact preview rewrite, frame ancestors and noindex. Other controls unchanged.
    '472ef68bc0ee6e8399b79b897fa456aa02aae70f48663ef249eed224873791c4',
    // Welcome upload DEV only: adds the exact private campaign R2 binding; no workspace or PROD binding.
    '1974ca0c3337527c7bc78f46f9d2a31965cda55390b000b032387edb903baf33',
  ],
  prod: [
    // Phase 1: web #348 / #349 retention and Drive safety; existing app privacy routes intentionally remain.
    '2e316982cf40f6a045cc96b70c8a028fa7357460b82091ea463fc6011dab87ad',
    // Web #347 / #348 / #349: exact combined Hosting controls and default-off MCP 60-day capability.
    'ffed64ee9aa63fe124b0c6398c15ff0689d7ca638c5cce80139efdbe36479a8b',
    // Web #343: exact active PROD artifact 16555608606; consent route restores strict-origin only.
    'fd95cdee7307cb5bd91c7b09a47b069ad2914131f67aea90e36b0f5409d4db9d',
    // Web #341: exact production activation artifact 16552541092 from owner master run 48838134187.
    'aceb101da758e4290b31d924aa55f707397403ef5747c957f7829adf5fbaa333',
    // Web #340: exact reviewed migration-policy update, MCP stays disabled; run 48833441635, PROD artifact 16550252031.
    '117ad053f73067a868db9b6b298dd61d68cad434d9ed4f7c47c04d0a2b247c6f',
    // Web #338: exact disabled MCP controls from immutable release 48818677202, PROD artifact 16539188631.
    '2240c2b6d809499364bc7f74822f866491c90f1117dca2586bbde2a7a85ff838',
    // Team schema review: exact controls; confirm against immutable source artifact before merge.
    '6e574e7545ab6760d073ad5abb701c67735ac893b4f75523ba196fbdf48ef999',
    // Web #309: adds dedicated private workspace R2 bindings, no migration or executable changes.
    '5621950b0e08398b5e713191375542d71f4485e41bceb2ea7e914a7f46a5426c',
    // Web #307: same additive migration, exact PROD preview route, private PROD campaign bucket.
    'fc4534f401ac29fa20aed98a5de2240532dafa75392814d624da2aec1767836c',
    '688c83854902ac52c30503d4e8dabf880dbbf87ac84950b3882ba5c99450d150',
    // Same reviewed additive migration as DEV, with the production configuration.
    'de808f12894c50f8d32d432446ada76be888e6ff7d215c60b2cf4eeecbc97445',
    // Exact additive nullable review-comment avatar migration, already validated in DEV.
    '93a747c76eab7892ffac709d6a741386387f76ce5ada49a93364c2923310f962',
    // Same exact Hosting rewrite changes in PROD; no auth, Firestore, Worker or deployment executable changes.
    '4b4813da4760e128e9b4b032634960177d7e58a4784d928a7935bbce72ee5ef7',
    // Source PR #250 adds DEV-only queue bindings to the shared Wrangler file.
    '6eb01d59689c3294235c4cc255232a4eeae79768b192b9b9b6e9bccf39d1eb88',
    // Same exact controls as DEV with the reviewed production Hosting configuration.
    '5eca70bc33658d05662984a1102ce26e3bfbc5ad39f72f06b2d7501b9b564fd7',
    // Source PR #257: same telemetry controls as DEV, with reviewed production Hosting config.
    'f423c05f178cb3cf64263e6ecf49408ac6a6652cc237f55d8e6bb743bfb8bbda',
    // Source PR #261: exact independently reviewed 0049 additive migration guard, production package.
    '5ecfc89583fc226d5ab312b70c830b7ec917f70ae89c83d7b72b0c66959f7568',
    // Source PR #262: exact reviewed 0050 additive migration guard, production package.
    '91da2268789961837d72c3b5746bc7a414f9a1e7b6408924f22e63a8d20ff4e9',
    // Source PR #267: exact PROD control set for additive dispatch and circuit migrations 0051/0052.
    'fce5965aab0d7c9cd88ed9379a59eb4514bf04299083b4500b195860b7b6fa40',
    // Web #268: exact PROD package controls reconstructed from verified artifact 15292873277, adding both isolated Access configurations.
    'e58e6cabcb1d2a1bf9f1c96758a3144bf121ccfa5feb6c79bd5fb353313b1ee3',
    // Web #276: exact reviewed PROD controls, same 0053–0057 guard as DEV; administrative and identity write flags remain false.
    '2a784e5326f90718e623230a79ab9e5bc14983a6abd6dbcfb67a0883c2094a51',
    // Web #278: exact owner-approved PROD admin rollout. Dedicated identity credential remains mandatory.
    '7fe9dfb1635257f872c06166a743dce73a4fb9ca5901005ea6e42bf9e8bbd740',
    // Web #280: exact owner-approved ws 8.23.1 security override and lockfile, homologated in DEV.
    'ee56bacb6ef22ecd73d6e3ea39226610b8cffcad180dc74da3e7f750b2f8cbdf',
  ],
};

const controls = /^(?:api\/(?:package(?:-lock)?\.json|wrangler\.jsonc|scripts\/[a-z0-9-]+\.mjs)|scripts\/[a-z0-9-]+\.mjs|shared\/environments\.ts|firebase\.json)$/;
const content = /^(?:api\/worker\.js|api\/migrations\/\d{4}_[a-z0-9_]+\.sql|firestore\.(?:rules|indexes\.json)|dist\/.+)$/;

export function releaseControlFingerprint(files, target) {
  const reviewed = [];
  for (const {path, sha256} of files) {
    if (target === 'prod' && /^mcp\/(?:issuer|server)\.worker\.js$/.test(path)) continue;
    if (controls.test(path) || (target === 'prod' && (path === 'firebase.site.prod.json' || /^mcp\/(?:issuer|server)\.wrangler\.jsonc$/.test(path)))) {
      reviewed.push([path, sha256]);
    } else if (!content.test(path) && !(target === 'prod' && /^dist-site\/.+$/.test(path))) {
      throw new Error('Unexpected file in the deployment package.');
    }
  }
  reviewed.sort((a, b) => a[0] === b[0] ? 0 : a[0] < b[0] ? -1 : 1);
  return createHash('sha256').update(JSON.stringify(reviewed)).digest('hex');
}

export function verifyReleaseControls(files, target) {
  if (!approved[target]?.includes(releaseControlFingerprint(files, target))) {
    throw new Error('Deployment scripts, dependencies or configuration require independent review in the controller.');
  }
}
