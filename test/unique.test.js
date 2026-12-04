// Features we did not find at competitors: pre-send overlap warning, live page follow-along,
// best time to reach, follow-up tracking / "nobody followed up", back-after-a-while alert,
// outdated-version readers.
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');
const { bestTime } = require('../src/insights');

let server, base, db;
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'docs-unique-'));
  db = openDb(':memory:');
  const app = createApp({ db, uploadDir: path.join(dir, 'uploads') });
  await new Promise((ok) => { server = app.listen(0, ok); });
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server.close());

test('best time to reach is computed in the viewer\'s own time zone', () => {
  // Three Tuesday visits at 09:xx in Kolkata (03:30-04:xx UTC).
  const t = (d) => Date.parse(d);
  const r = bestTime([t('2026-11-03T03:45:00Z'), t('2026-11-10T03:40:00Z'), t('2026-11-17T04:10:00Z')], 'Asia/Kolkata');
  assert.deepEqual([r.days, r.from, r.to, r.confident], [['Tue'], 8, 10, true]);
  assert.equal(r.label, 'Tue, 8am–10am');
  assert.equal(bestTime([], 'UTC'), null);
  assert.equal(bestTime([Date.now()], 'Not/AZone').tz, null); // bad zone falls back safely
});

test('overlap warning, live page, follow-ups, back-after-a-while and outdated readers', async () => {
  const admin = (await api('POST', '/api/auth/register-org', { body: { orgName: 'Acme', name: 'Ada', email: 'ada@u.test', password: PW } })).json.token;
  const east = (await api('POST', '/api/teams', { token: admin, body: { name: 'East' } })).json.id;
  const west = (await api('POST', '/api/teams', { token: admin, body: { name: 'West' } })).json.id;
  const add = (name, role, teamId) => api('POST', '/api/users', { token: admin, body: { name, email: `${name}@u.test`, role, teamId, password: PW } });
  await add('dan', 'manager', east); await add('rob', 'sales', east); await add('sue', 'sales', west);
  const login = async (n) => (await api('POST', '/api/auth/login', { body: { email: `${n}@u.test`, password: PW } })).json.token;
  const [dan, rob, sue] = [await login('dan'), await login('rob'), await login('sue')];
  const form = new FormData();
  form.append('title', 'Deck');
  form.append('file', new Blob(['%PDF v1'], { type: 'application/pdf' }), 'deck.pdf');
  const docId = (await api('POST', '/api/documents', { token: admin, form })).json.id;

  // Rob shares with Northwind; the CFO opens it.
  const link = (await api('POST', '/api/links', { token: rob, body: { documentId: docId, label: 'Jonas', recipientCompany: 'Northwind Foods', recipientEmail: 'jonas@northwind.test', requireEmail: true } })).json;
  const open = async (email, visitorId) => (await api('POST', `/api/public/links/${link.token}/sessions`, { body: { email, visitorId, tz: 'Europe/Berlin' } })).json;
  const s1 = await open('cfo@northwind.test', 'cfo');

  // 1. Overlap: Sue (other team, can't see Rob's data) is warned before sharing with Northwind.
  const warn = (await api('GET', '/api/overlap?email=buyer%40northwind.test', { token: sue })).json;
  assert.equal(warn.length, 1);
  assert.deepEqual([warn[0].shared_by, warn[0].shared_what, warn[0].opened], ['rob', 'Deck', true]);
  assert.equal(warn[0].viewers, undefined); // no viewer details leak
  assert.equal((await api('GET', '/api/overlap?company=northwind%20foods', { token: sue })).json.length, 1);
  assert.equal((await api('GET', '/api/overlap?email=cfo%40northwind.test', { token: rob })).json.length, 0); // not warned about yourself
  assert.equal((await api('GET', '/api/overlap?email=someone%40gmail.com', { token: sue })).json.length, 0); // free mail isn't a company

  // 2. Live follow-along: the dashboard shows the exact page being read.
  await api('POST', `/api/public/sessions/${s1.sessionId}/heartbeat`, { body: { key: s1.key, seconds: 2, visible: true, pageCount: 5, currentPage: 3, pages: { 3: 2 } } });
  const live = (await api('GET', '/api/dashboard', { token: rob })).json.live;
  assert.deepEqual([live[0].current_page, live[0].page_count], [3, 5]);
  assert.equal((await api('GET', '/api/dashboard', { token: sue })).json.live.length, 0);

  // 3. Best time comes back on viewers (their time zone).
  let viewers = (await api('GET', '/api/viewers', { token: rob })).json.viewers;
  assert.equal(viewers[0].best_time.tz, 'Europe/Berlin');

  // 4. Follow-ups: make the CFO a cooled-off hot lead, then check the manager sees it untouched.
  db.prepare('UPDATE view_sessions SET started_at = ?, last_seen_at = ?, last_active_at = 0, ended_at = ?, active_seconds = 900, pages_viewed = 5 WHERE id = ?')
    .run(Date.now() - 2 * 86400_000, Date.now() - 2 * 86400_000, Date.now() - 2 * 86400_000, s1.sessionId);
  await open('cfo@northwind.test', 'cfo'); // second visit -> more engaged
  db.prepare('UPDATE view_sessions SET started_at = ?, last_seen_at = ?, last_active_at = 0, ended_at = ? WHERE id <> ?')
    .run(Date.now() - 30 * 3600_000, Date.now() - 30 * 3600_000, Date.now() - 30 * 3600_000, s1.sessionId);
  let needs = (await api('GET', '/api/dashboard', { token: dan })).json.needsFollowUp;
  assert.deepEqual(needs.map((v) => v.email), ['cfo@northwind.test']);
  assert.equal((await api('GET', '/api/dashboard', { token: sue })).json.needsFollowUp.length, 0);
  assert.equal((await api('POST', '/api/followups', { token: rob, body: { viewerKey: 'cfo@northwind.test', note: 'Called, demo booked' } })).status, 201);
  needs = (await api('GET', '/api/dashboard', { token: dan })).json.needsFollowUp;
  assert.equal(needs.length, 0);
  viewers = (await api('GET', '/api/viewers', { token: dan })).json.viewers;
  assert.deepEqual([viewers[0].follow_up.by, viewers[0].follow_up.note, viewers[0].follow_up.after_last_view], ['rob', 'Called, demo booked', true]);

  // 5. Back after a while: previous visit 10 days ago -> "is back after 10 days".
  db.prepare("UPDATE view_sessions SET last_seen_at = ? WHERE viewer_email = 'cfo@northwind.test'").run(Date.now() - 10 * 86400_000);
  await open('cfo@northwind.test', 'cfo');
  const note = (await api('GET', '/api/notifications', { token: rob })).json.items[0];
  assert.equal(note.type, 'reengaged');
  assert.match(note.title, /is back on “Deck” after 10 days/);

  // 6. Outdated readers: after v2, everyone who only saw v1 is listed.
  const f2 = new FormData();
  f2.append('file', new Blob(['%PDF v2'], { type: 'application/pdf' }), 'deck-v2.pdf');
  await api('POST', `/api/documents/${docId}/versions`, { token: admin, form: f2 });
  let d = (await api('GET', `/api/documents/${docId}/detail`, { token: rob })).json;
  assert.deepEqual(d.outdated.map((o) => [o.email, o.last_version]), [['cfo@northwind.test', 1]]);
  await open('cfo@northwind.test', 'cfo'); // reads v2
  d = (await api('GET', `/api/documents/${docId}/detail`, { token: rob })).json;
  assert.equal(d.outdated.length, 0);
});
