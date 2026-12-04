// Regression tests for the security/abuse fixes: passcode lockout can't be dodged with fake IPs,
// staff login is rate limited, public opens are throttled and alerts can't be flooded,
// demo codes never leak outside demo mode.
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');

async function start(opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'docs-sec-'));
  const app = createApp({ db: openDb(':memory:'), uploadDir: path.join(dir, 'uploads'), mailer: { dev: true, async send() {} }, ...opts });
  const server = await new Promise((ok) => { const s = app.listen(0, () => ok(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const api = async (method, url, { token, body, form, headers = {} } = {}) => {
    const h = { ...headers };
    if (token) h.authorization = `Bearer ${token}`;
    if (body) h['content-type'] = 'application/json';
    const r = await fetch(base + url, { method, headers: h, body: form || (body && JSON.stringify(body)) });
    const t = await r.text(); let json; try { json = JSON.parse(t); } catch { json = t; }
    return { status: r.status, json };
  };
  const admin = (await api('POST', '/api/auth/register-org', { body: { orgName: 'A', name: 'Ada', email: 'ada@a.test', password: 'pass-1234' } })).json.token;
  const form = new FormData();
  form.append('file', new Blob(['%PDF x'], { type: 'application/pdf' }), 'x.pdf');
  const docId = (await api('POST', '/api/documents', { token: admin, form })).json.id;
  return { api, admin, docId, close: () => server.close() };
}

test('a faked X-Forwarded-For does not reset the passcode lockout', async () => {
  const { api, admin, docId, close } = await start(); // default: proxy headers NOT trusted
  const l = (await api('POST', '/api/links', { token: admin, body: { documentId: docId, password: 'right-one' } })).json;
  let last;
  for (let i = 0; i < 12; i++) last = await api('POST', `/api/public/links/${l.token}/sessions`, { body: { password: `bad${i}` }, headers: { 'x-forwarded-for': `10.0.0.${i}` } });
  assert.equal(last.status, 429);
  close();
});

test('guesses spread over many addresses still lock the link (and alert the sharer)', async () => {
  const { api, admin, docId, close } = await start({ trustProxy: true }); // behind a proxy: every guess has a real, different IP
  const l = (await api('POST', '/api/links', { token: admin, body: { documentId: docId, password: 'right-one' } })).json;
  for (let i = 0; i < 50; i++) await api('POST', `/api/public/links/${l.token}/sessions`, { body: { password: `bad${i}` }, headers: { 'x-forwarded-for': `10.0.${i}.1` } });
  const r = await api('POST', `/api/public/links/${l.token}/sessions`, { body: { password: 'right-one' }, headers: { 'x-forwarded-for': '10.9.9.9' } });
  assert.equal(r.status, 429);
  const notes = (await api('GET', '/api/notifications', { token: admin })).json.items.map((n) => n.type);
  assert.ok(notes.includes('locked'));
  close();
});

test('staff login locks after 5 wrong passwords, even for the right one', async () => {
  const { api, close } = await start();
  await api('POST', '/api/auth/register-org', { body: { orgName: 'B', name: 'Bo', email: 'bo@b.test', password: 'pass-1234' } });
  for (let i = 0; i < 5; i++) assert.equal((await api('POST', '/api/auth/login', { body: { email: 'ada@a.test', password: `guess${i}` } })).status, 401);
  assert.equal((await api('POST', '/api/auth/login', { body: { email: 'ada@a.test', password: 'pass-1234' } })).status, 429);
  assert.equal((await api('POST', '/api/auth/login', { body: { email: 'bo@b.test', password: 'pass-1234' } })).status, 200); // others unaffected
  close();
});

test('scripted opens are throttled and cannot flood the sharer with alerts', async () => {
  const { api, admin, docId, close } = await start();
  const l = (await api('POST', '/api/links', { token: admin, body: { documentId: docId } })).json;
  const statuses = [];
  for (let i = 0; i < 50; i++) statuses.push((await api('POST', `/api/public/links/${l.token}/sessions`, { body: { visitorId: `bot${i}` } })).status);
  assert.equal(statuses.filter((s) => s === 201).length, 20);
  assert.equal(statuses.at(-1), 429);
  const items = (await api('GET', '/api/notifications', { token: admin })).json.items;
  assert.equal(items.filter((n) => n.type === 'open').length, 10);   // capped per hour
  assert.equal(items.filter((n) => n.type === 'busy').length, 1);    // plus one "unusual activity" alert
  assert.equal((await api('GET', '/api/dashboard', { token: admin })).json.summary.views, 20);
  close();
});

test('the same viewer opening again within 30 minutes gives one alert, not many', async () => {
  const { api, admin, docId, close } = await start();
  const l = (await api('POST', '/api/links', { token: admin, body: { documentId: docId } })).json;
  for (let i = 0; i < 4; i++) await api('POST', `/api/public/links/${l.token}/sessions`, { body: { visitorId: 'same' } });
  const types = (await api('GET', '/api/notifications', { token: admin })).json.items.map((n) => n.type).sort();
  assert.deepEqual(types, ['open', 'return']);
  close();
});

test('demo code is only handed back in demo mode without a mail server', async () => {
  for (const [opts, expectCode] of [[{ demoLogin: true }, true], [{ demoLogin: false }, false], [{ demoLogin: true, mailer: { dev: false, async send() {} } }, false]]) {
    const { api, admin, docId, close } = await start(opts);
    const l = (await api('POST', '/api/links', { token: admin, body: { documentId: docId, verifyEmail: true } })).json;
    const r = (await api('POST', `/api/public/links/${l.token}/email-code`, { body: { email: 'p@q.test' } })).json;
    assert.equal(!!r.devCode, expectCode, JSON.stringify(opts));
    close();
  }
});
