import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {appendFileSync,readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
const account='836f81609b80e6b75be8e33d80c59dd5',zone='356dd14c6ab408e0d305c7a9bc8aae9f',worker='roteiva-backoffice-prod',central='roteiva-api-prod',host='backoffice.roteiva.com',database='082ca9da-af45-4162-a581-ed2c8c1938cb',email='ewertonmendes9@gmail.com';
const root='/accounts/'+account,script=name=>root+'/workers/scripts/'+name;
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const shaPattern=/^[a-f0-9]{40}$/;
const check=(ok,message)=>{if(!ok)throw Error(message)};
export function readProdIdentity(env){
 const issuer=env.BACKOFFICE_PROD_ACCESS_ISSUER,audience=env.BACKOFFICE_PROD_ACCESS_AUDIENCE,app=env.BACKOFFICE_PROD_ACCESS_APP_ID,google=env.BACKOFFICE_PROD_GOOGLE_ID;
 check(/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/.test(issuer??'')&&issuer!=='https://weathered-math-662c.cloudflareaccess.com'&&/^[a-f0-9]{64}$/.test(audience??'')&&audience!=='4b36e450aa850a589a957adc7fa332869a787ca95faaf06f70089a537e75b59e'&&uuid.test(app??'')&&uuid.test(google??'')&&app!=='8ed65ee6-8d4e-40df-859a-dce251f78784'&&google!=='8a80ee2c-3e72-4a03-9f2c-ab4629ff1605','Dedicated PROD Access identity required');
 return {issuer,audience,app,google};
}
export function validateProdAccess(c,app,policies,provider,organization){
 check(organization.auth_domain===new URL(c.issuer).hostname,'Wrong PROD Access issuer');
 check(app.id===c.app&&app.type==='self_hosted'&&app.aud===c.audience&&app.domain===host&&app.destinations?.length===1&&app.destinations[0].type==='public'&&app.destinations[0].uri===host,'Wrong PROD Access destination');
 check(app.allowed_idps?.length===1&&app.allowed_idps[0]===c.google&&provider.id===c.google&&provider.type==='google'&&provider.config?.pkce_enabled===true&&app.session_duration==='24h'&&app.http_only_cookie_attribute===true,'Wrong PROD Access identity/session');
 // Owner explicitly opted out of additional Cloudflare application MFA in PROD.
 // Fresh Free organizations may omit MFA configuration at every level.
 check((app.mfa_config?.mfa_disabled===true||(app.mfa_config==null&&organization.mfa_config==null))&&policies.every(p=>p.mfa_config==null||p.mfa_config.mfa_disabled===true),'Unexpected PROD application MFA policy');
 const [policy]=policies;
 check(policies.length===1&&policy.decision==='allow'&&policy.include?.length===1&&Object.keys(policy.include[0]).length===1&&policy.include[0].email?.email===email&&!policy.exclude?.length&&!policy.require?.length,'Unexpected PROD Access policy');
}
export function deployConfig(sha,c){
 check(shaPattern.test(sha),'Invalid source SHA');
 return {account_id:account,name:worker,main:'./worker/index.js',compatibility_date:'2026-10-17',workers_dev:false,preview_urls:false,
 assets:{directory:'./dist',binding:'ASSETS',run_worker_first:true,not_found_handling:'single-page-application'},
 services:[{binding:'ROTEIVA_ADMIN',service:central,entrypoint:'RoteivaAdmin'}],
 vars:{ENVIRONMENT:'prod',BACKOFFICE_READ_ENABLED:'true',BACKOFFICE_ADMIN_WRITE_ENABLED:'true',ACCESS_ISSUER:c.issuer,ACCESS_AUDIENCE:c.audience,ADMIN_EMAIL:email,BACKOFFICE_SOURCE_SHA:sha},
 observability:{enabled:true,head_sampling_rate:1,redact_query_string:true,logs:{invocation_logs:true},traces:{enabled:true,head_sampling_rate:0.01}}};
}
const binding=(bs,n,t)=>{const matches=bs.filter(b=>b.name===n&&b.type===t);check(matches.length===1,'Missing or ambiguous binding '+n);return matches[0]};
function variables(bs,expected){for(const [k,v] of Object.entries(expected))check(binding(bs,k,'plain_text').text===v,'Binding mismatch '+k)}
async function active(api,name){
 const {deployments}=await api(script(name)+'/deployments');const versions=deployments[0]?.versions??[];
 check(versions.length===1&&versions[0].percentage===100&&uuid.test(versions[0].version_id),'Expected one active version '+name);
 const detail=await api(script(name)+'/versions/'+versions[0].version_id);
 check(detail.id===versions[0].version_id,'Version mismatch');return detail;
}
async function verifyCentral(api,c,version){
 const d=await active(api,central);check(!version||d.id===version,'Unreviewed PROD central version');
 const bs=d.resources.bindings;
 check(binding(bs,'DB','d1').database_id===database,'Wrong PROD D1');
 binding(bs,'BACKOFFICE_FIREBASE_READER_CREDENTIALS_JSON','secret_text');
 variables(bs,{ENVIRONMENT:'prod',FIREBASE_PROJECT_ID:'roteiva-web-prod',BACKOFFICE_READ_ENABLED:'true',BACKOFFICE_ADMIN_WRITE_ENABLED:'true',BACKOFFICE_IDENTITY_WRITE_ENABLED:'true',BACKOFFICE_ACCESS_AUDIENCE:c.audience,BACKOFFICE_ACCESS_ISSUER:c.issuer,BACKOFFICE_ADMIN_EMAIL:email});
 return d.id;
}
async function verifyAccess(api,c){
 const app=root+'/access/apps/'+c.app;
 validateProdAccess(c,...await Promise.all([api(app),api(app+'/policies'),api(root+'/access/identity_providers/'+c.google),api(root+'/access/organizations')]));
}
export function validateDomains(domains,attached){
 check(domains.every(d=>d.service!==worker&&d.hostname!==host||d.service===worker&&d.hostname===host&&d.zone_id===zone&&d.environment==='production'&&d.enabled===true&&d.previews_enabled===false),'Unexpected custom domain or hostname already occupied');
 const matches=domains.filter(d=>d.service===worker);
 check(matches.length===(attached?1:0),'Unexpected PROD custom domain count');
 return matches[0];
}
async function routes(api){const rs=await api('/zones/'+zone+'/workers/routes');check(!rs.some(r=>r.script===worker),'Unexpected alternate Worker route')}
async function challenge(c){
 for(const path of ['/','/api/session','/api/users','/brand/roteiva-wordmark-black.svg']){
  const r=await fetch('https://'+host+path,{redirect:'manual',signal:AbortSignal.timeout(10000)});
  const dest=new URL(r.headers.get('location')??'/','https://'+host);
  await r.body?.cancel();
  check([302,303,307,308].includes(r.status)&&dest.origin===c.issuer&&dest.pathname.startsWith('/cdn-cgi/access/login/'),'Expected PROD Access challenge missing');
 }
}
// Test every required read scope before any publication; report only operation names and HTTP codes.
export async function verifyReadPermissions(api,c){
 const probes=[
  ['account metadata',root],
  ['zone metadata','/zones/'+zone],
  ['Access application',root+'/access/apps/'+c.app],
  ['Access policies',root+'/access/apps/'+c.app+'/policies'],
  ['Access Google provider',root+'/access/identity_providers/'+c.google],
  ['Access organization',root+'/access/organizations'],
  ['central Worker deployments',script(central)+'/deployments'],
  ['zone Worker routes','/zones/'+zone+'/workers/routes'],
  ['Worker custom domains',root+'/workers/domains'],
  ['zone DNS records','/zones/'+zone+'/dns_records?name='+encodeURIComponent(host)]
 ];
 const results=await Promise.allSettled(probes.map(async ([label,path])=>{
  try{await api(path);return label}catch(e){throw Error(label+': '+(e instanceof Error?e.message:'request failed'))}
 }));
 const failures=results.filter(r=>r.status==='rejected').map(r=>r.reason.message);
 check(failures.length===0,'PROD read-only preflight failed: '+failures.join('; '));
}
export function validateDns(dns,existing){
 check(Array.isArray(dns)&&(existing?dns.length>0&&dns.every(d=>d.name===host&&['A','AAAA','CNAME'].includes(d.type)&&d.proxied===true):dns.length===0),'Unexpected PROD DNS state; independent review required');
}
// Existing read-only deployments may not contain the rollout binding. Capture
// the actual previous value for preflight and rollback; the candidate always
// must have the explicit true value from deployConfig.
export function previousFacadeVars(sha,c,bindings){
 const expected=deployConfig(sha,c).vars;
 const matches=bindings.filter(b=>b.name==='BACKOFFICE_ADMIN_WRITE_ENABLED');
 if(matches.length===0)delete expected.BACKOFFICE_ADMIN_WRITE_ENABLED;
 else {
  check(matches.length===1&&matches[0].type==='plain_text'&&['true','false'].includes(matches[0].text),'Unexpected previous admin rollout binding');
  expected.BACKOFFICE_ADMIN_WRITE_ENABLED=matches[0].text;
 }
 return expected;
}
function verifyFacade(detail,expected){
 const bs=detail.resources.bindings;variables(bs,expected);
 const service=binding(bs,'ROTEIVA_ADMIN','service');
 check(service.service===central&&service.entrypoint==='RoteivaAdmin','Wrong PROD RPC');
}
async function verifyExposure(api){
 const [subdomain,settings]=await Promise.all([api(script(worker)+'/subdomain'),api(script(worker)+'/settings')]);
 check(subdomain.enabled===false&&subdomain.previews_enabled===false&&settings.observability?.redact_query_string===true,'Unexpected PROD exposure or logging');
}
export function parseUploadedVersion(output){
 const ids=[...output.matchAll(/(?:Worker Version ID|Version ID):\s*([a-f0-9-]{36})/gi)].map(m=>m[1].toLowerCase());
 check(ids.length===1&&uuid.test(ids[0]),'Could not identify uploaded Worker version');return ids[0];
}
// No route changes or forced rollback. Never overwrite a third-party deployment.
export async function updateExisting({previous,current,upload,guard,activate,validate}){
 check(uuid.test(previous),'Invalid previous version');
 const candidate=await upload();
 check(uuid.test(candidate)&&candidate!==previous,'Invalid candidate version');
 await guard();check(await current()===previous,'PROD changed before activation');
 try{
  await activate(candidate);
  await validate(candidate);
  return candidate;
 }catch(e){
  try{
   const live=await current();
   check(live===previous||live===candidate,'Concurrent PROD change; rollback refused');
   if(live===candidate)await activate(previous);
   await validate(previous);
  }catch(rollbackError){throw Error('PROD update failed; rollback not confirmed: '+rollbackError.message+'; inspect deployment immediately')}
  throw Error('PROD update failed; previous version restored and verified: '+e.message);
 }
}
async function main(){
 const {CLOUDFLARE_API_TOKEN:token,BACKOFFICE_PROD_CENTRAL_VERSION:centralVersion,RELEASE_SHA:sha,ACCEPTED_DEV_SHA:accepted,ACCEPTED_DEV_VERSION:acceptedVersion,RUNNER_TEMP:tmp}=process.env;
 check(token&&(!centralVersion||uuid.test(centralVersion))&&shaPattern.test(sha??'')&&accepted===sha&&uuid.test(acceptedVersion??'')&&tmp,'Protected credentials or DEV acceptance missing');
 const c=readProdIdentity(process.env),dir=join(tmp,'backoffice-private-payload'),receipt=JSON.parse(readFileSync(join(dir,'receipt.json'),'utf8'));
 check(receipt.sha===sha&&receipt.target==='prod','Prepared release mismatch');
 const api=async(path,method='GET',body)=>{
  const r=await fetch('https://api.cloudflare.com/client/v4'+path,{method,headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(15000)});
  const d=await r.json();check(r.ok&&d.success===true,'Cloudflare verification failed: '+method+' '+path.split('?')[0]+' HTTP '+r.status);return d.result;
 };
 await verifyReadPermissions(api,c);
 const a=await api(root);check(a.id===account&&a.name==='Roteiva PROD','Wrong PROD account');
 const z=await api('/zones/'+zone);check(z.id===zone&&z.name==='roteiva.com'&&z.account?.id===account,'Wrong PROD zone');
 await verifyAccess(api,c);const pinnedCentral=await verifyCentral(api,c,centralVersion);await routes(api);
 const domains=await api(root+'/workers/domains');
 const existing=domains.some(d=>d.service===worker);
 const domain=validateDomains(domains,existing);
 const dnsPath='/zones/'+zone+'/dns_records?name='+encodeURIComponent(host);
 const dns=await api(dnsPath);
 validateDns(dns,existing);
 const config=deployConfig(sha,c);
 check(Number.isSafeInteger(receipt.artifactId)&&/^sha256:[a-f0-9]{64}$/.test(receipt.zipDigest),'Invalid PROD artifact receipt');
 Object.assign(config.vars,{BACKOFFICE_ARTIFACT_ID:String(receipt.artifactId),BACKOFFICE_ARTIFACT_DIGEST:receipt.zipDigest});
 const wrangler=fileURLToPath(new URL('../tooling/backoffice-deploy/node_modules/wrangler/bin/wrangler.js',import.meta.url));
 const runWrangler=args=>execFileSync(process.execPath,[wrangler,...args,'--config','deploy.json','--no-bundle'],{cwd:dir,env:{...process.env,CLOUDFLARE_ACCOUNT_ID:account,WRANGLER_SEND_METRICS:'false',WRANGLER_WRITE_LOGS:'false',CI:'true'},stdio:'pipe',timeout:300000,encoding:'utf8'});
 if(existing){
  const previous=await active(api,worker);
  const priorSha=binding(previous.resources.bindings,'BACKOFFICE_SOURCE_SHA','plain_text').text;
  const previousVars=previousFacadeVars(priorSha,c,previous.resources.bindings);
  verifyFacade(previous,previousVars);
  const guard=async()=>{
   await verifyAccess(api,c);await verifyCentral(api,c,pinnedCentral);await routes(api);
   const observed=validateDomains(await api(root+'/workers/domains'),true);
   check(observed.id===domain.id,'Existing custom domain changed');
   validateDns(await api(dnsPath),true);
   await verifyExposure(api);await challenge(c);
  };
  await guard();
  const prior=previous.resources.bindings;
  const matches=Object.entries(config.vars).every(([name,text])=>prior.some(b=>b.name===name&&b.type==='plain_text'&&b.text===text));
  if(matches){appendFileSync(process.env.GITHUB_STEP_SUMMARY,'PROD already serves verified artifact; no deployment. Version `'+previous.id+'`.\n');return}
  writeFileSync(join(dir,'deploy.json'),JSON.stringify(config),{mode:0o600,flag:'wx'});
  const current=()=>active(api,worker);
  const candidate=await updateExisting({
   previous:previous.id,
   current:async()=>(await current()).id,
   upload:async()=>{
    let output;try{output=runWrangler(['versions','upload'])}catch{throw Error('PROD version upload failed')}
    const id=parseUploadedVersion(output);
    const detail=await api(script(worker)+'/versions/'+id);
    check(detail.id===id,'Uploaded version mismatch');verifyFacade(detail,config.vars);
    return id;
   },
   guard,
   activate:id=>api(script(worker)+'/deployments','POST',{strategy:'percentage',versions:[{version_id:id,percentage:100}]}),
   validate:async id=>{const detail=await current();check(detail.id===id,'Active version changed');verifyFacade(detail,id===previous.id?previousVars:config.vars);await guard();}
  });
  appendFileSync(process.env.GITHUB_STEP_SUMMARY,'PROD updated existing domain `'+domain.id+'`, previous version `'+previous.id+'`, current `'+candidate+'`, central `'+pinnedCentral+'`, SHA `'+sha+'`. Access challenge verified; authenticated acceptance required.\n');
  return;
 }
 writeFileSync(join(dir,'deploy.json'),JSON.stringify(config),{mode:0o600,flag:'wx'});
 try{runWrangler(['deploy'])}catch{throw Error('PROD Worker publication failed')}
 let attached=false,domainId;
 try{
  const published=await active(api,worker),bs=published.resources.bindings;
  variables(bs,config.vars);
  const service=binding(bs,'ROTEIVA_ADMIN','service');
  check(service.service===central&&service.entrypoint==='RoteivaAdmin','Wrong PROD RPC');
  const [subdomain,settings]=await Promise.all([api(script(worker)+'/subdomain'),api(script(worker)+'/settings')]);
  check(subdomain.enabled===false&&subdomain.previews_enabled===false&&settings.observability?.redact_query_string===true,'Unexpected PROD exposure or logging');
  await verifyAccess(api,c);await verifyCentral(api,c,pinnedCentral);await routes(api);validateDomains(await api(root+'/workers/domains'),false);
  attached=true;
  const domain=await api(root+'/workers/domains','PUT',{hostname:host,service:worker,zone_id:zone,enabled:true,previews_enabled:false});
  domainId=domain?.id;
  check(domainId,'Domain attachment did not return ID');
  const observed=validateDomains(await api(root+'/workers/domains'),true);check(observed.id===domainId,'Domain identity changed');
  // Allow initial certificate and DNS propagation without weakening the challenge.
  for(let i=0;;i++){try{await challenge(c);break}catch(e){if(i===5)throw e;await new Promise(resolve=>setTimeout(resolve,10000))}}
  await verifyAccess(api,c);await verifyCentral(api,c,pinnedCentral);await routes(api);
  check((await active(api,worker)).id===published.id,'PROD version changed during validation');
  const last=await api(script(worker)+'/subdomain');check(last.enabled===false&&last.previews_enabled===false,'Alternate URL enabled');
  appendFileSync(process.env.GITHUB_STEP_SUMMARY,'PROD version `'+published.id+'`, SHA `'+sha+'`, DEV accepted version `'+acceptedVersion+'`. Access challenge verified; authenticated PROD acceptance still required.\n');
 }catch(e){
  if(attached){
   try{
    const matches=(await api(root+'/workers/domains')).filter(d=>d.hostname===host&&d.service===worker&&d.zone_id===zone);
    for(const d of matches){check(!domainId||d.id===domainId,'Unexpected domain ID');await api(root+'/workers/domains/'+d.id,'DELETE')}
    validateDomains(await api(root+'/workers/domains'),false);
   }catch{throw Error('PROD postflight failed; custom domain closure could not be confirmed')}
  }
  throw Error('PROD postflight failed; new hostname not attached or removed: '+e.message);
 }
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)main().catch(e=>{console.error(e.message);process.exitCode=1});
