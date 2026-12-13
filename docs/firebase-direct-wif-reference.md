# Direct Firebase DEV on the existing WIF trust boundary

The standalone Firebase DEV identity probe was refused by Google's attribute condition, before access or deployment. This additive controller change uses the already-authorized `.github/workflows/firebase-release.yml` reference and existing `firebase-development` environment. It does **not** change the WIF provider, claims, IAM, roles, credentials, deployment rules, billing, or existing release logic. The existing production environment and review are unchanged.

## Default off and read-only

Only the verified owner can choose `verify-direct-dev-identity` on controller master with target `development`. The managed boolean toggle `ROTEIVA_WEB_FIREBASE_DIRECT_DEV_IDENTITY_PROBE_ENABLED` must be explicitly set to `true`; it is not set in this PR. Do not combine this with any deployment inputs. Check project and service-account boundaries first, obtain an access token from existing WIF without exporting it or creating credentials files, then call only the read-only permissions probe. The Cloud Resource Manager `testIamPermissions` REST operation checks existing grants and performs no mutation. Verify all legacy, Worker and deployment jobs were skipped. Replace any missing scope only through a separate authorized review; never expand WIF to let the new workflow ref in.

## Future DEV publication is not part of this change

Only after an isolated combined Web build succeeds, review adding a distinct owner-only DEV write job in this same trusted reference. Keep it disabled by default and require explicit DEV confirmation, the exact successful protected Cloudflare live receipt on the same source and controller, a fresh isolated rebuild with authorized masked variables, and independent Firebase stage rehash. Preserve existing account, WIF and protected environments. Index additions must converge to READY before rules/Hosting; final Hosting marker and Storybook byte checks must match. Do not record completion for pending/failed writes, and do not publish PROD from this pilot. The standalone `source-read` verify workflow remains useful without Google credentials.
