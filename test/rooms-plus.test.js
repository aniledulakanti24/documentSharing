// Data room folder access per link, bulk upload into a room, and saved link presets.
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');
const { makePdf } = require('./fixtures');

let server, base;
const api = async (method, url, { token, body, form } = {}) => {
  const headers = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (body) headers['content-type'] = 'application/json';
  const r = await fetch(base + url, { method, headers, body: form || (body && JSON.stringify(body)) });
  return { status: r.status, json: await r.json().catch(() => null) };
};
const PW = 'test-pass-123';
test.before(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'docs-rp-'));
  const app = createApp({ db: openDb(':memory:'), uploadDir: path.join(dir, 'uploads') });
  await new Promise((ok) => { server = app.listen(0, ok); });
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => { server.closeAllConnections(); server.close(); });

test('bulk upload into a room, folder access per link, presets', async () => {
  const admin = (await api('POST', '/api/auth/register-org', { body: { orgName: 'Acme', name: 'Priya', email: 'priya@acme.test', password: PW } })).json.token;
  await api('POST', '/api/users', { token: admin, body: { name: 'Rohan', email: 'rohan@acme.test', role: 'sales', password: PW } });
  const rohan = (await api('POST', '/api/auth/login', { body: { email: 'rohan@acme.test', password: PW } })).json.token;
  const room = (await api('POST', '/api/rooms', { token: rohan, body: { name: 'Deal room' } })).json;

  // Bulk: three files straight into the room's "Legal" folder, two into "Pricing".
  const files = (names) => { const f = new FormData(); for (const n of names) f.append('files', new Blob([makePdf(n, ['One', 'Two'])], { type: 'application/pdf' }), `${n}.pdf`); return f; };
  const legal = files(['NDA_2027', 'Contract', 'DPA']); legal.append('roomId', String(room.id)); legal.append('folder', 'Legal');
  const up = await api('POST', '/api/documents/bulk', { token: rohan, form: legal });
  assert.equal(up.status, 201);
  assert.deepEqual(up.json.documents.map((d) => d.title), ['NDA 2027', 'Contract', 'DPA']);
  const pricing = files(['Price list', 'Discounts']); pricing.append('roomId', String(room.id)); pricing.append('folder', 'Pricing');
  assert.equal((await api('POST', '/api/documents/bulk', { token: rohan, form: pricing })).status, 201);
  const plain = files(['Brochure']); // no room: just the library
  const br = (await api('POST', '/api/documents/bulk', { token: rohan, form: plain })).json;
  assert.equal(br.room, null);
  assert.equal((await api('GET', '/api/documents', { token: admin })).json.length, 6);
  // Limits: no files, too many files, a room you can't see.
  assert.equal((await api('POST', '/api/documents/bulk', { token: rohan, form: new FormData() })).status, 400);
  assert.equal((await api('POST', '/api/documents/bulk', { token: rohan, form: files(Array.from({ length: 26 }, (_, i) => `f${i}`)) })).status, 400);
  const other = files(['X']); other.append('roomId', '9999');
  assert.equal((await api('POST', '/api/documents/bulk', { token: rohan, form: other })).status, 404);

  // A link that only shows the Pricing folder.
  assert.equal((await api('POST', '/api/links', { token: rohan, body: { roomId: room.id, label: 'Buyer', roomFolders: ['Nope'] } })).status, 400);
  const link = (await api('POST', '/api/links', { token: rohan, body: { roomId: room.id, label: 'Buyer', roomFolders: ['Pricing'] } })).json;
  assert.equal((await api('GET', `/api/public/links/${link.token}`)).json.documentCount, 2);
  const visit = (await api('POST', `/api/public/links/${link.token}/sessions`, { body: { visitorId: 'v1' } })).json;
  assert.deepEqual(visit.documents.map((d) => d.folder), ['Pricing', 'Pricing']);
  // Hidden documents can't be opened even by guessing their id.
  const legalId = up.json.documents[0].id;
  assert.equal((await api('POST', `/api/public/room-visits/${visit.roomVisitId}/documents/${legalId}/sessions`, { body: { key: visit.key } })).status, 404);
  const ok = await api('POST', `/api/public/room-visits/${visit.roomVisitId}/documents/${visit.documents[0].id}/sessions`, { body: { key: visit.key } });
  assert.equal(ok.status, 201);

  // Narrow it further after sending: an open document from a now-hidden folder stops serving.
  await api('PATCH', `/api/links/${link.id}`, { token: rohan, body: { roomFolders: ['Legal'] } });
  const file = await fetch(`${base}/api/public/links/${link.token}/file?session=${ok.json.sessionId}&key=${ok.json.key}`);
  assert.equal(file.status, 404);
  const again = (await api('POST', `/api/public/links/${link.token}/sessions`, { body: { visitorId: 'v1' } })).json;
  assert.deepEqual(again.documents.map((d) => d.folder), ['Legal', 'Legal', 'Legal']);
  // Every folder (or an empty list) means the whole room, including folders added later.
  await api('PATCH', `/api/links/${link.id}`, { token: rohan, body: { roomFolders: ['Legal', 'Pricing'] } });
  assert.equal((await api('GET', `/api/links/${link.id}`, { token: rohan })).json.link.room_folders, null);
  assert.equal((await api('PATCH', `/api/links/${(await api('POST', '/api/links', { token: rohan, body: { documentId: br.documents[0].id, label: 'Doc' } })).json.id}`, { token: rohan, body: { roomFolders: ['Legal'] } })).status, 400);

  // Presets: your own, plus shared ones; only admins share; never a passcode.
  assert.equal((await api('POST', '/api/link-presets', { token: rohan, body: { name: 'Shared?', shared: true, settings: { watermark: true } } })).status, 403);
  const mine = (await api('POST', '/api/link-presets', { token: rohan, body: { name: 'Investor', settings: { watermark: true, allowDownload: false, expiresInDays: 30, password: 'secret', ndaText: 'Confidential' } } })).json;
  assert.deepEqual(mine.settings, { allowDownload: false, watermark: true, expiresInDays: 30, ndaText: 'Confidential' });
  await api('POST', '/api/link-presets', { token: admin, body: { name: 'Company default', shared: true, settings: { requireName: true, screenshotProtect: true } } });
  await api('POST', '/api/link-presets', { token: admin, body: { name: 'Admin private', settings: { notify: false } } });
  assert.deepEqual((await api('GET', '/api/link-presets', { token: rohan })).json.map((p) => p.name), ['Company default', 'Investor']);
  const sharedId = (await api('GET', '/api/link-presets', { token: rohan })).json[0].id;
  assert.equal((await api('DELETE', `/api/link-presets/${sharedId}`, { token: rohan })).status, 404); // not his to delete
  assert.equal((await api('DELETE', `/api/link-presets/${mine.id}`, { token: rohan })).status, 200);
  assert.deepEqual((await api('GET', '/api/link-presets', { token: rohan })).json.map((p) => p.name), ['Company default']);
});
