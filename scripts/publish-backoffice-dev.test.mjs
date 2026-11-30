import {test} from 'node:test';
import assert from 'node:assert/strict';
import {validateAccess} from './publish-backoffice-dev.mjs';

const hostname = 'roteiva-backoffice-dev.roteiva-dev.workers.dev';
const provider = {id: '8a80ee2c-3e72-4a03-9f2c-ab4629ff1605', type: 'google', config: {pkce_enabled: true}};
const organization = {auth_domain: 'weathered-math-662c.cloudflareaccess.com'};
const app = {
  id: '8ed65ee6-8d4e-40df-859a-dce251f78784',
  type: 'self_hosted',
  aud: '4b36e450aa850a589a957adc7fa332869a787ca95faaf06f70089a537e75b59e',
  domain: hostname,
  destinations: [{type: 'public', uri: hostname}],
  allowed_idps: [provider.id],
  session_duration: '24h',
  http_only_cookie_attribute: true,
  mfa_config: {mfa_disabled: true},
};
const allow = {decision: 'allow', include: [{email: {email: 'ewertonmendes9@gmail.com'}}]};

test('requires the exact DEV Access hostname, identity, owner-approved MFA setting and default-deny policy', () => {
  assert.doesNotThrow(() => validateAccess(app, [allow], provider, organization));
  for (const change of [
    {aud: 'b'.repeat(64)},
    {session_duration: '1h'},
    {session_duration: '720h'},
    {destinations: [{type: 'public', uri: hostname + '/api'}]},
    {mfa_config: {mfa_disabled: false}},
    {allowed_idps: [provider.id, 'one-time-pin']},
  ]) {
    assert.throws(() => validateAccess({...app, ...change}, [allow], provider, organization));
  }
  assert.throws(() => validateAccess(app, [allow, {decision: 'bypass'}], provider, organization));
  assert.throws(() => validateAccess(app, [{...allow, include: [{email_domain: {domain: 'gmail.com'}}]}], provider, organization));
  assert.throws(() => validateAccess(app, [allow], {...provider, config: {}}, organization));
  assert.throws(() => validateAccess(app, [allow], provider, {auth_domain: 'other.cloudflareaccess.com'}));
});
