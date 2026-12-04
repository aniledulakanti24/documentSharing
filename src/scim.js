// SCIM 2.0 user provisioning (RFC 7643 / 7644), so the company's identity provider (Microsoft
// Entra ID, Okta, Google Workspace, OneLogin, JumpCloud...) creates, updates and deactivates people
// here automatically.
//
// Setup (admin › Single sign-on › Automatic user provisioning):
//   Tenant / base URL:  <PUBLIC_URL>/scim/v2
//   Secret token:       generated on that page (shown once; stored hashed)
//
// Mapping:
//   userName (or the primary email)  -> email (sign-in name)
//   name.givenName + familyName / displayName -> name
//   title                            -> job title
//   active = false / DELETE          -> deactivated: can't sign in; their links keep working and are
//                                       handed to their team's manager when there is one
//   roles[0].value (admin|manager|sales), default sales -> role
//   enterprise extension department  -> team (created if it doesn't exist yet)
// People created this way have no password: they sign in with single sign-on (OIDC or SAML).
const express = require('express');
const crypto = require('node:crypto');

const USER = 'urn:ietf:params:scim:schemas:core:2.0:User';
const ENTERPRISE = 'urn:ietf:params:scim:schemas:extension:enterprise:2.0:User';
const LIST = 'urn:ietf:params:scim:api:messages:2.0:ListResponse';
const ERROR = 'urn:ietf:params:scim:api:messages:2.0:Error';
const PATCH = 'urn:ietf:params:scim:api:messages:2.0:PatchOp';
const ROLES = ['admin', 'manager', 'sales'];
const NO_PASSWORD = '!scim'; // never matches a password: these people sign in with SSO
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');

