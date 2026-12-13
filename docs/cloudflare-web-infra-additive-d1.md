# Cloudflare Web infrastructure: independent no-artifact plan and D1 apply

This adds a default-off **infrastructure-only** lane. It is not a Worker, Firebase Hosting, routing, billing or MCP deployment and does not supersede their existing approval paths. No flag, actual migration descriptor, resource setting, or production credential is created with this change.

## What existed

| Capability | Prior controller | This initial no-artifact lane |
| --- | --- | --- |
| D1 application migrations | Published source package, sanity-checked target/SQL, ran pinned Wrangler migrate and could seal uninitialized identity; bundled with Worker release. | Executes only explicitly reviewed additive migrations from the current exact source, using the same Wrangler D1 migration ledger and existing DEV/PROD accounts. An uninitialized D1 identity is a hard stop; never auto-seal or create. |
| Worker runtime, bindings and jobs | Full Wrangler deploy could reconcile metadata/triggers in the supplied config. Existing bindings point to explicit primary D1, two R2 buckets, queue producer/consumer, two crons and three rate limits in each environment. Current PROD also has restricted feedback email and active MCP bindings. File contents are not evidence the workflow provisioned all those services. | Confirms live existing Worker/version, primary D1, declared binding targets, preserved compatibility/secrets shape, queue and dead-letter identities/settings, schedules, previews/subdomain and canonical custom domains. Preserves the exact approved resource snapshot. Does not issue a Worker upload or mutate those resources. |
| Routes/cutover | Canonical app hostnames are managed externally or by the legacy, explicitly selected cutover; source app Worker routes are empty. | No routing or domain mutation. Existing app domain/absence is checked. |
| Firebase rules, indexes, and hosting | Existing Firebase environment/release gates are separate. | This workflow never obtains Firebase credentials. A Firebase-specific infra plan/apply lane must independently verify its own resources. |

## Execution contract
1. Review an **exact controller descriptor** `infra/approved/cloudflare/<slug>.json` through the ordinary owner process on master. The descriptor selects one exact current private source SHA, expected Wrangler config SHA-256, up to five immutable source migration file/SHA-256/typed operations, and explicit reviewed *existing* DEV/PROD resource digests and Worker versions. Current private source CI must pass through the normal owner-master source admission (no fork/PR/archived benchmark proof).
2. Dispatch the separate no-provider-credential plan workflow with its exact target (DEV or PROD). It checks the immutable repository refs, source CI, reviewed descriptor, source blob identity and exact generated typed migration bytes, then prints a bounded digest/count/target summary before the protected apply is eligible. It neither stores a package nor applies anything. The reviewed existing resource digest is a plan expectation, not a claim live state was read in this unprivileged stage.
3. The apply workflow accepts only the owner's exact successful same-controller plan/run/target. PROD additionally requires a successful same-source DEV apply+postflight receipt with precisely the same migration operation digest; the existing protected Cloudflare production reviewer still approves the apply. Routine DEV retains its existing Cloudflare environment, no new organization approval policy. The workflow serializes against the existing per-target release group.
4. Before writing, independently recheck exact live Worker and infrastructure, canonical application D1 environment identity and exact ledger baseline. Verify the affected schema can only be extended. Run one pinned Wrangler `d1 migrations apply DB --remote` using an isolated controller-created directory, fixed canonical target/config, and *only* generated SQL that byte-for-byte matches the approved immutable source. No private app shell script or provider candidate stage executes with credentials. Read actual D1 schema/ledger, canonical existing Worker/resources and health afterwards. No release receipt on a partial/mismatched result, no auto-retry or database restoration. A Worker rollback does not undo D1 changes.

Typed V1 operations are a new ordinary table with simple columns, a nullable column on an existing ordinary table, or a non-unique index on existing columns. No ad hoc SQL, data rewrite, deletion, unique index, trigger, billing/security/identity/connector tables, schema bootstrap or IAM. Approved artifacts are only metadata/digests from GitHub's authenticated successful job, not package files, R2 or cache. Use a separate approved operation for removing/changing existing schema and review D1 Time Travel/backup if recovery is ever needed. Wrangler retains its documented backup/partial migration semantics for CI; a failed migration may leave earlier approved migrations already applied. This is why the lane explicitly stops for inspection on failures.

A descriptor has this documented shape (example only, not a registered plan):

```text
schema: 1
sourceSha: exact current reviewed private master commit
wranglerConfigSha256: exact SHA-256 of immutable api/wrangler.jsonc
targets:
  dev:  { workerVersion: exact current DEV Worker,  existingResourcesDigest: approved live inventory hash }
  prod: { workerVersion: exact current PROD Worker, existingResourcesDigest: approved live inventory hash }
migrations:
  - file: 0099_example_notes.sql
    sha256: exact SHA-256 of generated SQL found in the reviewed immutable source
    operation: { kind: add_nullable_column, table: example_notes, column: { name: details, type: TEXT } }
```

## Scope extension (do not silently downgrade to drift refusal)
- Bind a new **existing** KV/D1/queue or other explicitly supported resource only in a separate immutable Worker-binding plan, verified against provider canonical IDs, version dry run with automatic provisioning disabled and current approved provider gate; publish exactly that staged version with full protected postflight. Keep resource creation as a separate, positive-only target-specific plan and validate existing role/free-tier constraints first.
- For a genuinely approved resource addition, add a typed endpoint-specific adapter using the existing canonical target/account and existing permissions where sufficient. Require absence of the intended name, one narrowly allowed create operation, exact response/readback ID plus provider receipt, and verify all previous resources remained installed. No general create/delete mechanism, no extra billing/R2.
- Cron and consumer endpoints replace whole settings/consumers; do not turn a whole-list PUT into automatic additive sync. Require documented provider conditional update/CAS, or a separately reviewed operational procedure with explicit old/new state, protected exclusive access and verification. Custom domains/route move stay an explicit cutover. Keep Cloudflare and Firebase receipts independent; an infra-changing application release may require both exact green provider proofs before app publication, without sharing either provider's credential.

Primary references: [Wrangler D1 migration commands](https://developers.cloudflare.com/workers/wrangler/commands/d1/), [Cloudflare Schedule Update API](https://developers.cloudflare.com/api/workers/scripts/schedules/methods/update/), [Cloudflare queue consumer update](https://developers.cloudflare.com/api/go/resources/queues/subresources/consumers/methods/update/).

Draft verification scope: synthetic tests and controller policy CI only. No live D1 schema, provider ACL, migration apply, or current live inventory credential was exercised here. Start with a reviewed read-only DEV plan and provider catalog dry read, then an explicitly authorized disposable additive DEV exact-source verification before considering real changes.
