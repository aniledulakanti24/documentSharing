// Running totals behind the dashboards (see db.js).
//
//   npm run totals:check      recount every visit and compare with the stored totals (changes nothing)
//   npm run totals:rebuild    recompute the totals from the visits (safe while the server runs)
//
// The database keeps the totals exact by itself (triggers), so neither is needed day to day.
// They are here for peace of mind, and after editing the database by hand.
const path = require('node:path');
const { openDb, rebuildTotals } = require('../src/db');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const db = openDb(path.join(DATA_DIR, 'documents.db'));
const READ = "(CASE WHEN v.page_count > 0 THEN MIN(1.0, 1.0 * v.pages_viewed / v.page_count) ELSE 0 END)";

if (process.argv.includes('--rebuild')) {
  const t = Date.now();
  const r = rebuildTotals(db);
  console.log(`Rebuilt totals for ${r.links} link/document pairs (${r.views} visits) in ${Date.now() - t} ms.`);
  db.close();
  process.exit(0);
}

const recount = new Map(db.prepare(`SELECT v.link_id || ':' || COALESCE(v.document_id, 0) AS k, COUNT(*) AS views, COALESCE(SUM(v.active_seconds), 0) AS seconds,
    COUNT(v.downloaded_at) AS downloads, ROUND(COALESCE(SUM(${READ}), 0), 6) AS read_sum, SUM(COALESCE(v.page_count, 0) > 0) AS read_n, MAX(v.last_seen_at) AS last_seen_at,
    COUNT(DISTINCT COALESCE(v.viewer_email, 'anon:' || v.visitor_id)) AS people
  FROM view_sessions v GROUP BY v.link_id, COALESCE(v.document_id, 0)`).all().map((r) => [r.k, r]));
const stored = new Map(db.prepare(`SELECT s.link_id || ':' || s.document_id AS k, s.views, s.seconds, s.downloads, ROUND(s.read_sum, 6) AS read_sum, s.read_n, s.last_seen_at,
    (SELECT COUNT(*) FROM link_viewers lv WHERE lv.link_id = s.link_id AND lv.document_id = s.document_id) AS people
  FROM link_stats s WHERE s.views > 0`).all().map((r) => [r.k, r]));
const diffs = [];
for (const k of new Set([...recount.keys(), ...stored.keys()])) {
  const a = recount.get(k), b = stored.get(k);
  if (!a || !b) { diffs.push(`${k}: ${a ? 'missing from totals' : 'in totals but no visits'}`); continue; }
  for (const f of ['views', 'seconds', 'downloads', 'read_sum', 'read_n', 'last_seen_at', 'people']) {
    if (Math.abs((a[f] ?? 0) - (b[f] ?? 0)) > 1e-6) diffs.push(`${k} ${f}: visits say ${a[f]}, totals say ${b[f]}`);
  }
}
console.log(`Checked ${recount.size} link/document pairs (${[...recount.values()].reduce((n, r) => n + r.views, 0)} visits).`);
if (diffs.length) {
  console.log(`MISMATCH in ${diffs.length} place(s):\n  ${diffs.slice(0, 20).join('\n  ')}\nRun "npm run totals:rebuild" to fix.`);
  process.exit(1);
}
console.log('Totals match the visits exactly.');
db.close();
