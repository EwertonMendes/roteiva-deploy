# Backoffice release controller

The Backoffice release workflow verifies the private repository, exact master or PR head, pinned CI blob, validation job, destination, artifact identity, ZIP digest and file manifest. Downloads are bounded to 50 MB and the expanded tar to 40 MB. The extractor accepts regular files under known paths and rejects links, duplicate paths and unexpected entries. The public controller logs release metadata and keeps the private payload on the hosted runner for the duration of the job.

## DEV release

- `backoffice-source-read` and `backoffice-cloudflare-development` accept the controller's `master` branch. Store a fine-grained `BACKOFFICE_SOURCE_READ_TOKEN` in both environments for the preflight and the verification after approval. Scope it to the private Backoffice repository, with Actions, Contents and Pull requests read access.
- `CLOUDFLARE_API_TOKEN` is scoped to the DEV account, with Workers Scripts Write, Account Settings Read and Access read permissions. The workflow checks the account's Workers subdomain and Custom Domains, and the reviewed Worker rejects alternate hosts before serving assets or RPC. The private source credentials and the Cloudflare token run in separate steps.
- Publish the central API through the existing Web controller after independent review of the Web release-control fingerprint. Configure the dedicated Firebase Reader secret on that DEV Worker. Set `BACKOFFICE_DEV_CENTRAL_VERSION` to the reviewed and active version UUID in the protected Backoffice DEV environment.
- Dispatch `backoffice-release.yml` on `master` with `operation=publish-dev`, `target=dev`, the exact release SHA, CI run ID, PR number when applicable and `confirmation=PUBLICAR BACKOFFICE DEV`. The publication uses the controller's own locked Wrangler and deploy configuration. It loads the prebuilt Worker and assets without installing private application dependencies.
- The job validates the exact DEV account, central version, D1 binding identity and Access configuration. It verifies the deployed version and private binding and expects the Access challenge for the root, API and an asset. If postflight fails, it disables the DEV hostname and verifies that closure. Complete authenticated Google/MFA, synthetic user and logout checks before accepting the release.

The DEV Access application already targets `roteiva-backoffice-dev.roteiva-dev.workers.dev`, with the dedicated Google provider, PKCE, exact owner allowlist, a one-hour session and MFA at each login. The `roteiva.com` zone is in PROD. DEV keeps previews disabled and uses its own protected Workers hostname. See [Cloudflare Access for Workers](https://developers.cloudflare.com/workers/configuration/cloudflare-access/).

The reviewed DEV source controls for Backoffice PR #1 commit `66bb39c757a72f23c4493078e7cdb2e1d9514bbf` hash to `387146fb3009da5d2fca859cc63c373cc67700b981b4b9d3837440c7140012d8`. The digest and file manifest are independently rechecked on every dispatch. [Private CI run 46294932780](https://github.com/EwertonMendes/roteiva-backoffice/actions/runs/46294932780)

## PROD prerequisites

The `backoffice-cloudflare-production` environment accepts only `master` and requires the owner's review. The current workflow can verify a PROD artifact. Publication requires a distinct Access application and Google OAuth client, the central API's reviewed PROD version and dedicated reader, and a release gate tied to an authenticated DEV acceptance record for the exact source SHA. Obtain explicit authorization after DEV acceptance before enabling PROD publication.
