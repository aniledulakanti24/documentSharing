// CRM connector: everything one contact (by email) did with your documents.
// Used by GET /api/v1/contacts/:email/activity and by the embeddable widget
// /embed/contact?org=..&email=..&exp=..&sig=.. that a CRM shows on its contact page.
const { bestTime } = require('./insights');

function createCrm({ db, analytics, insights }) {
  function contactActivity(user, email) {
    const mail = String(email || '').trim().toLowerCase();
    if (!mail.includes('@')) return null;
    const viewer = insights.attachFollowUps(user, analytics.viewers(user)).find((v) => v.email === mail) || null;
    const visits = analytics.visits(user, { limit: 2000 }).filter((v) => v.viewer_email === mail);
    const byDoc = new Map();
    for (const v of visits) {
      const d = byDoc.get(v.document_id) || { document_id: v.document_id, title: v.document_title, visits: 0, seconds: 0, read: 0, last_seen_at: 0, room: v.room_name || null };
      d.visits++; d.seconds += v.active_seconds || 0;
      d.read = Math.max(d.read, v.page_count ? Math.min(1, v.pages_viewed / v.page_count) : 0);
      d.last_seen_at = Math.max(d.last_seen_at, v.last_seen_at);
      byDoc.set(v.document_id, d);
    }
    const s = require('./analytics').scope(user);
    const questions = db.prepare(`SELECT q.body, q.page, q.created_at, q.answer, q.answered_at, d.title AS document_title
      FROM questions q JOIN share_links l ON l.id = q.link_id LEFT JOIN documents d ON d.id = q.document_id
      WHERE ${s.sql} AND lower(q.viewer_email) = :mail ORDER BY q.created_at DESC LIMIT 20`).all({ ...s.params, mail });
    const links = db.prepare(`SELECT l.id, l.label, l.created_at, l.revoked_at, u.name AS shared_by, COALESCE(d.title, r.name) AS title
      FROM share_links l JOIN users u ON u.id = l.created_by LEFT JOIN documents d ON d.id = l.document_id LEFT JOIN data_rooms r ON r.id = l.room_id
      WHERE ${s.sql} AND lower(l.recipient_email) = :mail ORDER BY l.created_at DESC`).all({ ...s.params, mail });
    return {
      email: mail,
      company: viewer?.company || null,
      engagement: viewer?.score ?? null,
      viewing_now: !!viewer?.active_now,
      first_seen_at: viewer?.first_seen_at || null,
      last_seen_at: viewer?.last_seen_at || null,
      total_seconds: viewer?.total_seconds || 0,
      visits: visits.length,
      best_time: viewer ? viewer.best_time : bestTime([], null),
      follow_up: viewer?.follow_up || null,
      documents: [...byDoc.values()].sort((a, b) => b.last_seen_at - a.last_seen_at),
      questions, links_sent: links,
      recent_visits: visits.slice(0, 10).map((v) => ({ document: v.document_title, opened_at: v.started_at, seconds: v.active_seconds,
        pages: v.page_count ? `${v.pages_viewed}/${v.page_count}` : null, place: v.location_source === 'proxy' ? [v.city, v.country].filter(Boolean).join(', ') : v.city ? `${v.city} area` : null })),
    };
  }

  // A small self-contained page for an iframe in the CRM (no scripts; refreshes itself every minute).
  function widgetHtml(a, brand) {
    const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const dur = (s) => (s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`);
    const ago = (t) => { if (!t) return '—'; const d = (Date.now() - t) / 1000; return d < 60 ? 'just now' : d < 3600 ? `${Math.round(d / 60)} min ago` : d < 86400 ? `${Math.round(d / 3600)} h ago` : `${Math.round(d / 86400)} d ago`; };
    const accent = brand?.color || '#0e7c66';
    const body = !a.visits && !a.links_sent.length
      ? `<p class="muted">No document activity for ${esc(a.email)} yet.</p>`
      : `<div class="kpis">
          <div><b>${a.engagement ?? '—'}</b><span>Engagement</span></div>
          <div><b>${a.visits}</b><span>Visits</span></div>
          <div><b>${dur(a.total_seconds)}</b><span>Reading</span></div>
          <div><b>${a.viewing_now ? '<i class="live"></i>Now' : ago(a.last_seen_at)}</b><span>Last seen</span></div>
        </div>
        ${a.best_time ? `<p class="small">Best time to reach: <b>${esc(a.best_time.label)}</b>${a.best_time.tz ? ` (${esc(a.best_time.tz.split('/').pop().replace(/_/g, ' '))} time)` : ''}</p>` : ''}
        ${a.follow_up ? `<p class="small">Last follow-up: ${esc(a.follow_up.by)} · ${ago(a.follow_up.at)}${a.follow_up.note ? ` — ${esc(a.follow_up.note)}` : ''}</p>` : ''}
        <h3>Documents</h3>
        ${a.documents.map((d) => `<div class="doc"><div><b>${esc(d.title)}</b>${d.room ? `<span class="muted"> · ${esc(d.room)}</span>` : ''}</div>
          <div class="bar"><i style="width:${Math.round(d.read * 100)}%"></i></div>
          <div class="muted small">${Math.round(d.read * 100)}% read · ${d.visits} visit${d.visits === 1 ? '' : 's'} · ${dur(d.seconds)} · ${ago(d.last_seen_at)}</div></div>`).join('') || '<p class="muted small">Links sent, not opened yet.</p>'}
        ${a.questions.length ? `<h3>Questions</h3>${a.questions.map((q) => `<div class="q"><div>${esc(q.body)}</div><div class="muted small">${esc(q.document_title || '')}${q.page ? ` · page ${q.page}` : ''} · ${q.answered_at ? 'answered' : '<b>waiting for an answer</b>'}</div></div>`).join('')}` : ''}`;
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="refresh" content="60"><title>Document activity</title><style>
:root{color-scheme:light dark;--ink:#15211e;--muted:#66736f;--line:#e1e6e4;--bg:#fff;--soft:#f1f4f3;--accent:${esc(accent)}}
@media (prefers-color-scheme:dark){:root{--ink:#edf2f0;--muted:#93a09c;--line:#2a3230;--bg:#181d1c;--soft:#202625}}
body{margin:0;padding:12px 14px;font:13.5px/1.45 Inter,"Segoe UI",system-ui,sans-serif;color:var(--ink);background:var(--bg)}
h2{font-size:14px;margin:0 0 8px}h3{font-size:12px;text-transform:uppercase;letter-spacing:.05em;color:var(--muted);margin:14px 0 6px}
.muted{color:var(--muted)}.small{font-size:12px}
.kpis{display:grid;grid-template-columns:repeat(4,1fr);gap:6px;margin-bottom:8px}.kpis div{background:var(--soft);border-radius:8px;padding:8px}
.kpis b{display:block;font-size:16px}.kpis span{font-size:11px;color:var(--muted)}
.doc,.q{padding:8px 0;border-top:1px solid var(--line)}.bar{height:5px;background:var(--soft);border-radius:3px;margin:5px 0 3px;overflow:hidden}
.bar i{display:block;height:100%;background:var(--accent)}.live{display:inline-block;width:8px;height:8px;border-radius:50%;background:#1f9d63;margin-right:5px}
@media (max-width:360px){.kpis{grid-template-columns:repeat(2,1fr)}}</style></head>
<body><h2>Document activity · ${esc(a.email)}</h2>${body}</body></html>`;
  }

  return { contactActivity, widgetHtml };
}

module.exports = { createCrm };
