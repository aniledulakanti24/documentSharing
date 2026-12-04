// Audit log: who did what and when (admins read it in Company › Audit log).
// Never store secrets here (no passwords, codes or tokens).

function createAudit(db) {
  const insert = db.prepare(`INSERT INTO audit_log (org_id, user_id, action, target_type, target_id, details, ip, created_at)
    VALUES (?,?,?,?,?,?,?,?)`);

  // log(req, 'link.create', 'link', 12, { label: 'Jonas' })
  // req.user is used when present; pass { orgId, userId } in `who` for actions before sign-in.
  function log(req, action, targetType = null, targetId = null, details = null, who = {}) {
    const orgId = who.orgId ?? req?.user?.org_id;
    if (!orgId) return;
    try {
      insert.run(orgId, who.userId ?? req?.user?.id ?? null, action, targetType, targetId == null ? null : Number(targetId),
        details ? JSON.stringify(details).slice(0, 2000) : null, req?.ip || null, Date.now());
    } catch (err) {
      console.error('[audit] failed:', err.message); // auditing must never break the request
    }
  }

  function list(orgId, { userId, action, before, limit = 200 } = {}) {
    const where = ['a.org_id = :org'];
    const params = { org: orgId, limit: Math.min(Number(limit) || 200, 5000) };
    if (userId) { where.push('a.user_id = :uid'); params.uid = Number(userId); }
    if (action) { where.push('a.action LIKE :action'); params.action = `${String(action).replace(/[%_]/g, '')}%`; }
    if (before) { where.push('a.created_at < :before'); params.before = Number(before); }
    return db.prepare(`SELECT a.*, u.name AS user_name, u.email AS user_email FROM audit_log a
      LEFT JOIN users u ON u.id = a.user_id WHERE ${where.join(' AND ')} ORDER BY a.created_at DESC, a.id DESC LIMIT :limit`)
      .all(params).map((r) => ({ ...r, details: r.details ? JSON.parse(r.details) : null }));
  }

  return { log, list };
}

module.exports = { createAudit };
