# Scoped Firebase DEV Hosting release contract

This draft has no active workflow or provider credential path. Its caller must be
an explicitly owner-dispatched, default-off job in the existing canonical
`firebase-release.yml` and `firebase-development` environment. No additional
approval gate, workload identity scope, billing, or storage is needed.

1. Before WIF, authenticate `verifyMasterDevPartitionRelease` on the exact
   current reviewed source master, exact successful source push check and same
   controller revision. A PR benchmark or legacy package cannot satisfy it.
2. Before WIF, pass the exact scoped Cloudflare publication and a fresh same
   revision protected no-write observer from
   `verifyScopedDevCloudflareObservation`. Firebase never receives Cloudflare
   authentication. Scope and shared core bytes must still be the same.
3. Rebuild Firebase only in the reviewed offline non-root environment using
   pinned frontend package metadata. Check the exact Firebase and shared scope
   against the authenticated master partition, and seal the independently
   built Firebase-owned DEV Storybook; do not substitute the rehearsal story
   bytes, which can differ across independent builds. Keep the scoped copy
   and these exact hashes in the same trusted job; do not upload an artifact.
   Tooling install stays controller-owned and before WIF.
4. With previously existing Firebase WIF identity, run the scoped Hosting
   routine. It rechecks Cloudflare proof, verifies that the staged reviewed
   Firestore rules and all desired indexes are already ready, verifies the
   live Hosting rollback predecessor, and permits only a single app Hosting
   write followed by live verification (including all four Storybook assets).
   The CLI adapter must invoke only the pinned controller Firebase CLI,
   `--only hosting:roteiva-web-dev --project roteiva-web-dev`, with the
   checked isolated static config and no provider hooks. Any Firestore drift
   blocks Hosting and requires its distinct, existing approved convergence
   phases first. The routine never retries a publication attempt.
5. Keep provider approval/CI protections, ownership and temporary cleanup
   unchanged. Keep the scoped old Hosting version and separate Cloudflare
   rollback version if recovery is needed.

Status while this draft is reviewed: no canonical workflow operation or CLI
adapter is wired until the scoped Cloudflare readback contract is reviewed and
the Firebase-only hosted reconstruction can consume the newly reviewed
master proof. The exact `#352` benchmark passed but is never a deployment receipt.
