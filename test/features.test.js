// Competitive features: passcode, allow/block lists, NDA, page-by-page analytics,
// completion, notifications, download tracking, versions, CSV export.
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');

let server, base;
const api = async (method, url, { token, body, form } = {}) => {
  const headers = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (body) headers['content-type'] = 'application/json';
  const r = await fetch(base + url, { method, headers, body: form || (body && JSON.stringify(body)) });
  const text = await r.text();
  let json; try { json = JSON.parse(text); } catch { json = text; }
  return { status: r.status, json, headers: r.headers };
};
const PW = 'test-pass-123';
// Test mailer: keeps the last code sent to each address.
const sent = {};
const mailer = { dev: false, async send({ to, subject }) { sent[to] = subject.match(/(\d{6})$/)[1]; } };

test.before(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'docs-feat-'));
  const app = createApp({ db: openDb(':memory:'), uploadDir: path.join(dir, 'uploads'), mailer });
  await new Promise((ok) => { server = app.listen(0, ok); });
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server.close());

async function setup() {
  const admin = (await api('POST', '/api/auth/register-org', { body: { orgName: 'Acme', name: 'Ada', email: `ada${Date.now()}@acme.test`, password: PW } })).json.token;
  const mail = `sam${Date.now()}@acme.test`;
  await api('POST', '/api/users', { token: admin, body: { name: 'Sam', email: mail, role: 'sales', password: PW } });
  const sam = (await api('POST', '/api/auth/login', { body: { email: mail, password: PW } })).json.token;
  const form = new FormData();
  form.append('title', 'Deck');
  form.append('file', new Blob(['%PDF-1.4 v1'], { type: 'application/pdf' }), 'deck.pdf');
  const docId = (await api('POST', '/api/documents', { token: admin, form })).json.id;
  return { admin, sam, docId };
}

test('passcode, allow/block lists and NDA gate the document', async () => {
  const { sam, docId } = await setup();
  const link = (await api('POST', '/api/links', { token: sam, body: {
    documentId: docId, label: 'Globex', recipientEmail: 'priya@globex.test', password: 'open-sesame',
    allowList: '@globex.test, partner@initech.test', blockList: 'intern@globex.test', ndaText: 'Keep it confidential.', watermark: true,
  } })).json;

  const meta = (await api('GET', `/api/public/links/${link.token}`)).json;
  assert.deepEqual([meta.requirePassword, meta.requireEmail, !!meta.ndaText, meta.watermark], [true, true, true, true]);

  const open = (body) => api('POST', `/api/public/links/${link.token}/sessions`, { body: { visitorId: 'v1', ...body } });
  assert.equal((await open({})).json.need, 'password');
  assert.equal((await open({ password: 'nope' })).status, 401);
  assert.equal((await open({ password: 'open-sesame' })).json.need, 'email');
  assert.equal((await open({ password: 'open-sesame', email: 'x@hooli.test' })).status, 403);       // not on allow list
  assert.equal((await open({ password: 'open-sesame', email: 'intern@globex.test' })).status, 403); // block list wins
  // An allowed list turns on email verification: typing an allowed address is not enough.
  assert.equal(meta.verifyEmail, true);
  assert.equal((await open({ password: 'open-sesame', email: 'partner@initech.test' })).json.need, 'code');
  const ask = (body) => api('POST', `/api/public/links/${link.token}/email-code`, { body });
  assert.equal((await ask({ email: 'priya@globex.test' })).json.need, 'password');       // passcode first: no free emails to strangers
  assert.equal((await ask({ password: 'open-sesame', email: 'x@hooli.test' })).status, 403); // never emails people not on the list
  assert.equal((await ask({ password: 'open-sesame', email: 'priya@globex.test' })).json.sent, true);
  assert.equal((await ask({ password: 'open-sesame', email: 'priya@globex.test' })).json.devCode, undefined); // never leaked outside demo
  assert.equal((await open({ password: 'open-sesame', email: 'priya@globex.test', code: '000000' })).json.error.startsWith('Wrong code'), true);
  assert.equal((await open({ password: 'open-sesame', email: 'priya@globex.test', code: sent['priya@globex.test'] })).json.need, 'nda');
  // The code was used up by the NDA step, so ask again and finish.
  await ask({ password: 'open-sesame', email: 'priya@globex.test' });
  const ok = await open({ password: 'open-sesame', email: 'priya@globex.test', code: sent['priya@globex.test'], ndaAccepted: true });
  assert.equal(ok.status, 201);
  assert.ok(ok.json.verifyToken);
  // Next visit: the browser's token replaces the code; a token for another email doesn't work.
  assert.equal((await open({ password: 'open-sesame', email: 'priya@globex.test', verifyToken: ok.json.verifyToken, ndaAccepted: true })).status, 201);
  assert.equal((await open({ password: 'open-sesame', email: 'partner@initech.test', verifyToken: ok.json.verifyToken, ndaAccepted: true })).json.need, 'code');
  // Code requests are throttled (3 per address per 10 minutes).
  assert.equal((await ask({ password: 'open-sesame', email: 'priya@globex.test' })).status, 429);

  // Link details never leak the passcode hash.
  const d = (await api('GET', `/api/links/${link.id}`, { token: sam })).json;
  assert.equal(d.link.password_hash, undefined);
  assert.equal(d.link.has_password, 1);
});

