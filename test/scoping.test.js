// End-to-end test of the core scenario, with the Unifiedtree CRM role model:
// several sales people (in different teams) share the SAME document with
// different people.
//   sales   -> sees only the people THEY shared with
//   manager -> sees their team's shares (not the other team's)
//   admin   -> sees everything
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
const login = async (email) => (await api('POST', '/api/auth/login', { body: { email, password: PW } })).json.token;

test.before(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'docs-test-'));
  const app = createApp({ db: openDb(':memory:'), uploadDir: path.join(dir, 'uploads') });
  await new Promise((ok) => { server = app.listen(0, ok); });
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server.close());

test('sales see own, managers see their team, admin sees all', async () => {
  const admin = (await api('POST', '/api/auth/register-org', { body: { orgName: 'Unifiedtree', name: 'Priya', email: 'priya@ut.test', password: PW } })).json.token;
  const east = (await api('POST', '/api/teams', { token: admin, body: { name: 'Enterprise East' } })).json.id;
  const west = (await api('POST', '/api/teams', { token: admin, body: { name: 'Growth West' } })).json.id;
  const add = (name, email, role, teamId) => api('POST', '/api/users', { token: admin, body: { name, email, role, teamId, password: PW } });
  assert.equal((await add('Daniel', 'daniel@ut.test', 'manager', east)).status, 201);
  assert.equal((await add('Mei', 'mei@ut.test', 'manager', west)).status, 201);
  await add('Rohan', 'rohan@ut.test', 'sales', east);
  await add('Sara', 'sara@ut.test', 'sales', east);
  await add('Aisha', 'aisha@ut.test', 'sales', west);
  const [daniel, mei, rohan, sara, aisha] = await Promise.all(['daniel', 'mei', 'rohan', 'sara', 'aisha'].map((n) => login(`${n}@ut.test`)));

  // Managers were auto-assigned to lead their teams.
  const teams = (await api('GET', '/api/teams', { token: admin })).json;
  assert.deepEqual(teams.map((t) => [t.name, t.manager_name]), [['Enterprise East', 'Daniel'], ['Growth West', 'Mei']]);

  // Non-admins cannot manage people.
  assert.equal((await api('GET', '/api/users', { token: daniel })).status, 403);

  // Admin uploads ONE document for the whole company.
  const form = new FormData();
  form.append('title', 'Pricing 2027');
  form.append('file', new Blob(['%PDF-1.4 test'], { type: 'application/pdf' }), 'pricing.pdf');
  const docId = (await api('POST', '/api/documents', { token: admin, form })).json.id;
  assert.equal((await api('GET', '/api/documents', { token: aisha })).json.length, 1);

  // Three sales people share the same document with different people.
  const mk = (token, label, company) => api('POST', '/api/links', { token, body: { documentId: docId, label, recipientCompany: company } }).then((r) => r.json);
  const r1 = await mk(rohan, 'Jonas Silva', 'Northwind Foods');
  const r2 = await mk(rohan, 'Ava Novak', 'Alder Works');
  const s1 = await mk(sara, 'Zara Costa', 'Birch Group');
  const a1 = await mk(aisha, 'Lee Park', 'Halcyon Systems');

  const open = async (link, visitorId, email) => {
    const s = (await api('POST', `/api/public/links/${link.token}/sessions`, { body: { visitorId, email } })).json;
    assert.equal((await api('POST', `/api/public/sessions/${s.sessionId}/heartbeat`, { body: { key: s.key, seconds: 2, visible: true } })).status, 200);
    return s;
  };
  await open(r1, 'v1', 'jonas@northwind.test');
  await open(r1, 'v1', 'jonas@northwind.test'); // same person again
  await open(r2, 'v2');
  await open(s1, 'v3');
  const as = await open(a1, 'v4', 'lee@halcyon.test');

  // File only with a valid session; forged heartbeat rejected.
  assert.equal((await api('GET', `/api/public/links/${a1.token}/file`)).status, 403);
  assert.equal((await api('GET', `/api/public/links/${a1.token}/file?session=${as.sessionId}&key=${as.key}`)).status, 200);
  assert.equal((await api('POST', `/api/public/sessions/${as.sessionId}/heartbeat`, { body: { key: 'nope', seconds: 30, visible: true } })).status, 404);

  const dash = async (t) => (await api('GET', '/api/dashboard', { token: t })).json;

  // Sales: own only.
  const rd = await dash(rohan);
  assert.deepEqual([rd.summary.links, rd.summary.views, rd.summary.unique_viewers, rd.summary.active_now], [2, 3, 2, 2]);
  assert.equal(rd.byEmployee, undefined);
  assert.ok(rd.live.every((v) => v.created_by_name === 'Rohan'));
  const sd = await dash(sara);
  assert.deepEqual([sd.summary.links, sd.summary.views], [1, 1]);
  assert.equal((await api('GET', `/api/links/${r1.id}`, { token: sara })).status, 404);
  assert.equal((await api('POST', `/api/links/${r1.id}/revoke`, { token: sara })).status, 404);
  assert.equal((await api('GET', '/api/documents', { token: sara })).json[0].views, 1);

  // Manager East: Rohan + Sara, not Aisha.
  const dd = await dash(daniel);
  assert.deepEqual([dd.summary.links, dd.summary.views, dd.summary.unique_viewers], [3, 4, 3]);
  assert.deepEqual(dd.byEmployee.map((u) => u.name).sort(), ['Daniel', 'Rohan', 'Sara']);
  assert.equal(dd.byTeam, undefined);
  assert.equal((await api('GET', `/api/links/${r1.id}`, { token: daniel })).status, 200);
  assert.equal((await api('GET', `/api/links/${a1.id}`, { token: daniel })).status, 404);
  assert.deepEqual((await api('GET', '/api/links', { token: daniel })).json.map((l) => l.label).sort(), ['Ava Novak', 'Jonas Silva', 'Zara Costa']);

  // Manager West: Aisha only.
  const md = await dash(mei);
  assert.deepEqual([md.summary.links, md.summary.views], [1, 1]);
  assert.equal((await api('GET', `/api/links/${r1.id}`, { token: mei })).status, 404);

  // Admin: everything, with per-person and per-team breakdowns.
  const ad = await dash(admin);
  assert.deepEqual([ad.summary.links, ad.summary.views, ad.summary.unique_viewers], [4, 5, 4]);
  assert.deepEqual(Object.fromEntries(ad.byTeam.map((t) => [t.name, t.views])), { 'Enterprise East': 4, 'Growth West': 1 });
  assert.equal(ad.byEmployee.length, 6);

  // A person's or a team's activity page (clicked from "By person" / "By team").
  const byQ = async (t, q) => [(await api('GET', `/api/links${q}`, { token: t })).json.length, (await api('GET', `/api/viewers${q}`, { token: t })).json.summary.views];
  const rohanId = ad.byEmployee.find((u) => u.name === 'Rohan').id;
  const eastId = ad.byTeam.find((t) => t.name === 'Enterprise East').id;
  assert.deepEqual(await byQ(admin, `?sharedBy=${rohanId}`), [2, 3]);
  assert.deepEqual(await byQ(admin, `?teamId=${eastId}`), [3, 4]);
  assert.deepEqual(await byQ(mei, `?sharedBy=${rohanId}`), [0, 0]); // another team's person: nothing leaks
  assert.deepEqual(await byQ(mei, `?teamId=${eastId}`), [0, 0]);

  // Week-over-week trends and per-document 14-day activity follow the same scope.
  assert.deepEqual([rd.trends.current.views, rd.trends.current.links, rd.trends.previous.views], [3, 2, 0]);
  assert.deepEqual([ad.trends.current.views, ad.trends.current.people], [5, 4]);
  const act = async (t) => (await api('GET', '/api/documents/activity', { token: t })).json;
  const [ra, ma, aa] = [await act(rohan), await act(mei), await act(admin)];
  assert.equal(ra[docId].length, 14);
  assert.deepEqual([ra[docId].at(-1), ma[docId].at(-1), aa[docId].at(-1)], [3, 1, 5]);
  const detail = (await api('GET', `/api/links/${r1.id}`, { token: admin })).json;
  assert.equal(detail.viewers.length, 1);
  assert.equal(detail.viewers[0].views, 2);
  assert.equal(detail.link.session_key, undefined);

  // Document detail: who is viewing now / who viewed, scoped per role.
  const docFor = async (t) => (await api('GET', `/api/documents/${docId}/detail`, { token: t })).json;
  const rDoc = await docFor(rohan);
  assert.equal(rDoc.summary.views, 3);
  assert.deepEqual(rDoc.viewers.map((v) => v.email || 'anon').sort(), ['anon', 'jonas@northwind.test']);
  assert.equal(rDoc.viewers.find((v) => v.email === 'jonas@northwind.test').views, 2);
  assert.ok(rDoc.viewers.every((v) => v.active_now === 1));
  assert.deepEqual(rDoc.viewers[0].shared_by, ['Rohan']);
  assert.equal(rDoc.visits.length, 3);
  assert.equal(rDoc.links.length, 2);
  const dDoc = await docFor(daniel);
  assert.equal(dDoc.visits.length, 4);
  assert.ok(!dDoc.viewers.some((v) => v.email === 'lee@halcyon.test'));
  const aDoc = await docFor(admin);
  assert.equal(aDoc.visits.length, 5);
  assert.equal(aDoc.viewers.length, 4);
  assert.equal((await api('GET', '/api/documents/999/detail', { token: rohan })).status, 404);

  // Viewers endpoint (stat-card drill-down), with and without filters.
  const mv = (await api('GET', '/api/viewers', { token: mei })).json;
  assert.deepEqual(mv.viewers.map((v) => v.email), ['lee@halcyon.test']);
  assert.equal(mv.visits.length, 1);
  assert.equal((await api('GET', `/api/viewers?linkId=${r1.id}`, { token: mei })).json.visits.length, 0);
  assert.equal((await api('GET', `/api/viewers?linkId=${r1.id}`, { token: admin })).json.visits.length, 2);

  // Closing the tab ends the session.
  await api('POST', `/api/public/sessions/${as.sessionId}/heartbeat`, { body: { key: as.key, seconds: 0, visible: false, ended: true } });
  assert.equal((await dash(aisha)).summary.active_now, 0);

  // A manager can disable a team member's link; it stops working.
  assert.equal((await api('POST', `/api/links/${s1.id}/revoke`, { token: daniel })).status, 200);
  assert.equal((await api('GET', `/api/public/links/${s1.token}`)).status, 410);
});

