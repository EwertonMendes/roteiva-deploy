# Protected Cloudflare queues, crons and routes without artifacts

The regular code-only deployment keeps its existing defaults when no
infrastructure plan is supplied. The new release paths run in the existing
environment mutexes and preserve Cloudflare/Firebase approvals and receipts.

## Queues and crons coupled to the Worker release

A controller-owned descriptor at
`infra/approved/cloudflare-queue-releases/<plan_id>.json` pins:
`schema` (1), `target`, `sourceSha`, `previousWorker`, `configSha256`
(the exact sealed staged Wrangler file), `beforeQueues`, and optional
`beforeCrons` (the full verified previous schedule set). The desired state is
read from the same sealed configuration already used for Worker publication.
Use `bindCloudflareQueueRelease` in the review-only controller to calculate its
`reviewedDigest`; enter it as `queue_plan_digest`. When these inputs are supplied,
the release requires the first attempt, same repository owner, current master,
and the environment's explicit enable flag. Do not log the full descriptor.

The authenticated writer verifies the old app and D1 state, then creates only
reviewed, absent queues and DLQs before version upload. It verifies the uploaded
bindings, promotes the one exact Worker, attaches new consumers, and applies the
complete reviewed cron set. Every transition is read back. No queue is adopted,
renamed, deleted or retried after an uncertain response. PROD requires current
accepted DEV for the same source and equivalent desired settings; enable flags
remain off until protected DEV evidence is reviewed. A failed infrastructure
stage prevents the normal release receipt; inspect provider state before
dispatching anything again. For an existing consumer-only update, use the
separate snapshot reconciliation stage (existing protected DEV apply; PROD
verification-only until that transition is separately enabled).

## Exact new routes

The protected `cloudflare-web-triggers.yml` workflow accepts `route-plan` and
`route-apply`. Review a descriptor at
`infra/approved/cloudflare-triggers/<plan_id>.json` with
`schema`, `sourceSha`, `configSha256` (exact private source Wrangler file),
`aggregateCore` (accepted recurring PROD payload), and `route` containing the
target, zone, worker, live version, literal pattern and full route baseline.
Generate the immutable digest in `route-plan` without Cloudflare credentials.
Apply requires that digest, protected PROD approval, the existing version
annotation, exact active Worker, active zone and no overlapping route.
DEV never gets zone permissions or falls back to PROD. The path audit and
runtime health checks do not require DNS changes, broad routes, or a new domain.
An Actions mutex does not protect against concurrent dashboard writes; the
controller must be the exclusive ordinary writer for these resources.