function createScim({ db, audit, limits, publicUrl = () => '' }) {
  const router = express.Router();
  router.use(express.json({ type: ['application/json', 'application/scim+json'], limit: '100kb' }));
  const send = (res, status, body) => res.status(status).type('application/scim+json').send(JSON.stringify(body));
  const fail = (res, status, detail, scimType) => send(res, status, { schemas: [ERROR], status: String(status), detail, ...(scimType ? { scimType } : {}) });

  // Bearer token -> organization.
  router.use((req, res, next) => {
    const m = /^Bearer\s+(.+)$/i.exec(req.get('authorization') || '');
    if (!limits.take(`scim:${req.ip}`, 600, 60_000)) return fail(res, 429, 'Too many requests');
    if (!m) return fail(res, 401, 'Missing bearer token');
    const org = db.prepare('SELECT id, name FROM organizations WHERE scim_token_hash = ?').get(sha(m[1].trim()));
    if (!org) return fail(res, 401, 'Invalid token');
    req.org = org;
    next();
  });
  const who = (req) => ({ orgId: req.org.id });
  const base = (req) => `${(publicUrl() || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '')}/scim/v2`;

  function toScim(req, u) {
    const [given, ...rest] = String(u.name).split(' ');
    const team = u.team_id ? db.prepare('SELECT name FROM teams WHERE id = ?').get(u.team_id) : null;
    return {
      schemas: [USER, ENTERPRISE],
      id: String(u.id),
      externalId: u.scim_external_id || undefined,
      userName: u.email,
      name: { formatted: u.name, givenName: given, familyName: rest.join(' ') || undefined },
      displayName: u.name,
      title: u.title || undefined,
      emails: [{ value: u.email, type: 'work', primary: true }],
      active: !!u.active,
      roles: [{ value: u.role, primary: true }],
      [ENTERPRISE]: team ? { department: team.name } : {},
      meta: { resourceType: 'User', created: new Date(u.created_at).toISOString(), lastModified: new Date(u.updated_at || u.created_at).toISOString(), location: `${base(req)}/Users/${u.id}` },
    };
  }
  const userIn = (req, id) => db.prepare('SELECT * FROM users WHERE id = ? AND org_id = ?').get(Number(id) || 0, req.org.id);

  // Reads the fields we keep from a SCIM user (full object for POST/PUT).
  function fields(body) {
    const email = String(body.userName || (body.emails || []).find((e) => e.primary)?.value || (body.emails || [])[0]?.value || '').trim().toLowerCase();
    const name = String(body.displayName || body.name?.formatted || [body.name?.givenName, body.name?.familyName].filter(Boolean).join(' ') || email.split('@')[0]).trim().slice(0, 120);
    const roleIn = String((body.roles || []).find((r) => r.primary)?.value || (body.roles || [])[0]?.value || '').toLowerCase();
    return {
      email, name,
      title: body.title == null ? undefined : String(body.title).slice(0, 120) || null,
      active: body.active == null ? undefined : !(body.active === false || String(body.active).toLowerCase() === 'false'),
      role: ROLES.includes(roleIn) ? roleIn : undefined,
      department: body[ENTERPRISE]?.department,
      externalId: body.externalId,
    };
  }
  function teamFor(orgId, department) {
    const nameT = String(department || '').trim().slice(0, 80);
    if (!nameT) return null;
    const t = db.prepare('SELECT id FROM teams WHERE org_id = ? AND name = ? COLLATE NOCASE').get(orgId, nameT);
    if (t) return t.id;
    return Number(db.prepare('INSERT INTO teams (org_id, name, created_at) VALUES (?,?,?)').run(orgId, nameT, Date.now()).lastInsertRowid);
  }
  const activeAdmins = (orgId) => db.prepare("SELECT COUNT(*) AS n FROM users WHERE org_id = ? AND role = 'admin' AND active = 1").get(orgId).n;

  // Deactivate: no sign-in, sessions ended; links handed to the team's manager when there is one.
  function deactivate(req, u) {
    if (!u.active) return;
    if (u.role === 'admin' && activeAdmins(u.org_id) <= 1) throw Object.assign(new Error('The last admin cannot be deactivated'), { status: 400 });
    const mgr = u.team_id ? db.prepare('SELECT m.id FROM teams t JOIN users m ON m.id = t.manager_id WHERE t.id = ? AND m.active = 1 AND m.id <> ?').get(u.team_id, u.id) : null;
    const now = Date.now();
    db.exec('BEGIN');
    try {
      db.prepare('UPDATE users SET active = 0, deactivated_at = ?, updated_at = ? WHERE id = ?').run(now, now, u.id);
      db.prepare('DELETE FROM auth_sessions WHERE user_id = ?').run(u.id);
      db.prepare('UPDATE teams SET manager_id = NULL WHERE manager_id = ?').run(u.id);
      let links = 0, rooms = 0;
      if (mgr) {
        links = db.prepare('UPDATE share_links SET created_by = ? WHERE created_by = ?').run(mgr.id, u.id).changes;
        rooms = db.prepare('UPDATE data_rooms SET created_by = ? WHERE created_by = ?').run(mgr.id, u.id).changes;
      }
      db.exec('COMMIT');
      audit.log(req, 'user.deactivate', 'user', u.id, { email: u.email, by: 'scim', transferTo: mgr ? mgr.id : null, links, rooms }, who(req));
    } catch (err) { db.exec('ROLLBACK'); throw err; }
  }
  function apply(req, u, f) {
    const sets = [], vals = [];
    const set = (col, v) => { sets.push(`${col} = ?`); vals.push(v); };
    if (f.email && f.email !== u.email) {
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(f.email)) throw Object.assign(new Error('userName must be an email address'), { status: 400 });
      if (db.prepare('SELECT 1 FROM users WHERE email = ? AND id <> ?').get(f.email, u.id)) throw Object.assign(new Error('That email is already used'), { status: 409, scimType: 'uniqueness' });
      set('email', f.email);
    }
    if (f.name && f.name !== u.name) set('name', f.name);
    if (f.title !== undefined) set('title', f.title);
    if (f.role && f.role !== u.role) {
      if (u.role === 'admin' && activeAdmins(u.org_id) <= 1) throw Object.assign(new Error('The last admin cannot be demoted'), { status: 400 });
      set('role', f.role);
    }
    if (f.department !== undefined) set('team_id', f.department ? teamFor(u.org_id, f.department) : null);
    if (f.externalId !== undefined) set('scim_external_id', f.externalId ? String(f.externalId).slice(0, 200) : null);
    if (sets.length) { set('updated_at', Date.now()); db.prepare(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`).run(...vals, u.id); }
    if (f.active === false) deactivate(req, userIn(req, u.id));
    if (f.active === true && !u.active) {
      db.prepare('UPDATE users SET active = 1, deactivated_at = NULL, updated_at = ? WHERE id = ?').run(Date.now(), u.id);
      audit.log(req, 'user.reactivate', 'user', u.id, { email: u.email, by: 'scim' }, who(req));
    }
    if (sets.length) audit.log(req, 'user.update', 'user', u.id, { email: f.email || u.email, by: 'scim', fields: sets.map((x) => x.split(' ')[0]).filter((x) => x !== 'updated_at') }, who(req));
    return userIn(req, u.id);
  }
  const guard = (fn) => (req, res) => { try { fn(req, res); } catch (err) { fail(res, err.status || 500, err.status ? err.message : 'Server error', err.scimType); } };

  // ── Discovery ──
  router.get('/ServiceProviderConfig', (req, res) => send(res, 200, {
    schemas: ['urn:ietf:params:scim:schemas:core:2.0:ServiceProviderConfig'],
    patch: { supported: true }, bulk: { supported: false, maxOperations: 0, maxPayloadSize: 0 }, filter: { supported: true, maxResults: 200 },
    changePassword: { supported: false }, sort: { supported: false }, etag: { supported: false },
    authenticationSchemes: [{ type: 'oauthbearertoken', name: 'Bearer token', description: 'Token from admin › Single sign-on', primary: true }],
  }));
  router.get('/ResourceTypes', (req, res) => send(res, 200, { schemas: [LIST], totalResults: 1, Resources: [{
    schemas: ['urn:ietf:params:scim:schemas:core:2.0:ResourceType'], id: 'User', name: 'User', endpoint: '/Users', schema: USER,
    schemaExtensions: [{ schema: ENTERPRISE, required: false }] }] }));
  router.get('/Schemas', (req, res) => send(res, 200, { schemas: [LIST], totalResults: 2, Resources: [{ id: USER, name: 'User' }, { id: ENTERPRISE, name: 'EnterpriseUser' }] }));

  // ── Users ──
  router.get('/Users', guard((req, res) => {
    const start = Math.max(1, Number(req.query.startIndex) || 1);
    const count = Math.min(200, Math.max(0, req.query.count == null ? 100 : Number(req.query.count) || 0));
    let where = 'org_id = ?';
    const args = [req.org.id];
    const filter = String(req.query.filter || '').trim();
    if (filter) {
      const m = /^(userName|externalId|emails(?:\.value)?|emails\[type eq "work"\]\.value)\s+eq\s+"([^"]*)"$/i.exec(filter);
      if (!m) return fail(res, 400, 'Only "userName eq", "externalId eq" and "emails eq" filters are supported', 'invalidFilter');
      where += /^externalId$/i.test(m[1]) ? ' AND scim_external_id = ?' : ' AND email = ? COLLATE NOCASE';
      args.push(m[2]);
    }
    const total = db.prepare(`SELECT COUNT(*) AS n FROM users WHERE ${where}`).get(...args).n;
    const rows = db.prepare(`SELECT * FROM users WHERE ${where} ORDER BY id LIMIT ? OFFSET ?`).all(...args, count, start - 1);
    send(res, 200, { schemas: [LIST], totalResults: total, startIndex: start, itemsPerPage: rows.length, Resources: rows.map((u) => toScim(req, u)) });
  }));
  router.get('/Users/:id', guard((req, res) => {
    const u = userIn(req, req.params.id);
    if (!u) return fail(res, 404, 'User not found');
    send(res, 200, toScim(req, u));
  }));
  router.post('/Users', guard((req, res) => {
    const f = fields(req.body || {});
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(f.email)) return fail(res, 400, 'userName must be an email address', 'invalidValue');
    if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(f.email)) return fail(res, 409, 'A person with this email already exists', 'uniqueness');
    const now = Date.now();
    const id = Number(db.prepare(`INSERT INTO users (org_id, team_id, name, title, email, password_hash, role, created_at, updated_at, scim_external_id)
      VALUES (?,?,?,?,?,?,?,?,?,?)`).run(req.org.id, f.department ? teamFor(req.org.id, f.department) : null, f.name, f.title || null, f.email, NO_PASSWORD,
      f.role || 'sales', now, now, f.externalId ? String(f.externalId).slice(0, 200) : null).lastInsertRowid);
    audit.log(req, 'user.create', 'user', id, { email: f.email, role: f.role || 'sales', by: 'scim' }, who(req));
    let u = userIn(req, id);
    if (f.active === false) { deactivate(req, u); u = userIn(req, id); }
    res.set('Location', `${base(req)}/Users/${id}`);
    send(res, 201, toScim(req, u));
  }));
  router.put('/Users/:id', guard((req, res) => {
    const u = userIn(req, req.params.id);
    if (!u) return fail(res, 404, 'User not found');
    send(res, 200, toScim(req, apply(req, u, fields(req.body || {}))));
  }));
  router.patch('/Users/:id', guard((req, res) => {
    const u = userIn(req, req.params.id);
    if (!u) return fail(res, 404, 'User not found');
    const ops = Array.isArray(req.body?.Operations) ? req.body.Operations : null;
    if (!ops) return fail(res, 400, `Send a ${PATCH} body with Operations`, 'invalidSyntax');
    // Turn the operations into the same field set as a PUT (only the parts they touch).
    const obj = {};
    const put = (path, value) => {
      const p = String(path || '').replace(/^urn:ietf:params:scim:schemas:core:2\.0:User:/i, '');
      const lower = p.toLowerCase();
      if (lower === 'active') obj.active = value;
      else if (lower === 'username') obj.userName = value;
      else if (lower === 'displayname' || lower === 'name.formatted') obj.displayName = value;
      else if (lower === 'name.givenname') { obj.name = { ...(obj.name || {}), givenName: value }; }
      else if (lower === 'name.familyname') { obj.name = { ...(obj.name || {}), familyName: value }; }
      else if (lower === 'title') obj.title = value;
      else if (lower === 'externalid') obj.externalId = value;
      else if (lower.startsWith('emails')) obj.userName = Array.isArray(value) ? value[0]?.value : value;
      else if (lower === 'roles') obj.roles = Array.isArray(value) ? value : [{ value }];
      else if (lower === `${ENTERPRISE}:department`.toLowerCase()) obj[ENTERPRISE] = { department: value };
    };
    for (const op of ops) {
      const kind = String(op.op || '').toLowerCase();
      if (!['add', 'replace', 'remove'].includes(kind)) return fail(res, 400, `Unsupported op: ${op.op}`, 'invalidSyntax');
      const value = kind === 'remove' ? null : op.value;
      if (op.path) put(op.path, value);
      else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) {
        if (k === 'name' && v && typeof v === 'object') for (const [nk, nv] of Object.entries(v)) put(`name.${nk}`, nv);
        else if (k === ENTERPRISE && v && typeof v === 'object') put(`${ENTERPRISE}:department`, v.department);
        else put(k, v);
      }
    }
    const f = fields({ ...obj, userName: obj.userName });
    if (!obj.userName) delete f.email;
    if (!obj.displayName && !obj.name) delete f.name;
    else if (!obj.displayName && obj.name) {
      const [g, ...r] = String(u.name).split(' ');
      f.name = [obj.name.givenName ?? g, obj.name.familyName ?? r.join(' ')].filter(Boolean).join(' ');
    }
    send(res, 200, toScim(req, apply(req, u, f)));
  }));
  router.delete('/Users/:id', guard((req, res) => {
    const u = userIn(req, req.params.id);
    if (!u) return fail(res, 404, 'User not found');
    deactivate(req, u);
    res.status(204).end();
  }));
  router.use((req, res) => fail(res, 404, 'Not found'));
  return router;
}

module.exports = { createScim, sha };
