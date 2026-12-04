// Restore drill: a backup made while the app is running can be put back on a fresh server,
// and the app works on it (sign-in, documents, files, links, stats). Broken backups are caught.
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');
const { backupAll, verifyBackup, restoreBackup, latestBackup } = require('../src/ops');
const { makePdf } = require('./fixtures');

const PW = 'test-pass-123';
async function start(dataDir) {
  const db = openDb(path.join(dataDir, 'documents.db'));
  const app = createApp({ db, uploadDir: path.join(dataDir, 'uploads') });
  const server = await new Promise((ok) => { const s = app.listen(0, () => ok(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const api = async (method, url, { token, body, form } = {}) => {
    const headers = {};
    if (token) headers.authorization = `Bearer ${token}`;
    if (body) headers['content-type'] = 'application/json';
    const r = await fetch(base + url, { method, headers, body: form || (body && JSON.stringify(body)) });
    const buf = Buffer.from(await r.arrayBuffer());
    let json; try { json = JSON.parse(buf.toString()); } catch { json = null; }
    return { status: r.status, json, buf };
  };
  return { db, server, api, stop: () => new Promise((ok) => { server.close(() => { db.close(); ok(); }); server.closeAllConnections(); }) };
}

test('backup -> verify -> restore -> the app works on the restored data', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'docs-restore-'));
  const live = path.join(root, 'live'), backups = path.join(root, 'backups'), fresh = path.join(root, 'fresh');

  // A running app with a document, a link and a visit.
  const a = await start(live);
  const admin = (await a.api('POST', '/api/auth/register-org', { body: { orgName: 'Acme', name: 'Priya', email: 'priya@acme.test', password: PW } })).json.token;
  const form = new FormData();
  form.append('title', 'Pricing');
  form.append('file', new Blob([makePdf('Pricing', ['Page 1', 'Page 2', 'Page 3'])], { type: 'application/pdf' }), 'pricing.pdf');
  const docId = (await a.api('POST', '/api/documents', { token: admin, form })).json.id;
  const original = (await a.api('GET', `/api/documents/${docId}/file`, { token: admin })).buf;
  const link = (await a.api('POST', '/api/links', { token: admin, body: { documentId: docId, label: 'Jonas' } })).json;
  const s = (await a.api('POST', `/api/public/links/${link.token}/sessions`, { body: { visitorId: 'v1' } })).json;
  await a.api('POST', `/api/public/sessions/${s.sessionId}/heartbeat`, { body: { key: s.key, seconds: 5, visible: true } });

  // Backup while it runs: database + files, verified.
  const b = backupAll({ db: a.db, dir: backups, keep: 3, uploadDir: path.join(live, 'uploads') });
  assert.equal(b.check.ok, true, JSON.stringify(b.check));
  assert.equal(b.check.counts.documents, 1);
  assert.equal(b.files.copied, 1);
  assert.equal(backupAll({ db: a.db, dir: backups, keep: 3, uploadDir: path.join(live, 'uploads') }).files.copied, 0); // nothing new to copy
  await a.stop();

  // Restore onto an empty server folder and start the app there.
  const r = restoreBackup({ file: latestBackup(backups), dataDir: fresh, uploadsFrom: path.join(backups, 'uploads') });
  assert.equal(r.keptAs, null);
  const f = await start(fresh);
  const token = (await f.api('POST', '/api/auth/login', { body: { email: 'priya@acme.test', password: PW } })).json.token;
  assert.ok(token, 'sign-in works on restored data');
  const docs = (await f.api('GET', '/api/documents', { token })).json;
  assert.deepEqual([docs.length, docs[0].views, docs[0].links], [1, 1, 1]);
  const file = await f.api('GET', `/api/documents/${docId}/file`, { token });
  assert.equal(file.status, 200);
  assert.ok(file.buf.equals(original), 'the restored file is byte-for-byte the original');
  assert.equal((await f.api('GET', `/api/public/links/${link.token}`)).status, 200, 'share links keep working');
  await f.stop();

  // Restoring again keeps the database it replaces, so a restore can be undone.
  const again = restoreBackup({ file: latestBackup(backups), dataDir: fresh, uploadsFrom: path.join(backups, 'uploads') });
  assert.ok(again.keptAs && fs.existsSync(again.keptAs));

  // A missing file and a corrupted backup are reported, not silently accepted.
  const upl = path.join(backups, 'uploads');
  const one = fs.readdirSync(upl)[0];
  fs.renameSync(path.join(upl, one), path.join(root, 'moved'));
  const missing = verifyBackup(latestBackup(backups), upl);
  assert.deepEqual([missing.ok, missing.integrity, missing.missingFiles.length], [false, 'ok', 1]);
  const bad = path.join(backups, 'documents-9999-corrupt.db');
  fs.writeFileSync(bad, Buffer.alloc(8192, 7));
  assert.equal(verifyBackup(bad, null).ok, false);
  assert.throws(() => restoreBackup({ file: bad, dataDir: path.join(root, 'x'), uploadsFrom: null }), /integrity/);
});
