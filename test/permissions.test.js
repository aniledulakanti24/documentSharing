// Viewer must give name + email; the sender decides download / screenshot protection,
// and can change those on a link that was already sent.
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
  return { status: r.status, json };
};
const PW = 'test-pass-123';

test.before(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'docs-perm-'));
  const app = createApp({ db: openDb(':memory:'), uploadDir: path.join(dir, 'uploads') });
  await new Promise((ok) => { server = app.listen(0, ok); });
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server.close());

test('name + email gate, download and screenshot switches, editable later', async () => {
  const admin = (await api('POST', '/api/auth/register-org', { body: { orgName: 'Acme', name: 'Priya', email: 'priya@acme.test', password: PW } })).json.token;
  await api('POST', '/api/users', { token: admin, body: { name: 'Rohan', email: 'rohan@acme.test', role: 'sales', password: PW } });
  await api('POST', '/api/users', { token: admin, body: { name: 'Sara', email: 'sara@acme.test', role: 'sales', password: PW } });
  const login = async (e) => (await api('POST', '/api/auth/login', { body: { email: e, password: PW } })).json.token;
  const [rohan, sara] = [await login('rohan@acme.test'), await login('sara@acme.test')];

  const form = new FormData();
  form.append('title', 'Pricing');
  form.append('file', new Blob(['%PDF-1.4 test'], { type: 'application/pdf' }), 'pricing.pdf');
  const docId = (await api('POST', '/api/documents', { token: admin, form })).json.id;

  const link = (await api('POST', '/api/links', { token: rohan, body: { documentId: docId, label: 'Jonas', requireName: true, screenshotProtect: true } })).json;
  const meta = (await api('GET', `/api/public/links/${link.token}`)).json;
  assert.deepEqual([meta.requireName, meta.requireEmail, meta.allowDownload, meta.screenshotProtect], [true, true, false, true]);

  // Name and email are both required.
  const open = (body) => api('POST', `/api/public/links/${link.token}/sessions`, { body: { visitorId: 'v1', ...body } });
  assert.equal((await open({ email: 'jonas@northwind.test' })).json.need, 'email');
  assert.equal((await open({ name: 'Jonas Silva' })).json.need, 'email');
  const s = await open({ name: '  Jonas   Silva ', email: 'jonas@northwind.test' });
  assert.equal(s.status, 201);
  assert.equal(s.json.viewerName, 'Jonas Silva');

  // The sender sees the name; the alert names the person.
  const detail = (await api('GET', `/api/links/${link.id}`, { token: rohan })).json;
  assert.equal(detail.viewers[0].name, 'Jonas Silva');
  assert.equal(detail.sessions[0].viewer_name, 'Jonas Silva');
  assert.equal(detail.link.require_name, 1);
  const alerts = (await api('GET', '/api/notifications', { token: rohan })).json;
  assert.ok(JSON.stringify(alerts).includes('Jonas Silva (jonas@northwind.test) opened'));

  // Download is off: the file only streams for viewing.
  const file = `/api/public/links/${link.token}/file?session=${s.json.sessionId}&key=${s.json.key}`;
  assert.equal((await api('GET', file)).status, 200);
  assert.equal((await api('GET', `${file}&download=1`)).status, 403);

  // The sender turns download on and screenshot blocking off after sending.
  assert.equal((await api('PATCH', `/api/links/${link.id}`, { token: sara, body: { allowDownload: true } })).status, 404); // not Sara's link
  assert.equal((await api('PATCH', `/api/links/${link.id}`, { token: rohan, body: {} })).status, 400);
  assert.equal((await api('PATCH', `/api/links/${link.id}`, { token: rohan, body: { allowDownload: true, screenshotProtect: false } })).status, 200);
  assert.equal((await api('GET', `${file}&download=1`)).status, 200);
  const meta2 = (await api('GET', `/api/public/links/${link.token}`)).json;
  assert.deepEqual([meta2.allowDownload, meta2.screenshotProtect], [true, false]);

  // Turning the name off also lets people in without one (and turning email off drops the name).
  await api('PATCH', `/api/links/${link.id}`, { token: rohan, body: { requireEmail: false } });
  const meta3 = (await api('GET', `/api/public/links/${link.token}`)).json;
  assert.deepEqual([meta3.requireName, meta3.requireEmail], [false, false]);
  assert.equal((await open({})).status, 201);
});