test('time credit cannot be inflated', async () => {
  const t = (await api('POST', '/api/auth/register-org', { body: { orgName: 'Beta', name: 'B', email: 'b@beta.test', password: PW } })).json.token;
  const form = new FormData();
  form.append('file', new Blob(['hello'], { type: 'text/plain' }), 'a.txt');
  const docId = (await api('POST', '/api/documents', { token: t, form })).json.id;
  const link = (await api('POST', '/api/links', { token: t, body: { documentId: docId } })).json;
  const s = (await api('POST', `/api/public/links/${link.token}/sessions`, { body: { visitorId: 'x' } })).json;
  await api('POST', `/api/public/sessions/${s.sessionId}/heartbeat`, { body: { key: s.key, seconds: 9999, visible: true } });
  const d = (await api('GET', `/api/links/${link.id}`, { token: t })).json;
  assert.ok(d.link.total_seconds <= 3, `credited ${d.link.total_seconds}s`);
  // Other organization's data is invisible.
  assert.equal((await api('GET', '/api/links', { token: t })).json.length, 1);
});

test('demo sign-in is off unless enabled', async () => {
  assert.equal((await api('POST', '/api/auth/demo-login', { body: { email: 'priya@ut.test' } })).status, 403);
  assert.deepEqual((await api('GET', '/api/auth/demo-users')).json, []);
});
