# Protected 60-day MCP retention

The release does not accept arbitrary cron, database destinations, or SQL. The sealed web artifact carries only a **false** capability flag; the protected workflow computes the server configuration. The issuer and application configuration are never modified to enable this job.

1. Confirm the website/controller PRs passed, build the current owner/master SHA using the reviewed immutable release workflow, and independently verify the package provenance and active PROD control fingerprint. A new legal/environment control change requires a new exact fingerprint, not the one predicted for retention alone.
2. Run the protected release for that exact package:
   ```sh
   gh workflow run firebase-release.yml --repo EwertonMendes/roteiva-deploy --ref master \
     -f operation=release -f target=production -f mcp_activate=true -f mcp_retention=enable \
     -f sha=<FULL_SOURCE_MASTER_SHA> -f package_run_id=<VERIFIED_PACKAGE_RUN_ID> \
     -f 'confirmation=DEPLOY ROTEIVA PROD'
   ```
3. Preflight verifies the existing exact production MCP hostname and credentials, the dedicated D1 marker, and the lack of unexpected scheduled jobs. Protected release steps retain the normal Cloudflare and Firebase approvals. Before deploying the MCP server the controller applies and confirms only the three idempotent, additive retention schema objects to the pinned connector D1. Wait for cron registration verification and the existing HTTPS and OAuth smoke tests.
4. In Cloudflare, check the first expected 03:17 UTC cron success and trend the aggregate `roteiva_mcp_session_retention`: alert on missing daily completion, any failed removals or a saturated ten-family batch. No customer-level results belong in logs. Mark retention verified in PROD only after observing the real run, not merely scheduling.

Future active releases default to `mcp_retention=preserve`, using inventory from the same production server and rejecting any unexpected cron. To pause, re-run the same protected workflow with the current compatible active artifact and `mcp_retention=pause`. This disables the flag and explicitly sends an empty cron list without any D1 operation. It does not undo real deletions. Older reviewed code is compatible with an explicit pause, subject to the standard current-source and artifact requirements.

