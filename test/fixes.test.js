// Regression tests for bugs 6-10: file URLs expire with the visit, users can be deactivated
// (with hand-over), PDF page counts come from the server, the sign-in cookie / safety headers,
// and the data-room count only includes rooms the person may see.
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');
const { makePdf } = require('./fixtures');

async function start(opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'docs-fix-'));
  const db = openDb(':memory:');
  const app = createApp({ db, uploadDir: path.join(dir, 'uploads'), mailer: { dev: true, async send() {} }, ...opts });
  const server = await new Promise((ok) => { const s = app.listen(0, () => ok(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const api = async (method, url, { token, body, form, headers = {} } = {}) => {
    const h = { ...headers };
    if (token) h.authorization = `Bearer ${token}`;
    if (body) h['content-type'] = 'application/json';
    const r = await fetch(base + url, { method, headers: h, body: form || (body && JSON.stringify(body)) });
    const t = await r.text(); let json; try { json = JSON.parse(t); } catch { json = t; }
    return { status: r.status, json, headers: r.headers };
  };
  const admin = (await api('POST', '/api/auth/register-org', { body: { orgName: 'A', name: 'Ada', email: 'ada@f.test', password: 'pass-1234' } })).json.token;
  const upload = async (token, title, buf) => {
    const form = new FormData();
    form.append('title', title);
    form.append('file', new Blob([buf], { type: 'application/pdf' }), `${title}.pdf`);
    return (await api('POST', '/api/documents', { token, form })).json.id;
  };
  return { api, admin, upload, db, app, close: () => server.close() };
}

test('6. a file URL stops working when the visit ends or goes quiet', async () => {
  const { api, admin, upload, db, close } = await start();
  const docId = await upload(admin, 'Deck', makePdf('Deck', ['a']));
  const l = (await api('POST', '/api/links', { token: admin, body: { documentId: docId } })).json;
  const open = async () => (await api('POST', `/api/public/links/${l.token}/sessions`, { body: { visitorId: 'v' } })).json;
  const file = (s) => api('GET', `/api/public/links/${l.token}/file?session=${s.sessionId}&key=${s.key}`).then((r) => r.status);

  const s1 = await open();
  assert.equal(await file(s1), 200); // works while the visit is open
  await api('POST', `/api/public/sessions/${s1.sessionId}/heartbeat`, { body: { key: s1.key, seconds: 0, visible: false, ended: true } });
  assert.equal(await file(s1), 403); // closed -> dead

  const s2 = await open();
  db.prepare('UPDATE view_sessions SET last_seen_at = ? WHERE id = ?').run(Date.now() - 6 * 60_000, s2.sessionId);
  assert.equal(await file(s2), 403); // abandoned (no ping for 6 min) -> dead
  close();
});

test('7. deactivating someone blocks sign-in and hands their links to a colleague', async () => {
  const { api, admin, upload, close } = await start();
  const team = (await api('POST', '/api/teams', { token: admin, body: { name: 'East' } })).json.id;
  const add = (name, role) => api('POST', '/api/users', { token: admin, body: { name, email: `${name}@f.test`, role, teamId: team, password: 'pass-1234' } }).then((r) => r.json.id);
  const danId = await add('dan', 'manager');
  const samId = await add('sam', 'sales');
  const login = (n) => api('POST', '/api/auth/login', { body: { email: `${n}@f.test`, password: 'pass-1234' } });
  const sam = (await login('sam')).json.token;
  const dan = (await login('dan')).json.token;
  const docId = await upload(admin, 'Deck', makePdf('Deck', ['a']));
  const samLink = (await api('POST', '/api/links', { token: sam, body: { documentId: docId, label: 'Sam client' } })).json;
  await api('POST', '/api/links', { token: sam, body: { documentId: docId, label: 'Sam other' } });
  const danLink = (await api('POST', '/api/links', { token: dan, body: { documentId: docId, label: 'Dan own' } })).json;
  const roomId = (await api('POST', '/api/rooms', { token: sam, body: { name: 'Sam room', documentIds: [docId] } })).json.id;

  // Guard rails.
  assert.equal((await api('POST', `/api/users/${samId}/deactivate`, { token: sam })).status, 403); // admins only
  const adaId = (await api('GET', '/api/users', { token: admin })).json.find((u) => u.email === 'ada@f.test').id;
  assert.equal((await api('POST', `/api/users/${adaId}/deactivate`, { token: admin })).status, 400); // not yourself
  assert.equal((await api('PATCH', `/api/users/${adaId}`, { token: admin, body: { role: 'sales' } })).status, 400); // keep one admin

  // Hand Sam's work to Dan and disable Sam's links - Dan's own link must stay live.
  const r = (await api('POST', `/api/users/${samId}/deactivate`, { token: admin, body: { transferTo: danId, disableLinks: true } })).json;
  assert.deepEqual([r.links, r.rooms, r.disabled], [2, 1, 2]);
  assert.equal((await api('GET', '/api/me', { token: sam })).status, 401);   // existing sign-in ended
  assert.equal((await login('sam')).status, 401);                             // can't sign in again
  const danLinks = (await api('GET', '/api/links', { token: dan })).json;
  assert.deepEqual(danLinks.map((l) => l.label).sort(), ['Dan own', 'Sam client', 'Sam other']);
  assert.ok(!danLinks.find((l) => l.id === danLink.id).revoked_at);
  assert.equal((await api('GET', `/api/public/links/${samLink.token}`)).status, 410);
  assert.equal((await api('GET', `/api/rooms/${roomId}`, { token: dan })).status, 200);
  const users = (await api('GET', '/api/users', { token: admin })).json;
  assert.equal(users.find((u) => u.id === samId).active, 0);

  // Reactivate, and edit role/team.
  await api('POST', `/api/users/${samId}/reactivate`, { token: admin });
  assert.equal((await login('sam')).status, 200);
  assert.equal((await api('PATCH', `/api/users/${samId}`, { token: admin, body: { role: 'manager', teamId: null } })).status, 200);
  assert.equal((await api('GET', '/api/users', { token: admin })).json.find((u) => u.id === samId).role, 'manager');
  close();
});

test('8. PDF page counts come from the server, not from a viewer\'s browser', async () => {
  const { api, admin, upload, app, close } = await start();
  const docId = await upload(admin, 'Three', makePdf('Three', ['a', 'b', 'c']));
  await app.locals.pageCounts.get(docId);
  const pages = async () => (await api('GET', `/api/documents/${docId}/detail`, { token: admin })).json.document.page_count;
  assert.equal(await pages(), 3);

  const l = (await api('POST', '/api/links', { token: admin, body: { documentId: docId } })).json;
  for (const fake of [1, 5000]) {
    const s = (await api('POST', `/api/public/links/${l.token}/sessions`, { body: { visitorId: `v${fake}` } })).json;
    await api('POST', `/api/public/sessions/${s.sessionId}/heartbeat`, { body: { key: s.key, seconds: 1, visible: true, pageCount: fake, pages: { 1: 1 } } });
  }
  assert.equal(await pages(), 3); // a broken render (1) or a tampered request (5000) changes nothing
  const visits = (await api('GET', `/api/documents/${docId}/detail`, { token: admin })).json.visits;
  assert.ok(visits.every((v) => v.page_count === 3));

  // A new version is re-counted.
  const form = new FormData();
  form.append('file', new Blob([makePdf('Five', ['1', '2', '3', '4', '5'])], { type: 'application/pdf' }), 'five.pdf');
  await api('POST', `/api/documents/${docId}/versions`, { token: admin, form });
  await app.locals.pageCounts.get(docId);
  assert.equal(await pages(), 5);
  close();
});

test('9. sign-in cookie is HTTPS-only when configured, and safety headers are sent', async () => {
  for (const [opts, secure] of [[{ cookieSecure: true }, true], [{}, false]]) {
    const { api, close } = await start(opts);
    const r = await api('POST', '/api/auth/login', { body: { email: 'ada@f.test', password: 'pass-1234' } });
    const cookie = r.headers.get('set-cookie');
    assert.equal(/;\s*Secure/i.test(cookie), secure, cookie);
    assert.match(cookie, /HttpOnly/);
    assert.equal(r.headers.get('referrer-policy'), 'no-referrer');
    assert.match(r.headers.get('content-security-policy'), /frame-ancestors 'self'/);
    assert.equal(r.headers.get('x-powered-by'), null);
    close();
  }
});

test('10. "in N data rooms" only counts rooms the person may see', async () => {
  const { api, admin, upload, close } = await start();
  await api('POST', '/api/users', { token: admin, body: { name: 'Sam', email: 'sam@f.test', role: 'sales', password: 'pass-1234' } });
  const sam = (await api('POST', '/api/auth/login', { body: { email: 'sam@f.test', password: 'pass-1234' } })).json.token;
  const docId = await upload(admin, 'Deck', makePdf('Deck', ['a']));
  await api('POST', '/api/rooms', { token: admin, body: { name: 'Admin room', documentIds: [docId] } });
  assert.equal((await api('GET', '/api/documents', { token: admin })).json[0].rooms, 1);
  assert.equal((await api('GET', '/api/documents', { token: sam })).json[0].rooms, 0);
  close();
});
