# Firestore-only Roteiva Web release (no GitHub artifacts)

The new manual `direct-firebase-infra` operation runs under the existing
canonical Firebase WIF workflow and project environments. Both independent
controls are off by default: `ROTEIVA_FIRESTORE_INFRA_PLAN_ENABLED` only creates
a read-only plan; `ROTEIVA_FIRESTORE_INFRA_APPLY_ENABLED` admits explicit manual
apply operations. The existing `firebase-production` reviewer remains required;
DEV has its usual protection with no new review.

Use exact owner-merged master and exact successful source push CI that ran the
Firestore emulator (`scoped_source_ci_run_id`). The planner retrieves only
the immutable regular Git blobs `firestore.rules` and `firestore.indexes.json`.
There is no release archive, Hosting, Worker, R2, IAM/billing, delete, or field
override operation. The read-only plan fingerprints live ruleset identity and
content, reviewed bytes, and canonical additive missing-index definitions.

For an authorized apply, reuse `direct_rehearsal_run_id` for the independently
successful same-controller **Firestore plan** run, not a Hosting or Cloudflare
receipt. Use `prepare-index` to submit only missing additive indexes. Check with a
new read-only plan until all indexes are ready. With a new exact plan, use
`publish-rules` to publish only the reviewed rules and verify the canonical live
ruleset bytes. Production additionally requires `dev_accept_run_id` to be a
separate successful DEV Firestore no-write plan proving the same source/rules/
indexes are actually converged. These meanings apply only to the new operation;
all other input meanings and flows are unchanged.

A changed provider baseline or ambiguous apply stops the run. Inspect current
state instead of blind retry. This PR does not enable either control or invoke
either provider operation.
