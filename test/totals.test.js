// The running totals (link_stats / link_viewers, kept by triggers) must give exactly the same
// numbers as recounting every visit. Random company, then inserts, page reads, downloads,
// deletes and link hand-overs; every report is compared for every role and filter.
const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb, rebuildTotals } = require('../src/db');
const { createAnalytics } = require('../src/analytics');

// Small deterministic random generator, so a failure can be reproduced.
function rng(seed) { return () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; }; }

function build(seedNo) {
  const rand = rng(seedNo);
  const pick = (a) => a[Math.floor(rand() * a.length)];
  const db = openDb(':memory:');
  const t0 = Date.now();
  db.prepare('INSERT INTO organizations (name, created_at) VALUES (?, ?)').run('Acme', t0);
  db.prepare('INSERT INTO organizations (name, created_at) VALUES (?, ?)').run('Other', t0); // must never leak in
  const user = (org, name, role, team) => Number(db.prepare('INSERT INTO users (org_id, name, email, password_hash, role, team_id, created_at) VALUES (?,?,?,?,?,?,?)')
    .run(org, name, `${name.toLowerCase()}@x.test`, 'x', role, team, t0).lastInsertRowid);
  const admin = user(1, 'Admin', 'admin', null);
  const teams = [1, 2].map((i) => Number(db.prepare('INSERT INTO teams (org_id, name, created_at) VALUES (?,?,?)').run(1, `Team ${i}`, t0).lastInsertRowid));
  const managers = teams.map((t, i) => user(1, `Manager${i}`, 'manager', t));
  teams.forEach((t, i) => db.prepare('UPDATE teams SET manager_id = ? WHERE id = ?').run(managers[i], t));
  const reps = Array.from({ length: 6 }, (_, i) => user(1, `Rep${i}`, 'sales', teams[i % 2]));
  const loner = user(1, 'Loner', 'sales', null); // in no team
  const outsider = user(2, 'Outsider', 'admin', null);
  const doc = (org, by, i) => Number(db.prepare(`INSERT INTO documents (org_id, uploaded_by, title, original_name, mime_type, size_bytes, storage_name, created_at, page_count)
    VALUES (?,?,?,?,?,?,?,?,?)`).run(org, by, `Doc ${i}`, `d${i}.pdf`, 'application/pdf', 100, `s${org}-${i}`, t0 + i, i % 3 ? 5 : null).lastInsertRowid);
  const docs = [0, 1, 2, 3].map((i) => doc(1, admin, i));
  const otherDoc = doc(2, outsider, 9);
  const room = Number(db.prepare('INSERT INTO data_rooms (org_id, name, created_by, created_at) VALUES (?,?,?,?)').run(1, 'Room', reps[0], t0).lastInsertRowid);
  for (const d of docs.slice(0, 3)) db.prepare('INSERT INTO data_room_items (room_id, document_id, added_at) VALUES (?,?,?)').run(room, d, t0);
  const creators = [admin, ...managers, ...reps, loner];
  const links = [];
  let tok = 0;
  const link = (org, by, d, r) => { const id = Number(db.prepare('INSERT INTO share_links (org_id, created_by, token, created_at, document_id, room_id, recipient_email, label) VALUES (?,?,?,?,?,?,?,?)')
    .run(org, by, `t${tok++}`, t0, d, r, `c${tok}@cust.test`, `Customer ${tok}`).lastInsertRowid); links.push({ id, d, r }); return id; };
  for (let i = 0; i < 24; i++) link(1, pick(creators), pick(docs), null);
  link(1, reps[0], null, room);
  link(1, reps[1], null, room);
  const otherLink = link(2, outsider, otherDoc, null);
  const people = Array.from({ length: 30 }, (_, i) => (i % 4 ? `p${i}@cust.test` : null));
  const ins = db.prepare(`INSERT INTO view_sessions (link_id, document_id, session_key, visitor_id, viewer_email, started_at, last_seen_at, last_active_at,
    active_seconds, ended_at, pages_viewed, page_count, downloaded_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  const visit = () => {
    const l = pick(links);
    const d = l.r ? pick(docs.slice(0, 3)) : (rand() < 0.05 ? null : l.d); // a few very old visits without a document
    const who = Math.floor(rand() * people.length);
    const start = t0 - Math.floor(rand() * 30 * 86400_000);
    const live = rand() < 0.1;
    const pc = rand() < 0.2 ? null : 5;
    return Number(ins.run(l.id, d, `k${rand()}`, `v${who}`, people[who], start, live ? t0 : start + 60_000, live ? t0 : start + 60_000,
      Math.floor(rand() * 600), live ? null : start + 60_000, Math.floor(rand() * 7), pc, rand() < 0.1 ? start + 1000 : null).lastInsertRowid);
  };
  const ids = Array.from({ length: 400 }, visit);
  return { db, rand, pick, ids, visit, links, docs, admin, managers, reps, loner, outsider, room, otherLink };
}

const same = (a, b, label) => {
  const norm = (x) => JSON.parse(JSON.stringify(x, (k, v) => (typeof v === 'number' && !Number.isInteger(v) ? Math.round(v * 1e9) / 1e9 : v)));
  assert.deepEqual(norm(a), norm(b), label);
};
const byId = (rows) => Object.fromEntries(rows.map((r) => [r.id, r]));

function compareAll(w, label) {
  const fast = createAnalytics(w.db), exact = createAnalytics(w.db, { totals: false });
  const users = [w.admin, ...w.managers, w.reps[0], w.reps[3], w.loner, w.outsider].map((id) => w.db.prepare('SELECT * FROM users WHERE id = ?').get(id));
  for (const u of users) {
    const who = `${label} · ${u.name}`;
    same(fast.summary(u), exact.raw.summaryFor(u, {}), `${who} summary`);
    for (const f of [{ documentId: w.docs[0] }, { documentId: w.docs[2] }, { roomId: w.room }, { linkId: w.links[3].id }, { sharedBy: w.reps[0] }, { teamId: 1 }]) {
      same(fast.summaryFor(u, f), exact.raw.summaryFor(u, f), `${who} summaryFor ${JSON.stringify(f)}`);
      same(byId(fast.links(u, f)), byId(exact.raw.links(u, f)), `${who} links ${JSON.stringify(f)}`);
    }
    same(byId(fast.documents(u)), byId(exact.raw.documents(u)), `${who} documents`);
    same(fast.documents(u).map((d) => d.id), exact.raw.documents(u).map((d) => d.id), `${who} documents order`);
    if (u.role !== 'sales') same(byId(fast.byEmployee(u)), byId(exact.raw.byEmployee(u)), `${who} byEmployee`);
    if (u.role === 'admin') same(byId(fast.byTeam(u)), byId(exact.raw.byTeam(u)), `${who} byTeam`);
  }
}

test('running totals equal a full recount, through inserts, updates, downloads, deletes and hand-overs', () => {
  for (const seed of [1, 7, 42, 99, 2024, 31337]) {
    const w = build(seed);
    compareAll(w, `seed ${seed} start`);

    // Viewers keep reading: pings add time and pages, some download, page counts become known.
    const upd = w.db.prepare('UPDATE view_sessions SET active_seconds = active_seconds + ?, pages_viewed = MIN(7, pages_viewed + ?), last_seen_at = ? WHERE id = ?');
    for (let i = 0; i < 300; i++) upd.run(Math.floor(w.rand() * 30), Math.floor(w.rand() * 2), Date.now(), w.pick(w.ids));
    w.db.prepare('UPDATE view_sessions SET page_count = 5 WHERE page_count IS NULL AND id % 3 = 0').run();
    w.db.prepare('UPDATE view_sessions SET downloaded_at = ? WHERE downloaded_at IS NULL AND id % 7 = 0').run(Date.now());
    for (let i = 0; i < 50; i++) w.ids.push(w.visit());
    compareAll(w, `seed ${seed} after reading`);

    // Visits deleted (some people disappear from a link entirely), one moved to another link.
    for (let i = 0; i < 60; i++) w.db.prepare('DELETE FROM view_sessions WHERE id = ?').run(w.ids.splice(Math.floor(w.rand() * w.ids.length), 1)[0]);
    w.db.prepare('UPDATE view_sessions SET link_id = ? WHERE id = ?').run(w.links[5].id, w.ids[0]);
    // A rep leaves: their links go to a manager (totals follow the link, not the person).
    w.db.prepare('UPDATE share_links SET created_by = ? WHERE created_by = ?').run(w.managers[1], w.reps[0]);
    compareAll(w, `seed ${seed} after deletes and hand-over`);

    // Rebuilding from scratch gives the same totals the triggers kept.
    const before = w.db.prepare('SELECT * FROM link_stats ORDER BY link_id, document_id').all();
    const viewersBefore = w.db.prepare('SELECT * FROM link_viewers ORDER BY 1, 2, 3').all();
    rebuildTotals(w.db);
    same(w.db.prepare('SELECT * FROM link_stats ORDER BY link_id, document_id').all().filter((r) => r.views), before.filter((r) => r.views), `seed ${seed} rebuild link_stats`);
    same(w.db.prepare('SELECT * FROM link_viewers ORDER BY 1, 2, 3').all(), viewersBefore, `seed ${seed} rebuild link_viewers`);
    w.db.close();
  }
});
