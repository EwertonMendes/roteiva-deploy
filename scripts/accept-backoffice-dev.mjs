import assert from 'node:assert/strict';
import {appendFileSync} from 'node:fs';
import {verifyAcceptedDev, verifyDirectAcceptedDev} from './publish-backoffice-dev.mjs';
const {CLOUDFLARE_API_TOKEN:token,RELEASE_SHA:sha,BACKOFFICE_DEV_CENTRAL_VERSION:central,DEV_ACCEPTANCE:acceptance,DEV_ARTIFACT_ID:artifactId,DEV_ZIP_DIGEST:zipDigest, DIRECT_RUN_ID:runId}=process.env;
assert.ok(token && /^[a-f0-9]{40}$/.test(sha??'') && acceptance==='HOMOLOGADO DEV '+sha,'Owner must attest authenticated DEV acceptance for this exact master SHA');
const api=async path=>{
 const r=await fetch('https://api.cloudflare.com/client/v4'+path,{headers:{Authorization:'Bearer '+token},redirect:'error',signal:AbortSignal.timeout(15000)});
 const d=await r.json();
 assert.ok(r.ok&&d.success&&d.result!==null,'DEV verification failed: HTTP '+r.status);
 return d.result;
};
const release=runId?await verifyDirectAcceptedDev(api,sha,central,runId):{version:await verifyAcceptedDev(api,sha,central,artifactId,zipDigest)};
const {version,buildDigest}=release;
if(buildDigest)appendFileSync(process.env.GITHUB_OUTPUT,'accepted_build_digest='+buildDigest+'\n');
appendFileSync(process.env.GITHUB_OUTPUT,'accepted_sha='+sha+'\naccepted_version='+version+'\n');
appendFileSync(process.env.GITHUB_STEP_SUMMARY,'Owner attested authenticated DEV acceptance for SHA `'+sha+'`; live DEV version `'+version+'` verified.\n');
