// Integrations:
//   • Webhooks   - signed JSON events to your CRM, Zapier, Make, n8n or any server
//   • Chat       - alerts to a person's Slack / Microsoft Teams incoming webhook
//   • API keys   - for the REST API at /api/v1 (see README)
//
// Webhook signature (verify it on your side before trusting a request):
//   X-Unifiedtree-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>
// Deliveries retry with backoff (about 1 min, 5 min, 30 min, 2 h, 6 h) and then give up.
const crypto = require('node:crypto');
const dns = require('node:dns').promises;
const net = require('node:net');

const EVENTS = [
  'view.opened', 'view.returned', 'view.reengaged', 'view.completed', 'document.downloaded', 'viewer.forwarded',
  'viewer.blocked', 'link.locked', 'question.asked', 'question.answered', 'screenshot.attempt',
  'link.created', 'link.revoked',
];
// In-app alert type -> webhook event
const ALERT_EVENT = {
  open: 'view.opened', return: 'view.returned', reengaged: 'view.reengaged', completed: 'view.completed',
  download: 'document.downloaded', forwarded: 'viewer.forwarded', blocked: 'viewer.blocked', locked: 'link.locked',
  question: 'question.asked', screenshot: 'screenshot.attempt',
};
const BACKOFF_MS = [60_000, 5 * 60_000, 30 * 60_000, 2 * 3600_000, 6 * 3600_000];

// ── SSRF guard: webhooks may only call public internet addresses (unless allowPrivate, for local dev/tests) ──
function isPrivateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  const v = ip.toLowerCase();
  return v === '::1' || v === '::' || v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe80') || v.startsWith('::ffff:') && isPrivateIp(v.slice(7));
}
async function checkUrl(raw, allowPrivate) {
  let u;
  try { u = new URL(String(raw)); } catch { throw new Error('That is not a valid URL'); }
  if (!['https:', 'http:'].includes(u.protocol)) throw new Error('Use an https:// URL');
  if (u.username || u.password) throw new Error("Don't put passwords in the URL");
  if (allowPrivate) return u;
  if (u.protocol !== 'https:') throw new Error('Use an https:// URL');
  const addrs = net.isIP(u.hostname) ? [{ address: u.hostname }] : await dns.lookup(u.hostname, { all: true }).catch(() => []);
  if (!addrs.length) throw new Error("That address doesn't resolve");
  if (addrs.some((a) => isPrivateIp(a.address))) throw new Error('Webhooks can only call public internet addresses');
  return u;
}
async function postJson(url, body, headers = {}, timeoutMs = 8000) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'user-agent': 'Unifiedtree-Documents-Webhook/1', ...headers }, body, signal: ctl.signal, redirect: 'manual' });
    return r.status;
  } finally { clearTimeout(t); }
}
const sign = (secret, ts, body) => crypto.createHmac('sha256', secret).update(`${ts}.${body}`).digest('hex');

