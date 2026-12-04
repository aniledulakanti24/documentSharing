// Creates a demo workspace that mirrors the Unifiedtree CRM sample data
// (same people, roles and teams), so the module can be tried immediately.
//   npm run seed        (wipes ./data first)
//   npm run demo        (starts with the CRM-style "pick a role" sign-in)
// Every demo account also has the password DEMO_PASSWORD below.
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const { openDb } = require('../src/db');
const { hashPassword } = require('../src/auth');

const DEMO_PASSWORD = 'unifiedtree-demo-2026';
const DEMO_LINK_PASSCODE = 'vertex-2026'; // passcode on the demo "Vertex Freight procurement" link
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');

fs.rmSync(DATA_DIR, { recursive: true, force: true });
const uploads = path.join(DATA_DIR, 'uploads');
fs.mkdirSync(uploads, { recursive: true });
const db = openDb(path.join(DATA_DIR, 'documents.db'));
const now = Date.now();
const DAY = 86400_000;
const rnd = (n = 12) => crypto.randomBytes(n).toString('base64url');
const pwHash = hashPassword(DEMO_PASSWORD);

const org = Number(db.prepare('INSERT INTO organizations (name, created_at) VALUES (?,?)').run('Unifiedtree', now).lastInsertRowid);
const addTeam = (name) => Number(db.prepare('INSERT INTO teams (org_id, name, created_at) VALUES (?,?,?)').run(org, name, now).lastInsertRowid);
const addUser = (name, email, role, title, teamId = null) => Number(db.prepare(
  'INSERT INTO users (org_id, team_id, name, title, email, password_hash, role, created_at) VALUES (?,?,?,?,?,?,?,?)',
).run(org, teamId, name, title, email, pwHash, role, now - 30 * DAY).lastInsertRowid);
const lead = (teamId, userId) => db.prepare('UPDATE teams SET manager_id = ? WHERE id = ?').run(userId, teamId);

const east = addTeam('Enterprise East');
const west = addTeam('Growth West');
const U = {
  priya: addUser('Priya Nair', 'priya@unifiedtree.demo', 'admin', 'CRM Administrator'),
  daniel: addUser('Daniel Ortiz', 'daniel@unifiedtree.demo', 'manager', 'Sales Manager, East', east),
  mei: addUser('Mei Tanaka', 'mei@unifiedtree.demo', 'manager', 'Sales Manager, West', west),
  rohan: addUser('Rohan Kapoor', 'rohan@unifiedtree.demo', 'sales', 'Account Executive', east),
  sara: addUser('Sara Lindqvist', 'sara@unifiedtree.demo', 'sales', 'Account Executive', east),
  tom: addUser('Tom Becker', 'tom@unifiedtree.demo', 'sales', 'Sales Representative', east),
  aisha: addUser('Aisha Rahman', 'aisha@unifiedtree.demo', 'sales', 'Account Executive', west),
  luca: addUser('Luca Moretti', 'luca@unifiedtree.demo', 'sales', 'Sales Representative', west),
  grace: addUser('Grace Mbeki', 'grace@unifiedtree.demo', 'sales', 'Sales Representative', west),
};
lead(east, U.daniel);
lead(west, U.mei);

function addDoc(title, fileName, pages) {
  const storage = rnd(18);
  const buf = makePdf(title, pages);
  fs.writeFileSync(path.join(uploads, storage), buf);
  return Number(db.prepare(`INSERT INTO documents (org_id, uploaded_by, title, original_name, mime_type, size_bytes, storage_name, created_at)
    VALUES (?,?,?,?,?,?,?,?)`).run(org, U.priya, title, fileName, 'application/pdf', buf.length, storage, now - 20 * DAY).lastInsertRowid);
}
const brochure = addDoc('Product Brochure 2027', 'unifiedtree-brochure-2027.pdf', [
  'Product Brochure 2027', 'Sales, commerce, logistics and support on one record.', 'Plans start at $49 per seat per month.',
]);
const pricing = addDoc('Price List 2027', 'price-list-2027.pdf', ['Price List 2027', 'CRM Seat, Annual - $588', 'Premium Support - $2,400 / year']);
const proposal = addDoc('Partnership Proposal', 'partnership-proposal.pdf', ['Partnership Proposal', 'Joint go-to-market plan for 2027.']);

