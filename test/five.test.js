// Steps to 5: integrations (webhooks, chat, API keys + REST API), CRM widget, single sign-on,
// and production operations (health checks, backups, clean-up).
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const express = require('express');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');
const { backupDatabase, cleanup } = require('../src/ops');
const { makePdf } = require('./fixtures');

const listen = (app) => new Promise((ok) => { const s = app.listen(0, () => ok(s)); });

async function start(opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'docs-five-'));
  const db = openDb(':memory:');
  const app = createApp({ db, uploadDir: path.join(dir, 'uploads'), mailer: { dev: false, async send() {} }, allowPrivateWebhooks: true, ...opts });
  const server = await listen(app);
  const base = `http://127.0.0.1:${server.address().port}`;
  const api = async (method, url, { token, body, form, headers = {}, redirect = 'follow' } = {}) => {
    const h = { ...headers };
    if (token) h.authorization = `Bearer ${token}`;
    if (body) h['content-type'] = 'application/json';
    const r = await fetch(base + url, { method, headers: h, body: form || (body && JSON.stringify(body)), redirect });
    const t = await r.text(); let json; try { json = JSON.parse(t); } catch { json = t; }
    return { status: r.status, json, headers: r.headers };
  };
  const admin = (await api('POST', '/api/auth/register-org', { body: { orgName: 'Acme', name: 'Ada', email: 'ada@acme.test', password: 'pass-1234' } })).json.token;
  const form = new FormData();
  form.append('title', 'Deck');
  form.append('file', new Blob([makePdf('Deck', ['a', 'b'])], { type: 'application/pdf' }), 'deck.pdf');
  const docId = (await api('POST', '/api/documents', { token: admin, form })).json.id;
  return { api, admin, docId, db, app, dir, base, close: () => server.close() };
}

// A local server that records what it receives.
async function receiver(status = 200) {
  const got = [];
  const app = express();
  app.use(express.text({ type: '*/*' }));
  let code = status;
  app.post('/hook', (req, res) => { got.push({ headers: req.headers, body: req.body }); res.status(code).end(); });
  const server = await listen(app);
  return { url: `http://127.0.0.1:${server.address().port}/hook`, got, setStatus: (c) => { code = c; }, close: () => server.close() };
}

test('webhooks: signed events, event filter, retries, and only public URLs in production', async () => {
  const { api, admin, docId, app, close } = await start();
  const rx = await receiver();
  const hook = (await api('POST', '/api/integrations/webhooks', { token: admin, body: { url: rx.url, events: ['view.opened', 'link.created'] } })).json;
  assert.match(hook.secret, /^whsec_/);

  const l = (await api('POST', '/api/links', { token: admin, body: { documentId: docId, label: 'Jonas', recipientEmail: 'jonas@globex.test' } })).json;
  await api('POST', `/api/public/links/${l.token}/sessions`, { body: { visitorId: 'v1', email: 'jonas@globex.test' } });
  await api('POST', `/api/links/${l.id}/revoke`, { token: admin }); // link.revoked: not subscribed
  await app.locals.integrations.runDeliveries();
  const events = rx.got.map((g) => JSON.parse(g.body).event).sort();
  assert.deepEqual(events, ['link.created', 'view.opened']);

  // Signature: HMAC-SHA256(secret, "<t>.<body>")
  const g = rx.got[0];
  const [, t, v1] = g.headers['x-unifiedtree-signature'].match(/^t=(\d+),v1=([0-9a-f]{64})$/);
  assert.equal(crypto.createHmac('sha256', hook.secret).update(`${t}.${g.body}`).digest('hex'), v1);
  const opened = JSON.parse(rx.got.find((x) => JSON.parse(x.body).event === 'view.opened').body);
  assert.equal(opened.data.link.recipient_email, 'jonas@globex.test');

  // Failing receiver: queued for retry, delivered later.
  rx.setStatus(500);
  const r = (await api('POST', `/api/integrations/webhooks/${hook.id}/test`, { token: admin })).json;
  assert.deepEqual([r.status, r.response_code], ['pending', 500]);
  rx.setStatus(200);
  await app.locals.integrations.runDeliveries(Date.now() + 2 * 60_000);
  const log = (await api('GET', `/api/integrations/webhooks/${hook.id}/deliveries`, { token: admin })).json;
  assert.equal(log.find((d) => d.event === 'test').status, 'delivered');
  rx.close(); close();

  // Production mode refuses private / plain-http targets (SSRF protection).
  const prod = await start({ allowPrivateWebhooks: false });
  for (const url of ['http://example.com/hook', 'https://127.0.0.1/hook', 'https://10.0.0.5/x', 'ftp://example.com']) {
    assert.equal((await prod.api('POST', '/api/integrations/webhooks', { token: prod.admin, body: { url } })).status, 400, url);
  }
  prod.close();
});

