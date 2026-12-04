// Features we did not find in DocSend, Papermark or HubSpot Documents' public docs:
//   1. Pre-send overlap warning   - "a colleague already shared with this company"
//   2. Best time to reach         - each viewer's usual reading days/hours, in THEIR time zone
//   3. Follow-up tracking + manager "nobody followed up" list (fits the CRM hierarchy)
//   4. Outdated-version readers   - who read an older version and hasn't seen the update
//   (5. Live follow-along - the exact page someone is on right now - lives in the heartbeat/live queries.)

const FREE_MAIL = new Set(['gmail.com', 'googlemail.com', 'yahoo.com', 'outlook.com', 'hotmail.com', 'live.com', 'icloud.com',
  'me.com', 'aol.com', 'proton.me', 'protonmail.com', 'gmx.com', 'yandex.com', 'zoho.com', 'mail.com']);
const domainOf = (email) => {
  const d = String(email || '').toLowerCase().split('@')[1];
  return d && !FREE_MAIL.has(d) ? d : null;
};

// ── 2. Best time to reach ──
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
// Building a date formatter is slow (~0.1 ms); dashboards convert thousands of visit times,
// so keep one per time zone.
const zoneOk = new Map(), formatters = new Map();
function validTz(tz) {
  if (!tz) return null;
  if (!zoneOk.has(tz)) {
    let ok = false;
    try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); ok = true; } catch { /* unknown zone */ }
    if (zoneOk.size < 1000) zoneOk.set(tz, ok); else return ok ? tz : null;
  }
  return zoneOk.get(tz) ? tz : null;
}
function partsIn(ts, tz) {
  const key = tz || '';
  let f = formatters.get(key);
  if (!f) { f = new Intl.DateTimeFormat('en-US', { timeZone: tz || undefined, weekday: 'short', hour: 'numeric', hourCycle: 'h23' }); formatters.set(key, f); }
  const p = f.formatToParts(new Date(ts));
  return { day: p.find((x) => x.type === 'weekday').value, hour: Number(p.find((x) => x.type === 'hour').value) % 24 };
}
const hourLabel = (h) => `${((h + 11) % 12) + 1}${h < 12 ? 'am' : 'pm'}`;

// From a viewer's visit start times, the days and the 2-hour window they usually read in.
function bestTime(starts, tz) {
  const zone = validTz(tz);
  const ts = (starts || []).filter(Boolean);
  if (!ts.length) return null;
  const days = new Map(), slots = new Map();
  for (const t of ts) {
    const { day, hour } = partsIn(t, zone);
    days.set(day, (days.get(day) || 0) + 1);
    const slot = Math.floor(hour / 2) * 2;
    slots.set(slot, (slots.get(slot) || 0) + 1);
  }
  const topDays = [...days].sort((a, b) => b[1] - a[1] || DAYS.indexOf(a[0]) - DAYS.indexOf(b[0]));
  const best = topDays.filter(([, n]) => n === topDays[0][1]).slice(0, 2).map(([d]) => d).sort((a, b) => DAYS.indexOf(a) - DAYS.indexOf(b));
  const [slot] = [...slots].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0];
  return {
    days: best, from: slot, to: (slot + 2) % 24, tz: zone, visits: ts.length,
    label: `${best.join(' & ')}, ${hourLabel(slot)}–${hourLabel((slot + 2) % 24)}`,
    confident: ts.length >= 3,
  };
}