const PAGES = new Map([[brochure, 3], [pricing, 3], [proposal, 2]]);
for (const [doc, n] of PAGES) db.prepare('UPDATE documents SET page_count = ? WHERE id = ?').run(n, doc);
const linkDoc = new Map();
const linkOwner = new Map();

function addLink(doc, by, label, company, email, requireEmail, extra = {}) {
  const id = Number(db.prepare(`INSERT INTO share_links (org_id, document_id, created_by, token, label, recipient_company, recipient_email, require_email, created_at,
      password_hash, allow_list, nda_text, watermark, allow_download, verify_email)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(org, doc, by, rnd(9), label, company, email, requireEmail ? 1 : 0, now - 13 * DAY,
    extra.passcode ? hashPassword(extra.passcode) : null, extra.allowList || null, extra.nda || null, extra.watermark ? 1 : 0, extra.download ? 1 : 0,
    extra.allowList ? 1 : 0).lastInsertRowid);
  linkDoc.set(id, doc);
  linkOwner.set(id, by);
  return id;
}

// Each visit reads some pages: most people read page 1, fewer reach the end (realistic drop-off).
function addViews(link, n, emails) {
  const pageCount = PAGES.get(linkDoc.get(link));
  for (let i = 0; i < n; i++) {
    const email = emails ? emails[i % emails.length] : null;
    const start = workTime(1 + Math.floor(Math.random() * 12), tzFor(email || String(link)));
    const secs = 20 + Math.floor(Math.random() * 400);
    let reached = 1;
    while (reached < pageCount && Math.random() < 0.7) reached++;
    const r = db.prepare(`INSERT INTO view_sessions (link_id, session_key, visitor_id, viewer_email, user_agent, started_at, last_seen_at, last_active_at, active_seconds, ended_at,
        doc_version, pages_viewed, page_count, downloaded_at, tz)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(link, rnd(), `seed-${link}-${email || i % 2}`, email,
      'Mozilla/5.0 (Windows NT 10.0) Chrome/130', start, start + secs * 1000, 0, secs, start + secs * 1000,
      1, reached, pageCount, Math.random() < 0.1 ? start + 60_000 : null, tzFor(email || String(link)));
    // Split the time across the pages they reached; the pricing page (2) gets extra attention.
    const weights = Array.from({ length: reached }, (_, p) => (p === 1 ? 2 : 1) * (0.6 + Math.random()));
    const total = weights.reduce((a, b) => a + b, 0);
    weights.forEach((w, p) => db.prepare('INSERT INTO view_pages (session_id, page, seconds) VALUES (?,?,?)').run(r.lastInsertRowid, p + 1, Math.max(1, Math.round((secs * w) / total))));
    if (start > now - 3 * DAY) {
      const doc = db.prepare('SELECT title FROM documents WHERE id = ?').get(linkDoc.get(link)).title;
      db.prepare('INSERT INTO notifications (user_id, type, title, body, link_id, document_id, created_at, read_at) VALUES (?,?,?,?,?,?,?,?)')
        .run(linkOwner.get(link), 'open', `${email || 'An anonymous visitor'} opened “${doc}”`, `${fmtDuration(secs)} on screen`, link, linkDoc.get(link), start, null);
    }
  }
}
// Viewers live in different places; 'best time to reach' is shown in their own time zone.
const ZONES = ['America/Denver', 'Europe/Stockholm', 'America/Chicago', 'Europe/London', 'Asia/Kolkata', 'America/New_York'];
const OFFSET_H = { 'America/Denver': -7, 'Europe/Stockholm': 1, 'America/Chicago': -6, 'Europe/London': 0, 'Asia/Kolkata': 5.5, 'America/New_York': -5 };
// A weekday-ish working-hours moment (9:00-17:00 in the viewer's zone), `daysAgo` days back.
function workTime(daysAgo, tz) {
  const d = new Date(now - daysAgo * DAY); d.setUTCHours(0, 0, 0, 0);
  const localHour = 9 + Math.floor(Math.random() * 8) + Math.random();
  return Math.min(now - 3600_000, d.getTime() + (localHour - (OFFSET_H[tz] || 0)) * 3600_000);
}
const tzFor = (k) => { let h = 0; for (const c of String(k)) h = (h * 31 + c.charCodeAt(0)) >>> 0; return ZONES[h % ZONES.length]; };
const fmtDuration = (s) => (s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`);

// The SAME brochure shared by several people, in both teams, to different customers.
addViews(addLink(brochure, U.rohan, 'Jonas Silva', 'Northwind Foods', 'jonas.silva@northwindfoods.example', true), 5, ['jonas.silva@northwindfoods.example', 'ops@northwindfoods.example']);
addViews(addLink(brochure, U.rohan, 'Ava Novak', 'Alder Works', null, false), 3);
addViews(addLink(brochure, U.sara, 'Zara Costa', 'Birch Group', 'zara@birchgroup.example', true), 4, ['zara@birchgroup.example']);
addViews(addLink(brochure, U.aisha, 'Halcyon buying team', 'Halcyon Systems', null, false), 6);
addViews(addLink(brochure, U.luca, 'Juniper Software', 'Juniper Software', null, false), 2);
// Protected links: passcode + watermark, and allowed list + NDA (demo passcode: DEMO_LINK_PASSCODE below).
addViews(addLink(pricing, U.tom, 'Vertex Freight procurement', 'Vertex Freight', null, true,
  { passcode: DEMO_LINK_PASSCODE, watermark: true }), 3, ['buyer@vertexfreight.example']);
addViews(addLink(pricing, U.daniel, 'Marlowe Insurance', 'Marlowe Insurance', null, false), 2);
addViews(addLink(pricing, U.mei, 'Solstice Solar', 'Solstice Solar', null, false), 4);
addViews(addLink(proposal, U.grace, 'Sundial Robotics', 'Sundial Robotics', null, true,
  { allowList: 'sundialrobotics.example', nda: 'This proposal is confidential and shared only for evaluating a partnership with Unifiedtree.', watermark: true }),
  2, ['cto@sundialrobotics.example']);
addLink(proposal, U.rohan, 'Riverbend Clinics', 'Riverbend Clinics', null, false); // not opened yet

// ── Data rooms: several documents behind one link ──
function addRoom(by, name, description, items) {
  const id = Number(db.prepare('INSERT INTO data_rooms (org_id, name, description, created_by, created_at, updated_at) VALUES (?,?,?,?,?,?)')
    .run(org, name, description, by, now - 9 * DAY, now - 9 * DAY).lastInsertRowid);
  items.forEach(([doc, folder], i) => db.prepare('INSERT INTO data_room_items (room_id, document_id, folder, position, added_at) VALUES (?,?,?,?,?)')
    .run(id, doc, folder, i + 1, now - 9 * DAY));
  return id;
}
function addRoomLink(room, by, label, company, extra = {}) {
  const id = Number(db.prepare(`INSERT INTO share_links (org_id, room_id, created_by, token, label, recipient_company, recipient_email, require_email, created_at, allow_list, nda_text, watermark, verify_email)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(org, room, by, rnd(9), label, company, extra.email || null, 1, now - 8 * DAY,
    extra.allowList || null, extra.nda || null, extra.watermark ? 1 : 0, extra.allowList ? 1 : 0).lastInsertRowid);
  linkOwner.set(id, by);
  return id;
}
// Each room visit opens some of the room's documents; each opened document is its own tracked visit.
function addRoomVisits(link, docs, emails) {
  for (const email of emails) {
    const start = workTime(1 + Math.floor(Math.random() * 6), tzFor(email));
    const rv = db.prepare(`INSERT INTO room_visits (link_id, session_key, visitor_id, viewer_email, user_agent, started_at, last_seen_at)
      VALUES (?,?,?,?,?,?,?)`).run(link, rnd(), `seed-room-${link}-${email}`, email, 'Mozilla/5.0 (Macintosh) Safari/17', start, start + 20 * 60_000).lastInsertRowid;
    let t = start;
    for (const doc of docs.filter(() => Math.random() < 0.8)) {
      const pageCount = PAGES.get(doc);
      const secs = 30 + Math.floor(Math.random() * 300);
      let reached = 1;
      while (reached < pageCount && Math.random() < 0.75) reached++;
      const r = db.prepare(`INSERT INTO view_sessions (link_id, document_id, room_visit_id, session_key, visitor_id, viewer_email, user_agent, started_at, last_seen_at, last_active_at,
          active_seconds, ended_at, doc_version, pages_viewed, page_count, tz) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
        .run(link, doc, rv, rnd(), `seed-room-${link}-${email}`, email, 'Mozilla/5.0 (Macintosh) Safari/17', t, t + secs * 1000, 0, secs, t + secs * 1000, 1, reached, pageCount, tzFor(email));
      for (let p = 1; p <= reached; p++) db.prepare('INSERT INTO view_pages (session_id, page, seconds) VALUES (?,?,?)').run(r.lastInsertRowid, p, Math.max(1, Math.round(secs / reached)));
      t += secs * 1000 + 15_000;
    }
  }
}
const northwindRoom = addRoom(U.rohan, 'Northwind Foods – renewal 2027', 'Everything for the 2027 renewal decision: product overview, pricing and the partnership proposal.',
  [[brochure, 'Product'], [pricing, 'Commercial'], [proposal, 'Commercial']]);
addRoomVisits(addRoomLink(northwindRoom, U.rohan, 'Northwind buying committee', 'Northwind Foods', { allowList: 'northwindfoods.example', watermark: true }),
  [brochure, pricing, proposal], ['jonas.silva@northwindfoods.example', 'cfo@northwindfoods.example', 'ops@northwindfoods.example']);
const halcyonRoom = addRoom(U.aisha, 'Halcyon Systems – evaluation pack', 'Product and pricing for the Halcyon evaluation.', [[brochure, null], [pricing, null]]);
addRoomVisits(addRoomLink(halcyonRoom, U.aisha, 'Halcyon IT team', 'Halcyon Systems'), [brochure, pricing], ['it@halcyon.example', 'cto@halcyon.example']);

console.log('Seeded demo workspace "Unifiedtree" into', DATA_DIR);
console.log('Run "npm run demo" for the pick-a-role sign-in. Password for every demo account is in scripts/seed.js');

// Minimal valid one-page-per-entry PDF, so the demo has real files to preview.
function makePdf(title, pages) {
  const objs = [];
  const pageIds = pages.map((_, i) => 3 + i * 2);
  objs[1] = '<< /Type /Catalog /Pages 2 0 R >>';
  objs[2] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pages.length} >>`;
  const fontId = 3 + pages.length * 2;
  pages.forEach((text, i) => {
    const pid = pageIds[i];
    const safe = text.replace(/[()\\]/g, '\\$&');
    const size = i === 0 ? 28 : 16;
    const stream = `BT /F1 ${size} Tf 72 720 Td (${safe}) Tj ET BT /F1 10 Tf 72 60 Td (${title.replace(/[()\\]/g, '')} - page ${i + 1}) Tj ET`;
    objs[pid] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents ${pid + 1} 0 R >>`;
    objs[pid + 1] = `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`;
  });
  objs[fontId] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>';
  let out = '%PDF-1.4\n';
  const offsets = [];
  for (let id = 1; id < objs.length; id++) {
    offsets[id] = Buffer.byteLength(out);
    out += `${id} 0 obj\n${objs[id]}\nendobj\n`;
  }
  const xref = Buffer.byteLength(out);
  out += `xref\n0 ${objs.length}\n0000000000 65535 f \n`;
  for (let id = 1; id < objs.length; id++) out += `${String(offsets[id]).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objs.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

// ── Extra demo state for the features competitors don't have ──
// Price list got a v2 two days ago: earlier readers show up as "haven't seen the latest version".
{
  const doc = db.prepare('SELECT * FROM documents WHERE id = ?').get(pricing);
  db.prepare(`INSERT INTO document_versions (document_id, version, original_name, mime_type, size_bytes, storage_name, uploaded_by, created_at)
    VALUES (?,?,?,?,?,?,?,?)`).run(pricing, 1, doc.original_name, doc.mime_type, doc.size_bytes, doc.storage_name, U.priya, doc.created_at);
  db.prepare('UPDATE documents SET version = 2, updated_at = ? WHERE id = ?').run(now - 2 * DAY, pricing);
  db.prepare('UPDATE view_sessions SET doc_version = 2 WHERE document_id = ? AND started_at > ?').run(pricing, now - 2 * DAY);
}
// Rohan already followed up with Jonas; the Northwind CFO is still waiting.
db.prepare('INSERT INTO follow_ups (org_id, user_id, viewer_key, note, created_at) VALUES (?,?,?,?,?)')
  .run(org, U.rohan, 'jonas.silva@northwindfoods.example', 'Call booked for Thursday', now - DAY / 4);

// ── Demo state for questions, location and the audit log ──
// Approximate location from each viewer's time zone (as the live app does without CDN headers).
for (const v of db.prepare('SELECT id, tz FROM view_sessions WHERE tz IS NOT NULL').all()) {
  const parts = v.tz.split('/');
  db.prepare("UPDATE view_sessions SET region = ?, city = ?, location_source = 'timezone' WHERE id = ?").run(parts[0], parts.at(-1).replace(/_/g, ' '), v.id);
}
// Two questions on Rohan's Northwind link: one answered, one waiting.
{
  const link = db.prepare("SELECT id, document_id FROM share_links WHERE label = 'Jonas Silva'").get();
  const s = db.prepare('SELECT id, visitor_id FROM view_sessions WHERE link_id = ? AND viewer_email = ? ORDER BY started_at LIMIT 1').get(link.id, 'jonas.silva@northwindfoods.example');
  db.prepare(`INSERT INTO questions (link_id, document_id, session_id, visitor_id, viewer_email, email_verified, page, body, created_at, answer, answered_by, answered_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(link.id, link.document_id, s.id, s.visitor_id, 'jonas.silva@northwindfoods.example', 1, 3,
    'Is the $49 per seat price for annual or monthly billing?', now - 2 * DAY, 'Monthly, billed annually. Happy to walk you through volume pricing.', U.rohan, now - 2 * DAY + 3 * 3600_000);
  db.prepare(`INSERT INTO questions (link_id, document_id, session_id, visitor_id, viewer_email, email_verified, page, body, created_at)
    VALUES (?,?,?,?,?,?,?,?,?)`).run(link.id, link.document_id, s.id, s.visitor_id, 'jonas.silva@northwindfoods.example', 1, 2,
    'Can logistics data sync with our existing ERP?', now - 5 * 3600_000);
  db.prepare("INSERT INTO notifications (user_id, type, title, body, link_id, document_id, created_at) VALUES (?,?,?,?,?,?,?)")
    .run(U.rohan, 'question', 'jonas.silva@northwindfoods.example asked about “Product Brochure 2027” (page 2)', 'Can logistics data sync with our existing ERP?', link.id, link.document_id, now - 5 * 3600_000);
}
// A few audit entries so the log isn't empty in the demo.
for (const [uid, action, type, id, details, ago] of [
  [U.priya, 'document.upload', 'document', brochure, { title: 'Product Brochure 2027' }, 20],
  [U.priya, 'document.upload', 'document', pricing, { title: 'Price List 2027' }, 20],
  [U.rohan, 'link.create', 'link', 1, { label: 'Jonas Silva' }, 13],
  [U.rohan, 'room.create', 'room', northwindRoom, { name: 'Northwind Foods – renewal 2027' }, 9],
  [U.priya, 'document.version', 'document', pricing, { version: 2 }, 2],
]) db.prepare('INSERT INTO audit_log (org_id, user_id, action, target_type, target_id, details, ip, created_at) VALUES (?,?,?,?,?,?,?,?)')
  .run(org, uid, action, type, id, JSON.stringify(details), '127.0.0.1', now - ago * DAY);
// Names viewers typed at the gate (links that ask for email also ask for a name in the demo).
db.prepare('UPDATE share_links SET require_name = 1 WHERE require_email = 1').run();
for (const [mail, name] of [
  ['jonas.silva@northwindfoods.example', 'Jonas Silva'], ['ops@northwindfoods.example', 'Marta Ruiz'], ['cfo@northwindfoods.example', 'Grace Okafor'],
  ['zara@birchgroup.example', 'Zara Costa'], ['buyer@vertexfreight.example', 'Tom Becker'], ['cto@sundialrobotics.example', 'Ines Duarte'],
  ['it@halcyon.example', 'Sam Lee'], ['cto@halcyon.example', 'Lee Park'],
]) {
  db.prepare('UPDATE view_sessions SET viewer_name = ? WHERE viewer_email = ?').run(name, mail);
  db.prepare('UPDATE room_visits SET viewer_name = ? WHERE viewer_email = ?').run(name, mail);
}
