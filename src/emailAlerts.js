// Email alerts for the people who share links:
//   instant - an email for each alert (opened, came back, read everything, downloaded, forwarded,
//             blocked, locked, question...), at most 20 an hour per person
//   daily   - one summary email a day instead (DIGEST_HOUR, server time, default 8)
//   off     - in-app alerts only
// PUBLIC_URL (e.g. https://docs.yourcompany.com) is used for links in the emails.

const ALERT_TYPES_EMAILED = new Set(['open', 'return', 'reengaged', 'completed', 'download', 'forwarded', 'blocked', 'locked', 'busy', 'question', 'screenshot']);

function createEmailAlerts({ db, mailer, limits, analytics, insights, publicUrl = process.env.PUBLIC_URL || '' }) {
  const dashboard = (path = '/app') => (publicUrl ? `${publicUrl.replace(/\/$/, '')}${path}` : '');
  const userRow = db.prepare('SELECT u.*, o.name AS org_name, o.brand_name FROM users u JOIN organizations o ON o.id = u.org_id WHERE u.id = ?');

  // Called after every in-app alert is stored.
  function onAlert(userId, { type, title, body }) {
    if (!ALERT_TYPES_EMAILED.has(type)) return;
    const u = userRow.get(userId);
    if (!u || !u.active || u.email_alerts !== 'instant') return;
    if (!limits.take(`mailalert:${u.id}`, 20, 60 * 60_000)) return; // never flood an inbox
    const link = dashboard('/app#alerts');
    mailer.send({
      to: u.email,
      subject: title,
      text: `${title}\n${body ? `\n${body}\n` : ''}${link ? `\nOpen your alerts: ${link}\n` : ''}\n—\nYou get these because email alerts are set to "instant". Change it in My alerts.`,
    }).catch((err) => console.error('[mail] alert failed:', err.message));
  }

  // The user object analytics expects (same shape as req.user).
  const asViewer = (u) => ({ id: u.id, org_id: u.org_id, role: u.role, name: u.name });

  // What happened in the last 24 hours on this person's links (own / team / all by role).
  function buildDigest(userId, now = Date.now()) {
    const u = userRow.get(userId);
    if (!u) return null;
    const me = asViewer(u);
    const since = now - 24 * 3600_000;
    const recent = analytics.viewers(me, { since });
    const visits = analytics.visits(me, { since, limit: 2000 });
    const cold = insights.needsFollowUp(me).slice(0, 5);
    const s = require('./analytics').scope(me);
    const openQuestions = db.prepare(`SELECT COUNT(*) AS n FROM questions q JOIN share_links l ON l.id = q.link_id
      WHERE ${s.sql} AND q.answered_at IS NULL`).get(s.params).n;
    const totalSec = visits.reduce((a, v) => a + (v.active_seconds || 0), 0);
    const fmt = (sec) => (sec < 60 ? `${sec}s` : sec < 3600 ? `${Math.floor(sec / 60)}m` : `${Math.floor(sec / 3600)}h ${Math.floor((sec % 3600) / 60)}m`);
    const lines = [];
    lines.push(`Your document activity in the last 24 hours (${u.brand_name || u.org_name}):`, '');
    lines.push(`• ${visits.length} view${visits.length === 1 ? '' : 's'} by ${recent.length} ${recent.length === 1 ? 'person' : 'people'}, ${fmt(totalSec)} of reading`);
    if (openQuestions) lines.push(`• ${openQuestions} question${openQuestions === 1 ? '' : 's'} waiting for an answer`);
    const top = [...recent].sort((a, b) => b.score - a.score).slice(0, 5);
    if (top.length) {
      lines.push('', 'Most engaged:');
      for (const v of top) lines.push(`  - ${v.email || 'Anonymous visitor'}${v.company ? ` (${v.company})` : ''}: engagement ${v.score}, ${v.views} visit${v.views === 1 ? '' : 's'}, ${fmt(v.total_seconds || 0)}`);
    }
    if (cold.length) {
      lines.push('', 'Hot leads nobody has followed up yet:');
      for (const v of cold) lines.push(`  - ${v.email || 'Anonymous visitor'}${v.company ? ` (${v.company})` : ''}: engagement ${v.score}`);
    }
    const link = dashboard('/app#insights');
    if (link) lines.push('', `Open the dashboard: ${link}`);
    lines.push('', '—', 'You get this because email alerts are set to "daily summary". Change it in My alerts.');
    return {
      to: u.email, subject: `Daily summary: ${visits.length} view${visits.length === 1 ? '' : 's'}, ${recent.length} ${recent.length === 1 ? 'person' : 'people'}`,
      text: lines.join('\n'), quiet: !visits.length && !openQuestions && !cold.length,
    };
  }

  async function sendDigest(userId) {
    const d = buildDigest(userId);
    if (!d) return false;
    await mailer.send({ to: d.to, subject: d.subject, text: d.text });
    db.prepare('UPDATE users SET last_digest_at = ? WHERE id = ?').run(Date.now(), userId);
    return true;
  }

  // Run every few minutes: sends each "daily" person their summary once a day, after DIGEST_HOUR.
  // Quiet days (nothing happened) are skipped.
  async function sendDueDigests(now = Date.now(), hour = Number(process.env.DIGEST_HOUR || 8)) {
    if (new Date(now).getHours() < hour) return 0;
    const due = db.prepare(`SELECT id FROM users WHERE active = 1 AND email_alerts = 'daily'
      AND (last_digest_at IS NULL OR last_digest_at < ?)`).all(now - 20 * 3600_000);
    let sent = 0;
    for (const { id } of due) {
      const d = buildDigest(id, now);
      if (!d) continue;
      db.prepare('UPDATE users SET last_digest_at = ? WHERE id = ?').run(now, id);
      if (d.quiet) continue;
      try { await mailer.send({ to: d.to, subject: d.subject, text: d.text }); sent++; } catch (err) { console.error('[mail] digest failed:', err.message); }
    }
    return sent;
  }

  return { onAlert, buildDigest, sendDigest, sendDueDigests };
}

module.exports = { createEmailAlerts };
