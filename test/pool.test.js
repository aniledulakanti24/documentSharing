// Reports on worker threads give the same answers as inline, stay scoped, and show a person's
// own changes immediately (no stale shared copy).
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');
const { createReadPool } = require('../src/readPool');

test('worker-thread reports match inline reports and see changes at once', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'docs-pool-'));
  const file = path.join(dir, 'documents.db');
  const db = openDb(file);
  const pool = createReadPool({ file, size: 2 });
  const app = createApp({ db, reads: pool, uploadDir: path.join(dir, 'uploads') });
  const server = await new Promise((ok) => { const s = app.listen(0, () => ok(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const api = async (method, url, { token, body, form } = {}) => {
    const headers = {};
    if (token) headers.authorization = `Bearer ${token}`;
    if (body) headers['content-type'] = 'application/json';
    const r = await fetch(base + url, { method, headers, body: form || (body && JSON.stringify(body)) });
    return { status: r.status, json: await r.json().catch(() => null) };
  };
  try {
    const PW = 'test-pass-123';
    const admin = (await api('POST', '/api/auth/register-org', { body: { orgName: 'Acme', name: 'Priya', email: 'priya@acme.test', password: PW } })).json.token;
    await api('POST', '/api/users', { token: admin, body: { name: 'Rohan', email: 'rohan@acme.test', role: 'sales', password: PW } });
    const rohan = (await api('POST', '/api/auth/login', { body: { email: 'rohan@acme.test', password: PW } })).json.token;
    const form = new FormData();
    form.append('title', 'Pricing');
    form.append('file', new Blob(['%PDF-1.4 test'], { type: 'application/pdf' }), 'p.pdf');
    const docId = (await api('POST', '/api/documents', { token: admin, form })).json.id;

    assert.equal((await api('GET', '/api/dashboard', { token: rohan })).json.summary.links, 0);
    // Rohan shares; his very next dashboard (within the 2 s sharing window) already counts it.
    const link = (await api('POST', '/api/links', { token: rohan, body: { documentId: docId, label: 'Jonas', recipientEmail: 'jonas@nw.test' } })).json;
    assert.equal((await api('GET', '/api/dashboard', { token: rohan })).json.summary.links, 1);
    assert.equal((await api('GET', '/api/links', { token: rohan })).json.length, 1);

    const s = (await api('POST', `/api/public/links/${link.token}/sessions`, { body: { visitorId: 'v1', email: 'jonas@nw.test' } })).json;
    await api('POST', `/api/public/sessions/${s.sessionId}/heartbeat`, { body: { key: s.key, seconds: 4, visible: true } });
    await new Promise((r) => setTimeout(r, 2100)); // viewer activity can be up to 2 s old by design

    // Worker answers equal the inline functions on the same database.
    const inline = app.locals.reads === pool ? createApp({ db, uploadDir: path.join(dir, 'uploads') }).locals.reads : null;
    const me = db.prepare("SELECT * FROM users WHERE email = 'rohan@acme.test'").get();
    for (const [name, args] of [['dashboard', [me]], ['documents', [me]], ['links', [me, {}]], ['viewers', [me, {}]], ['documentDetail', [me, docId]], ['companies', [me]]]) {
      const [a, b] = [await pool.run(name, ...args), await inline.run(name, ...args)];
      assert.deepEqual(JSON.parse(JSON.stringify(a)), JSON.parse(JSON.stringify(b)), name);
    }
    const dash = (await api('GET', '/api/dashboard', { token: rohan })).json;
    assert.deepEqual([dash.summary.views, dash.live.length, dash.live[0].viewer_name], [1, 1, 'Jonas']);
    assert.equal((await api('GET', '/api/documents/999/detail', { token: rohan })).status, 404);

    // Scope still holds on the worker path: a second sales rep sees none of Rohan's data.
    await api('POST', '/api/users', { token: admin, body: { name: 'Sara', email: 'sara@acme.test', role: 'sales', password: PW } });
    const sara = (await api('POST', '/api/auth/login', { body: { email: 'sara@acme.test', password: PW } })).json.token;
    const sd = (await api('GET', '/api/dashboard', { token: sara })).json;
    assert.deepEqual([sd.summary.links, sd.summary.views, sd.live.length], [0, 0, 0]);

    // Monitoring numbers (from the server itself; no token set in tests).
    const m = await (await fetch(`${base}/metrics`)).text();
    assert.match(m, /ut_report_workers\{state="workers"\} 2/);
    assert.match(m, /ut_http_requests_total\{method="GET",route="\/api\/dashboard",status="2xx"\} \d+/);
    assert.match(m, /ut_database_bytes [1-9]\d*/);
    assert.match(m, /ut_viewers_now \d/);
  } finally {
    server.closeAllConnections();
    await new Promise((ok) => server.close(ok));
    await pool.close();
    db.close();
  }
});
