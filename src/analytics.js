// Analytics queries. Every query goes through scope(), using the same visibility
// model as Unifiedtree CRM:
//   sales   -> "own":  only links THEY created (and the views on them)
//   manager -> "team": their own links + links created by members of teams they lead
//   admin   -> "all":  every link in the organization
// Nothing ever crosses organizations.
//
// A link points at one document OR at a data room. Every visit (view_sessions row)
// records the document actually viewed in v.document_id, so document stats include
// views that happened inside data rooms.

const ACTIVE_WINDOW_MS = 30_000; // a viewer is "active now" if their visible tab pinged in the last 30s

const SCOPE_OF = { admin: 'all', manager: 'team', sales: 'own' };

// SQL that is true when user :uid may see rows created by the user id in `col`.
function visibleCreator(col) {
  return `(:scope = 'all' OR ${col} = :uid OR (:scope = 'team' AND ${col} IN (
            SELECT tm.id FROM users tm JOIN teams tt ON tt.id = tm.team_id WHERE tt.manager_id = :uid)))`;
}

// SQL fragment + params restricting share_links alias `l` to what `user` may see.
function scope(user) {
  return {
    sql: `l.org_id = :org AND ${visibleCreator('l.created_by')}`,
    params: { org: user.org_id, scope: SCOPE_OF[user.role] || 'own', uid: user.id },
  };
}

// Data rooms follow the same rule, applied to the room's creator.
function roomScope(user) {
  return {
    sql: `r.org_id = :org AND ${visibleCreator('r.created_by')}`,
    params: { org: user.org_id, scope: SCOPE_OF[user.role] || 'own', uid: user.id },
  };
}

// Identity of a viewer: the email they gave, or else their anonymous browser id.
const VIEWER_ID = "COALESCE(v.viewer_email, 'anon:' || v.visitor_id)";
// The viewer's name: what they typed at the gate, else the link's recipient name when their
// email is the one the link was sent to.
const VIEWER_NAME = "COALESCE(v.viewer_name, CASE WHEN v.viewer_email IS NOT NULL AND v.viewer_email = l.recipient_email COLLATE NOCASE THEN l.label END)";

const VIEW_STATS = `
  COUNT(v.id)                                                   AS views,
  COUNT(DISTINCT CASE WHEN v.id IS NOT NULL THEN ${VIEWER_ID} END) AS unique_viewers,
  COUNT(DISTINCT CASE WHEN v.last_active_at > :cut AND v.ended_at IS NULL
                      THEN ${VIEWER_ID} END)                    AS active_now,
  COALESCE(SUM(v.active_seconds), 0)                            AS total_seconds,
  MAX(v.last_seen_at)                                           AS last_viewed_at,
  COUNT(v.downloaded_at)                                        AS downloads,
  AVG(CASE WHEN v.page_count > 0 THEN MIN(1.0, 1.0 * v.pages_viewed / v.page_count) END) AS avg_completion`;

const STAT_COLUMNS = `
  COUNT(DISTINCT l.id)                                          AS links,${VIEW_STATS}`;

function withAvg(row) {
  if (!row) return row;
  row.avg_seconds = row.views ? Math.round(row.total_seconds / row.views) : 0;
  return row;
}

// Engagement score 0-100: how much they read, how long, how often they came back, how recently.
function withScore(v) {
  const completion = v.completion == null ? Math.min(1, (v.total_seconds || 0) / 300) : v.completion;
  const time = Math.min(1, (v.total_seconds || 0) / 600);
  const visits = Math.min(1, ((v.views || 1) - 1) / 3);
  const days = (Date.now() - (v.last_seen_at || 0)) / 86400_000;
  const recency = days < 1 ? 1 : days < 3 ? 0.7 : days < 7 ? 0.4 : 0.1;
  v.score = Math.min(100, Math.round(100 * (0.35 * completion + 0.25 * time + 0.2 * visits + 0.2 * recency) + (v.downloaded_at ? 5 : 0)));
  return v;
}

const { bestTime } = require('./insights');
const json = (s) => (s ? JSON.parse(s).filter((x) => x != null) : []);