test('Slack/Teams alerts go to the person who shared', async () => {
  const { api, admin, docId, close } = await start();
  const rx = await receiver();
  assert.equal((await api('PUT', '/api/me/chat', { token: admin, body: { url: rx.url } })).json.connected, true);
  assert.equal((await api('POST', '/api/me/chat/test', { token: admin })).status, 200);
  const l = (await api('POST', '/api/links', { token: admin, body: { documentId: docId } })).json;
  await api('POST', `/api/public/links/${l.token}/sessions`, { body: { visitorId: 'v', email: 'cfo@globex.test' } });
  await new Promise((r) => setTimeout(r, 150));
  const texts = rx.got.map((g) => JSON.parse(g.body).text);
  assert.ok(texts.some((t) => /connected/.test(t)));
  assert.ok(texts.some((t) => /cfo@globex\.test opened/.test(t)), texts.join(' | '));
  rx.close(); close();
});

test('API keys + REST API: read and write scopes, revocation, contact activity', async () => {
  const { api, admin, docId, close } = await start();
  const read = (await api('POST', '/api/integrations/api-keys', { token: admin, body: { name: 'CRM', scope: 'read' } })).json;
  const write = (await api('POST', '/api/integrations/api-keys', { token: admin, body: { name: 'Zap', scope: 'write' } })).json;
  assert.match(read.key, /^utk_/);
  assert.equal((await api('GET', '/api/v1/documents')).status, 401);
  assert.equal((await api('GET', '/api/v1/documents', { token: read.key })).json.total, 1);

  assert.equal((await api('POST', '/api/v1/links', { token: read.key, body: { documentId: docId } })).status, 403);
  const created = await api('POST', '/api/v1/links', { token: write.key, body: { documentId: docId, label: 'From API', recipientEmail: 'jonas@globex.test' } });
  assert.equal(created.status, 201);
  const s = (await api('POST', `/api/public/links/${created.json.token}/sessions`, { body: { visitorId: 'v', email: 'jonas@globex.test' } })).json;
  await api('POST', `/api/public/sessions/${s.sessionId}/heartbeat`, { body: { key: s.key, seconds: 2, visible: true, pages: { 1: 2 } } });

  const links = (await api('GET', '/api/v1/links', { token: read.key })).json.data;
  assert.ok(links[0].url.includes('/v/'));
  assert.equal(links[0].token, undefined);
  const act = (await api('GET', '/api/v1/contacts/jonas@globex.test/activity', { token: read.key })).json;
  assert.deepEqual([act.visits, act.documents[0].title, act.links_sent.length], [1, 'Deck', 1]);
  assert.equal((await api('GET', '/api/v1/visits', { token: read.key })).json.total, 1);

  await api('DELETE', `/api/integrations/api-keys/${read.id}`, { token: admin });
  assert.equal((await api('GET', '/api/v1/documents', { token: read.key })).status, 401);
  const log = (await api('GET', '/api/audit', { token: admin })).json.map((a) => a.action);
  assert.ok(log.includes('integration.api_key_create') && log.includes('integration.api_key_revoke'));
  close();
});

test('CRM widget: signed URL only, expires, and may only be framed by allowed sites', async () => {
  process.env.EMBED_ORIGINS = 'https://crm.example.com';
  const { api, admin, docId, close } = await start();
  const l = (await api('POST', '/api/links', { token: admin, body: { documentId: docId } })).json;
  await api('POST', `/api/public/links/${l.token}/sessions`, { body: { visitorId: 'v', email: 'jonas@globex.test' } });
  const url = (await api('POST', '/api/integrations/embed/sign', { token: admin, body: { email: 'jonas@globex.test' } })).json.url;
  const path0 = url.slice(url.indexOf('/embed'));
  const ok = await api('GET', path0);
  assert.equal(ok.status, 200);
  assert.match(ok.json, /Document activity · jonas@globex\.test/);
  assert.match(ok.headers.get('content-security-policy'), /frame-ancestors https:\/\/crm\.example\.com/);
  assert.equal(ok.headers.get('x-frame-options'), null);
  // Forged for another contact, or expired: refused.
  assert.equal((await api('GET', path0.replace('jonas%40globex.test', 'ceo%40globex.test'))).status, 403);
  assert.equal((await api('GET', path0.replace(/exp=\d+/, 'exp=1000'))).status, 403);
  // Rotating the secret invalidates old URLs.
  await api('POST', '/api/integrations/embed/rotate', { token: admin });
  assert.equal((await api('GET', path0)).status, 403);
  delete process.env.EMBED_ORIGINS;
  close();
});

