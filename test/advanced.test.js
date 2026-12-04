// Competitor-parity features: email alerts + daily summary, company view, Q&A inside documents,
// Office file preview, audit log, branding, viewer location, screenshot deterrent.
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');
const { makePdf } = require('./fixtures');

async function start(opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'docs-adv-'));
  const outbox = [];
  const mailer = { dev: false, async send(m) { outbox.push(m); } };
  const db = openDb(':memory:');
  const app = createApp({ db, uploadDir: path.join(dir, 'uploads'), mailer, ...opts });
  const server = await new Promise((ok) => { const s = app.listen(0, () => ok(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const api = async (method, url, { token, body, form, headers = {} } = {}) => {
    const h = { ...headers };
    if (token) h.authorization = `Bearer ${token}`;
    if (body) h['content-type'] = 'application/json';
    const r = await fetch(base + url, { method, headers: h, body: form || (body && JSON.stringify(body)) });
    const buf = Buffer.from(await r.arrayBuffer());
    let json; try { json = JSON.parse(buf.toString()); } catch { json = buf.toString(); }
    return { status: r.status, json, buf, headers: r.headers };
  };
  const admin = (await api('POST', '/api/auth/register-org', { body: { orgName: 'Acme', name: 'Ada', email: 'ada@acme.test', password: 'pass-1234' } })).json.token;
  const team = (await api('POST', '/api/teams', { token: admin, body: { name: 'East' } })).json.id;
  const other = (await api('POST', '/api/teams', { token: admin, body: { name: 'West' } })).json.id;
  const add = async (name, role, teamId) => {
    const id = (await api('POST', '/api/users', { token: admin, body: { name, email: `${name}@acme.test`, role, teamId, password: 'pass-1234' } })).json.id;
    return { id, token: (await api('POST', '/api/auth/login', { body: { email: `${name}@acme.test`, password: 'pass-1234' } })).json.token };
  };
  const dan = await add('dan', 'manager', team);
  const rob = await add('rob', 'sales', team);
  const sue = await add('sue', 'sales', other);
  const upload = async (token, title, buf, name = `${title}.pdf`, type = 'application/pdf') => {
    const form = new FormData();
    form.append('title', title);
    form.append('file', new Blob([buf], { type }), name);
    return (await api('POST', '/api/documents', { token, form })).json.id;
  };
  const docId = await upload(admin, 'Deck', makePdf('Deck', ['a', 'b', 'c']));
  const open = async (token, body = {}) => (await api('POST', `/api/public/links/${token}/sessions`, { body: { visitorId: `v${Math.random()}`, ...body } })).json;
  return { api, admin, dan, rob, sue, upload, docId, open, outbox, app, db, close: () => server.close() };
}

test('email alerts: instant emails, daily summary instead, or off', async () => {
  const { api, rob, docId, open, outbox, app, close } = await start();
  const l = (await api('POST', '/api/links', { token: rob.token, body: { documentId: docId, label: 'Jonas' } })).json;
  await open(l.token, { email: 'jonas@globex.test' });
  await new Promise((r) => setTimeout(r, 20));
  const toRob = outbox.filter((m) => m.to === 'rob@acme.test');
  assert.equal(toRob.length, 1);
  assert.match(toRob[0].subject, /jonas@globex\.test opened “Deck”/);

  // Daily: no more instant emails; the summary arrives once and is skipped if nothing happened.
  assert.equal((await api('PATCH', '/api/me/settings', { token: rob.token, body: { emailAlerts: 'daily' } })).status, 200);
  await open(l.token, { email: 'cfo@globex.test' });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(outbox.filter((m) => m.to === 'rob@acme.test').length, 1);
  const preview = (await api('GET', '/api/me/digest', { token: rob.token })).json;
  assert.match(preview.text, /2 views by 2 people/);
  const atNine = new Date(); atNine.setHours(9, 0, 0, 0);
  assert.equal(await app.locals.emailAlerts.sendDueDigests(atNine.getTime(), 8), 1);
  assert.equal(await app.locals.emailAlerts.sendDueDigests(atNine.getTime(), 8), 0); // once a day
  assert.match(outbox.at(-1).subject, /Daily summary: 2 views, 2 people/);

  // Off: nothing by email.
  await api('PATCH', '/api/me/settings', { token: rob.token, body: { emailAlerts: 'off' } });
  const before = outbox.length;
  await open(l.token, { email: 'ceo@globex.test' });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(outbox.length, before);
  assert.equal((await api('PATCH', '/api/me/settings', { token: rob.token, body: { emailAlerts: 'sometimes' } })).status, 400);
  close();
});

test('company view groups people by company and follows own/team/all', async () => {
  const { api, dan, rob, sue, docId, open, close } = await start();
  const l1 = (await api('POST', '/api/links', { token: rob.token, body: { documentId: docId, recipientCompany: 'Globex' } })).json;
  const l2 = (await api('POST', '/api/links', { token: sue.token, body: { documentId: docId, recipientCompany: 'Globex' } })).json;
  await open(l1.token, { email: 'jonas@globex.test' });
  await open(l1.token, { email: 'cfo@globex.test' });
  await open(l2.token, { email: 'ops@globex.test' });
  await open(l1.token, { email: 'someone@gmail.com' }); // free mail: grouped by the link's company name

  const robView = (await api('GET', '/api/companies', { token: rob.token })).json;
  const globexKey = robView.find((c) => c.domain === 'globex.test');
  assert.equal(globexKey.people, 2);                     // Rob sees only his own viewers
  assert.ok(robView.find((c) => c.key === 'name:globex')); // the gmail viewer, by company name
  assert.equal((await api('GET', '/api/companies', { token: dan.token })).json.find((c) => c.domain === 'globex.test').people, 2);
  const adminView = (await api('GET', '/api/companies', { token: (await api('POST', '/api/auth/login', { body: { email: 'ada@acme.test', password: 'pass-1234' } })).json.token })).json;
  const g = adminView.find((c) => c.domain === 'globex.test');
  assert.equal(g.people, 3);
  assert.deepEqual(g.shared_by.sort(), ['rob', 'sue']);  // admin sees both reps are talking to Globex

  const d = (await api('GET', '/api/companies/globex.test', { token: rob.token })).json;
  assert.deepEqual([d.summary.unique_viewers, d.visits.length, d.links.length], [2, 2, 1]);
  assert.equal((await api('GET', '/api/companies/hooli.test', { token: rob.token })).status, 404);
  close();
});

test('Q&A: viewers ask about a page, the rep answers, the viewer sees (and is emailed) the answer', async () => {
  const { api, rob, sue, docId, open, outbox, close } = await start();
  const l = (await api('POST', '/api/links', { token: rob.token, body: { documentId: docId } })).json;
  const s = await open(l.token, { email: 'jonas@globex.test' });
  const ask = (body) => api('POST', `/api/public/sessions/${s.sessionId}/questions`, { body: { key: s.key, ...body } });
  assert.equal((await ask({ body: '' })).status, 400);
  const r = await ask({ body: 'Does the price include support?', page: 2 });
  assert.equal(r.status, 201);
  assert.equal(r.json.questions.length, 1);
  assert.equal((await api('POST', `/api/public/sessions/${s.sessionId}/questions`, { body: { key: 'wrong', body: 'x' } })).status, 404);

  const notes = (await api('GET', '/api/notifications', { token: rob.token })).json.items;
  assert.ok(notes.some((n) => n.type === 'question' && /page 2/.test(n.title)));
  const list = (await api('GET', '/api/questions?status=open', { token: rob.token })).json;
  assert.deepEqual([list.length, list[0].page, list[0].viewer_email], [1, 2, 'jonas@globex.test']);
  assert.equal((await api('GET', '/api/questions', { token: sue.token })).json.length, 0); // other team can't see it
  assert.equal((await api('POST', `/api/questions/${list[0].id}/answer`, { token: sue.token, body: { answer: 'x' } })).status, 404);
  assert.equal((await api('GET', '/api/dashboard', { token: rob.token })).json.openQuestions, 1);

  const a = await api('POST', `/api/questions/${list[0].id}/answer`, { token: rob.token, body: { answer: 'Yes, 12 months included.' } });
  assert.equal(a.json.emailed, true);
  assert.ok(outbox.some((m) => m.to === 'jonas@globex.test' && /12 months included/.test(m.text)));
  const seen = (await api('GET', `/api/public/sessions/${s.sessionId}/questions?key=${s.key}`)).json;
  assert.equal(seen[0].answer, 'Yes, 12 months included.');
  assert.equal((await api('GET', `/api/documents/${docId}/detail`, { token: rob.token })).json.questions.length, 1);

  // Another viewer never sees Jonas's questions.
  const other = await open(l.token, { email: 'ops@globex.test' });
  assert.equal((await api('GET', `/api/public/sessions/${other.sessionId}/questions?key=${other.key}`)).json.length, 0);

  // Questions can be turned off per link.
  const off = (await api('POST', '/api/links', { token: rob.token, body: { documentId: docId, allowQuestions: false } })).json;
  const s2 = await open(off.token);
  assert.equal((await api('POST', `/api/public/sessions/${s2.sessionId}/questions`, { body: { key: s2.key, body: 'hi' } })).status, 403);
  close();
});

test('Office files are converted to PDF for viewing; download still gives the original', async () => {
  const fakePdf = makePdf('Slides', ['1', '2', '3', '4']);
  const officeConverter = {
    available: true,
    async convert() { const p = path.join(os.tmpdir(), `fake-${Date.now()}.pdf`); fs.writeFileSync(p, fakePdf); return p; },
  };
  const { api, admin, upload, open, app, close } = await start({ officeConverter });
  const pptx = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
  const id = await upload(admin, 'Pitch', Buffer.from('PK fake pptx'), 'pitch.pptx', pptx);
  await app.locals.previews.get(id);
  const doc = (await api('GET', `/api/documents/${id}/detail`, { token: admin })).json.document;
  assert.deepEqual([doc.preview_status, doc.page_count], ['ready', 4]);

  const l = (await api('POST', '/api/links', { token: admin, body: { documentId: id, allowDownload: true } })).json;
  assert.equal((await api('GET', `/api/public/links/${l.token}`)).json.mimeType, 'application/pdf');
  const s = await open(l.token);
  const view = await api('GET', `/api/public/links/${l.token}/file?session=${s.sessionId}&key=${s.key}`);
  assert.equal(view.headers.get('content-type'), 'application/pdf');
  assert.equal(view.buf.subarray(0, 4).toString(), '%PDF');
  const dl = await api('GET', `/api/public/links/${l.token}/file?session=${s.sessionId}&key=${s.key}&download=1`);
  assert.equal(dl.buf.toString(), 'PK fake pptx');
  assert.match(dl.headers.get('content-disposition'), /pitch\.pptx/);
  close();
});

test('Office preview is marked unavailable when LibreOffice is missing', async () => {
  const { api, admin, upload, close } = await start({ officeConverter: { available: false, async convert() { throw new Error('no'); } } });
  const id = await upload(admin, 'Sheet', Buffer.from('PK x'), 'numbers.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  const doc = (await api('GET', `/api/documents/${id}/detail`, { token: admin })).json.document;
  assert.equal(doc.preview_status, 'unavailable');
  close();
});

test('audit log records who did what; only admins can read it', async () => {
  const { api, admin, rob, docId, close } = await start();
  await api('POST', '/api/links', { token: rob.token, body: { documentId: docId, label: 'Jonas', password: 'secret-1' } });
  await api('POST', '/api/auth/login', { body: { email: 'rob@acme.test', password: 'wrong-one' } });
  const log = (await api('GET', '/api/audit', { token: admin })).json;
  const actions = log.map((a) => a.action);
  for (const a of ['user.create', 'team.create', 'document.upload', 'link.create', 'auth.login', 'auth.login_failed']) assert.ok(actions.includes(a), a);
  const linkEntry = log.find((a) => a.action === 'link.create');
  assert.equal(linkEntry.user_name, 'rob');
  assert.equal(linkEntry.details.protections.passcode, true);
  assert.ok(!JSON.stringify(log).includes('secret-1')); // never the passcode itself
  assert.equal((await api('GET', '/api/audit', { token: rob.token })).status, 403);
  assert.ok((await api('GET', '/api/audit?action=link', { token: admin })).json.every((a) => a.action.startsWith('link')));
  const csv = await api('GET', '/api/audit.csv', { token: admin });
  assert.match(csv.headers.get('content-type'), /text\/csv/);
  close();
});

test('branding: name, colour and logo show on the customer viewer', async () => {
  const { api, admin, rob, docId, close } = await start();
  assert.equal((await api('PUT', '/api/org/branding', { token: rob.token, body: { brandName: 'X' } })).status, 403);
  assert.equal((await api('PUT', '/api/org/branding', { token: admin, body: { brandColor: 'red' } })).status, 400);
  assert.equal((await api('PUT', '/api/org/branding', { token: admin, body: { brandName: 'Acme Sales', brandColor: '#aa3366' } })).status, 200);
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8cfc0f01f0005000201a3e8b0a90000000049454e44ae426082', 'hex');
  const form = new FormData();
  form.append('logo', new Blob([png], { type: 'image/png' }), 'logo.png');
  assert.equal((await api('POST', '/api/org/branding/logo', { token: admin, form })).status, 201);
  const svg = new FormData();
  svg.append('logo', new Blob(['<svg onload="alert(1)"/>'], { type: 'image/svg+xml' }), 'x.svg');
  assert.equal((await api('POST', '/api/org/branding/logo', { token: admin, form: svg })).status, 400);

  const l = (await api('POST', '/api/links', { token: admin, body: { documentId: docId } })).json;
  const meta = (await api('GET', `/api/public/links/${l.token}`)).json;
  assert.deepEqual([meta.brand.name, meta.brand.color, meta.orgName], ['Acme Sales', '#aa3366', 'Acme Sales']);
  const logo = await api('GET', meta.brand.logo);
  assert.equal(logo.headers.get('content-type'), 'image/png');
  close();
});

test('viewer location: from CDN headers when behind a trusted proxy, else from time zone', async () => {
  for (const [trustProxy, expect] of [[true, { country: 'Germany', city: 'Munich', location_source: 'proxy' }], [false, { country: null, city: 'Berlin', location_source: 'timezone' }]]) {
    const { api, admin, docId, close } = await start({ trustProxy });
    const l = (await api('POST', '/api/links', { token: admin, body: { documentId: docId } })).json;
    await api('POST', `/api/public/links/${l.token}/sessions`, { body: { visitorId: 'v', tz: 'Europe/Berlin' }, headers: { 'cf-ipcountry': 'DE', 'cf-ipcity': 'Munich' } });
    const v = (await api('GET', `/api/documents/${docId}/detail`, { token: admin })).json.visits[0];
    assert.deepEqual({ country: v.country, city: v.city, location_source: v.location_source }, expect);
    close();
  }
});

test('screenshot attempts are counted and the sharer is told (once per 10 minutes per visit)', async () => {
  const { api, rob, docId, open, close } = await start();
  const l = (await api('POST', '/api/links', { token: rob.token, body: { documentId: docId, screenshotProtect: true } })).json;
  assert.equal((await api('GET', `/api/public/links/${l.token}`)).json.screenshotProtect, true);
  const s = await open(l.token, { email: 'jonas@globex.test' });
  for (let i = 0; i < 3; i++) await api('POST', `/api/public/sessions/${s.sessionId}/screenshot`, { body: { key: s.key } });
  const v = (await api('GET', `/api/documents/${docId}/detail`, { token: rob.token })).json.visits[0];
  assert.equal(v.screenshot_attempts, 3);
  const shots = (await api('GET', '/api/notifications', { token: rob.token })).json.items.filter((n) => n.type === 'screenshot');
  assert.equal(shots.length, 1);
  close();
});