function createIntegrations({ db, allowPrivate = false, publicUrl = process.env.PUBLIC_URL || '' }) {
  // ── Webhooks ──
  function listWebhooks(orgId) {
    return db.prepare(`SELECT w.id, w.url, w.events, w.active, w.created_at, w.last_status, w.last_delivery_at,
        (SELECT COUNT(*) FROM webhook_deliveries d WHERE d.webhook_id = w.id AND d.status = 'failed') AS failed,
        (SELECT COUNT(*) FROM webhook_deliveries d WHERE d.webhook_id = w.id AND d.status = 'pending') AS pending
      FROM webhooks w WHERE w.org_id = ? ORDER BY w.created_at DESC`).all(orgId)
      .map((w) => ({ ...w, events: w.events === '*' ? ['*'] : w.events.split(',') }));
  }
  async function addWebhook(user, url, events) {
    const u = await checkUrl(url, allowPrivate);
    const list = Array.isArray(events) && events.length && !events.includes('*') ? events.filter((e) => EVENTS.includes(e)) : ['*'];
    if (!list.length) throw new Error('Choose at least one event');
    const secret = `whsec_${crypto.randomBytes(24).toString('base64url')}`;
    const r = db.prepare('INSERT INTO webhooks (org_id, url, secret, events, created_by, created_at) VALUES (?,?,?,?,?,?)')
      .run(user.org_id, u.toString(), secret, list.join(','), user.id, Date.now());
    return { id: Number(r.lastInsertRowid), secret }; // the secret is shown once, to set up signature checks
  }
  function removeWebhook(orgId, id) { return db.prepare('DELETE FROM webhooks WHERE id = ? AND org_id = ?').run(Number(id) || 0, orgId).changes; }
  function deliveries(orgId, id) {
    return db.prepare(`SELECT d.id, d.event, d.status, d.attempts, d.response_code, d.error, d.created_at, d.delivered_at, d.next_attempt_at
      FROM webhook_deliveries d JOIN webhooks w ON w.id = d.webhook_id WHERE w.id = ? AND w.org_id = ? ORDER BY d.id DESC LIMIT 50`).all(Number(id) || 0, orgId);
  }

  // Queue an event for every matching webhook of the organization; delivery happens in the worker.
  // Other parts (the CRM sync) can listen to every event, with or without webhooks.
  const listeners = [];
  const onEvent = (fn) => listeners.push(fn);
  function emit(orgId, event, data) {
    for (const fn of listeners) { try { fn(orgId, event, data); } catch (err) { console.error('[integrations] listener failed:', err.message); } }
    const hooks = db.prepare('SELECT id, events FROM webhooks WHERE org_id = ? AND active = 1').all(orgId)
      .filter((h) => h.events === '*' || h.events.split(',').includes(event));
    if (!hooks.length) return 0;
    const payload = JSON.stringify({ id: `evt_${crypto.randomBytes(9).toString('base64url')}`, event, occurred_at: new Date().toISOString(), data });
    const now = Date.now();
    const ins = db.prepare('INSERT INTO webhook_deliveries (webhook_id, event, payload, created_at, next_attempt_at) VALUES (?,?,?,?,?)');
    for (const h of hooks) ins.run(h.id, event, payload, now, now);
    setImmediate(() => runDeliveries().catch(() => {}));
    return hooks.length;
  }

  let running = false;
  async function runDeliveries(now = Date.now()) {
    if (running) return 0;
    running = true;
    let done = 0;
    try {
      const due = db.prepare(`SELECT d.*, w.url, w.secret FROM webhook_deliveries d JOIN webhooks w ON w.id = d.webhook_id
        WHERE d.status = 'pending' AND d.next_attempt_at <= ? AND w.active = 1 ORDER BY d.id LIMIT 50`).all(now);
      for (const d of due) {
        const ts = Math.floor(Date.now() / 1000);
        let code = null, error = null;
        try {
          await checkUrl(d.url, allowPrivate); // re-check each time (DNS can change)
          code = await postJson(d.url, d.payload, { 'x-unifiedtree-event': d.event, 'x-unifiedtree-delivery': String(d.id), 'x-unifiedtree-signature': `t=${ts},v1=${sign(d.secret, ts, d.payload)}` });
          if (code < 200 || code >= 300) error = `HTTP ${code}`;
        } catch (err) { error = err.name === 'AbortError' ? 'Timed out' : err.message; }
        const attempts = d.attempts + 1;
        if (!error) {
          db.prepare("UPDATE webhook_deliveries SET status = 'delivered', attempts = ?, response_code = ?, error = NULL, delivered_at = ? WHERE id = ?").run(attempts, code, Date.now(), d.id);
        } else {
          const gaveUp = attempts > BACKOFF_MS.length;
          db.prepare('UPDATE webhook_deliveries SET status = ?, attempts = ?, response_code = ?, error = ?, next_attempt_at = ? WHERE id = ?')
            .run(gaveUp ? 'failed' : 'pending', attempts, code, String(error).slice(0, 300), Date.now() + (BACKOFF_MS[attempts - 1] || 0), d.id);
        }
        db.prepare('UPDATE webhooks SET last_status = ?, last_delivery_at = ? WHERE id = ?').run(error ? `error: ${error}` : `ok ${code}`, Date.now(), d.webhook_id);
        done++;
      }
    } finally { running = false; }
    return done;
  }

  // Send one test event straight away.
  async function testWebhook(orgId, id) {
    const h = db.prepare('SELECT id FROM webhooks WHERE id = ? AND org_id = ?').get(Number(id) || 0, orgId);
    if (!h) return null;
    const payload = JSON.stringify({ id: `evt_test_${Date.now()}`, event: 'test', occurred_at: new Date().toISOString(), data: { message: 'Hello from Unifiedtree Documents' } });
    db.prepare("INSERT INTO webhook_deliveries (webhook_id, event, payload, created_at, next_attempt_at) VALUES (?,'test',?,?,?)").run(h.id, payload, Date.now(), Date.now());
    await runDeliveries();
    return db.prepare('SELECT status, response_code, error FROM webhook_deliveries WHERE webhook_id = ? ORDER BY id DESC LIMIT 1').get(h.id);
  }

  // ── Personal chat alerts (Slack / Microsoft Teams incoming webhooks) ──
  async function checkChatUrl(url) {
    const u = await checkUrl(url, allowPrivate);
    if (!allowPrivate && !/(^|\.)hooks\.slack\.com$|(^|\.)webhook\.office\.com$|(^|\.)logic\.azure\.com$|(^|\.)environment\.api\.powerplatform\.com$/i.test(u.hostname)) {
      throw new Error('Paste a Slack or Microsoft Teams incoming-webhook URL');
    }
    return u.toString();
  }
  async function sendChat(url, title, body, link) {
    const text = `*${title}*${body ? `\n${body}` : ''}${link ? `\n<${link}|Open in Unifiedtree Documents>` : ''}`;
    const teams = !/hooks\.slack\.com/i.test(url);
    const payload = teams ? { text: `**${title}**${body ? `<br>${body}` : ''}${link ? `<br>[Open in Unifiedtree Documents](${link})` : ''}` } : { text };
    await checkUrl(url, allowPrivate);
    return postJson(url, JSON.stringify(payload));
  }
  const dashLink = (path) => (publicUrl ? `${publicUrl.replace(/\/$/, '')}${path}` : '');

  // Called for every in-app alert: chat message + webhook event.
  function onAlert(link, type, title, body, extra = {}) {
    const owner = db.prepare('SELECT id, name, email, chat_webhook, active FROM users WHERE id = ?').get(link.created_by);
    if (extra.personal !== false && owner && owner.active && owner.chat_webhook && type !== 'busy') {
      sendChat(owner.chat_webhook, title, body, dashLink('/app#alerts')).catch((err) => console.error('[chat] failed:', err.message));
    }
    const event = ALERT_EVENT[type];
    if (event) {
      emit(link.org_id, event, {
        title, body,
        link: { id: link.id, label: link.label, recipient_company: link.recipient_company, recipient_email: link.recipient_email, url: `${publicUrl || ''}/v/${link.token}` },
        shared_by: owner ? { id: owner.id, name: owner.name, email: owner.email } : null,
        document_id: extra.documentId || link.document_id || null, room_id: link.room_id || null,
        viewer: extra.viewer || null,
      });
    }
  }

  // ── API keys ──
  function createApiKey(user, name, scope) {
    const key = `utk_${crypto.randomBytes(24).toString('base64url')}`;
    const hash = crypto.createHash('sha256').update(key).digest('hex');
    const r = db.prepare('INSERT INTO api_keys (org_id, user_id, name, prefix, key_hash, scope, created_at) VALUES (?,?,?,?,?,?,?)')
      .run(user.org_id, user.id, String(name || 'API key').slice(0, 80), key.slice(0, 10), hash, scope === 'write' ? 'write' : 'read', Date.now());
    return { id: Number(r.lastInsertRowid), key }; // shown once
  }
  function listApiKeys(orgId) {
    return db.prepare(`SELECT k.id, k.name, k.prefix, k.scope, k.created_at, k.last_used_at, k.revoked_at, u.name AS owner
      FROM api_keys k JOIN users u ON u.id = k.user_id WHERE k.org_id = ? ORDER BY k.revoked_at IS NOT NULL, k.created_at DESC`).all(orgId);
  }
  function revokeApiKey(orgId, id) { return db.prepare('UPDATE api_keys SET revoked_at = COALESCE(revoked_at, ?) WHERE id = ? AND org_id = ?').run(Date.now(), Number(id) || 0, orgId).changes; }
  function apiKeyUser(key) {
    if (!/^utk_[\w-]{20,}$/.test(String(key || ''))) return null;
    const hash = crypto.createHash('sha256').update(key).digest('hex');
    const k = db.prepare(`SELECT k.id AS key_id, k.scope, u.id, u.org_id, u.name, u.email, u.role, u.title, u.team_id, o.name AS org_name
      FROM api_keys k JOIN users u ON u.id = k.user_id AND u.active = 1 JOIN organizations o ON o.id = k.org_id
      WHERE k.key_hash = ? AND k.revoked_at IS NULL`).get(hash);
    if (k) db.prepare('UPDATE api_keys SET last_used_at = ? WHERE id = ?').run(Date.now(), k.key_id);
    return k || null;
  }

  // ── CRM widget URLs: signed so only your CRM can show a contact's activity ──
  function embedSecret(orgId, rotate = false) {
    const o = db.prepare('SELECT embed_secret FROM organizations WHERE id = ?').get(orgId);
    if (o.embed_secret && !rotate) return o.embed_secret;
    const s = `emb_${crypto.randomBytes(24).toString('base64url')}`;
    db.prepare('UPDATE organizations SET embed_secret = ? WHERE id = ?').run(s, orgId);
    return s;
  }
  const embedSig = (secret, org, email, exp) => crypto.createHmac('sha256', secret).update(`${org}|${String(email).toLowerCase()}|${exp}`).digest('hex');
  function signEmbed(orgId, email, ttlSec = 3600) {
    const exp = Math.floor(Date.now() / 1000) + ttlSec;
    return { org: orgId, email: String(email).toLowerCase(), exp, sig: embedSig(embedSecret(orgId), orgId, email, exp) };
  }
  function verifyEmbed({ org, email, exp, sig }) {
    const o = db.prepare('SELECT embed_secret FROM organizations WHERE id = ?').get(Number(org) || 0);
    if (!o || !o.embed_secret || !email || !sig || Number(exp) < Date.now() / 1000) return false;
    const want = Buffer.from(embedSig(o.embed_secret, Number(org), email, Number(exp)));
    const got = Buffer.from(String(sig));
    return want.length === got.length && crypto.timingSafeEqual(want, got);
  }

  return {
    EVENTS, listWebhooks, addWebhook, removeWebhook, deliveries, emit, onEvent, runDeliveries, testWebhook,
    checkChatUrl, sendChat, onAlert, createApiKey, listApiKeys, revokeApiKey, apiKeyUser, embedSecret, signEmbed, verifyEmbed,
  };
}

module.exports = { createIntegrations, EVENTS, isPrivateIp };
