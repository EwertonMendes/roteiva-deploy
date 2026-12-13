# Protected Cloudflare trigger reconciliation

This workflow is a separate infrastructure stage sharing the Web release mutex.
It does not change normal Web releases, Firebase, DNS, Worker versions, D1 or
storage. It does not upload or download build artifacts.

A workflow dispatch takes a reviewed descriptor from
`infra/approved/cloudflare-triggers/<plan_id>.json`. The descriptor contains
schema 1, an exact reviewed source master SHA, its Wrangler file SHA-256, and
the before/desired states by environment. The existing CI owner and source
admission are rechecked after protected approval and before each write.
The plan prints its digest without Cloudflare credentials; the provider stage
must reproduce the same digest. The no-op verification stage cannot write.
Production uses the existing approval gate and accepts only no-change
verification at this stage. DEV apply defaults off. A skipped requested
verification/apply is a workflow failure, not a successful deployment.

Scope: full cron-list edits and settings for existing, exact queue consumers.
The generic adapter also handles updates to reviewed exact existing routes, but
the application workflow has no DEV DNS zone and does not authorize production
mutations in this version. Queue creation, route creation, producer binding
publication and canonical release admission are not implemented by this workflow.
No automated deletion, cross-account zone access or traffic cutover is allowed.
A partial or uncertain write stops the pipeline; inspect live state before a
new reviewed plan. Do not re-run blindly.
