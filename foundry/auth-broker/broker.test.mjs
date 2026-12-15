import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const anchor = process.env.FOUNDRY_NODE_MODULES_ANCHOR;
const jose = await import(createRequire(anchor).resolve('jose'));

test('isolated Foundry broker signs service and approved workbench grants', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'toc-broker-'));
  const key = join(dir, 'test.json');
  const issuer = 'https://test.invalid/foundry-auth/';
  const audience = 'https://test.invalid/ontology';
  const secret = randomUUID();
  const original = process.env;
  process.env = {
    FOUNDRY_NODE_MODULES_ANCHOR: anchor, BROKER_KEY_FILE: key, BROKER_PORT: '0',
    OAUTH_ISSUER: issuer, OAUTH_AUDIENCE: audience, OAUTH_TENANT_ID: 'test',
    OAUTH_GRANTED_SCOPE: 'ontology:read', OAUTH_WORKBENCH_CLIENT_ID: 'workspace',
    TOC_SERVICE_CLIENT_ID: 'bridge', TOC_SERVICE_CLIENT_SECRET: secret,
    TOC_SERVICE_SUBJECT: 'service:bridge', TOC_WORKSPACE_SUBJECT: 'user:workspace',
    GOOGLE_CLIENT_ID: 'test-client', GOOGLE_CLIENT_SECRET: randomUUID(),
    ALLOWED_EMAILS: 'member@example.invalid',
  };
  const servers = [];
  t.after(async () => {
    process.env = original;
    for (const server of servers) await new Promise(resolve => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  });

  // Keep test requests on loopback. Both Google endpoints are in-process fakes.
  const keypair = await jose.generateKeyPair('RS256');
  const jwk = { ...await jose.exportJWK(keypair.publicKey), kid: 'test', alg: 'RS256' };
  const request = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (String(url) === 'https://www.googleapis.com/oauth2/v3/certs') return Response.json({keys: [jwk]});
    assert.equal(String(url), 'https://oauth2.googleapis.com/token');
    assert.equal(options.body.get('redirect_uri'), issuer + 'google/callback');
    const email = options.body.get('code') === 'allowed' ? 'member@example.invalid' : 'other@example.invalid';
    const token = await new jose.SignJWT({ email, email_verified: true })
      .setProtectedHeader({alg: 'RS256', kid: jwk.kid}).setSubject('mock-user')
      .setIssuer('https://accounts.google.com').setAudience('test-client')
      .setIssuedAt().setExpirationTime('1m').sign(keypair.privateKey);
    return Response.json({id_token: token});
  });

  async function start(name) {
    const { server } = await import('./broker.mjs?' + name);
    servers.push(server);
    if (!server.listening) await once(server, 'listening');
    assert.equal(server.address().address, '127.0.0.1');
    return (path, options = {}) => request('http://127.0.0.1:' + server.address().port + '/foundry-auth/' + path,
      {redirect: 'manual', ...options});
  }
  const api = await start('configured');
  assert.equal((await stat(key)).mode & 0o777, 0o600);
  const keys = await (await api('.well-known/jwks.json')).json();
  assert.equal(keys.keys.length, 1);
  assert.equal(keys.keys[0].d, undefined);
  const verify = async response => {
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const { access_token } = await response.json();
    const {payload} = await jose.jwtVerify(access_token, jose.createLocalJWKSet(keys), { issuer, audience });
    assert.equal(payload.tenant_id, 'test');
    assert.equal(payload.scope, 'ontology:read');
    return payload;
  };
  const service = id => api('oauth/service-token', {
    method: 'POST', headers: {'content-type': 'application/json'},
    body: JSON.stringify({client_id: id, client_secret: secret}),
  });
  assert.equal((await service('unconfigured')).status, 401);
  assert.equal((await verify(await service('bridge'))).sub, 'service:bridge');

  const form = (path, values) => api('oauth/' + path, {method: 'POST', body: new URLSearchParams(values)});
  for (const code of ['allowed', 'denied']) {
    const device = await (await form('device/code', {client_id: 'workspace'})).json();
    const poll = () => form('token', {
      device_code: device.device_code, client_id: 'workspace', grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
    });
    assert.equal((await (await poll()).json()).error, 'authorization_pending');
    const redirect = await api('device?code=' + device.user_code);
    assert.equal(redirect.status, 302);
    const state = new URL(redirect.headers.get('location')).searchParams.get('state');
    const callback = () => api('google/callback?' + new URLSearchParams({code, state}));
    assert.equal((await callback()).status, code === 'allowed' ? 200 : 403);
    assert.equal((await callback()).status, 400);
    if (code === 'allowed') assert.equal((await verify(await poll())).sub, 'user:workspace');
    else assert.equal((await (await poll()).json()).error, 'access_denied');
    assert.equal((await (await poll()).json()).error, 'expired_token');
  }

  process.env.ALLOWED_EMAILS = '';
  process.env.TOC_SERVICE_CLIENT_SECRET = '';
  const disabled = await start('disabled');
  assert.deepEqual(await (await disabled('.well-known/jwks.json')).json(), keys);
  assert.equal((await disabled('oauth/device/code', {method: 'POST'})).status, 503);
  assert.equal((await disabled('oauth/service-token', {method: 'POST'})).status, 503);
  await writeFile(key, 'invalid');
  await assert.rejects(start('bad-key'), SyntaxError);
  assert.equal(await readFile(key, 'utf8'), 'invalid');
});
