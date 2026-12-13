import assert from 'node:assert/strict';
import {releaseBindings, directBindings} from './prepare-backoffice-direct.mjs';
import {execFileSync} from 'node:child_process';
import {appendFileSync, readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const dev = {
  account: '71d7d72a003796ba12b6bf23d149916c',
  accountName: 'Roteiva DEV',
  worker: 'roteiva-backoffice-dev',
  central: 'roteiva-api-dev',
  database: '4fa31040-0cde-45dc-8140-cd784b5463a0',
  host: 'roteiva-backoffice-dev.roteiva-dev.workers.dev',
  issuer: 'https://weathered-math-662c.cloudflareaccess.com',
  app: '8ed65ee6-8d4e-40df-859a-dce251f78784',
  audience: '4b36e450aa850a589a957adc7fa332869a787ca95faaf06f70089a537e75b59e',
  google: '8a80ee2c-3e72-4a03-9f2c-ab4629ff1605',
  email: 'ewertonmendes9@gmail.com',
};
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const root = '/accounts/' + dev.account;
const script = name => root + '/workers/scripts/' + name;
const appPath = root + '/access/apps/' + dev.app;

function requireCheck(value, message) {
  if (!value) throw Error(message);
}

export function validateAccess(app, policies, provider, organization) {
  requireCheck(organization.auth_domain === new URL(dev.issuer).hostname, 'Unexpected Access issuer');
  requireCheck(app.id === dev.app && app.type === 'self_hosted' && app.aud === dev.audience &&
    app.domain === dev.host && app.destinations?.length === 1 &&
    app.destinations[0].type === 'public' && app.destinations[0].uri === dev.host, 'Unexpected Access application');
  requireCheck(app.allowed_idps?.length === 1 && app.allowed_idps[0] === dev.google &&
    provider.id === dev.google && provider.type === 'google' && provider.config?.pkce_enabled === true &&
    app.session_duration === '24h' && app.http_only_cookie_attribute === true, 'Unexpected Access identity or session configuration');
  // Explicit owner decision: application-level MFA is disabled only in DEV.
  requireCheck(app.mfa_config?.mfa_disabled === true, 'Unexpected DEV Access MFA policy');
  const [policy] = policies;
  requireCheck(policies.length === 1 && policy.decision === 'allow' && policy.include?.length === 1 &&
    Object.keys(policy.include[0]).length === 1 && policy.include[0].email?.email === dev.email &&
    !policy.exclude?.length && !policy.require?.length ,
    'Unexpected Access allow policy');
}

function getBinding(bindings, name, type) {
  const matches = bindings.filter(binding => binding.name === name && binding.type === type);
  requireCheck(matches.length === 1, 'Missing reviewed Worker binding: ' + name);
  return matches[0];
}

function checkVariables(bindings, values) {
  for (const [name, expected] of Object.entries(values)) {
    requireCheck(getBinding(bindings, name, 'plain_text').text === expected, 'Unexpected Worker variable: ' + name);
  }
}

async function activeVersion(api, worker) {
  const {deployments} = await api(script(worker) + '/deployments');
  const [latest] = deployments;
  const [version] = latest?.versions ?? [];
  requireCheck(latest?.versions.length === 1 && version.percentage === 100 && uuid.test(version.version_id),
    'Worker must be serving one full version: ' + worker);
  const details = await api(script(worker) + '/versions/' + version.version_id);
  requireCheck(details.id === version.version_id, 'Worker version changed while verifying');
  return details;
}

async function verifyCentral(api, versionId) {
  const current = await activeVersion(api, dev.central);
  requireCheck(!versionId || current.id === versionId, 'Central DEV API deployment differs from the reviewed version');
  const {bindings} = current.resources;
  requireCheck(getBinding(bindings, 'DB', 'd1').database_id === dev.database, 'Unexpected central D1 database');
  getBinding(bindings, 'BACKOFFICE_FIREBASE_READER_CREDENTIALS_JSON', 'secret_text');
  checkVariables(bindings, {
    ENVIRONMENT: 'dev',
    FIREBASE_PROJECT_ID: 'roteiva-web-dev',
    BACKOFFICE_READ_ENABLED: 'true',
    BACKOFFICE_ACCESS_AUDIENCE: dev.audience,
    BACKOFFICE_ACCESS_ISSUER: dev.issuer,
    BACKOFFICE_ADMIN_EMAIL: dev.email,
  });
  return current.id;
}

async function verifyAccess(api) {
  validateAccess(...await Promise.all([
    api(appPath),
    api(appPath + '/policies'),
    api(root + '/access/identity_providers/' + dev.google),
    api(root + '/access/organizations'),
  ]));
}

async function verifyNoAlternateRoutes(api) {
  // The reviewed Worker authenticates only the exact host before forwarding any
  // request to assets or RPC. Route inventory also rules out Custom Domains.
  const [domains, subdomain] = await Promise.all([
    api(root + '/workers/domains?service=' + dev.worker),
    api(root + '/workers/subdomain'),
  ]);
  requireCheck(!domains.some(domain => domain.service === dev.worker) &&
    subdomain.subdomain === 'roteiva-dev', 'Unexpected alternative DEV route or account subdomain');
}

export function deployConfig(sha) {
  return {
    account_id: dev.account,
    name: dev.worker,
    main: './worker/index.js',
    compatibility_date: '2026-10-17',
    workers_dev: true,
    preview_urls: false,
    assets: {
      directory: './dist',
      binding: 'ASSETS',
      run_worker_first: true,
      not_found_handling: 'single-page-application',
    },
    services: [{binding: 'ROTEIVA_ADMIN', service: dev.central, entrypoint: 'RoteivaAdmin'}],
    vars: {
      ENVIRONMENT: 'dev',
      BACKOFFICE_READ_ENABLED: 'true',
      ACCESS_ISSUER: dev.issuer,
      ACCESS_AUDIENCE: dev.audience,
      ADMIN_EMAIL: dev.email,
      BACKOFFICE_SOURCE_SHA: sha,
    },
    observability: {
      enabled: true,
      head_sampling_rate: 1,
      redact_query_string: true,
      logs: {invocation_logs: true},
      traces: {enabled: true, head_sampling_rate: 0.01},
    },
  };
}

async function smokeUnauthenticated() {
  for (const path of ['/', '/api/session', '/api/users', '/brand/roteiva-wordmark-black.svg']) {
    const response = await fetch('https://' + dev.host + path, {
      redirect: 'manual',
      signal: AbortSignal.timeout(10_000),
    });
    const destination = new URL(response.headers.get('location') ?? '/', 'https://' + dev.host);
    requireCheck([302, 303, 307, 308].includes(response.status) &&
      destination.origin === dev.issuer && destination.pathname.startsWith('/cdn-cgi/access/login/'),
      'Unauthenticated request did not reach the expected Access challenge');
    await response.body?.cancel();
  }
}

export async function verifyAcceptedDev(api, sha, centralVersion, artifactId, zipDigest) {
  requireCheck(/^[1-9][0-9]*$/.test(artifactId??'') && /^sha256:[a-f0-9]{64}$/.test(zipDigest??''), 'Invalid artifact acceptance identity');
  const {version} = await verifyDevRelease(api, sha, centralVersion,
    () => ({BACKOFFICE_ARTIFACT_ID:artifactId, BACKOFFICE_ARTIFACT_DIGEST:zipDigest}));
  return version;
}

export async function verifyDirectAcceptedDev(api, sha, centralVersion, runId) {
  return verifyDevRelease(api, sha, centralVersion, bindings => directBindings({
    transport: 'direct', runId, buildDigest: getBinding(bindings, 'BACKOFFICE_BUILD_DIGEST', 'plain_text').text,
  }));
}

async function verifyDevRelease(api, sha, centralVersion, getReleaseBindings) {
  requireCheck(/^[a-f0-9]{40}$/.test(sha) && (!centralVersion||uuid.test(centralVersion)), 'Invalid DEV acceptance identity');
  await verifyAccess(api);
  await verifyNoAlternateRoutes(api);
  const pinnedCentral=await verifyCentral(api, centralVersion);
  const published=await activeVersion(api,dev.worker);
  const config=deployConfig(sha);
  const release = getReleaseBindings(published.resources.bindings);
  checkVariables(published.resources.bindings,{...config.vars,...release});
  const service=getBinding(published.resources.bindings,'ROTEIVA_ADMIN','service');
  requireCheck(service.service===dev.central&&service.entrypoint==='RoteivaAdmin','DEV RPC binding mismatch');
  const subdomain=await api(script(dev.worker)+'/subdomain');
  requireCheck(subdomain.enabled===true&&subdomain.previews_enabled===false,'DEV exposure mismatch');
  await smokeUnauthenticated();
  await verifyCentral(api,pinnedCentral);
  return {version: published.id, buildDigest: release.BACKOFFICE_BUILD_DIGEST};
}

async function main() {
  const {CLOUDFLARE_API_TOKEN: token, BACKOFFICE_DEV_CENTRAL_VERSION: centralVersion, RELEASE_SHA: sha, RUNNER_TEMP: tmp} = process.env;
  assert.ok(token && (!centralVersion||uuid.test(centralVersion)) && /^[a-f0-9]{40}$/.test(sha ?? '') && tmp,
    'Protected deployment credentials or reviewed central version missing');
  const dir = join(tmp, 'backoffice-private-payload');
  const receipt = JSON.parse(readFileSync(join(dir, 'receipt.json'), 'utf8'));
  requireCheck(receipt.sha === sha && receipt.target === 'dev', 'Prepared payload mismatch');
  const api = async (path, body) => {
    const response = await fetch('https://api.cloudflare.com/client/v4' + path, {
      method: body ? 'POST' : 'GET',
      headers: {Authorization: 'Bearer ' + token, 'Content-Type': 'application/json'},
      body: body && JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
    });
    const data = await response.json();
    requireCheck(response.ok && data.success === true && data.result !== null, 'Cloudflare verification failed (HTTP ' + response.status + ')');
    return data.result;
  };
  const account = await api(root);
  requireCheck(account.id === dev.account && account.name === dev.accountName, 'Unexpected Cloudflare account');
  await verifyAccess(api);
  await verifyNoAlternateRoutes(api);
  const pinnedCentral = await verifyCentral(api, centralVersion);
  if (receipt.transport === 'direct') {
    const previous = await activeVersion(api, dev.worker);
    if (process.env.GITHUB_STEP_SUMMARY) {
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, 'Previous active DEV Worker version: `' + previous.id + '` (rollback reference).\n');
    }
  }
  const config = deployConfig(sha);
  Object.assign(config.vars,releaseBindings(receipt));
  writeFileSync(join(dir, 'deploy.json'), JSON.stringify(config), {mode: 0o600, flag: 'wx'});
  const wrangler = fileURLToPath(new URL('../tooling/backoffice-deploy/node_modules/wrangler/bin/wrangler.js', import.meta.url));
  try {
    execFileSync(process.execPath, [wrangler, 'deploy', '--config', 'deploy.json', '--no-bundle'], {
      cwd: dir,
      env: {...process.env, CLOUDFLARE_ACCOUNT_ID: dev.account, WRANGLER_SEND_METRICS: 'false', WRANGLER_WRITE_LOGS: 'false', CI: 'true'},
      stdio: 'pipe',
      timeout: 300_000,
    });
  } catch {
    throw Error('Reviewed Backoffice Worker publication command failed');
  }
  let published;
  try {
    published = await activeVersion(api, dev.worker);
    checkVariables(published.resources.bindings, config.vars);
    const service = getBinding(published.resources.bindings, 'ROTEIVA_ADMIN', 'service');
    requireCheck(service.service === dev.central && service.entrypoint === 'RoteivaAdmin', 'Unexpected published RPC binding');
    const [subdomain, settings] = await Promise.all([api(script(dev.worker) + '/subdomain'), api(script(dev.worker) + '/settings')]);
    requireCheck(subdomain.enabled === true && subdomain.previews_enabled === false &&
      settings.observability?.redact_query_string === true, 'Unexpected published exposure or log policy');
    await verifyAccess(api);
    await verifyNoAlternateRoutes(api);
    await verifyCentral(api, pinnedCentral);
    await smokeUnauthenticated();
  } catch (error) {
    const subdomainPath = script(dev.worker) + '/subdomain';
    try {
      await api(subdomainPath, {enabled: false, previews_enabled: false});
      const state = await api(subdomainPath);
      requireCheck(state.enabled === false && state.previews_enabled === false, 'Unable to verify access closure');
    } catch {
      throw Error('DEV postflight failed and disabling the Backoffice URL could not be confirmed');
    }
    throw Error('DEV postflight failed and the Backoffice URL was disabled. ' + error.message);
  }
  const publishedReceipt = {...receipt, centralVersion:pinnedCentral, worker: dev.worker, workerVersion: published.id};
  console.log(JSON.stringify(publishedReceipt));
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, '\nDEV published Worker version: `' + published.id + '`. Access challenge verified for assets and API. Authenticated acceptance is separate.\n');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
