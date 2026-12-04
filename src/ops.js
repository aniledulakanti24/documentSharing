// Production operations: request IDs + JSON logs, error handling, health checks, backups,
// clean-up of expired data, and a boot-time configuration check.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

// Adds X-Request-Id and (with LOG_REQUESTS=1) one JSON log line per request.
function requestLogger({ enabled = process.env.LOG_REQUESTS === '1' } = {}) {
  return (req, res, next) => {
    const id = /^[\w-]{8,64}$/.test(req.get('x-request-id') || '') ? req.get('x-request-id') : crypto.randomBytes(8).toString('hex');
    req.id = id;
    res.set('X-Request-Id', id);
    const t0 = process.hrtime.bigint();
    if (enabled) {
      res.on('finish', () => {
        const ms = Number(process.hrtime.bigint() - t0) / 1e6;
        // Never log query strings: viewer URLs carry session keys.
        console.log(JSON.stringify({ t: new Date().toISOString(), level: 'info', req: id, method: req.method, path: req.path, status: res.statusCode, ms: Math.round(ms), user: req.user?.id || null }));
      });
    }
    next();
  };
}

// Prometheus-style numbers for monitoring (GET /metrics): requests and errors, response times,
// report workers, viewers right now, database size, memory. Paths are grouped (ids removed) so
// the list stays short. Protected by METRICS_TOKEN (Authorization: Bearer <token>); without a
// token it only answers requests from the server itself.
function metrics({ db, dbFile, reads, token = process.env.METRICS_TOKEN }) {
  const started = Date.now();
  const req = new Map(); // "METHOD route status" -> count
  const dur = new Map(); // route -> { sum, count, over1s }
  const route = (r) => (r.route?.path ? `${r.baseUrl || ''}${r.route.path}` : r.path.startsWith('/static/') ? '/static' : r.path.startsWith('/vendor/') ? '/vendor' : 'other');
  const track = (r, res, ms) => {
    const k = `${r.method} ${route(r)} ${Math.floor(res.statusCode / 100)}xx`;
    req.set(k, (req.get(k) || 0) + 1);
    const d = dur.get(route(r)) || { sum: 0, count: 0, over1s: 0 };
    d.sum += ms; d.count++; if (ms > 1000) d.over1s++;
    dur.set(route(r), d);
  };
  const middleware = (r, res, next) => {
    const t0 = process.hrtime.bigint();
    res.on('finish', () => track(r, res, Number(process.hrtime.bigint() - t0) / 1e6));
    next();
  };
  const esc = (v) => String(v).replace(/["\\\n]/g, '_');
  const handler = (r, res) => {
    const local = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(r.socket.remoteAddress);
    if (token ? r.get('authorization') !== `Bearer ${token}` : !local) return res.status(404).end();
    const out = [];
    const line = (name, help, type, rows) => { out.push(`# HELP ${name} ${help}`, `# TYPE ${name} ${type}`, ...rows); };
    line('ut_http_requests_total', 'Requests by method, route and status class', 'counter',
      [...req].map(([k, n]) => { const [m, p, s] = k.split(' '); return `ut_http_requests_total{method="${m}",route="${esc(p)}",status="${s}"} ${n}`; }));
    line('ut_http_request_seconds', 'Total time spent answering, by route', 'summary',
      [...dur].flatMap(([p, d]) => [`ut_http_request_seconds_sum{route="${esc(p)}"} ${(d.sum / 1000).toFixed(3)}`, `ut_http_request_seconds_count{route="${esc(p)}"} ${d.count}`]));
    line('ut_http_slow_requests_total', 'Requests that took over 1 second, by route', 'counter',
      [...dur].filter(([, d]) => d.over1s).map(([p, d]) => `ut_http_slow_requests_total{route="${esc(p)}"} ${d.over1s}`));
    const live = db.prepare('SELECT COUNT(*) AS n FROM view_sessions WHERE last_active_at > ? AND ended_at IS NULL').get(Date.now() - 30_000).n;
    line('ut_viewers_now', 'People with a shared document open right now', 'gauge', [`ut_viewers_now ${live}`]);
    const st = reads?.stats() || {};
    line('ut_report_workers', 'Report worker threads: total, busy, queued jobs, shared results', 'gauge',
      ['workers', 'busy', 'queued', 'cached'].map((k) => `ut_report_workers{state="${k}"} ${st[k] ?? 0}`));
    let size = 0;
    for (const f of [dbFile, `${dbFile}-wal`]) { try { size += fs.statSync(f).size; } catch { /* in memory */ } }
    line('ut_database_bytes', 'Database size on disk (including the write-ahead log)', 'gauge', [`ut_database_bytes ${size}`]);
    const m = process.memoryUsage();
    line('ut_process_memory_bytes', 'Memory used by the server', 'gauge', [`ut_process_memory_bytes{kind="rss"} ${m.rss}`, `ut_process_memory_bytes{kind="heap"} ${m.heapUsed}`]);
    line('ut_uptime_seconds', 'Seconds since the server started', 'gauge', [`ut_uptime_seconds ${Math.round((Date.now() - started) / 1000)}`]);
    res.type('text/plain; version=0.0.4').send(out.join('\n') + '\n');
  };
  return { middleware, handler };
}

// Last middleware: unexpected errors become a JSON 500 with the request id (details only in the log).
function errorHandler() {
  // eslint-disable-next-line no-unused-vars
  return (err, req, res, _next) => {
    if (err?.type === 'entity.too.large') return res.status(413).json({ error: 'Request is too large' });
    if (err?.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON' });
    console.error(JSON.stringify({ t: new Date().toISOString(), level: 'error', req: req.id, path: req.path, error: err?.message, stack: err?.stack }));
    if (res.headersSent) return res.end();
    res.status(500).json({ error: 'Something went wrong on our side. Please try again.', requestId: req.id });
  };
}

// /healthz: the process is up. /readyz: the database answers and the upload folder is writable.
function healthRoutes(app, { db, uploadDir, version }) {
  const started = Date.now();
  app.get('/healthz', (_req, res) => res.json({ ok: true, uptimeSec: Math.round((Date.now() - started) / 1000), version }));
  app.get('/readyz', (_req, res) => {
    const checks = {};
    try { db.prepare('SELECT 1').get(); checks.database = 'ok'; } catch (err) { checks.database = err.message; }
    try { fs.accessSync(uploadDir, fs.constants.W_OK); checks.storage = 'ok'; } catch (err) { checks.storage = err.message; }
    const ok = Object.values(checks).every((v) => v === 'ok');
    res.status(ok ? 200 : 503).json({ ok, checks });
  });
}

// Consistent copy of the live database (VACUUM INTO), keeping the newest `keep` copies.
// Uploaded files live in DATA_DIR/uploads - back that folder up with your normal file/volume backups.
function backupDatabase(db, dir, keep = 14) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `documents-${new Date().toISOString().replace(/[:.]/g, '-')}.db`);
  db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
  const old = fs.readdirSync(dir).filter((f) => /^documents-.*\.db$/.test(f)).sort().reverse().slice(keep);
  for (const f of old) fs.rmSync(path.join(dir, f), { force: true });
  return file;
}

// Copies uploaded files into the backup folder. Uploads are stored under unique names and never
// change, so only new files are copied. Files are never removed from the backup copy: an older
// database backup may still point at a document that was deleted since.
function mirrorUploads(uploadDir, destDir) {
  fs.mkdirSync(destDir, { recursive: true });
  let copied = 0, total = 0;
  if (!fs.existsSync(uploadDir)) return { copied, total };
  for (const name of fs.readdirSync(uploadDir)) {
    const src = path.join(uploadDir, name);
    const st = fs.statSync(src);
    if (!st.isFile()) continue;
    total++;
    const dst = path.join(destDir, name);
    const have = fs.existsSync(dst) ? fs.statSync(dst) : null;
    if (have && have.size === st.size) continue;
    fs.copyFileSync(src, `${dst}.part`);
    fs.renameSync(`${dst}.part`, dst); // never leave a half-copied file under the real name
    copied++;
  }
  return { copied, total };
}

// Opens a backup on its own and proves it is usable: SQLite's integrity check, the main tables
// are readable, and every file a document points at is present in the uploads copy.
function verifyBackup(file, uploadsDir) {
  const { DatabaseSync } = require('node:sqlite');
  const report = { file, ok: false, integrity: null, counts: {}, missingFiles: [] };
  let bdb;
  try {
    bdb = new DatabaseSync(file, { readOnly: true });
    report.integrity = bdb.prepare('PRAGMA integrity_check').get().integrity_check;
    for (const t of ['organizations', 'users', 'documents', 'share_links', 'view_sessions', 'data_rooms']) {
      report.counts[t] = bdb.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n;
    }
    if (uploadsDir) {
      const names = new Set([
        ...bdb.prepare('SELECT storage_name AS f FROM documents WHERE deleted_at IS NULL').all().map((r) => r.f),
        ...bdb.prepare("SELECT preview_name AS f FROM documents WHERE deleted_at IS NULL AND preview_name IS NOT NULL").all().map((r) => r.f),
        ...bdb.prepare('SELECT v.storage_name AS f FROM document_versions v JOIN documents d ON d.id = v.document_id WHERE d.deleted_at IS NULL').all().map((r) => r.f),
      ].filter(Boolean));
      report.missingFiles = [...names].filter((f) => !fs.existsSync(path.join(uploadsDir, f)));
    }
    report.ok = report.integrity === 'ok' && report.missingFiles.length === 0;
  } catch (err) {
    report.error = err.message;
  } finally {
    try { bdb?.close(); } catch { /* ignore */ }
  }
  return report;
}

// The daily job: database snapshot + new uploaded files, then a check that the result restores.
function backupAll({ db, dir, keep = 14, uploadDir }) {
  const file = backupDatabase(db, dir, keep);
  const files = uploadDir ? mirrorUploads(uploadDir, path.join(dir, 'uploads')) : null;
  const check = verifyBackup(file, uploadDir ? path.join(dir, 'uploads') : null);
  return { file, files, check };
}

// Newest database backup in a folder (or null).
function latestBackup(dir) {
  if (!fs.existsSync(dir)) return null;
  const f = fs.readdirSync(dir).filter((x) => /^documents-.*\.db$/.test(x)).sort().pop();
  return f ? path.join(dir, f) : null;
}

// Puts a backup back in place. The server must be stopped first. The current database is kept
// next to it (documents.db.before-restore-<time>) so a restore can itself be undone.
function restoreBackup({ file, dataDir, uploadsFrom }) {
  const check = verifyBackup(file, uploadsFrom);
  if (check.integrity !== 'ok') throw new Error(`Backup failed its integrity check: ${check.error || check.integrity}`);
  const target = path.join(dataDir, 'documents.db');
  fs.mkdirSync(dataDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  let keptAs = null;
  if (fs.existsSync(target)) {
    keptAs = `${target}.before-restore-${stamp}`;
    fs.renameSync(target, keptAs);
    for (const ext of ['-wal', '-shm']) if (fs.existsSync(target + ext)) fs.renameSync(target + ext, `${keptAs}${ext}`);
  }
  fs.copyFileSync(file, target);
  const files = uploadsFrom ? mirrorUploads(uploadsFrom, path.join(dataDir, 'uploads')) : null;
  return { restored: target, keptAs, files, check };
}

// Removes data that has expired or is no longer useful.
function cleanup(db, now = Date.now()) {
  const day = 86400_000;
  const del = (sql, ...a) => db.prepare(sql).run(...a).changes;
  return {
    signIns: del('DELETE FROM auth_sessions WHERE expires_at < ?', now),
    emailCodes: del('DELETE FROM email_codes WHERE expires_at < ?', now - day),
    verifications: del('DELETE FROM email_verifications WHERE expires_at < ?', now),
    ssoStates: del('DELETE FROM sso_states WHERE created_at < ?', now - 3600_000),
    webhookLog: del("DELETE FROM webhook_deliveries WHERE status <> 'pending' AND created_at < ?", now - 30 * day),
  };
}

// Warnings printed at start-up so a production deploy doesn't miss an important setting.
function configWarnings(env = process.env) {
  const w = [];
  const prod = env.NODE_ENV === 'production';
  if (!env.SMTP_URL) w.push('SMTP_URL is not set: email codes, alerts and summaries are only written to the log.');
  if (!env.PUBLIC_URL) w.push('PUBLIC_URL is not set: emails and single sign-on cannot build links back to the app.');
  if (prod && env.COOKIE_SECURE !== '1') w.push('COOKIE_SECURE=1 is recommended in production (HTTPS-only sign-in cookie).');
  if (prod && (env.DEMO_LOGIN === '1')) w.push('DEMO_LOGIN is on in production: anyone can sign in as a demo user. Turn it off.');
  if (prod && !env.BACKUP_DIR) w.push('BACKUP_DIR is not set: daily database backups go to DATA_DIR/backups. Make sure that folder is backed up off the server.');
  return w;
}

module.exports = { metrics, requestLogger, errorHandler, healthRoutes, backupDatabase, mirrorUploads, verifyBackup, backupAll, latestBackup, restoreBackup, cleanup, configWarnings };
