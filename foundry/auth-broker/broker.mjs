#!/usr/bin/env node
/**
 * Lightweight Google OIDC -> MDN Foundry RS256 JWT Broker (Device Flow + JWKS).
 *
 * Bridges Google Cloud OAuth 2.0 Web Client login into the exact OAuth 2.0 Device Flow
 * and RS256 JWT claim contract expected by `@mdn-foundry/engine` in the Hong Kong pilot:
 *   - GET  /foundry-auth/health
 *   - GET  /foundry-auth/.well-known/jwks.json
 *   - POST /foundry-auth/oauth/device/code
 *   - GET  /foundry-auth/device?code=<user_code>
 *   - GET  /foundry-auth/google/callback?code=...&state=...
 *   - POST /foundry-auth/oauth/token
 *   - POST /foundry-auth/oauth/service-token
 *
 * Uses only Node 22 built-ins + `jose` from the deployed engine.
 */
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';

function required(name) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Missing configuration: ${name}`);
  return value;
}

const require = createRequire(required('FOUNDRY_NODE_MODULES_ANCHOR'));
const jose = await import(require.resolve('jose'));

const HOST = '127.0.0.1';
const PORT = Number(process.env.BROKER_PORT || 8788);
const ISSUER = required('OAUTH_ISSUER').replace(/\/?$/, '/');
const AUDIENCE = required('OAUTH_AUDIENCE');
const TENANT_ID = required('OAUTH_TENANT_ID');
const GRANTED_SCOPE = required('OAUTH_GRANTED_SCOPE');
const KEY_FILE = required('BROKER_KEY_FILE');
const GOOGLE_CLIENT_ID = (process.env.GOOGLE_CLIENT_ID || '').trim();
const GOOGLE_CLIENT_SECRET = (process.env.GOOGLE_CLIENT_SECRET || '').trim();
const GOOGLE_REDIRECT_URI = `${ISSUER}google/callback`;
const ALLOWED_EMAILS = new Set(
  (process.env.ALLOWED_EMAILS || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean),
);
const googleEnabled = Boolean(GOOGLE_CLIENT_ID && GOOGLE_CLIENT_SECRET && ALLOWED_EMAILS.size);
const WORKBENCH_CLIENT_ID = googleEnabled && required('OAUTH_WORKBENCH_CLIENT_ID');
const WORKSPACE_SUBJECT = googleEnabled && required('TOC_WORKSPACE_SUBJECT');
const SERVICE_CLIENT_SECRET = (process.env.TOC_SERVICE_CLIENT_SECRET || '').trim();
const SERVICE_CLIENT_ID = SERVICE_CLIENT_SECRET && required('TOC_SERVICE_CLIENT_ID');
const SERVICE_SUBJECT = SERVICE_CLIENT_SECRET && required('TOC_SERVICE_SUBJECT');

if (new URL(ISSUER).protocol !== 'https:' || !ISSUER.endsWith('/foundry-auth/')) {
  throw new Error('OAUTH_ISSUER must be an HTTPS URL ending in /foundry-auth/');
}

const KID = 'toc-foundry-rs256-1';
const googleJwks = jose.createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs'));

async function loadOrCreateKeypair() {
  await fs.mkdir(path.dirname(KEY_FILE), { recursive: true });
  try {
    const raw = JSON.parse(await fs.readFile(KEY_FILE, 'utf8'));
    const privateKey = await jose.importJWK(raw.privateJwk, 'RS256');
    const { kty, e, n } = raw.publicJwk;
    if (!raw.privateJwk.d || kty !== 'RSA' || e !== raw.privateJwk.e || n !== raw.privateJwk.n) {
      throw new Error('Configured keypair does not match');
    }
    return { privateKey, publicJwk: { kty, e, n, kid: KID, alg: 'RS256', use: 'sig' } };
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    const { publicKey, privateKey } = await jose.generateKeyPair('RS256', { extractable: true });
    const privateJwk = { ...(await jose.exportJWK(privateKey)), kid: KID, alg: 'RS256', use: 'sig' };
    const publicJwk = { ...(await jose.exportJWK(publicKey)), kid: KID, alg: 'RS256', use: 'sig' };
    await fs.writeFile(KEY_FILE, JSON.stringify({ privateJwk, publicJwk }, null, 2), { mode: 0o600, flag: 'wx' });
    return { privateKey, publicJwk };
  }
}

const { privateKey, publicJwk } = await loadOrCreateKeypair();

// In-memory short-lived device sessions (10 min TTL)
const byDeviceCode = new Map();
const byUserCode = new Map();
const byState = new Map();

function pruneExpired() {
  const now = Date.now();
  for (const [dc, sess] of byDeviceCode) {
    if (sess.expiresAt <= now) {
      byDeviceCode.delete(dc);
      byUserCode.delete(sess.userCode);
      if (sess.state) byState.delete(sess.state);
    }
  }
}

function makeUserCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  const bytes = crypto.randomBytes(8);
  for (let i = 0; i < 8; i++) {
    if (i === 4) out += '-';
    out += chars[bytes[i] % chars.length];
  }
  return out;
}

async function readBody(req) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > 64 * 1024) throw new Error('Body too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function safeEqual(a, b) {
  const bufA = Buffer.from(String(a), 'utf8');
  const bufB = Buffer.from(String(b), 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function sendHtml(res, status, title, message, ok = true) {
  const color = ok ? '#15803d' : '#b91c1c';
  const html = `<!doctype html><html lang="zh"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><style>body{font-family:-apple-system,BlinkMacSystemFont,sans-serif;max-width:520px;margin:10vh auto;padding:24px;color:#111;background:#f8fafc} .card{background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:28px;box-shadow:0 4px 16px rgba(0,0,0,.04)} h1{margin:0 0 12px;font-size:20px;color:${color}} p{margin:0;line-height:1.6;color:#334155}</style></head><body><div class="card"><h1>${title}</h1><p>${message}</p></div></body></html>`;
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(html),
  });
  res.end(html);
}

