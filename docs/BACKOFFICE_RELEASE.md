# Backoffice release controller (initial verification)

Separate workflow, no modification to the existing Roteiva Web release route. The new workflow verifies private source repository ID, owner, exact master/PR SHA, independently pinned CI blob, successful validation job, target, artifact ID, GitHub SHA-256, safe archive types/paths and every file digest. It prints a deployment control fingerprint. **Verification only: no deploy job and no cloud secrets.**

Before enabling deployment:
1. Configure protected backoffice-source-read environment and fine-grained read-only token for the private backoffice repo (contents, pull requests, actions).
2. Review source PR and CI, pin exact reviewed workflow blob and approved package/lock/config fingerprint for each target.
3. Provision isolated Cloudflare Access (Google, exact owner allowlist, separate AUDs), verify DNS ownership, no alternate unprotected route, account IDs, and central RPC.
4. Configure independent protected backoffice-cloudflare-development and backoffice-cloudflare-production environments. Never reuse broad source tokens; production requires owner approval and DEV receipt for exact SHA. Keep public controller free of private artifacts/logs.
5. Extend controller with protected deployment job, downloading/re-verifying artifact after approval, validating reviewed config and binding, using a pinned Wrangler runtime and prebuilt bundle without executing arbitrary source scripts with cloud credentials. Gate on live Access policy, host and backend identity, validate unauthenticated denial and authorized synthetic DEV workflow. Do not auto-deploy PROD.
6. Central backend Wrangler main changed by web PR 268; approve exact new web release-control fingerprint independently (do not relax existing gate).
