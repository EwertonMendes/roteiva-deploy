# Protected Web Firebase DEV write adapter

The actual direct Firebase DEV writer belongs to the existing WIF-approved `.github/workflows/firebase-release.yml` reference. The isolated Firebase workflow is suitable for source-only checks; do not use its write jobs. A prior WIF probe on the new reference failed the existing Google attribute condition. The read-only probe on the trusted legacy reference passed without changing any cloud permission or credential.

This adapter is **off unless separately authorized** with the existing pilot flag `ROTEIVA_WEB_FIREBASE_DIRECT_DEV_ENABLED=true`. It adds no schedule and cannot publish PROD. The controller still serializes DEV with the existing Cloudflare/legacy release identity group. No existing job, deployment approval, WIF claim, billing variable, IAM role, or credential has been changed.

## Before any dispatch

1. Verify the approved isolated builder's exact version completes the no-upload DEV hosted preparation, and the release candidate is still current reviewed private Web master. This adapter pins the exact builder and Cloudflare receipt-guard blobs. Review and update the pins together if the builder/guard changes.
2. Confirm authorized masked build configuration in the existing protected environments. No raw build values in public workflow environment logging, no provider credential in the isolated process, no credential sharing between Cloudflare and Firebase. If the read-only source token cannot read supported variables, use only the separately authorized masked fallback in the protected Firebase development environment; otherwise stop.
3. Review previous live Cloudflare version, Firebase Hosting release and rule state for rollback. Run the protected Cloudflare direct DEV pilot with the final controller master commit and exact approved private rehearsal. Confirm its live 100% version/source receipt; do not interleave a different legacy, direct, or out-of-band Cloudflare deployment. Recheck provider state if any such change may have happened. All Firebase phases require the matching successful Cloudflare receipt from that **same controller master revision**, exact Web source and independently derived DEV core.
4. Leave activation to the owner-approved release. Choose `direct-firebase-dev`, target `development`, the exact source `sha`, `direct_rehearsal_run_id`, `direct_worker_run_id`, and `PUBLICAR FIREBASE DEV`. Leave legacy deployment inputs unset. Run the three mutually exclusive `direct_firebase_phase` operations below; never use the validation probe flag to activate writes.

## Phases

- `prepare-index`: trusted REST plan creates only reviewed missing composite indexes in DEV. Unrelated indexes are never deleted. `CREATING` is not success and does not enable any later phase. Inspect pending or ambiguous provider state; do not blindly repeat writes.
- `publish-rules`: requires all expected indexes READY. If live rules and indexes already match, skip the write; if the read itself failed, stop. Otherwise use locked Firebase CLI for exact reviewed rules only, then read back their live bytes.
- `publish-hosting`: requires converged existing Rules and indexes; publishes only canonical Web DEV Hosting app. Exact app marker and the four Firebase-owned DEV Storybook entry points must match the sealed local hashes. The Firebase success receipt is emitted only after provider readback. This one-job receipt is not the legacy artifact ledger and must not be used alone to authorize PROD. Remove the temporary write flag when the separately authorized pilot is finished.

No GitHub artifact upload, R2, additional billing plan or product change is required. Do not bypass legacy approvals or deploy PROD as part of this pilot.
