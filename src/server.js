const path = require('node:path');
const { openDb } = require('./db');
const { createApp } = require('./app');
const { backupAll, cleanup, configWarnings } = require('./ops');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const PORT = Number(process.env.PORT || 4000);
const BACKUP_DIR = process.env.BACKUP_DIR || path.join(DATA_DIR, 'backups');
const BACKUP_KEEP = Number(process.env.BACKUP_KEEP || 14);

const DB_FILE = path.join(DATA_DIR, 'documents.db');
const db = openDb(DB_FILE);
// Dashboards and lists run on worker threads (READ_WORKERS, default: CPU cores - 1, max 4; 0 = off).
const reads = process.env.READ_WORKERS === '0' ? undefined
  : require('./readPool').createReadPool({ file: DB_FILE, ...(Number(process.env.READ_WORKERS) > 0 ? { size: Number(process.env.READ_WORKERS) } : {}) });
// DEMO_LOGIN=1 or --demo enables the CRM-style "pick a role" sign-in (demo data only).
const demoLogin = process.env.DEMO_LOGIN === '1' || process.argv.includes('--demo');
// TRUST_PROXY: set ONLY when running behind a reverse proxy / load balancer, e.g. TRUST_PROXY=1
// (one hop) or TRUST_PROXY=loopback. Otherwise visitors could fake their IP and dodge rate limits.
const tp = process.env.TRUST_PROXY;
const trustProxy = !tp ? false : /^\d+$/.test(tp) ? Number(tp) : tp === 'true' ? true : tp;
// COOKIE_SECURE=1: always send the sign-in cookie over HTTPS only (recommended in production).
const cookieSecure = process.env.COOKIE_SECURE === '1';
const app = createApp({ db, reads, uploadDir: path.join(DATA_DIR, 'uploads'), demoLogin, trustProxy, cookieSecure });

for (const w of configWarnings()) console.warn(`[config] ${w}`);
if (!require('./office').findSoffice()) console.log('Office preview: LibreOffice not found - Word/PowerPoint/Excel files can be shared but not previewed (set SOFFICE_PATH, install LibreOffice, or use the Docker image).');

// Re-count every PDF's pages on the server (fixes counts older versions took from viewers' browsers).
require('./pdf').refreshAllPageCounts(db, path.join(DATA_DIR, 'uploads'))
  .then((n) => n && console.log(`Checked page counts of ${n} PDF${n === 1 ? '' : 's'}`))
  .catch((err) => console.error('Page count check failed:', err.message));

// ── Background jobs ──
const jobs = [];
const every = (ms, name, fn) => jobs.push(setInterval(() => Promise.resolve().then(fn).catch((err) => console.error(`[job:${name}]`, err.message)), ms));
every(30_000, 'webhooks', () => app.locals.integrations.runDeliveries());          // deliver/retry webhook events
every(30_000, 'crm', () => app.locals.crmSync.run());                                   // HubSpot / Salesforce activity
every(10 * 60_000, 'digest', () => app.locals.emailAlerts.sendDueDigests());        // daily summary emails
every(60 * 60_000, 'cleanup', () => cleanup(db));                                   // expired sign-ins, codes, old logs
let lastBackupDay = null;
every(15 * 60_000, 'backup', () => {                                                // one database backup a day
  const day = new Date().toISOString().slice(0, 10);
  if (lastBackupDay === day || process.env.BACKUP_DISABLED === '1') return;
  lastBackupDay = day;
  const b = backupAll({ db, dir: BACKUP_DIR, keep: BACKUP_KEEP, uploadDir: path.join(DATA_DIR, 'uploads') });
  const line = { t: new Date().toISOString(), level: b.check.ok ? 'info' : 'error', backup: b.file, newFiles: b.files?.copied, verified: b.check.ok,
    integrity: b.check.integrity, missingFiles: b.check.missingFiles.length, error: b.check.error };
  (b.check.ok ? console.log : console.error)(JSON.stringify(line));
});

const server = app.listen(PORT, () => {
  console.log(`Unifiedtree Documents running at http://localhost:${PORT}${demoLogin ? ' (demo sign-in ON)' : ''} · reports: ${app.locals.reads.mode}`);
  if (!process.env.SMTP_URL) console.log('Email: DEV mode (no SMTP_URL) - codes and alerts are printed here instead of emailed.');
});

// Behind a load balancer, keep idle connections open longer than its idle timeout (usually 60 s),
// otherwise it can reuse a connection Node just closed and return a 502.
server.keepAliveTimeout = 65_000;
server.headersTimeout = 66_000;
server.requestTimeout = 120_000; // uploads of large files still have two minutes

// ── Graceful shutdown: stop taking requests, let running ones finish, close the database ──
let stopping = false;
function shutdown(signal) {
  if (stopping) return;
  stopping = true;
  console.log(`${signal} received: shutting down…`);
  jobs.forEach(clearInterval);
  reads?.close();
  server.close(() => {
    try { db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); db.close(); } catch { /* already closed */ }
    console.log('Stopped cleanly.');
    process.exit(0);
  });
  setTimeout(() => { console.error('Forced exit after 15 s'); process.exit(1); }, 15_000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('unhandledRejection', (err) => console.error(JSON.stringify({ t: new Date().toISOString(), level: 'error', unhandledRejection: String(err?.stack || err) })));
// A bug that escapes every handler leaves the process in an unknown state: log it, close the
// database cleanly and exit, so Docker / systemd / PM2 starts a fresh copy within seconds.
process.on('uncaughtException', (err) => {
  console.error(JSON.stringify({ t: new Date().toISOString(), level: 'fatal', uncaughtException: String(err?.stack || err) }));
  try { db.close(); } catch { /* already closed */ }
  process.exit(1);
});