test('single sign-on (OpenID Connect) with PKCE, nonce and signed ID tokens; password blocked when enforced', async () => {
  const { generateKeyPair, exportJWK, SignJWT } = await import('jose');
  const { privateKey, publicKey } = await generateKeyPair('RS256');
  const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
  // A tiny identity provider.
  const idp = express();
  idp.use(express.urlencoded({ extended: false }));
  const codes = new Map();
  let issuer;
  let emailClaim = 'sam@acme.test';
  idp.get('/.well-known/openid-configuration', (_q, r) => r.json({ issuer, authorization_endpoint: `${issuer}/authorize`, token_endpoint: `${issuer}/token`, jwks_uri: `${issuer}/jwks` }));
  idp.get('/jwks', (_q, r) => r.json({ keys: [jwk] }));
  idp.get('/authorize', (q, r) => { const code = crypto.randomBytes(8).toString('hex'); codes.set(code, q.query); r.redirect(`${q.query.redirect_uri}?code=${code}&state=${q.query.state}`); });
  idp.post('/token', async (q, r) => {
    const a = codes.get(q.body.code);
    const challenge = crypto.createHash('sha256').update(q.body.code_verifier || '').digest('base64url');
    if (!a || q.body.client_secret !== 'shh' || challenge !== a.code_challenge) return r.status(400).json({ error: 'invalid_grant' });
    const id_token = await new SignJWT({ email: emailClaim, email_verified: true, nonce: a.nonce }).setProtectedHeader({ alg: 'RS256', kid: 'k1' })
      .setIssuer(issuer).setAudience('client-1').setIssuedAt().setExpirationTime('5m').setSubject('u1').sign(privateKey);
    r.json({ access_token: 'x', id_token, token_type: 'Bearer' });
  });
  const idpServer = await listen(idp);
  issuer = `http://127.0.0.1:${idpServer.address().port}`;

  const { api, admin, close } = await start();
  await api('POST', '/api/users', { token: admin, body: { name: 'Sam', email: 'sam@acme.test', role: 'sales', password: 'pass-1234' } });
  assert.equal((await api('PUT', '/api/org/sso', { token: admin, body: { issuer, clientId: 'client-1', clientSecret: 'shh', domains: 'acme.test', enforced: true } })).status, 200);
  const cfg = (await api('GET', '/api/org/sso', { token: admin })).json;
  assert.deepEqual([cfg.configured, cfg.hasSecret, cfg.clientSecret], [true, true, undefined]); // secret never returned
  assert.equal((await api('GET', '/api/auth/sso/check?email=sam@acme.test')).json.sso, true);

  // Password sign-in is blocked for Sam (enforced), still allowed for the admin (break-glass).
  assert.equal((await api('POST', '/api/auth/login', { body: { email: 'sam@acme.test', password: 'pass-1234' } })).json.sso, true);
  assert.equal((await api('POST', '/api/auth/login', { body: { email: 'ada@acme.test', password: 'pass-1234' } })).status, 200);

  // Full round trip: start -> IdP -> callback -> signed in.
  const flow = async () => {
    const { url } = (await api('POST', '/api/auth/sso/start', { body: { email: 'sam@acme.test' } })).json;
    const toApp = (await fetch(url, { redirect: 'manual' })).headers.get('location');
    const cb = await fetch(toApp, { redirect: 'manual' });
    return { location: cb.headers.get('location'), cookie: cb.headers.get('set-cookie') };
  };
  const ok = await flow();
  assert.equal(ok.location, '/app');
  const me = await api('GET', '/api/me', { headers: { cookie: ok.cookie.split(';')[0] } });
  assert.equal(me.json.email, 'sam@acme.test');

  // Someone the IdP knows but who has no account here is refused.
  emailClaim = 'stranger@acme.test';
  assert.match(decodeURIComponent((await flow()).location), /doesn't have an account/);
  // A replayed callback (state already used) is refused.
  emailClaim = 'sam@acme.test';
  const { url } = (await api('POST', '/api/auth/sso/start', { body: { email: 'sam@acme.test' } })).json;
  const toApp = (await fetch(url, { redirect: 'manual' })).headers.get('location');
  await fetch(toApp, { redirect: 'manual' });
  assert.match(decodeURIComponent((await fetch(toApp, { redirect: 'manual' })).headers.get('location')), /expired/);
  idpServer.close(); close();
});

test('operations: health checks, request ids, backups, clean-up', async () => {
  const { api, db, dir, close } = await start();
  const h = await api('GET', '/healthz');
  assert.equal(h.json.ok, true);
  assert.match(h.headers.get('x-request-id'), /^[0-9a-f]{16}$/);
  assert.equal((await api('GET', '/readyz')).json.checks.database, 'ok');
  assert.equal((await api('POST', '/api/auth/login', { body: '{bad json', headers: {} })).status, 400);

  const bdir = path.join(dir, 'backups');
  for (let i = 0; i < 3; i++) { backupDatabase(db, bdir, 2); await new Promise((r) => setTimeout(r, 5)); }
  const files = fs.readdirSync(bdir);
  assert.equal(files.length, 2);
  const { DatabaseSync } = require('node:sqlite');
  assert.equal(new DatabaseSync(path.join(bdir, files[0])).prepare('SELECT COUNT(*) AS n FROM users').get().n, 1);

  db.prepare('INSERT INTO auth_sessions (token, user_id, expires_at) VALUES (?,?,?)').run('old', 1, 1);
  assert.equal(cleanup(db).signIns, 1);
  close();
});
