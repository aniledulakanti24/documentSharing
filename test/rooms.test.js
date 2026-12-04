// Data rooms: many documents behind one link, per-document tracking inside,
// own/team/all visibility, gates, and archive.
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
const sent = {};
const mailer = { dev: false, async send({ to, subject }) { sent[to] = subject.match(/(\d{6})$/)[1]; } };

test.before(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'docs-rooms-'));
  const app = createApp({ db: openDb(':memory:'), uploadDir: path.join(dir, 'uploads'), mailer });
  await new Promise((ok) => { server = app.listen(0, ok); });
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server.close());

test('data room: one link, many documents, tracked per document and scoped by role', async () => {
  const admin = (await api('POST', '/api/auth/register-org', { body: { orgName: 'Acme', name: 'Ada', email: 'ada@rooms.test', password: PW } })).json.token;
  const east = (await api('POST', '/api/teams', { token: admin, body: { name: 'East' } })).json.id;
  const west = (await api('POST', '/api/teams', { token: admin, body: { name: 'West' } })).json.id;
  const add = (name, role, teamId) => api('POST', '/api/users', { token: admin, body: { name, email: `${name}@rooms.test`, role, teamId, password: PW } });
  await add('dan', 'manager', east); await add('rob', 'sales', east); await add('sue', 'sales', west);
  const login = async (n) => (await api('POST', '/api/auth/login', { body: { email: `${n}@rooms.test`, password: PW } })).json.token;
  const [dan, rob, sue] = [await login('dan'), await login('rob'), await login('sue')];

  const upload = async (title, content) => {
    const form = new FormData();
    form.append('title', title);
    form.append('file', new Blob([content], { type: 'application/pdf' }), `${title}.pdf`);
    return (await api('POST', '/api/documents', { token: admin, form })).json.id;
  };
  const deck = await upload('Deck', '%PDF deck');
  const prices = await upload('Prices', '%PDF prices');
  const other = await upload('Other', '%PDF other');

  // Rob builds a room from library documents, in folders.
  const roomId = (await api('POST', '/api/rooms', { token: rob, body: { name: 'Globex deal room', description: 'Everything for the Globex deal' } })).json.id;
  assert.equal((await api('POST', '/api/links', { token: rob, body: { roomId } })).status, 400); // empty room can't be shared
  assert.equal((await api('POST', `/api/rooms/${roomId}/items`, { token: rob, body: { documentIds: [deck], folder: 'Sales' } })).json.added, 1);
  await api('POST', `/api/rooms/${roomId}/items`, { token: rob, body: { documentId: prices, folder: 'Commercial' } });

  // Visibility: Rob (own), Dan (his manager), admin — not Sue (other team).
  assert.equal((await api('GET', '/api/rooms', { token: rob })).json.length, 1);
  assert.equal((await api('GET', '/api/rooms', { token: dan })).json.length, 1);
  assert.equal((await api('GET', '/api/rooms', { token: admin })).json.length, 1);
  assert.equal((await api('GET', '/api/rooms', { token: sue })).json.length, 0);
  assert.equal((await api('GET', `/api/rooms/${roomId}`, { token: sue })).status, 404);
  assert.equal((await api('POST', `/api/rooms/${roomId}/items`, { token: sue, body: { documentId: other } })).status, 404);

  // One link for the whole room, with an email gate + allowed domain.
  const link = (await api('POST', '/api/links', { token: rob, body: { roomId, label: 'Priya', recipientCompany: 'Globex', allowList: 'globex.test' } })).json;
  const meta = (await api('GET', `/api/public/links/${link.token}`)).json;
  assert.equal(meta.kind, 'room');
  assert.equal(meta.title, 'Globex deal room');
  assert.equal(meta.documentCount, 2);
  assert.equal(meta.requireEmail, true);
  assert.equal(meta.documents, undefined); // file list only after the gate

  const open = (body) => api('POST', `/api/public/links/${link.token}/sessions`, { body: { visitorId: 'v1', ...body } });
  assert.equal((await open({})).json.need, 'email');
  assert.equal((await open({ email: 'x@hooli.test' })).status, 403);
  assert.equal((await open({ email: 'priya@globex.test' })).json.need, 'code'); // allowed list => email must be proven
  await api('POST', `/api/public/links/${link.token}/email-code`, { body: { email: 'priya@globex.test' } });
  const visit = (await open({ email: 'priya@globex.test', code: sent['priya@globex.test'] })).json;
  assert.equal(visit.kind, 'room');
  assert.deepEqual(visit.documents.map((d) => [d.title, d.folder]), [['Prices', 'Commercial'], ['Deck', 'Sales']]);

  // Open documents inside the room; each is tracked on its own.
  const openDoc = async (docId) => api('POST', `/api/public/room-visits/${visit.roomVisitId}/documents/${docId}/sessions`, { body: { key: visit.key } });
  assert.equal((await api('POST', `/api/public/room-visits/${visit.roomVisitId}/documents/${deck}/sessions`, { body: { key: 'wrong' } })).status, 403);
  assert.equal((await openDoc(other)).status, 404); // not in the room
  const s1 = (await openDoc(deck)).json;
  const s2 = (await openDoc(prices)).json;
  await api('POST', `/api/public/sessions/${s1.sessionId}/heartbeat`, { body: { key: s1.key, seconds: 2, visible: true, pageCount: 2, pages: { 1: 1, 2: 1 } } });
  await api('POST', `/api/public/sessions/${s2.sessionId}/heartbeat`, { body: { key: s2.key, seconds: 1, visible: true } });

  // The file served is the document of that session — and only room documents.
  const file = (sid, key) => fetch(`${base}/api/public/links/${link.token}/file?session=${sid}&key=${key}`).then(async (r) => [r.status, await r.text()]);
  assert.deepEqual(await file(s1.sessionId, s1.key), [200, '%PDF deck']);
  assert.deepEqual(await file(s2.sessionId, s2.key), [200, '%PDF prices']);

  // Room detail: per-document numbers, people, visits.
  const room = (await api('GET', `/api/rooms/${roomId}`, { token: rob })).json;
  assert.equal(room.opens.opens, 1);
  assert.equal(room.summary.views, 2);
  assert.equal(room.summary.unique_viewers, 1);
  assert.deepEqual(room.items.map((i) => [i.title, i.views]), [['Prices', 1], ['Deck', 1]]);
  assert.equal(room.items.find((i) => i.title === 'Deck').avg_completion, 1);
  assert.equal(room.viewers[0].email, 'priya@globex.test');
  assert.deepEqual(room.viewers[0].rooms, ['Globex deal room']);
  assert.equal(room.visits.length, 2);
  assert.equal(room.links.length, 1);

  // Room views count toward each document's own stats, for whoever may see the link.
  const deckDoc = (await api('GET', `/api/documents/${deck}/detail`, { token: dan })).json;
  assert.equal(deckDoc.summary.views, 1);
  assert.equal(deckDoc.visits[0].room_name, 'Globex deal room');
  assert.equal(deckDoc.links.length, 1); // the room link counts as a way this doc is shared
  assert.equal((await api('GET', `/api/documents/${deck}/detail`, { token: sue })).json.summary.views, 0);
  const lib = (await api('GET', '/api/documents', { token: rob })).json;
  assert.equal(lib.find((d) => d.id === deck).views, 1);
  assert.equal(lib.find((d) => d.id === deck).rooms, 1);

  // Alerts mention the room.
  const notes = (await api('GET', '/api/notifications', { token: rob })).json.items.map((n) => n.title);
  assert.ok(notes.some((t) => t.includes('opened data room “Globex deal room”')), notes.join(' | '));

  // Removing a document from the room stops it being served there.
  await api('DELETE', `/api/rooms/${roomId}/items/${prices}`, { token: rob });
  assert.equal((await file(s2.sessionId, s2.key))[0], 404);
  assert.equal((await openDoc(prices)).status, 404);

  // Archiving the room disables its link.
  assert.equal((await api('DELETE', `/api/rooms/${roomId}`, { token: dan })).status, 200);
  assert.equal((await api('GET', `/api/public/links/${link.token}`)).status, 410);
});
