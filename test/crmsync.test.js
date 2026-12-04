// HubSpot and Salesforce activity sync, against simulated CRM APIs.
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const express = require('express');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');

test('document activity lands on the CRM contact (HubSpot notes, Salesforce tasks)', async () => {
  // ── Simulated CRMs ──
  const calls = [];
  const mock = express();
  mock.use(express.json()); mock.use(express.urlencoded({ extended: false }));
  let hubspotRevoked = false;
  const hsAuth = (req, res, next) => (req.get('authorization') === 'Bearer hs-good' && !hubspotRevoked ? next() : res.status(401).json({ message: 'bad token' }));
  mock.get('/crm/v3/objects/contacts', hsAuth, (req, res) => res.json({ results: [] }));
  mock.post('/crm/v3/objects/contacts/search', hsAuth, (req, res) => {
    const email = req.body.filterGroups[0].filters[0].value;
    calls.push(['hs.search', email]);
    res.json({ results: email === 'jonas@nw.test' ? [{ id: '501', properties: { email } }] : [] });
  });
  mock.post('/crm/v3/objects/notes', hsAuth, (req, res) => { calls.push(['hs.note', req.body]); res.status(201).json({ id: 'note-1' }); });
  mock.post('/services/oauth2/token', (req, res) => {
    calls.push(['sf.token', req.body.grant_type]);
    if (req.body.client_id !== 'sf-client' || req.body.client_secret !== 'sf-secret') return res.status(400).json({ error: 'invalid_client' });
    if (req.body.grant_type === 'authorization_code' && req.body.code === 'good-code') return res.json({ access_token: 'sf-old', refresh_token: 'sf-refresh', instance_url: mockBase });
    if (req.body.grant_type === 'refresh_token' && req.body.refresh_token === 'sf-refresh') return res.json({ access_token: 'sf-new' });
    res.status(400).json({ error: 'invalid_grant' });
  });
  const sfAuth = (req, res, next) => (req.get('authorization') === 'Bearer sf-new' ? next() : res.status(401).json([{ errorCode: 'INVALID_SESSION_ID' }]));
  mock.get('/services/data/v60.0/query', sfAuth, (req, res) => {
    const q = String(req.query.q);
    calls.push(['sf.query', q]);
    if (/FROM Contact WHERE Email = 'jonas@nw\.test'/.test(q)) return res.json({ records: [{ Id: '003CONTACT' }] });
    if (/FROM Lead WHERE Email = 'lee@halcyon\.test'/.test(q)) return res.json({ records: [{ Id: '00QLEAD' }] });
    res.json({ records: [] });
  });
  mock.post('/services/data/v60.0/sobjects/Task', sfAuth, (req, res) => { calls.push(['sf.task', req.body]); res.status(201).json({ id: '00TTASK' }); });
  const mockServer = await new Promise((ok) => { const s = mock.listen(0, () => ok(s)); });
  const mockBase = `http://127.0.0.1:${mockServer.address().port}`;

  // ── The app, pointed at them ──
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'docs-crm-'));
  const app = createApp({ db: openDb(':memory:'), uploadDir: path.join(dir, 'uploads'), publicUrl: 'https://docs.acme.test',
    crm: { hubspotBase: mockBase, salesforceLogin: mockBase, salesforceClientId: 'sf-client', salesforceClientSecret: 'sf-secret' } });
  const server = await new Promise((ok) => { const s = app.listen(0, () => ok(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const api = async (method, url, { token, body, form } = {}) => {
    const headers = {};
    if (token) headers.authorization = `Bearer ${token}`;
    if (body) headers['content-type'] = 'application/json';
    const r = await fetch(base + url, { method, headers, body: form || (body && JSON.stringify(body)), redirect: 'manual' });
    const text = await r.text();
    let json; try { json = JSON.parse(text); } catch { json = text; }
    return { status: r.status, json, headers: r.headers };
  };
  const sync = () => app.locals.crmSync.run();
  try {
    const PW = 'test-pass-123';
    const admin = (await api('POST', '/api/auth/register-org', { body: { orgName: 'Acme', name: 'Priya', email: 'priya@acme.test', password: PW } })).json.token;
    await api('POST', '/api/users', { token: admin, body: { name: 'Rohan', email: 'rohan@acme.test', role: 'sales', password: PW } });
    const rohan = (await api('POST', '/api/auth/login', { body: { email: 'rohan@acme.test', password: PW } })).json.token;
    assert.equal((await api('GET', '/api/crm', { token: rohan })).status, 403); // admins only

    // Connect HubSpot (bad token refused) and Salesforce (OAuth).
    assert.equal((await api('PUT', '/api/crm/hubspot', { token: admin, body: { token: 'hs-bad' } })).status, 400);
    assert.equal((await api('PUT', '/api/crm/hubspot', { token: admin, body: { token: 'hs-good', events: ['view.opened', 'question.asked', 'nonsense'] } })).status, 200);
    const start = (await api('POST', '/api/crm/salesforce/connect', { token: admin, body: {} })).json.url;
    const u = new URL(start);
    assert.equal(u.searchParams.get('client_id'), 'sf-client');
    assert.equal((await api('GET', `/api/crm/salesforce/callback?code=good-code&state=wrong-state`)).headers.get('location').includes('crm_error'), true);
    const cb = await api('GET', `/api/crm/salesforce/callback?code=good-code&state=${u.searchParams.get('state')}`);
    assert.equal(cb.headers.get('location'), '/app#integrations');
    const ov = (await api('GET', '/api/crm', { token: admin })).json;
    assert.deepEqual([ov.hubspot.status, ov.hubspot.events, ov.salesforce.status], ['connected', ['view.opened', 'question.asked'], 'connected']);
    assert.equal(JSON.stringify(ov).includes('hs-good'), false); // tokens never come back

    // A customer opens a link: both CRMs get it on the contact.
    const form = new FormData();
    form.append('title', 'Price List'); form.append('file', new Blob(['%PDF-1.4 x'], { type: 'application/pdf' }), 'p.pdf');
    const docId = (await api('POST', '/api/documents', { token: admin, form })).json.id;
    const link = (await api('POST', '/api/links', { token: rohan, body: { documentId: docId, label: 'Jonas Silva', recipientEmail: 'jonas@nw.test', requireEmail: true } })).json;
    const open = (email, visitorId) => api('POST', `/api/public/links/${link.token}/sessions`, { body: { visitorId, email } });
    assert.equal((await open('jonas@nw.test', 'v1')).status, 201);
    await sync();
    const note = calls.find((c) => c[0] === 'hs.note')[1];
    assert.deepEqual(note.associations[0].to, { id: '501' });
    assert.match(note.properties.hs_note_body, /Opened “Price List”/);
    assert.match(note.properties.hs_note_body, /Shared by Rohan/);
    // Salesforce: the old token is refused once, renewed, then the task is created on the contact.
    assert.ok(calls.some((c) => c[0] === 'sf.token' && c[1] === 'refresh_token'));
    const task = calls.find((c) => c[0] === 'sf.task')[1];
    assert.deepEqual([task.WhoId, task.Status, task.Subject], ['003CONTACT', 'Completed', 'Opened “Price List”']);
    let recent = (await api('GET', '/api/crm', { token: admin })).json.recent;
    assert.deepEqual(recent.map((d) => [d.provider, d.status]).sort(), [['hubspot', 'delivered'], ['salesforce', 'delivered']]);

    // A lead in Salesforce (no contact) gets the task; HubSpot has no such contact: skipped, nothing created.
    const link2 = (await api('POST', '/api/links', { token: rohan, body: { documentId: docId, label: 'Lee Park', recipientEmail: 'lee@halcyon.test', requireEmail: true } })).json;
    calls.length = 0;
    assert.equal((await api('POST', `/api/public/links/${link2.token}/sessions`, { body: { visitorId: 'v2', email: 'lee@halcyon.test' } })).status, 201);
    await sync();
    assert.equal(calls.find((c) => c[0] === 'sf.task')[1].WhoId, '00QLEAD');
    assert.equal(calls.some((c) => c[0] === 'hs.note'), false);
    recent = (await api('GET', '/api/crm', { token: admin })).json.recent;
    assert.equal(recent.find((d) => d.provider === 'hubspot' && d.email === 'lee@halcyon.test').status, 'skipped');

    // Events the admin didn't choose are not sent: a forwarded open isn't in either list.
    await api('PUT', '/api/crm/salesforce/events', { token: admin, body: { events: ['document.downloaded'] } });
    calls.length = 0;
    assert.equal((await open('max@nw.test', 'v3')).status, 201); // Jonas's link opened by Max: "looks forwarded"
    await sync();
    assert.equal(calls.length, 0);

    // When it is chosen, a forwarded open is logged on the person who opened it, not on Jonas.
    await api('PUT', '/api/crm/hubspot/events', { token: admin, body: { events: ['view.opened', 'view.returned', 'viewer.forwarded'] } });
    calls.length = 0;
    assert.equal((await open('zoe@nw.test', 'v5')).status, 201);
    await sync();
    assert.deepEqual(calls.filter((c) => c[0] === 'hs.search').map((c) => c[1]), ['zoe@nw.test']);

    // HubSpot token revoked: the delivery fails, the connection is flagged, nothing retries forever.
    hubspotRevoked = true;
    assert.equal((await open('jonas@nw.test', 'v4')).status, 201); // Jonas comes back: "returned"
    await sync();
    const hs = (await api('GET', '/api/crm', { token: admin })).json.hubspot;
    assert.equal(hs.status, 'error');
    assert.match(hs.last_status, /Reconnect HubSpot/);
    const failed = (await api('GET', '/api/crm', { token: admin })).json.recent.find((d) => d.provider === 'hubspot' && d.email === 'jonas@nw.test' && d.event === 'view.returned');
    assert.equal(failed.status, 'failed');

    // Disconnect.
    await api('DELETE', '/api/crm/salesforce', { token: admin });
    assert.equal((await api('GET', '/api/crm', { token: admin })).json.salesforce, null);
  } finally {
    server.closeAllConnections(); server.close();
    mockServer.closeAllConnections(); mockServer.close();
  }
});
