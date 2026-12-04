// Sends document activity to the company's CRM, on the contact's timeline:
//   HubSpot     a note on the contact (private app token: scopes crm.objects.contacts.read, crm.objects.notes.write
//               ... in HubSpot: Settings › Integrations › Private apps)
//   Salesforce  a completed Task on the Contact (or Lead) with that email (OAuth "connected app":
//               SALESFORCE_CLIENT_ID / SALESFORCE_CLIENT_SECRET, callback <PUBLIC_URL>/api/crm/salesforce/callback)
//
// Which events: opened, came back, back after a while, read every page, downloaded, asked a question,
// looks forwarded (the admin picks). The person is the viewer's email, or the email the link was sent to.
// People who are not in the CRM are skipped (nothing is created there). Deliveries are queued and
// retried with backoff like webhooks; the last 100 are shown on the Integrations page.
const crypto = require('node:crypto');

const SYNC_EVENTS = ['view.opened', 'view.returned', 'view.reengaged', 'view.completed', 'document.downloaded', 'question.asked', 'viewer.forwarded'];
const DEFAULT_EVENTS = ['view.opened', 'view.completed', 'document.downloaded', 'question.asked'];
const BACKOFF_MS = [60_000, 5 * 60_000, 30 * 60_000, 2 * 3600_000, 6 * 3600_000];
const SF_API = 'v60.0';
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function createCrmSync({ db, fetchImpl = fetch, publicUrl = '', hubspotBase = process.env.HUBSPOT_API_URL || 'https://api.hubapi.com',
  salesforceLogin = process.env.SALESFORCE_LOGIN_URL || 'https://login.salesforce.com',
  salesforceClientId = process.env.SALESFORCE_CLIENT_ID || '', salesforceClientSecret = process.env.SALESFORCE_CLIENT_SECRET || '' }) {
  const conn = (orgId, provider) => db.prepare('SELECT * FROM crm_connections WHERE org_id = ? AND provider = ?').get(orgId, provider);
  const http = async (url, { method = 'GET', headers = {}, body, form } = {}) => {
    const r = await fetchImpl(url, {
      method, signal: AbortSignal.timeout(15_000),
      headers: { accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}), ...(form ? { 'content-type': 'application/x-www-form-urlencoded' } : {}), ...headers },
      body: body ? JSON.stringify(body) : form ? new URLSearchParams(form).toString() : undefined,
    });
    const text = await r.text();
    let json = null; try { json = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
    return { status: r.status, ok: r.ok, json, text };
  };

  // ── Queue ──
  function enqueue(orgId, event, data) {
    if (!SYNC_EVENTS.includes(event)) return 0;
    const email = String(data?.viewer?.email || data?.link?.recipient_email || '').trim().toLowerCase();
    if (!email) return 0;
    const conns = db.prepare("SELECT provider, events FROM crm_connections WHERE org_id = ? AND status = 'connected'").all(orgId)
      .filter((c) => c.events.split(',').includes(event));
    if (!conns.length) return 0;
    const now = Date.now();
    const ins = db.prepare('INSERT INTO crm_deliveries (org_id, provider, event, email, payload, created_at, next_attempt_at) VALUES (?,?,?,?,?,?,?)');
    for (const c of conns) ins.run(orgId, c.provider, event, email, JSON.stringify(data), now, now);
    setImmediate(() => run().catch(() => {}));
    return conns.length;
  }

  // Text shown in the CRM.
  function describe(event, data) {
    const verb = { 'view.opened': 'Opened', 'view.returned': 'Came back to', 'view.reengaged': 'Came back after a while to', 'view.completed': 'Read every page of',
      'document.downloaded': 'Downloaded', 'question.asked': 'Asked a question about', 'viewer.forwarded': 'Opened a forwarded link to' }[event] || 'Viewed';
    const title = data?.title || '';
    const doc = (/“([^”]+)”/.exec(title) || [])[1] || 'a shared document';
    const subject = `${verb} “${doc}”`.slice(0, 250);
    const lines = [title, data?.body, data?.link?.label && !/Link:/.test(data?.body || '') ? `Link: ${data.link.label}${data.link.recipient_company ? ` (${data.link.recipient_company})` : ''}` : '',
      data?.shared_by?.name ? `Shared by ${data.shared_by.name}` : '', publicUrl ? `Details: ${publicUrl.replace(/\/$/, '')}/app#links` : ''].filter(Boolean);
    return { subject, lines };
  }

  // ── HubSpot ──
  async function hubspotDeliver(c, d) {
    const auth = { authorization: `Bearer ${c.access_token}` };
    const found = await http(`${hubspotBase}/crm/v3/objects/contacts/search`, { method: 'POST', headers: auth,
      body: { filterGroups: [{ filters: [{ propertyName: 'email', operator: 'EQ', value: d.email }] }], properties: ['email'], limit: 1 } });
    if (found.status === 401) throw Object.assign(new Error('HubSpot rejected the token (401). Reconnect HubSpot.'), { fatal: true });
    if (!found.ok) throw new Error(`HubSpot search failed (HTTP ${found.status})`);
    const contact = found.json?.results?.[0];
    if (!contact) return { skipped: `No HubSpot contact with ${d.email}` };
    const { subject, lines } = describe(d.event, JSON.parse(d.payload));
    const note = await http(`${hubspotBase}/crm/v3/objects/notes`, { method: 'POST', headers: auth, body: {
      properties: { hs_timestamp: new Date(d.created_at).toISOString(), hs_note_body: `<p><b>${esc(subject)}</b></p>${lines.map((l) => `<p>${esc(l)}</p>`).join('')}` },
      associations: [{ to: { id: contact.id }, types: [{ associationCategory: 'HUBSPOT_DEFINED', associationTypeId: 202 }] }],
    } });
    if (!note.ok) throw new Error(`HubSpot note failed (HTTP ${note.status})`);
    return { recordId: String(note.json?.id || '') };
  }

  // ── Salesforce ──
  const sfReady = () => !!(salesforceClientId && salesforceClientSecret);
  async function sfRefresh(c) {
    if (!c.refresh_token) throw Object.assign(new Error('Salesforce access expired. Reconnect Salesforce.'), { fatal: true });
    const r = await http(`${salesforceLogin}/services/oauth2/token`, { method: 'POST', form: { grant_type: 'refresh_token', refresh_token: c.refresh_token, client_id: salesforceClientId, client_secret: salesforceClientSecret } });
    if (!r.ok || !r.json?.access_token) throw Object.assign(new Error(`Salesforce refused to renew access (HTTP ${r.status}). Reconnect Salesforce.`), { fatal: true });
    db.prepare('UPDATE crm_connections SET access_token = ?, instance_url = COALESCE(?, instance_url) WHERE id = ?').run(r.json.access_token, r.json.instance_url || null, c.id);
    return conn(c.org_id, 'salesforce');
  }
  async function sf(c, path, opts = {}) {
    let r = await http(`${c.instance_url}/services/data/${SF_API}${path}`, { ...opts, headers: { authorization: `Bearer ${c.access_token}` } });
    if (r.status === 401) { c = await sfRefresh(c); r = await http(`${c.instance_url}/services/data/${SF_API}${path}`, { ...opts, headers: { authorization: `Bearer ${c.access_token}` } }); }
    return r;
  }
  async function salesforceDeliver(c, d) {
    const q = (sobject) => `/query?q=${encodeURIComponent(`SELECT Id FROM ${sobject} WHERE Email = '${d.email.replace(/['\\]/g, '\\$&')}' LIMIT 1`)}`;
    let who = null;
    for (const sobject of ['Contact', 'Lead']) {
      const r = await sf(c, q(sobject));
      if (!r.ok) throw new Error(`Salesforce search failed (HTTP ${r.status})`);
      if (r.json?.records?.[0]) { who = r.json.records[0].Id; break; }
    }
    if (!who) return { skipped: `No Salesforce contact or lead with ${d.email}` };
    const { subject, lines } = describe(d.event, JSON.parse(d.payload));
    const t = await sf(c, '/sobjects/Task', { method: 'POST', body: {
      Subject: subject, Description: lines.join('\n'), WhoId: who, Status: 'Completed', Priority: 'Normal',
      ActivityDate: new Date(d.created_at).toISOString().slice(0, 10),
    } });
    if (!t.ok) throw new Error(`Salesforce task failed (HTTP ${t.status})`);
    return { recordId: String(t.json?.id || '') };
  }

  // One batch at a time; a call while a batch runs waits for that batch.
  let current = null;
  function run(now = Date.now()) {
    if (current) return current;
    current = runBatch(now).finally(() => { current = null; });
    return current;
  }
  async function runBatch(now) {
    let done = 0;
    {
      const due = db.prepare("SELECT * FROM crm_deliveries WHERE status = 'pending' AND next_attempt_at <= ? ORDER BY id LIMIT 50").all(now);
      for (const d of due) {
        const c = conn(d.org_id, d.provider);
        const attempts = d.attempts + 1;
        if (!c || c.status !== 'connected') {
          db.prepare("UPDATE crm_deliveries SET status = 'failed', attempts = ?, error = 'Disconnected' WHERE id = ?").run(attempts, d.id);
          continue;
        }
        try {
          const r = d.provider === 'hubspot' ? await hubspotDeliver(c, d) : await salesforceDeliver(c, d);
          db.prepare('UPDATE crm_deliveries SET status = ?, attempts = ?, error = ?, record_id = ?, delivered_at = ? WHERE id = ?')
            .run(r.skipped ? 'skipped' : 'delivered', attempts, r.skipped || null, r.recordId || null, Date.now(), d.id);
          db.prepare("UPDATE crm_connections SET last_status = ?, last_sync_at = ? WHERE id = ?").run(r.skipped ? 'ok (skipped one)' : 'ok', Date.now(), c.id);
        } catch (err) {
          const msg = err.name === 'TimeoutError' ? 'Timed out' : String(err.message).slice(0, 300);
          const gaveUp = err.fatal || attempts > BACKOFF_MS.length;
          db.prepare('UPDATE crm_deliveries SET status = ?, attempts = ?, error = ?, next_attempt_at = ? WHERE id = ?')
            .run(gaveUp ? 'failed' : 'pending', attempts, msg, Date.now() + (BACKOFF_MS[attempts - 1] || 0), d.id);
          db.prepare('UPDATE crm_connections SET last_status = ?, last_sync_at = ? WHERE id = ?').run(`error: ${msg}`, Date.now(), c.id);
          if (err.fatal) db.prepare("UPDATE crm_connections SET status = 'error' WHERE id = ?").run(c.id);
        }
        done++;
      }
    }
    return done;
  }

  // ── Connect / disconnect ──
  function save(orgId, provider, fields, userId) {
    db.prepare(`INSERT INTO crm_connections (org_id, provider, access_token, refresh_token, instance_url, events, status, connected_by, created_at)
      VALUES (?,?,?,?,?,?,'connected',?,?)
      ON CONFLICT (org_id, provider) DO UPDATE SET access_token = excluded.access_token, refresh_token = excluded.refresh_token,
        instance_url = excluded.instance_url, events = excluded.events, status = 'connected', connected_by = excluded.connected_by, last_status = NULL`)
      .run(orgId, provider, fields.access_token, fields.refresh_token || null, fields.instance_url || null, fields.events.join(','), userId, Date.now());
  }
  const cleanEvents = (list) => { const e = (Array.isArray(list) ? list : DEFAULT_EVENTS).filter((x) => SYNC_EVENTS.includes(x)); return e.length ? e : DEFAULT_EVENTS; };

  async function connectHubspot(user, token, events) {
    token = String(token || '').trim();
    if (!token) throw new Error('Paste the HubSpot private app access token');
    const r = await http(`${hubspotBase}/crm/v3/objects/contacts?limit=1`, { headers: { authorization: `Bearer ${token}` } });
    if (!r.ok) throw new Error(r.status === 401 || r.status === 403 ? 'HubSpot did not accept this token (it needs the contacts read and notes write scopes)' : `Could not reach HubSpot (HTTP ${r.status})`);
    save(user.org_id, 'hubspot', { access_token: token, events: cleanEvents(events) }, user.id);
  }
  const sfStates = new Map(); // state -> { orgId, userId, events, at }
  function salesforceStart(user, redirectUri, events) {
    if (!sfReady()) throw new Error('Salesforce is not set up on this server: add a connected app and set SALESFORCE_CLIENT_ID and SALESFORCE_CLIENT_SECRET.');
    const state = crypto.randomBytes(18).toString('base64url');
    for (const [k, v] of sfStates) if (Date.now() - v.at > 10 * 60_000) sfStates.delete(k);
    sfStates.set(state, { orgId: user.org_id, userId: user.id, events: cleanEvents(events), at: Date.now() });
    return `${salesforceLogin}/services/oauth2/authorize?${new URLSearchParams({ response_type: 'code', client_id: salesforceClientId, redirect_uri: redirectUri, state, scope: 'api refresh_token' })}`;
  }
  async function salesforceFinish({ code, state }, redirectUri) {
    const s = sfStates.get(String(state || ''));
    sfStates.delete(String(state || ''));
    if (!s || Date.now() - s.at > 10 * 60_000) throw new Error('This Salesforce connection attempt expired. Try again.');
    const r = await http(`${salesforceLogin}/services/oauth2/token`, { method: 'POST', form: { grant_type: 'authorization_code', code: String(code || ''), redirect_uri: redirectUri, client_id: salesforceClientId, client_secret: salesforceClientSecret } });
    if (!r.ok || !r.json?.access_token || !r.json?.instance_url) throw new Error(`Salesforce did not connect (HTTP ${r.status})`);
    save(s.orgId, 'salesforce', { access_token: r.json.access_token, refresh_token: r.json.refresh_token, instance_url: r.json.instance_url, events: s.events }, s.userId);
    return s;
  }
  function disconnect(orgId, provider) {
    db.prepare('DELETE FROM crm_connections WHERE org_id = ? AND provider = ?').run(orgId, provider);
    db.prepare("UPDATE crm_deliveries SET status = 'failed', error = 'Disconnected' WHERE org_id = ? AND provider = ? AND status = 'pending'").run(orgId, provider);
  }
  function setEvents(orgId, provider, events) {
    return db.prepare('UPDATE crm_connections SET events = ? WHERE org_id = ? AND provider = ?').run(cleanEvents(events).join(','), orgId, provider).changes;
  }
  function overview(orgId) {
    const list = db.prepare('SELECT provider, status, events, instance_url, last_status, last_sync_at, created_at FROM crm_connections WHERE org_id = ?').all(orgId);
    const by = Object.fromEntries(list.map((c) => [c.provider, { ...c, events: c.events.split(',') }]));
    const recent = db.prepare('SELECT id, provider, event, email, status, attempts, error, record_id, created_at, delivered_at FROM crm_deliveries WHERE org_id = ? ORDER BY id DESC LIMIT 100').all(orgId);
    return { events: SYNC_EVENTS, defaults: DEFAULT_EVENTS, hubspot: by.hubspot || null, salesforce: by.salesforce || null, salesforceAvailable: sfReady(), recent };
  }

  return { enqueue, run, connectHubspot, salesforceStart, salesforceFinish, disconnect, setEvents, overview, describe };
}

module.exports = { createCrmSync, SYNC_EVENTS };