function createAnalytics(db, { totals = true } = {}) {
  const now = () => Date.now();

  // ── All-time numbers from the running totals (link_stats / link_viewers, see db.js) ──
  // groups: SQL for the group key, the FROM part (must define share_links as l, LEFT JOINed or
  // joined) and the WHERE part with its parameters. doc narrows to one document's views.
  // Returns Map(key -> the same columns the raw STAT_COLUMNS query gives).
  function totalsBy({ key, from, where, params, doc = null }) {
    const p = doc != null ? { ...params, doc: Number(doc) } : params;
    const dl = doc != null ? ' AND ls.document_id = :doc' : '';
    const dv = doc != null ? ' AND lv.document_id = :doc' : '';
    const da = doc != null ? ' AND a.doc = :doc' : '';
    const out = new Map();
    for (const r of db.prepare(`SELECT ${key} AS k, COUNT(DISTINCT l.id) AS links, COALESCE(SUM(ls.views), 0) AS views,
        COALESCE(SUM(ls.seconds), 0) AS total_seconds, MAX(ls.last_seen_at) AS last_viewed_at, COALESCE(SUM(ls.downloads), 0) AS downloads,
        SUM(ls.read_sum) AS rs, SUM(ls.read_n) AS rn
        ${from} LEFT JOIN link_stats ls ON ls.link_id = l.id${dl} WHERE ${where} GROUP BY k`).all(p)) {
      out.set(r.k, { links: r.links, views: r.views, unique_viewers: 0, active_now: 0, total_seconds: r.total_seconds,
        last_viewed_at: r.last_viewed_at, downloads: r.downloads, avg_completion: r.rn ? r.rs / r.rn : null });
    }
    for (const r of db.prepare(`SELECT ${key} AS k, COUNT(DISTINCT lv.viewer_key) AS n
        ${from} JOIN link_viewers lv ON lv.link_id = l.id${dv} WHERE ${where} GROUP BY k`).all(p)) if (out.has(r.k)) out.get(r.k).unique_viewers = r.n;
    // Viewing now: the handful of active visits, straight from their index.
    for (const r of db.prepare(`WITH a AS MATERIALIZED (
          SELECT v.link_id, COALESCE(v.document_id, 0) AS doc, COALESCE(v.viewer_email, 'anon:' || v.visitor_id) AS who
          FROM view_sessions v INDEXED BY idx_views_active WHERE v.last_active_at > :cut AND v.ended_at IS NULL)
        SELECT ${key} AS k, COUNT(DISTINCT a.who) AS n ${from} JOIN a ON a.link_id = l.id${da} WHERE ${where} GROUP BY k`).all({ ...p, cut: now() - ACTIVE_WINDOW_MS })) {
      if (out.has(r.k)) out.get(r.k).active_now = r.n;
    }
    return out;
  }
  const EMPTY = { links: 0, views: 0, unique_viewers: 0, active_now: 0, total_seconds: 0, last_viewed_at: null, downloads: 0, avg_completion: null };

  // Every name the company knows for an email: typed by that viewer on any visit, or the
  // recipient name of a link sent to that address. One pass, cached 30 s per company.
  // Lists fill in a viewer's name from here when their own rows don't have one.
  const nameCache = new Map();
  function knownNames(orgId) {
    const hit = nameCache.get(orgId);
    if (hit && now() - hit.at < 30_000) return hit.map;
    const map = new Map();
    for (const r of db.prepare(`SELECT lower(recipient_email) AS e, label AS n FROM share_links
        WHERE org_id = ? AND recipient_email IS NOT NULL AND label IS NOT NULL ORDER BY created_at`).all(orgId)) map.set(r.e, r.n);
    for (const r of db.prepare(`SELECT lower(v.viewer_email) AS e, v.viewer_name AS n FROM view_sessions v JOIN share_links l ON l.id = v.link_id
        WHERE l.org_id = ? AND v.viewer_name IS NOT NULL AND v.viewer_email IS NOT NULL ORDER BY v.started_at`).all(orgId)) map.set(r.e, r.n);
    nameCache.set(orgId, { at: now(), map });
    return map;
  }
  // Fills rows[nameKey] from the company's known names where it is empty.
  function fillNames(orgId, rows, emailKey, nameKey) {
    if (!rows.some((r) => !r[nameKey] && r[emailKey])) return rows;
    const map = knownNames(orgId);
    for (const r of rows) if (!r[nameKey] && r[emailKey]) r[nameKey] = map.get(String(r[emailKey]).toLowerCase()) || null;
    return rows;
  }

  // Optional filters.
  //   inner   - for queries where view_sessions v is INNER joined to share_links l
  //   linkOn  - restricts which links count (used in WHERE of link-level queries)
  //   viewOn  - restricts which visits count (used in the LEFT JOIN ... ON of link-level queries)
  function filters(f = {}) {
    const link = [], view = [], params = {};
    let docLink = null;
    if (f.documentId) {
      params.doc = Number(f.documentId);
      view.push('v.document_id = :doc');
      docLink = '(l.document_id = :doc OR l.room_id IN (SELECT ri.room_id FROM data_room_items ri WHERE ri.document_id = :doc))';
    }
    if (f.roomId) { params.room = Number(f.roomId); link.push('l.room_id = :room'); }
    if (f.linkId) { params.link = Number(f.linkId); link.push('l.id = :link'); }
    if (f.sharedBy) { params.by = Number(f.sharedBy); link.push('l.created_by = :by'); }
    if (f.teamId) { params.team = Number(f.teamId); link.push('l.created_by IN (SELECT tu.id FROM users tu WHERE tu.team_id = :team OR tu.id = (SELECT manager_id FROM teams WHERE id = :team))'); }
    if (f.since) { params.since = Number(f.since); view.push('v.started_at >= :since'); }
    const and = (arr) => arr.map((x) => ` AND ${x}`).join('');
    return { inner: and([...link, ...view]), linkOn: and(docLink ? [...link, docLink] : link), viewOn: and(view), params };
  }

  function summary(user) {
    return summaryFor(user, {});
  }

  // Stats for the caller's links, optionally narrowed (document, room, link, person).
  function summaryFor(user, f = {}) {
    if (!totals || f.since) return summaryForRaw(user, f);
    const s = scope(user), x = filters({ ...f, documentId: null });
    const docLink = f.documentId ? ' AND (l.document_id = :doc OR l.room_id IN (SELECT ri.room_id FROM data_room_items ri WHERE ri.document_id = :doc))' : '';
    const m = totalsBy({ key: '1', from: 'FROM share_links l', where: `${s.sql} ${x.linkOn}${docLink}`, params: { ...s.params, ...x.params }, doc: f.documentId || null });
    return withAvg({ ...(m.get(1) || EMPTY) });
  }
  function summaryForRaw(user, f = {}) {
    const s = scope(user), x = filters(f);
    return withAvg(db.prepare(`
      SELECT ${STAT_COLUMNS}
      FROM share_links l
      LEFT JOIN view_sessions v ON v.link_id = l.id ${x.viewOn}
      WHERE ${s.sql} ${x.linkOn}`).get({ ...s.params, ...x.params, cut: now() - ACTIVE_WINDOW_MS }));
  }

  // Every document in the org library (everyone sees all of them), with stats limited
  // to the caller's links - including views that happened inside data rooms.
  function documents(user) {
    if (!totals) return documentsRaw(user);
    const s = scope(user);
    const list = db.prepare(`
      SELECT d.id, d.title, d.original_name, d.mime_type, d.size_bytes, d.created_at, d.version, d.page_count, d.updated_at,
             d.preview_status, d.preview_error,
             up.name AS uploaded_by_name, d.uploaded_by,
             (SELECT COUNT(*) FROM share_links l WHERE ${s.sql}
                AND (l.document_id = d.id OR l.room_id IN (SELECT ri.room_id FROM data_room_items ri WHERE ri.document_id = d.id))) AS links,
             (SELECT COUNT(*) FROM data_room_items ri JOIN data_rooms r ON r.id = ri.room_id
                WHERE ri.document_id = d.id AND r.archived_at IS NULL AND ${roomScope(user).sql}) AS rooms
      FROM documents d
      JOIN users up ON up.id = d.uploaded_by
      WHERE d.org_id = :org AND d.deleted_at IS NULL
      ORDER BY d.created_at DESC`).all(s.params);
    // Per document: totals of the caller's links (the key is the document the views were of).
    const docTotals = new Map();
    const p = s.params;
    for (const r of db.prepare(`SELECT ls.document_id AS k, COALESCE(SUM(ls.views), 0) AS views, COALESCE(SUM(ls.seconds), 0) AS total_seconds,
        MAX(ls.last_seen_at) AS last_viewed_at, COALESCE(SUM(ls.downloads), 0) AS downloads, SUM(ls.read_sum) AS rs, SUM(ls.read_n) AS rn
        FROM link_stats ls JOIN share_links l ON l.id = ls.link_id WHERE ${s.sql} GROUP BY ls.document_id`).all(p)) {
      docTotals.set(r.k, { views: r.views, total_seconds: r.total_seconds, last_viewed_at: r.last_viewed_at, downloads: r.downloads,
        avg_completion: r.rn ? r.rs / r.rn : null, unique_viewers: 0, active_now: 0 });
    }
    for (const r of db.prepare(`SELECT lv.document_id AS k, COUNT(DISTINCT lv.viewer_key) AS n FROM link_viewers lv JOIN share_links l ON l.id = lv.link_id
        WHERE ${s.sql} GROUP BY lv.document_id`).all(p)) if (docTotals.has(r.k)) docTotals.get(r.k).unique_viewers = r.n;
    for (const r of db.prepare(`SELECT v.document_id AS k, COUNT(DISTINCT COALESCE(v.viewer_email, 'anon:' || v.visitor_id)) AS n
        FROM view_sessions v INDEXED BY idx_views_active CROSS JOIN share_links l ON l.id = v.link_id
        WHERE ${s.sql} AND v.last_active_at > :cut AND v.ended_at IS NULL GROUP BY v.document_id`).all({ ...p, cut: now() - ACTIVE_WINDOW_MS })) {
      if (docTotals.has(r.k)) docTotals.get(r.k).active_now = r.n;
    }
    const none = { views: 0, unique_viewers: 0, active_now: 0, total_seconds: 0, last_viewed_at: null, downloads: 0, avg_completion: null };
    return list.map((d) => withAvg({ ...d, ...(docTotals.get(d.id) || none) }));
  }
  function documentsRaw(user) {
    const s = scope(user);
    return db.prepare(`
      SELECT d.id, d.title, d.original_name, d.mime_type, d.size_bytes, d.created_at, d.version, d.page_count, d.updated_at,
             d.preview_status, d.preview_error,
             up.name AS uploaded_by_name, d.uploaded_by,
             (SELECT COUNT(*) FROM share_links l WHERE ${s.sql}
                AND (l.document_id = d.id OR l.room_id IN (SELECT ri.room_id FROM data_room_items ri WHERE ri.document_id = d.id))) AS links,
             -- only rooms this person may see (same own / team / all rule as everything else)
             (SELECT COUNT(*) FROM data_room_items ri JOIN data_rooms r ON r.id = ri.room_id
                WHERE ri.document_id = d.id AND r.archived_at IS NULL AND ${roomScope(user).sql}) AS rooms,
             ${VIEW_STATS}
      FROM documents d
      JOIN users up ON up.id = d.uploaded_by
      LEFT JOIN (SELECT v.* FROM view_sessions v JOIN share_links l ON l.id = v.link_id WHERE ${s.sql}) v ON v.document_id = d.id
      WHERE d.org_id = :org AND d.deleted_at IS NULL
      GROUP BY d.id
      ORDER BY d.created_at DESC`).all({ ...s.params, cut: now() - ACTIVE_WINDOW_MS }).map(withAvg);
  }

  // Links in scope. With documentId, also room links whose room contains the document
  // (their numbers then count only that document's views).
  function links(user, f = {}) {
    if (!totals || f.since) return linksRaw(user, f);
    const s = scope(user), x = filters({ ...f, documentId: null });
    const docLink = f.documentId ? ' AND (l.document_id = :doc OR l.room_id IN (SELECT ri.room_id FROM data_room_items ri WHERE ri.document_id = :doc))' : '';
    const params = { ...s.params, ...x.params, ...(f.documentId ? { doc: Number(f.documentId) } : {}) };
    const list = db.prepare(`
      SELECT l.id, l.token, l.label, l.recipient_company, l.recipient_email, l.require_email, l.allow_download,
             l.expires_at, l.revoked_at, l.created_at, l.document_id, l.room_id, l.created_by,
             l.allow_list, l.block_list, l.nda_text, l.watermark, l.notify, l.verify_email, l.allow_questions, l.screenshot_protect, l.require_name, l.room_folders,
             (l.password_hash IS NOT NULL) AS has_password,
             COALESCE(d.title, r.name) AS document_title, r.name AS room_name, r.archived_at AS room_archived_at,
             u.name AS created_by_name
      FROM share_links l
      LEFT JOIN documents d ON d.id = l.document_id
      LEFT JOIN data_rooms r ON r.id = l.room_id
      JOIN users u ON u.id = l.created_by
      WHERE ${s.sql} ${x.linkOn}${docLink}
      ORDER BY l.created_at DESC`).all(params);
    const { doc, ...withoutDoc } = params;
    const m = totalsBy({ key: 'l.id', from: 'FROM share_links l', where: `${s.sql} ${x.linkOn}${docLink.replace(/:doc/g, ':doc')}`, params: withoutDoc, doc: f.documentId || null });
    return list.map((l) => withAvg({ ...l, ...(m.get(l.id) || EMPTY), links: 1 }));
  }
  function linksRaw(user, f = {}) {
    const s = scope(user), x = filters(f);
    return db.prepare(`
      SELECT l.id, l.token, l.label, l.recipient_company, l.recipient_email, l.require_email, l.allow_download,
             l.expires_at, l.revoked_at, l.created_at, l.document_id, l.room_id, l.created_by,
             l.allow_list, l.block_list, l.nda_text, l.watermark, l.notify, l.verify_email, l.allow_questions, l.screenshot_protect, l.require_name, l.room_folders,
             (l.password_hash IS NOT NULL) AS has_password,
             COALESCE(d.title, r.name) AS document_title, r.name AS room_name, r.archived_at AS room_archived_at,
             u.name AS created_by_name,
             ${STAT_COLUMNS}
      FROM share_links l
      LEFT JOIN documents d ON d.id = l.document_id
      LEFT JOIN data_rooms r ON r.id = l.room_id
      JOIN users u ON u.id = l.created_by
      LEFT JOIN view_sessions v ON v.link_id = l.id ${x.viewOn}
      WHERE ${s.sql} ${x.linkOn}
      GROUP BY l.id
      ORDER BY l.created_at DESC`).all({ ...s.params, ...x.params, cut: now() - ACTIVE_WINDOW_MS }).map(withAvg);
  }

  // Returns null when the link does not exist OR the caller may not see it.
  function linkDetail(user, linkId) {
    const s = scope(user);
    const cut = now() - ACTIVE_WINDOW_MS;
    const link = db.prepare(`
      SELECT l.*, COALESCE(d.title, r.name) AS document_title, r.name AS room_name, u.name AS created_by_name, ${STAT_COLUMNS}
      FROM share_links l
      LEFT JOIN documents d ON d.id = l.document_id
      LEFT JOIN data_rooms r ON r.id = l.room_id
      JOIN users u ON u.id = l.created_by
      LEFT JOIN view_sessions v ON v.link_id = l.id
      WHERE l.id = :id AND ${s.sql}
      GROUP BY l.id`).get({ ...s.params, id: Number(linkId) || 0, cut });
    if (!link || link.id == null) return null;
    withAvg(link);
    link.has_password = link.password_hash ? 1 : 0;
    delete link.password_hash;

    const viewers = db.prepare(`
      SELECT ${VIEWER_ID} AS viewer_key,
             MAX(v.viewer_email) AS email, MAX(v.viewer_name) AS name,
             COUNT(*) AS views,
             SUM(v.active_seconds) AS total_seconds,
             MIN(v.started_at) AS first_seen_at,
             MAX(v.last_seen_at) AS last_seen_at,
             MAX(CASE WHEN v.last_active_at > :cut AND v.ended_at IS NULL THEN 1 ELSE 0 END) AS active_now
      FROM view_sessions v
      WHERE v.link_id = :id
      GROUP BY viewer_key
      ORDER BY last_seen_at DESC`).all({ id: link.id, cut });

    const sessions = db.prepare(`
      SELECT v.id, v.viewer_email, v.viewer_name, v.visitor_id, v.user_agent, v.started_at, v.last_seen_at,
             v.active_seconds, v.ended_at, v.pages_viewed, v.page_count, dd.title AS document_title,
             CASE WHEN v.last_active_at > :cut AND v.ended_at IS NULL THEN 1 ELSE 0 END AS active_now
      FROM view_sessions v LEFT JOIN documents dd ON dd.id = v.document_id WHERE v.link_id = :id
      ORDER BY v.started_at DESC LIMIT 100`).all({ id: link.id, cut });

    const fill = (name, mail) => name || (mail && link.recipient_email && mail.toLowerCase() === link.recipient_email.toLowerCase() ? link.label : null)
      || (mail ? knownNames(link.org_id).get(mail.toLowerCase()) || null : null);
    for (const v of viewers) v.name = fill(v.name, v.email);
    for (const v of sessions) v.viewer_name = fill(v.viewer_name, v.viewer_email);
    delete link.session_key;
    return { link, viewers, sessions };
  }

  // Admin: everyone in the org. Manager: themselves + their team. Sales: not used.
  function byEmployee(user) {
    if (!totals) return byEmployeeRaw(user);
    const s = scope(user);
    const people = db.prepare(`
      SELECT u.id, u.name, u.email, u.role, u.title, t.name AS team_name
      FROM users u LEFT JOIN teams t ON t.id = u.team_id
      WHERE u.org_id = :org AND ${visibleCreator('u.id')}`).all(s.params);
    const m = totalsBy({ key: 'u.id', from: 'FROM users u LEFT JOIN share_links l ON l.created_by = u.id AND l.org_id = :org',
      where: `u.org_id = :org AND ${visibleCreator('u.id')}`, params: s.params });
    return people.map((u) => withAvg({ ...u, ...(m.get(u.id) || EMPTY) }))
      .sort((a, b) => b.views - a.views || a.name.localeCompare(b.name));
  }
  function byEmployeeRaw(user) {
    const s = scope(user);
    return db.prepare(`
      SELECT u.id, u.name, u.email, u.role, u.title, t.name AS team_name, ${STAT_COLUMNS}
      FROM users u
      LEFT JOIN teams t ON t.id = u.team_id
      LEFT JOIN share_links l ON l.created_by = u.id AND l.org_id = :org
      LEFT JOIN view_sessions v ON v.link_id = l.id
      WHERE u.org_id = :org AND ${visibleCreator('u.id')}
      GROUP BY u.id
      ORDER BY views DESC, u.name`).all({ ...s.params, cut: now() - ACTIVE_WINDOW_MS }).map(withAvg);
  }

  // Admin only: one row per team.
  function byTeam(user) {
    if (!totals) return byTeamRaw(user);
    const list = db.prepare(`SELECT t.id, t.name, m.name AS manager_name FROM teams t LEFT JOIN users m ON m.id = t.manager_id
      WHERE t.org_id = :org ORDER BY t.name`).all({ org: user.org_id });
    // Team members plus the manager, as a small list first: an OR inside the join would stop
    // SQLite from using indexes for the rest of the query.
    const members = "(SELECT t2.id AS team, u2.id AS uid FROM teams t2 JOIN users u2 ON u2.team_id = t2.id WHERE t2.org_id = :org"
      + " UNION SELECT t3.id, t3.manager_id FROM teams t3 WHERE t3.org_id = :org AND t3.manager_id IS NOT NULL)";
    const m = totalsBy({ key: 'tm.team', from: `FROM ${members} tm LEFT JOIN share_links l ON l.created_by = tm.uid AND l.org_id = :org`,
      where: '1', params: { org: user.org_id } });
    return list.map((t) => withAvg({ ...t, ...(m.get(t.id) || EMPTY) }));
  }
  function byTeamRaw(user) {
    return db.prepare(`
      SELECT t.id, t.name, m.name AS manager_name, ${STAT_COLUMNS}
      FROM teams t
      LEFT JOIN users m ON m.id = t.manager_id
      LEFT JOIN users u ON u.team_id = t.id OR u.id = t.manager_id
      LEFT JOIN share_links l ON l.created_by = u.id AND l.org_id = :org
      LEFT JOIN view_sessions v ON v.link_id = l.id
      WHERE t.org_id = :org
      GROUP BY t.id
      ORDER BY t.name`).all({ org: user.org_id, cut: now() - ACTIVE_WINDOW_MS }).map(withAvg);
  }

  // Views per day for the last `days` days (local server time), scoped.
  function timeline(user, days = 14) {
    const s = scope(user);
    const since = now() - days * 86400_000;
    const rows = db.prepare(`
      SELECT date(v.started_at / 1000, 'unixepoch', 'localtime') AS day,
             COUNT(*) AS views, SUM(v.active_seconds) AS seconds,
             COUNT(DISTINCT ${VIEWER_ID}) AS people,
             AVG(CASE WHEN v.page_count > 0 THEN MIN(1.0, 1.0 * v.pages_viewed / v.page_count) END) AS read
      FROM view_sessions v
      JOIN share_links l ON l.id = v.link_id
      WHERE ${s.sql} AND v.started_at >= :since
      GROUP BY day`).all({ ...s.params, since });
    const linkRows = db.prepare(`
      SELECT date(l.created_at / 1000, 'unixepoch', 'localtime') AS day, COUNT(*) AS links
      FROM share_links l WHERE ${s.sql} AND l.created_at >= :since GROUP BY day`).all({ ...s.params, since });
    const byDay = new Map(rows.map((r) => [r.day, r]));
    const linksByDay = new Map(linkRows.map((r) => [r.day, r.links]));
    const out = [];
    for (let i = days - 1; i >= 0; i--) {
      const d = new Date(now() - i * 86400_000);
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      const r = byDay.get(key);
      out.push({ day: key, views: r ? r.views : 0, seconds: r ? r.seconds : 0, people: r ? r.people : 0,
        read: r ? r.read : null, links: linksByDay.get(key) || 0 });
    }
    return out;
  }

  // This week vs the week before (last 7 days vs the 7 before that), for the trend on each card.
  function trends(user) {
    const s = scope(user);
    const t = now(), week = 7 * 86400_000;
    const win = (from, to) => db.prepare(`
      SELECT COUNT(v.id) AS views, COUNT(DISTINCT ${VIEWER_ID}) AS people, COALESCE(SUM(v.active_seconds), 0) AS seconds,
             AVG(CASE WHEN v.page_count > 0 THEN MIN(1.0, 1.0 * v.pages_viewed / v.page_count) END) AS read,
             (SELECT COUNT(*) FROM share_links l WHERE ${s.sql} AND l.created_at >= :from AND l.created_at < :to) AS links
      FROM view_sessions v JOIN share_links l ON l.id = v.link_id
      WHERE ${s.sql} AND v.started_at >= :from AND v.started_at < :to`).get({ ...s.params, from, to });
    const cur = win(t - week, t + 1), prev = win(t - 2 * week, t - week);
    const avg = (w) => (w.views ? w.seconds / w.views : 0);
    return {
      current: { ...cur, avg_seconds: Math.round(avg(cur)) },
      previous: { ...prev, avg_seconds: Math.round(avg(prev)) },
    };
  }

  // Views per day for each document over the last `days` days (for the sparkline on document cards).
  function documentActivity(user, days = 14) {
    const s = scope(user);
    const since = now() - days * 86400_000;
    const rows = db.prepare(`
      SELECT v.document_id AS id, date(v.started_at / 1000, 'unixepoch', 'localtime') AS day, COUNT(*) AS views
      FROM view_sessions v JOIN share_links l ON l.id = v.link_id
      WHERE ${s.sql} AND v.started_at >= :since GROUP BY v.document_id, day`).all({ ...s.params, since });
    const keys = [];
    for (let i = days - 1; i >= 0; i--) {
      const d = new Date(now() - i * 86400_000);
      keys.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`);
    }
    const out = {};
    for (const r of rows) {
      if (!out[r.id]) out[r.id] = keys.map(() => 0);
      const i = keys.indexOf(r.day);
      if (i >= 0) out[r.id][i] = r.views;
    }
    return out;
  }

  // Currently watching, across every link the caller may see.
  function liveViewers(user) { return liveViewersNamed(user); }
  function liveViewersRaw(user) {
    const s = scope(user);
    return db.prepare(`
      SELECT v.id, v.viewer_email, ${VIEWER_NAME} AS viewer_name, v.visitor_id, v.started_at, v.active_seconds, v.current_page, v.page_count,
             l.id AS link_id, l.label, l.recipient_company, d.id AS document_id, d.title AS document_title,
             r.id AS room_id, r.name AS room_name, u.name AS created_by_name
      -- Start from the few active visits (their index), then their links. Without INDEXED BY, SQLite
      -- may walk every visit in started_at order just to skip sorting a handful of rows.
      FROM view_sessions v INDEXED BY idx_views_active
      CROSS JOIN share_links l ON l.id = v.link_id
      JOIN documents d ON d.id = v.document_id
      LEFT JOIN data_rooms r ON r.id = l.room_id
      JOIN users u ON u.id = l.created_by
      WHERE ${s.sql} AND v.last_active_at > :cut AND v.ended_at IS NULL
      ORDER BY v.started_at DESC`).all({ ...s.params, cut: now() - ACTIVE_WINDOW_MS });
  }
  function liveViewersNamed(user) {
    return fillNames(user.org_id, liveViewersRaw(user), 'viewer_email', 'viewer_name');
  }

  // One row per person who viewed (email, or anonymous browser), across every link in scope.
  // Answers "who is viewing now" and "who viewed in the past".
  function viewers(user, f = {}) {
    const s = scope(user), x = filters(f);
    const list = db.prepare(`
      SELECT ${VIEWER_ID} AS viewer_key,
             MAX(v.viewer_email) AS email, MAX(${VIEWER_NAME}) AS name,
             COUNT(*) AS views,
             SUM(v.active_seconds) AS total_seconds,
             MIN(v.started_at) AS first_seen_at,
             MAX(v.last_seen_at) AS last_seen_at,
             MAX(CASE WHEN v.last_active_at > :cut AND v.ended_at IS NULL THEN 1 ELSE 0 END) AS active_now,
             SUM(CASE WHEN v.last_active_at > :cut AND v.ended_at IS NULL THEN v.active_seconds ELSE 0 END) AS current_seconds,
             MAX(l.recipient_company) AS company,
             MAX(CASE WHEN v.page_count > 0 THEN MIN(1.0, 1.0 * v.pages_viewed / v.page_count) END) AS completion,
             MAX(v.downloaded_at) AS downloaded_at,
             MAX(CASE WHEN v.viewer_email IS NOT NULL AND l.recipient_email IS NOT NULL AND v.viewer_email <> l.recipient_email THEN 1 ELSE 0 END) AS forwarded,
             json_group_array(DISTINCT d.title) AS documents,
             json_group_array(DISTINCT COALESCE(l.label, 'Untitled link')) AS links,
             json_group_array(DISTINCT r.name) AS rooms,
             json_group_array(DISTINCT u.name) AS shared_by,
             json_group_array(v.started_at) AS starts, MAX(v.tz) AS tz,
             MAX(v.country) AS country, MAX(v.city) AS city, MAX(v.location_source) AS location_source,
             SUM(v.screenshot_attempts) AS screenshot_attempts, MAX(v.email_verified) AS email_verified
      FROM view_sessions v
      JOIN share_links l ON l.id = v.link_id
      JOIN documents d ON d.id = v.document_id
      LEFT JOIN data_rooms r ON r.id = l.room_id
      JOIN users u ON u.id = l.created_by
      WHERE ${s.sql} ${x.inner}
      GROUP BY viewer_key
      ORDER BY active_now DESC, last_seen_at DESC`).all({ ...s.params, ...x.params, cut: now() - ACTIVE_WINDOW_MS })
      .map((r) => { const { starts, ...rest } = r; return withScore({ ...rest, documents: json(r.documents), links: json(r.links), rooms: json(r.rooms), shared_by: json(r.shared_by), best_time: bestTime(json(starts), r.tz) }); });
    return fillNames(user.org_id, list, 'email', 'name');
  }

  // Every visit (one row per document opened), newest first.
  function visits(user, f = {}) {
    const s = scope(user), x = filters(f);
    const live = f.liveOnly ? 'AND v.last_active_at > :cut AND v.ended_at IS NULL' : '';
    const limit = Math.min(Number(f.limit) || 500, 2000);
    const rows = db.prepare(`
      SELECT v.id, v.viewer_email, ${VIEWER_NAME} AS viewer_name, v.visitor_id, v.user_agent, v.started_at, v.last_seen_at, v.active_seconds, v.ended_at,
             v.pages_viewed, v.page_count, v.downloaded_at, v.doc_version, v.nda_accepted_at, v.room_visit_id, v.current_page,
             v.country, v.region, v.city, v.location_source, v.screenshot_attempts, v.email_verified,
             (v.viewer_email IS NOT NULL AND l.recipient_email IS NOT NULL AND v.viewer_email <> l.recipient_email) AS forwarded,
             CASE WHEN v.last_active_at > :cut AND v.ended_at IS NULL THEN 1 ELSE 0 END AS active_now,
             l.id AS link_id, l.label, l.recipient_company, d.id AS document_id, d.title AS document_title,
             r.id AS room_id, r.name AS room_name, u.name AS created_by_name
      FROM view_sessions v
      JOIN share_links l ON l.id = v.link_id
      JOIN documents d ON d.id = v.document_id
      LEFT JOIN data_rooms r ON r.id = l.room_id
      JOIN users u ON u.id = l.created_by
      WHERE ${s.sql} ${x.inner} ${live}
      ORDER BY active_now DESC, v.started_at DESC
      LIMIT ${limit}`).all({ ...s.params, ...x.params, cut: now() - ACTIVE_WINDOW_MS });
    return fillNames(user.org_id, rows, 'viewer_email', 'viewer_name');
  }

  // Everything about one document: who is viewing now, who viewed before, every visit, every link.
  function documentDetail(user, documentId) {
    const doc = db.prepare(`
      SELECT d.id, d.title, d.original_name, d.mime_type, d.size_bytes, d.created_at, d.uploaded_by, up.name AS uploaded_by_name,
             d.version, d.page_count, d.updated_at, d.preview_status, d.preview_error
      FROM documents d JOIN users up ON up.id = d.uploaded_by
      WHERE d.id = ? AND d.org_id = ? AND d.deleted_at IS NULL`).get(Number(documentId) || 0, user.org_id);
    if (!doc) return null;
    const f = { documentId: doc.id };
    return {
      document: doc,
      summary: summaryFor(user, f),
      viewers: viewers(user, f),
      visits: visits(user, f),
      links: links(user, f),
      pages: pageStats(user, f, doc.page_count),
      versions: db.prepare(`SELECT v.version, v.original_name, v.size_bytes, v.created_at, u.name AS uploaded_by_name
        FROM document_versions v JOIN users u ON u.id = v.uploaded_by WHERE v.document_id = ? ORDER BY v.version DESC`).all(doc.id),
    };
  }

  // Page-by-page: how many visits reached each page, and how long people spent on it.
  function pageStats(user, f, pageCount) {
    const s = scope(user), x = filters(f);
    const rows = db.prepare(`
      SELECT p.page, COUNT(DISTINCT p.session_id) AS visits, SUM(p.seconds) AS seconds
      FROM view_pages p
      JOIN view_sessions v ON v.id = p.session_id
      JOIN share_links l ON l.id = v.link_id
      WHERE ${s.sql} ${x.inner} AND p.seconds > 0
      GROUP BY p.page ORDER BY p.page`).all({ ...s.params, ...x.params });
    const tracked = db.prepare(`
      SELECT COUNT(*) AS n FROM view_sessions v JOIN share_links l ON l.id = v.link_id
      WHERE ${s.sql} ${x.inner} AND v.page_count > 0`).get({ ...s.params, ...x.params }).n;
    const max = Math.max(pageCount || 0, ...rows.map((r) => r.page));
    const byPage = new Map(rows.map((r) => [r.page, r]));
    const pages = [];
    for (let p = 1; p <= Math.min(max, 500); p++) {
      const r = byPage.get(p) || { visits: 0, seconds: 0 };
      pages.push({ page: p, visits: r.visits, seconds: r.seconds, avg_seconds: r.visits ? Math.round(r.seconds / r.visits) : 0, reach: tracked ? r.visits / tracked : 0 });
    }
    return { tracked_visits: tracked, pages };
  }

  // Who to follow up with: most engaged viewers in the last 14 days.
  function hotViewers(user, limit = 6) {
    return viewers(user, { since: now() - 14 * 86400_000 }).sort((a, b) => b.score - a.score).slice(0, limit);
  }

  // ── Data rooms ──

  // Rooms the caller may see (own / team / all by room creator), with activity on the
  // caller's links to each room.
  function rooms(user) {
    const s = scope(user), r = roomScope(user);
    return db.prepare(`
      SELECT r.id, r.name, r.description, r.created_by, r.created_at, r.updated_at, r.archived_at, cu.name AS created_by_name,
             (SELECT COUNT(*) FROM data_room_items ri JOIN documents dd ON dd.id = ri.document_id AND dd.deleted_at IS NULL
                WHERE ri.room_id = r.id) AS documents,
             (SELECT COUNT(*) FROM room_visits rv JOIN share_links l ON l.id = rv.link_id WHERE l.room_id = r.id AND ${s.sql}) AS room_opens,
             ${STAT_COLUMNS}
      FROM data_rooms r
      JOIN users cu ON cu.id = r.created_by
      LEFT JOIN share_links l ON l.room_id = r.id AND ${s.sql}
      LEFT JOIN view_sessions v ON v.link_id = l.id
      WHERE ${r.sql}
      GROUP BY r.id
      ORDER BY r.archived_at IS NOT NULL, COALESCE(r.updated_at, r.created_at) DESC`).all({ ...s.params, ...r.params, cut: now() - ACTIVE_WINDOW_MS }).map(withAvg);
  }

  // The room row if the caller may see it, else null.
  function roomFor(user, roomId) {
    const r = roomScope(user);
    return db.prepare(`SELECT r.*, cu.name AS created_by_name FROM data_rooms r JOIN users cu ON cu.id = r.created_by
      WHERE r.id = :id AND ${r.sql}`).get({ ...r.params, id: Number(roomId) || 0 }) || null;
  }

  // Everything about a room: its documents (with per-document numbers inside the room),
  // who is viewing now, people, every visit, its links.
  function roomDetail(user, roomId) {
    const room = roomFor(user, roomId);
    if (!room) return null;
    const s = scope(user);
    const f = { roomId: room.id };
    const items = db.prepare(`
      SELECT ri.document_id AS id, ri.folder, ri.position, ri.added_at,
             d.title, d.original_name, d.mime_type, d.size_bytes, d.page_count, d.version,
             ${VIEW_STATS}
      FROM data_room_items ri
      JOIN documents d ON d.id = ri.document_id AND d.deleted_at IS NULL
      LEFT JOIN (SELECT v.* FROM view_sessions v JOIN share_links l ON l.id = v.link_id WHERE ${s.sql} AND l.room_id = :room) v
        ON v.document_id = ri.document_id
      WHERE ri.room_id = :room
      GROUP BY ri.id
      ORDER BY COALESCE(ri.folder, ''), ri.position, d.title`).all({ ...s.params, room: room.id, cut: now() - ACTIVE_WINDOW_MS }).map(withAvg);
    const opens = db.prepare(`
      SELECT COUNT(*) AS opens, COUNT(DISTINCT COALESCE(rv.viewer_email, 'anon:' || rv.visitor_id)) AS people
      FROM room_visits rv JOIN share_links l ON l.id = rv.link_id WHERE l.room_id = :room AND ${s.sql}`).get({ ...s.params, room: room.id });
    return {
      room, items, opens,
      summary: summaryFor(user, f),
      viewers: viewers(user, f),
      visits: visits(user, f),
      links: links(user, f),
    };
  }

  return {
    summary, documents, links, linkDetail, byEmployee, byTeam, timeline, liveViewers,
    viewers, visits, summaryFor, documentDetail, pageStats, hotViewers,
    rooms, roomFor, roomDetail, trends, documentActivity, fillNames,
    raw: { summaryFor: summaryForRaw, documents: documentsRaw, links: linksRaw, byEmployee: byEmployeeRaw, byTeam: byTeamRaw },
  };
}

// For other modules: the own/team/all rule applied to any user-id column.
function visibleCreatorParams(user) {
  return { sql: (col) => visibleCreator(col), params: { org: user.org_id, scope: SCOPE_OF[user.role] || 'own', uid: user.id } };
}

module.exports = { createAnalytics, scope, roomScope, visibleCreatorParams, SCOPE_OF, ACTIVE_WINDOW_MS };
