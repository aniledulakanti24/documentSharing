// Load test:  npm run loadtest
//
// Starts the real server in its own process on a throw-away data folder, fills it with history,
// then simulates people reading shared documents at the same time while sales reps keep their
// dashboards open (which refresh every 5 s, like the app does). Prints response times per request.
//
// Settings (environment variables):
//   VIEWERS=300     people reading at the same time (each pings every PING_S seconds)
//   REPS=20         sales reps with the dashboard open
//   HISTORY=50000   past visits stored before the test starts
//   DURATION=30     seconds to run
//   PING_S=10       seconds between a reader's pings (the viewer page uses 10)
const { spawn } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { makePdf } = require('../test/fixtures');

const VIEWERS = Number(process.env.VIEWERS || 300);
const REPS = Number(process.env.REPS || 20);
const HISTORY = Number(process.env.HISTORY || 50_000);
const DURATION = Number(process.env.DURATION || 30);
const PING_S = Number(process.env.PING_S || 10);
const PORT = 4600 + Math.floor(Math.random() * 300);
const BASE = `http://127.0.0.1:${PORT}`;
const PW = 'load-test-pass-1';
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'docs-load-'));

const stats = new Map(); // name -> { ms: [], errors: 0 }
async function call(name, method, url, { token, body, form, ip } = {}) {
  const headers = {};
  if (ip) headers['x-forwarded-for'] = ip; // each simulated reader has its own address
  if (token) headers.authorization = `Bearer ${token}`;
  if (body) headers['content-type'] = 'application/json';
  const t0 = performance.now();
  let ok = false, json = null, why = null;
  try {
    const r = await fetch(BASE + url, { method, headers, body: form || (body && JSON.stringify(body)), signal: AbortSignal.timeout(60_000) });
    json = await r.json().catch(() => null);
    ok = r.ok;
    if (!ok) why = `HTTP ${r.status}`;
  } catch (err) { ok = false; why = err.name === 'TimeoutError' ? 'timeout' : err.message; }
  const s = stats.get(name) || { ms: [], errors: 0 };
  s.ms.push(performance.now() - t0);
  if (!ok) { s.errors++; s.why = s.why || new Map(); s.why.set(why, (s.why.get(why) || 0) + 1); }
  stats.set(name, s);
  return json;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pct = (arr, p) => { const a = [...arr].sort((x, y) => x - y); return a.length ? a[Math.min(a.length - 1, Math.floor((p / 100) * a.length))] : 0; };

async function main() {
  console.log(`Data folder: ${dataDir}`);
  const server = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, DATA_DIR: dataDir, PORT: String(PORT), BACKUP_DISABLED: '1', TRUST_PROXY: 'loopback', NODE_ENV: 'production', SMTP_URL: '', DEMO_LOGIN: '' },
    // stdout is ignored: the server logs every alert email in dev mode, and an unread pipe would
    // fill up and freeze it. stderr (errors) is read and printed at the end.
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let serverErrors = '';
  server.stderr.on('data', (d) => { serverErrors += d; });
  for (let i = 0; i < 100; i++) { try { if ((await fetch(`${BASE}/healthz`)).ok) break; } catch { /* starting */ } await sleep(100); }

  // ── Set up: company, reps in 4 teams, 3 documents, 10 links per rep ──
  const admin = (await call('setup', 'POST', '/api/auth/register-org', { body: { orgName: 'Load Co', name: 'Admin', email: 'admin@load.test', password: PW } })).token;
  const teams = [];
  for (let t = 0; t < 4; t++) teams.push((await call('setup', 'POST', '/api/teams', { token: admin, body: { name: `Team ${t + 1}` } })).id);
  const reps = [];
  for (let i = 0; i < REPS; i++) {
    const email = `rep${i}@load.test`;
    await call('setup', 'POST', '/api/users', { token: admin, body: { name: `Rep ${i}`, email, role: i % 5 === 0 ? 'manager' : 'sales', teamId: teams[i % 4], password: PW } });
    reps.push((await call('setup', 'POST', '/api/auth/login', { body: { email, password: PW } })).token);
  }
  const docs = [];
  for (let d = 0; d < 3; d++) {
    const form = new FormData();
    form.append('title', `Document ${d + 1}`);
    form.append('file', new Blob([makePdf(`Document ${d + 1}`, ['One', 'Two', 'Three', 'Four', 'Five'])], { type: 'application/pdf' }), `doc${d}.pdf`);
    docs.push((await call('setup', 'POST', '/api/documents', { token: admin, form })).id);
  }
  const links = [];
  for (const [i, tok] of reps.entries()) {
    for (let k = 0; k < 10; k++) {
      const l = await call('setup', 'POST', '/api/links', { token: tok, body: { documentId: docs[(i + k) % 3], label: `Customer ${i}-${k}`, recipientEmail: `c${i}-${k}@cust${k}.test`, recipientCompany: `Customer Co ${k}` } });
      links.push(l);
    }
  }

  // ── History: past visits written straight into the database (fast) ──
  const db = new DatabaseSync(path.join(dataDir, 'documents.db'));
  db.exec('PRAGMA busy_timeout = 10000');
  const ins = db.prepare(`INSERT INTO view_sessions (link_id, document_id, session_key, visitor_id, viewer_email, viewer_name, ip, user_agent, started_at, last_seen_at, last_active_at,
    active_seconds, ended_at, pages_viewed, page_count, doc_version) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1)`);
  const linkRows = db.prepare('SELECT id, document_id FROM share_links').all();
  const now = Date.now();
  db.exec('BEGIN');
  for (let i = 0; i < HISTORY; i++) {
    const l = linkRows[i % linkRows.length];
    const started = now - Math.floor(Math.random() * 60 * 86400_000);
    const secs = 10 + Math.floor(Math.random() * 600);
    const person = Math.floor(Math.random() * 3000);
    ins.run(l.id, l.document_id, crypto.randomBytes(8).toString('hex'), `hist${person}`, person % 3 ? `p${person}@cust.test` : null, person % 4 ? null : `Person ${person}`,
      '10.0.0.1', 'load', started, started + secs * 1000, started + secs * 1000, secs, started + secs * 1000, 1 + (i % 5), 5);
  }
  db.exec('COMMIT');
  db.close();
  if (process.env.SETUP_ONLY === '1') { console.log('KEEP ' + dataDir); server.kill('SIGTERM'); await sleep(500); process.exit(0); }
  console.log(`Set up ${REPS} reps, ${links.length} links, ${HISTORY.toLocaleString()} past visits. Running ${DURATION} s with ${VIEWERS} readers…`);
  stats.clear();

  // ── Load: readers open a link and ping; reps refresh their dashboards ──
  const until = Date.now() + DURATION * 1000;
  const reader = async (i) => {
    await sleep(Math.random() * PING_S * 1000); // people don't all arrive in the same second
    const l = links[i % links.length];
    const ip = `10.${(i >> 16) & 255}.${(i >> 8) & 255}.${i & 255}`;
    const s = await call('open link', 'POST', `/api/public/links/${l.token}/sessions`, { body: { visitorId: `live${i}`, tz: 'Europe/London' }, ip });
    if (!s?.sessionId) return;
    let page = 1;
    while (Date.now() < until) {
      await sleep(PING_S * 1000);
      page = Math.min(5, page + (Math.random() < 0.4 ? 1 : 0));
      await call('heartbeat', 'POST', `/api/public/sessions/${s.sessionId}/heartbeat`, { ip, body: { key: s.key, seconds: PING_S, visible: true, pages: { [page]: PING_S }, pageCount: 5, currentPage: page } });
    }
  };
  const rep = async (tok) => {
    await sleep(Math.random() * 5000);
    while (Date.now() < until) {
      await Promise.all([
        call('dashboard', 'GET', '/api/dashboard', { token: tok }),
        call('documents', 'GET', '/api/documents', { token: tok }),
        call('links', 'GET', '/api/links', { token: tok }),
        call('alerts', 'GET', '/api/notifications', { token: tok }),
      ]);
      await sleep(5000);
    }
  };
  const adminView = async () => {
    while (Date.now() < until) {
      await Promise.all([call('dashboard (admin, all data)', 'GET', '/api/dashboard', { token: admin }), call('viewers (admin)', 'GET', '/api/viewers', { token: admin })]);
      await sleep(5000);
    }
  };
  const t0 = Date.now();
  await Promise.all([...Array.from({ length: VIEWERS }, (_, i) => reader(i)), ...reps.map(rep), adminView()]);
  const secs = (Date.now() - t0) / 1000;

  // ── Report ──
  let total = 0, errs = 0;
  const rows = [...stats.entries()].map(([name, s]) => {
    total += s.ms.length; errs += s.errors;
    return { request: name, count: s.ms.length, 'p50 ms': Math.round(pct(s.ms, 50)), 'p95 ms': Math.round(pct(s.ms, 95)), 'max ms': Math.round(Math.max(...s.ms)), errors: s.errors ? `${s.errors} (${[...s.why].map(([k, v]) => `${k}: ${v}`).join(', ')})` : 0 };
  });
  console.table(rows);
  const mem = await fetch(`${BASE}/healthz`).then((r) => r.json()).catch(() => ({}));
  console.log(`${total} requests in ${secs.toFixed(0)} s (${(total / secs).toFixed(0)}/s), ${errs} errors. Server up ${mem.uptimeSec ?? '?'} s.`);
  console.log(`Database size: ${(fs.statSync(path.join(dataDir, 'documents.db')).size / 1048576).toFixed(1)} MB`);
  if (serverErrors.trim()) console.log(`Server errors:\n${serverErrors.slice(0, 2000)}`);
  server.kill('SIGTERM');
  await sleep(500);
  fs.rmSync(dataDir, { recursive: true, force: true });
  process.exit(errs ? 1 : 0);
}
main().catch((err) => { console.error(err); process.exit(1); });
