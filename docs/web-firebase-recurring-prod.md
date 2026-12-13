# Recurring Firebase PROD Hosting: prerequisite verifier

This draft is deliberately **not executable for publication**. Existing `firebase-release.yml` and WIF claims are untouched. Historical pilot, recovery, and Firestore plan/apply paths remain unchanged.

Required integrated producers:

1. Exact current private owner source/master check-only CI; exact controller master and immutable admitted source. Independently reviewed two-build active-MCP PROD receipt from `web-prod-current-master-repro.yml` (proof V1 and exact reviewed workflow blob). Its complete manifest digest and cross-provider aggregate digest are different fields; Firebase scope explicitly comes from the validated partition envelope.
2. Exact canonical DEV acceptance of that same source/CI, with independently observed live Cloudflare and Firebase DEV versions and exact Hosting bytes. The DEV partition root is expected to be target-specific.
3. A successful normal recurring PROD Cloudflare writer for that exact repro run and PROD partition, followed by an independent fresh live observation of the exact version/D1. No old pilot or historical failure recovery receipt can satisfy recurring publication. The writer/observer contract must be reviewed, with exact workflow blobs and step names pinned in code; protect the original observed writer from newer runs before consuming.
4. A fresh reading of the current reviewed controller and source refs at privilege transition, with the exact canonical `firebase-production` review still required. Build app-only Firebase scope isolated with no provider credentials, no Storybook, pinned config, reviewed npm metadata, active MCP production byte equivalence, and rehash before any access token or publisher. The root source is private. Make no DNS/billing/IAM changes; do not publish institutional Hosting or write Firestore. Check existing Firestore rules and indexes and require READY (GET only), compare exact prior immutable Hosting version, publish only canonical app Hosting and verify active release/served exact bytes. Recheck Cloudflare observer recency and latest writer status immediately before any Hosting write.

The contract fixture wrappers preserve workflow owner and exact controller SHA, GitHub artifact count zero, attempt/job identity, and exactly one authenticated proof. It cannot authorize a write independently; future wiring needs actual verified producer pins and successful read-only hosted validation.

