# Cloudflare trigger reconciliation (draft, not enabled)

This first change is an offline-tested reconciliation core, not a publish path.
It must not be wired directly to checkout code from a PR. It accepts a frozen
reviewed baseline and desired state, calculates a deterministic plan digest,
and requires reauthorization and authoritative provider readback between writes.
The controller must be the exclusive ordinary writer to the managed resources;
an Actions mutex does not prevent a simultaneous dashboard/API change.

Supported here: full-list cron edits, updates to existing Worker consumer
settings with unchanged IDs and dead-letter destination, and exact path
changes to already-managed routes. The typed HTTP adapter is covered by fake-provider tests. No DNS/domain
change, new resource creation, bind/unbind, deletion, or production dispatch
is enabled in this draft. The existing release and Firebase/D1 pipelines are untouched.

Before activation:

- Bind a controller-owned descriptor to the approved source/config and exact
  CI run; authenticate the immediate provider baseline using pinned environment
  IDs. Keep validation without infrastructure credentials. Writers use existing
  environment approval, a shared environment mutex, and explicit targets.
- Validate the Cloudflare adapter with signed-in readbacks and protected credentials. Compare the complete
  cron list; preserve fields of Worker queue consumers the plan does not own;
  check routes against the authoritative zone, including overlapping patterns.
- Add explicit lifecycle support for new queues and new routes, separate from
  updates. Use exact absence/identity preconditions and never drop a queue with
  messages or retarget unrelated traffic.
- Sequence resource preparation before Worker promotion where required, and
  route/consumer/cron activation afterward. Retain verified Firestore and D1
  ordering. A failed stage must prevent the final release receipt. Report partial
  state without blindly retrying or rolling back changes to persisted data.
- Verify against disposable DEV Worker and queues; prove that route adoption
  and an isolated route change can be tested without touching production DNS.
  The production zone is not owned by the DEV account. Do not grant the DEV job
  cross-environment zone access to get a green test.

No build artifact, bucket or approval changes are required by the model.
