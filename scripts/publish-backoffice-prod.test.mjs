import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readProdIdentity,validateProdAccess,deployConfig,validateDomains,verifyReadPermissions} from './publish-backoffice-prod.mjs';
const env={BACKOFFICE_PROD_ACCESS_ISSUER:'https://prod-example.cloudflareaccess.com',BACKOFFICE_PROD_ACCESS_AUDIENCE:'a'.repeat(64),BACKOFFICE_PROD_ACCESS_APP_ID:'11111111-1111-1111-1111-111111111111',BACKOFFICE_PROD_GOOGLE_ID:'22222222-2222-2222-2222-222222222222'};
const c=readProdIdentity(env),host='backoffice.roteiva.com';
const app={id:c.app,type:'self_hosted',aud:c.audience,domain:host,destinations:[{type:'public',uri:host}],allowed_idps:[c.google],session_duration:'1h',http_only_cookie_attribute:true,mfa_config:{mfa_disabled:true}};
const policy={decision:'allow',include:[{email:{email:'ewertonmendes9@gmail.com'}}]};
const provider={id:c.google,type:'google',config:{pkce_enabled:true}};
const org={auth_domain:'prod-example.cloudflareaccess.com'};
test('PROD rejects reused DEV Access identity and requires its own settings',()=>{
 assert.throws(()=>readProdIdentity({}));
 assert.throws(()=>readProdIdentity({...env,BACKOFFICE_PROD_ACCESS_ISSUER:'https://weathered-math-662c.cloudflareaccess.com'}));
 assert.throws(()=>readProdIdentity({...env,BACKOFFICE_PROD_ACCESS_AUDIENCE:'4b36e450aa850a589a957adc7fa332869a787ca95faaf06f70089a537e75b59e'}));
 assert.doesNotThrow(()=>validateProdAccess(c,app,[policy],provider,org));
 const {mfa_config,...withoutMfa}=app;
 assert.doesNotThrow(()=>validateProdAccess(c,withoutMfa,[policy],provider,org));
 assert.throws(()=>validateProdAccess(c,withoutMfa,[policy],provider,{...org,mfa_config:{allowed_authenticators:['totp']}}));
 assert.throws(()=>validateProdAccess(c,withoutMfa,[{...policy,mfa_config:{mfa_disabled:false}}],provider,org));
 assert.throws(()=>validateProdAccess(c,{...app,mfa_config:{mfa_disabled:false}},[policy],provider,org));
 assert.throws(()=>validateProdAccess(c,app,[policy,{decision:'bypass'}],provider,org));
 assert.throws(()=>validateProdAccess(c,app,[{...policy,include:[{email_domain:{domain:'gmail.com'}}]}],provider,org));
});
test('PROD config never exposes workers.dev or previews and binds only central PROD',()=>{
 const d=deployConfig('a'.repeat(40),c);assert.equal(d.name,'roteiva-backoffice-prod');assert.equal(d.workers_dev,false);assert.equal(d.preview_urls,false);assert.equal(d.assets.run_worker_first,true);assert.deepEqual(d.services,[{binding:'ROTEIVA_ADMIN',service:'roteiva-api-prod',entrypoint:'RoteivaAdmin'}]);assert.equal(d.vars.ENVIRONMENT,'prod');
});
test('custom domain first publication rejects occupied and alternate hostnames',()=>{
 const domain={hostname:host,service:'roteiva-backoffice-prod',zone_id:'356dd14c6ab408e0d305c7a9bc8aae9f',environment:'production',enabled:true,previews_enabled:false};
 assert.doesNotThrow(()=>validateDomains([],false));
 assert.doesNotThrow(()=>validateDomains([domain],true));
 assert.throws(()=>validateDomains([domain],false));
 assert.throws(()=>validateDomains([{...domain,previews_enabled:true}],true));
 assert.throws(()=>validateDomains([{...domain,enabled:false}],true));
 assert.throws(()=>validateDomains([{...domain,service:'other'}],false));
 assert.throws(()=>validateDomains([{...domain,hostname:'other.roteiva.com'}],true));
});

test('PROD permission preflight reports every denied read and never writes',async()=>{
 const calls=[];
 await assert.rejects(verifyReadPermissions(async(path,method)=>{calls.push({path,method});if(path.endsWith('/workers/routes')||path.includes('/dns_records?'))throw Error('HTTP 403');return {}},c),/zone Worker routes: HTTP 403; zone DNS records: HTTP 403/);
 assert.equal(calls.length,10);assert.ok(calls.every(x=>x.method===undefined));
 await assert.doesNotReject(verifyReadPermissions(async()=>({}),c));
});