function createInsights(db, analytics, { scope, visibleCreatorParams }) {
  // ── 1. Overlap: has someone else in the company already shared with this company/person? ──
  // Deliberately org-wide (not role-scoped): the point is to stop two reps contacting the same
  // customer unaware. It only reveals who shared what and when, and whether it was opened - never
  // viewer details or time spent.
  function overlap(user, { email, company }) {
    const domain = domainOf(email);
    const comp = String(company || '').trim().toLowerCase();
    if (!domain && !comp && !email) return [];
    const rows = db.prepare(`
      SELECT l.id, l.created_at, l.label, l.recipient_company, l.recipient_email, l.revoked_at,
             u.name AS shared_by, u.title AS shared_by_title, COALESCE(d.title, r.name) AS shared_what, l.room_id,
             (SELECT COUNT(*) FROM view_sessions v WHERE v.link_id = l.id) AS views,
             (SELECT MAX(v.last_seen_at) FROM view_sessions v WHERE v.link_id = l.id) AS last_viewed_at
      FROM share_links l
      JOIN users u ON u.id = l.created_by
      LEFT JOIN documents d ON d.id = l.document_id
      LEFT JOIN data_rooms r ON r.id = l.room_id
      WHERE l.org_id = :org AND l.created_by <> :uid AND (
        (:email IS NOT NULL AND lower(l.recipient_email) = :email)
        OR (:domain IS NOT NULL AND (lower(l.recipient_email) LIKE '%@' || :domain
             OR EXISTS (SELECT 1 FROM view_sessions v WHERE v.link_id = l.id AND lower(v.viewer_email) LIKE '%@' || :domain)))
        OR (:comp <> '' AND lower(trim(l.recipient_company)) = :comp))
      ORDER BY l.created_at DESC LIMIT 20`).all({
      org: user.org_id, uid: user.id, email: email ? String(email).toLowerCase().trim() : null, domain, comp,
    });
    return rows.map((r) => ({
      shared_by: r.shared_by, shared_by_title: r.shared_by_title, shared_what: r.shared_what, is_room: !!r.room_id,
      recipient: [r.label, r.recipient_company].filter(Boolean).join(' · '), created_at: r.created_at,
      opened: r.views > 0, last_viewed_at: r.last_viewed_at, disabled: !!r.revoked_at,
    }));
  }

  // ── 3. Follow-ups ──
  function logFollowUp(user, viewerKey, note) {
    db.prepare('INSERT INTO follow_ups (org_id, user_id, viewer_key, note, created_at) VALUES (?,?,?,?,?)')
      .run(user.org_id, user.id, String(viewerKey).slice(0, 300), note ? String(note).slice(0, 500) : null, Date.now());
  }
  // Latest follow-up per viewer, by anyone the caller may see (own / team / all).
  function attachFollowUps(user, viewers) {
    if (!viewers.length) return viewers;
    const p = visibleCreatorParams(user);
    const rows = db.prepare(`
      SELECT f.viewer_key, f.note, f.created_at, u.name AS by_name
      FROM follow_ups f JOIN users u ON u.id = f.user_id
      WHERE f.org_id = :org AND ${p.sql('f.user_id')}
      ORDER BY f.created_at DESC`).all(p.params);
    const latest = new Map();
    for (const r of rows) if (!latest.has(r.viewer_key)) latest.set(r.viewer_key, r);
    for (const v of viewers) {
      const f = latest.get(v.viewer_key);
      v.follow_up = f ? { at: f.created_at, by: f.by_name, note: f.note, after_last_view: f.created_at >= v.last_seen_at } : null;
    }
    return viewers;
  }
  // Engaged viewers (score >= 55) seen in the last 14 days, quiet for 24h+, with no follow-up since.
  // For managers/admins this is "who on my team is letting a hot lead go cold".
  // recent: the last 14 days of viewers with follow-ups attached (the dashboard passes the list it
  // already has, so it is computed once).
  function needsFollowUp(user, recent) {
    const since = Date.now() - 14 * 86400_000;
    const list = (recent || attachFollowUps(user, analytics.viewers(user, { since })))
      .filter((v) => v.score >= 55 && !v.active_now && v.last_seen_at < Date.now() - 24 * 3600_000 && !(v.follow_up && v.follow_up.after_last_view));
    return list.sort((a, b) => b.score - a.score).slice(0, 20);
  }

  // ── 4. People who read an older version and have not seen the latest ──
  function outdatedReaders(user, doc) {
    if (!doc || (doc.version || 1) < 2) return [];
    const s = scope(user);
    const rows = db.prepare(`
      SELECT COALESCE(v.viewer_email, 'anon:' || v.visitor_id) AS viewer_key, MAX(v.viewer_email) AS email, MAX(COALESCE(v.viewer_name, CASE WHEN v.viewer_email IS NOT NULL AND v.viewer_email = l.recipient_email COLLATE NOCASE THEN l.label END)) AS name,
             MAX(v.doc_version) AS last_version, MAX(v.last_seen_at) AS last_seen_at, MAX(l.recipient_company) AS company,
             json_group_array(DISTINCT u.name) AS shared_by
      FROM view_sessions v JOIN share_links l ON l.id = v.link_id JOIN users u ON u.id = l.created_by
      WHERE ${s.sql} AND v.document_id = :doc
      GROUP BY viewer_key
      HAVING MAX(COALESCE(v.doc_version, 1)) < :ver
      ORDER BY last_seen_at DESC`).all({ ...s.params, doc: doc.id, ver: doc.version })
      .map((r) => ({ ...r, shared_by: JSON.parse(r.shared_by) }));
    return analytics.fillNames(user.org_id, rows, 'email', 'name');
  }

  return { overlap, logFollowUp, attachFollowUps, needsFollowUp, outdatedReaders };
}

module.exports = { createInsights, bestTime, domainOf, validTz };