export const server = http.createServer(async (req, res) => {
  let verifying;
  try {
    pruneExpired();
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const p = url.pathname;

    if (req.method === 'GET' && p === '/foundry-auth/health') {
      return sendJson(res, 200, {
        status: 'ok',
        issuer: ISSUER,
        audience: AUDIENCE,
        googleConfigured: googleEnabled,
        serviceAuthConfigured: Boolean(SERVICE_CLIENT_SECRET),
        allowedEmailsCount: ALLOWED_EMAILS.size,
      });
    }

    if (req.method === 'GET' && p === '/foundry-auth/.well-known/jwks.json') {
      return sendJson(res, 200, { keys: [publicJwk] });
    }

    if (req.method === 'POST' && p === '/foundry-auth/oauth/device/code') {
      if (!googleEnabled) {
        return sendJson(res, 503, { error: 'google_not_configured', error_description: 'Google OAuth client is not configured yet' });
      }
      const params = new URLSearchParams(await readBody(req));
      const clientId = params.get('client_id') || '';
      if (clientId !== WORKBENCH_CLIENT_ID) {
        return sendJson(res, 400, { error: 'invalid_client' });
      }
      if (byDeviceCode.size >= 1024) return sendJson(res, 429, { error: 'slow_down' });
      const deviceCode = crypto.randomBytes(32).toString('hex');
      let userCode;
      do { userCode = makeUserCode(); } while (byUserCode.has(userCode));
      const session = {
        deviceCode,
        userCode,
        clientId,
        status: 'pending',
        state: null,
        subject: null,
        email: null,
        expiresAt: Date.now() + 600_000,
      };
      byDeviceCode.set(deviceCode, session);
      byUserCode.set(userCode, session);
      return sendJson(res, 200, {
        device_code: deviceCode,
        user_code: userCode,
        verification_uri: `${ISSUER}device`,
        verification_uri_complete: `${ISSUER}device?code=${encodeURIComponent(userCode)}`,
        expires_in: 600,
        interval: 5,
      });
    }

    if (req.method === 'GET' && p === '/foundry-auth/device') {
      const code = (url.searchParams.get('code') || '').trim().toUpperCase();
      const session = byUserCode.get(code);
      if (!session || session.status !== 'pending') {
        return sendHtml(res, 400, '登录链接已失效', '请返回 Foundry Workbench 重新点击「连接账户」。', false);
      }
      if (!googleEnabled) {
        return sendHtml(res, 503, 'Google OAuth 尚未配置', '请联系管理员配置 GOOGLE_CLIENT_ID 与 GOOGLE_CLIENT_SECRET。', false);
      }
      const state = crypto.randomBytes(24).toString('hex');
      if (session.state) byState.delete(session.state);
      session.state = state;
      byState.set(state, session);
      const authUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth');
      authUrl.searchParams.set('client_id', GOOGLE_CLIENT_ID);
      authUrl.searchParams.set('redirect_uri', GOOGLE_REDIRECT_URI);
      authUrl.searchParams.set('response_type', 'code');
      authUrl.searchParams.set('scope', 'openid email profile');
      authUrl.searchParams.set('state', state);
      authUrl.searchParams.set('prompt', 'select_account');
      res.writeHead(302, { Location: authUrl.toString(), 'Cache-Control': 'no-store' });
      return res.end();
    }

    if (req.method === 'GET' && p === '/foundry-auth/google/callback') {
      const error = url.searchParams.get('error');
      const code = url.searchParams.get('code') || '';
      const state = url.searchParams.get('state') || '';
      const session = byState.get(state);
      byState.delete(state);
      if (!session || session.status !== 'pending' || session.state !== state) {
        return sendHtml(res, 400, '登录会话已过期', '请返回 Foundry Workbench 重新发起登录。', false);
      }
      if (error || !code) {
        session.status = 'denied';
        return sendHtml(res, 403, 'Google 登录已取消', '请返回 Foundry Workbench 重新发起登录。', false);
      }
      verifying = session;
      session.status = 'verifying';
      const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        signal: AbortSignal.timeout(10000),
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          code,
          client_id: GOOGLE_CLIENT_ID,
          client_secret: GOOGLE_CLIENT_SECRET,
          redirect_uri: GOOGLE_REDIRECT_URI,
          grant_type: 'authorization_code',
        }),
      });
      const tokenJson = await tokenRes.json().catch(() => ({}));
      if (!tokenRes.ok || !tokenJson.id_token) {
        session.status = 'denied';
        return sendHtml(res, 403, 'Google 令牌交换失败', '无法验证 Google 授权码，请重试。', false);
      }
      const { payload } = await jose.jwtVerify(tokenJson.id_token, googleJwks, {
        issuer: ['https://accounts.google.com', 'accounts.google.com'],
        algorithms: ['RS256'],
        requiredClaims: ['exp', 'sub'],
        audience: GOOGLE_CLIENT_ID,
      });
      const email = String(payload.email || '').toLowerCase();
      if (payload.email_verified !== true || !email) {
        session.status = 'denied';
        return sendHtml(res, 403, '邮箱未验证', 'Google 账号邮箱未验证，拒绝登录。', false);
      }
      if (!ALLOWED_EMAILS.has(email)) {
        session.status = 'denied';
        return sendHtml(res, 403, '无权访问工作台', '该账号没有工作台登录权限。', false);
      }
      if (session.expiresAt <= Date.now()) {
        return sendHtml(res, 400, '登录会话已过期', '请返回 Foundry Workbench 重新发起登录。', false);
      }
      session.status = 'approved';
      session.subject = WORKSPACE_SUBJECT;
      session.email = email;
      return sendHtml(
        res,
        200,
        'Google 登录成功',
        '可以关闭此标签页，返回 TOC Foundry Workbench。',
        true,
      );
    }

    if (req.method === 'POST' && p === '/foundry-auth/oauth/token') {
      const params = new URLSearchParams(await readBody(req));
      const clientId = params.get('client_id') || '';
      const deviceCode = params.get('device_code') || '';
      const grantType = params.get('grant_type') || '';
      if (clientId !== WORKBENCH_CLIENT_ID || grantType !== 'urn:ietf:params:oauth:grant-type:device_code') {
        return sendJson(res, 400, { error: 'invalid_request' });
      }
      const session = byDeviceCode.get(deviceCode);
      if (!session) {
        return sendJson(res, 400, { error: 'expired_token' });
      }
      if (session.status === 'pending' || session.status === 'verifying') {
        return sendJson(res, 400, { error: 'authorization_pending' });
      }
      byDeviceCode.delete(deviceCode);
      byUserCode.delete(session.userCode);
      if (session.status !== 'approved' || !session.subject) {
        return sendJson(res, 403, { error: 'access_denied' });
      }
      const accessToken = await new jose.SignJWT({
        tenant_id: TENANT_ID,
        scope: GRANTED_SCOPE,
        client_id: WORKBENCH_CLIENT_ID,
        email: session.email,
      })
        .setProtectedHeader({ alg: 'RS256', kid: KID, typ: 'JWT' })
        .setIssuer(ISSUER)
        .setAudience(AUDIENCE)
        .setSubject(session.subject)
        .setIssuedAt()
        .setExpirationTime('1h')
        .sign(privateKey);

      return sendJson(res, 200, {
        access_token: accessToken,
        token_type: 'Bearer',
        expires_in: 3600,
        scope: GRANTED_SCOPE,
      });
    }

    if (req.method === 'POST' && p === '/foundry-auth/oauth/service-token') {
      if (!SERVICE_CLIENT_SECRET) {
        return sendJson(res, 503, { error: 'service_auth_not_configured' });
      }
      const rawBody = await readBody(req);
      const contentType = String(req.headers['content-type'] || '').toLowerCase();
      let clientId = '';
      let clientSecret = '';
      if (rawBody.trim()) {
        if (contentType.includes('application/json')) {
          let parsed;
          try {
            parsed = JSON.parse(rawBody);
          } catch {
            return sendJson(res, 400, { error: 'invalid_request' });
          }
          clientId = String(parsed?.client_id || '').trim();
          clientSecret = String(parsed?.client_secret || '').trim();
        } else {
          const params = new URLSearchParams(rawBody);
          clientId = (params.get('client_id') || '').trim();
          clientSecret = (params.get('client_secret') || '').trim();
        }
      }
      if (!clientSecret) {
        const auth = String(req.headers.authorization || '');
        if (auth.startsWith('Bearer ')) {
          clientSecret = auth.slice('Bearer '.length).trim();
        }
      }
      if (clientId && clientId !== SERVICE_CLIENT_ID) {
        return sendJson(res, 401, { error: 'invalid_client' });
      }
      if (!clientSecret || !safeEqual(clientSecret, SERVICE_CLIENT_SECRET)) {
        return sendJson(res, 401, { error: 'invalid_client' });
      }
      const accessToken = await new jose.SignJWT({
        tenant_id: TENANT_ID,
        scope: GRANTED_SCOPE,
        client_id: SERVICE_CLIENT_ID,
      })
        .setProtectedHeader({ alg: 'RS256', kid: KID, typ: 'JWT' })
        .setIssuer(ISSUER)
        .setAudience(AUDIENCE)
        .setSubject(SERVICE_SUBJECT)
        .setIssuedAt()
        .setExpirationTime('1h')
        .sign(privateKey);

      return sendJson(res, 200, {
        access_token: accessToken,
        token_type: 'Bearer',
        expires_in: 3600,
        scope: GRANTED_SCOPE,
        sub: SERVICE_SUBJECT,
        client_id: SERVICE_CLIENT_ID,
      });
    }

    return sendJson(res, 404, { error: 'not_found' });
  } catch {
    if (verifying) {
      verifying.status = 'denied';
      return sendHtml(res, 403, 'Google 登录失败', '请返回 Foundry Workbench 重新发起登录。', false);
    }
    return sendJson(res, 500, { error: 'server_error' });
  }
});

server.listen(PORT, HOST);