test('passcode guessing is rate limited', async () => {
  const { sam, docId } = await setup();
  const link = (await api('POST', '/api/links', { token: sam, body: { documentId: docId, password: 'right-one' } })).json;
  for (let i = 0; i < 10; i++) await api('POST', `/api/public/links/${link.token}/sessions`, { body: { password: `bad${i}` } });
  const r = await api('POST', `/api/public/links/${link.token}/sessions`, { body: { password: 'right-one' } });
  assert.equal(r.status, 429);
});

test('page-by-page time, completion, notifications, downloads, versions and CSV', async () => {
  const { admin, sam, docId } = await setup();
  const link = (await api('POST', '/api/links', { token: sam, body: { documentId: docId, label: 'Jonas', recipientEmail: 'jonas@nw.test', requireEmail: true, allowDownload: true } })).json;
  const open = async (email, visitorId) => (await api('POST', `/api/public/links/${link.token}/sessions`, { body: { email, visitorId } })).json;
  const beat = (s, body) => api('POST', `/api/public/sessions/${s.sessionId}/heartbeat`, { body: { key: s.key, visible: true, ...body } });

  const s1 = await open('jonas@nw.test', 'a');
  await beat(s1, { seconds: 2, pageCount: 3, pages: { 1: 1, 2: 1 } });
  // Pages cannot claim more time than really passed: 90s claimed, at most ~3s credited.
  await beat(s1, { seconds: 2, pageCount: 3, pages: { 3: 90 } });

  let doc = (await api('GET', `/api/documents/${docId}/detail`, { token: sam })).json;
  assert.equal(doc.document.page_count, null); // not a real PDF: the server can't count it, and the browser's number no longer counts
  assert.deepEqual(doc.pages.pages.map((p) => p.visits), [1, 1, 1]);
  assert.ok(doc.pages.pages[2].seconds <= 5, `page 3 got ${doc.pages.pages[2].seconds}s`);
  assert.equal(doc.visits[0].pages_viewed, 3);
  assert.equal(doc.viewers[0].completion, 1);
  assert.ok(doc.viewers[0].score > 0);

  // Same person again, then someone else (forwarded), then a download.
  const s2 = await open('jonas@nw.test', 'a');
  const s3 = await open('boss@nw.test', 'b');
  assert.equal((await api('GET', `/api/public/links/${link.token}/file?session=${s3.sessionId}&key=${s3.key}&download=1`)).status, 200);
  assert.ok(s2.sessionId);

  const n = (await api('GET', '/api/notifications', { token: sam })).json;
  const types = n.items.map((i) => i.type).sort();
  assert.deepEqual(types, ['completed', 'download', 'forwarded', 'open', 'return']);
  assert.equal(n.unread, 5);
  await api('POST', '/api/notifications/read', { token: sam });
  assert.equal((await api('GET', '/api/notifications', { token: sam })).json.unread, 0);
  // Alerts go to the person who shared, not to others.
  assert.equal((await api('GET', '/api/notifications', { token: admin })).json.items.length, 0);

  doc = (await api('GET', `/api/documents/${docId}/detail`, { token: sam })).json;
  assert.equal(doc.summary.downloads, 1);
  assert.equal(doc.viewers.find((v) => v.email === 'boss@nw.test').forwarded, 1);

  // New version keeps the link working and is recorded.
  const form = new FormData();
  form.append('file', new Blob(['%PDF-1.4 v2 longer'], { type: 'application/pdf' }), 'deck-v2.pdf');
  assert.equal((await api('POST', `/api/documents/${docId}/versions`, { token: sam, form })).status, 403); // sales, not uploader
  assert.equal((await api('POST', `/api/documents/${docId}/versions`, { token: admin, form })).json.version, 2);
  const s4 = await open('jonas@nw.test', 'a');
  const file = await fetch(`${base}/api/public/links/${link.token}/file?session=${s4.sessionId}&key=${s4.key}`).then((r) => r.text());
  assert.equal(file, '%PDF-1.4 v2 longer');
  doc = (await api('GET', `/api/documents/${docId}/detail`, { token: admin })).json;
  assert.equal(doc.document.version, 2);
  assert.equal(doc.versions.length, 1);
  assert.equal(doc.visits[0].doc_version, 2);

  // CSV export, scoped and formula-safe.
  const csv = await api('GET', `/api/export/visits.csv?documentId=${docId}`, { token: sam });
  assert.match(csv.headers.get('content-type'), /text\/csv/);
  assert.equal(csv.json.trim().split('\r\n').length, 5); // header + 4 visits
  assert.match(csv.json, /jonas@nw\.test/);

  // Dashboard includes the follow-up list.
  const dash = (await api('GET', '/api/dashboard', { token: sam })).json;
  assert.ok(dash.hot.length >= 1);
  assert.equal(typeof dash.summary.avg_completion, 'number');
});
