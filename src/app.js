const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const express = require('express');
const multer = require('multer');
const { tx } = require('./db');
const {
  hashPassword, verifyPassword, randomToken, createSession, requireAuth, requireAdmin,
} = require('./auth');
const { createAnalytics, scope, visibleCreatorParams } = require('./analytics');
const { createInsights, validTz } = require('./insights');
const { createLimiter } = require('./limits');
const { createMailer } = require('./mailer');
const { refreshPageCount, pdfPageCount } = require('./pdf');
const { createAudit } = require('./audit');
const { createEmailAlerts } = require('./emailAlerts');
const { createReports } = require('./reports');
const { createScim, sha: scimSha } = require('./scim');
const { createSaml } = require('./saml');
const { createCrmSync } = require('./crmsync');
const { createInlineReads } = require('./readPool');
const { createCompanies } = require('./companies');
const { createOfficeConverter, isOffice } = require('./office');
const { locate } = require('./geo');
const { createIntegrations } = require('./integrations');
const { createSso } = require('./sso');
const { createCrm } = require('./crm');
const { requestLogger, errorHandler, healthRoutes, metrics } = require('./ops');
const VERSION = require('../package.json').version;

const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;
const MAX_HEARTBEAT_SECONDS = 30;
const FILE_URL_GRACE = 5 * 60_000; // file URL dies 5 minutes after the visit's last ping
const ROLES = ['admin', 'manager', 'sales'];

// demoLogin: like the Unifiedtree CRM demo, lets people pick a role without a password.
// Only for demo/sample data — never enable it with real customer data.
// trustProxy: only set this when the app really runs behind a reverse proxy (e.g. 1 = one hop).
//   Trusting X-Forwarded-For otherwise lets anyone fake their IP and dodge rate limits.
// mailer: sends verification codes; defaults to SMTP from env, or logs codes to the console.
// cookieSecure: always mark the sign-in cookie HTTPS-only (set COOKIE_SECURE=1 in production).
// officeConverter: turns Word/PowerPoint/Excel into PDF for viewing (LibreOffice; see office.js).
// allowPrivateWebhooks: let webhooks/chat alerts call local addresses (development and tests only).
function createApp({ db, reads: readsOption, uploadDir, demoLogin = false, trustProxy = false, cookieSecure = false, mailer = createMailer(), officeConverter = createOfficeConverter(),
  allowPrivateWebhooks = false, publicUrl = process.env.PUBLIC_URL || '', crm: crmOptions = {} }) {
  fs.mkdirSync(uploadDir, { recursive: true });
  const app = express();
  const analytics = createAnalytics(db);
  const insights = createInsights(db, analytics, { scope, visibleCreatorParams });
  const withFollowUps = (user, viewers) => insights.attachFollowUps(user, viewers);
  const auth = requireAuth(db);
  const limits = createLimiter();
  const pageCounts = new Map(); // docId -> promise of the background page count (lets tests wait for it)
  app.locals.pageCounts = pageCounts;
  const previews = new Map(); // docId -> promise of the background Office conversion (lets tests wait)
  app.locals.previews = previews;
  const audit = createAudit(db);
  const saml = createSaml({ db });
  const emailAlerts = createEmailAlerts({ db, mailer, limits, analytics, insights });
  app.locals.emailAlerts = emailAlerts;
  const companies = createCompanies({ analytics, insights });
  // Heavy reports run on worker threads when the server passes a pool (see readPool.js).
  const reads = readsOption || createInlineReads(createReports({ analytics, insights, companies }));
  app.locals.reads = reads;
  const report = (fn) => (req, res, next) => Promise.resolve().then(() => fn(req, res)).catch(next);
  const integrations = createIntegrations({ db, allowPrivate: allowPrivateWebhooks, publicUrl });
  app.locals.integrations = integrations;
  const sso = createSso({ db });
  const crm = createCrm({ db, analytics, insights });
  const baseUrl = (req) => (publicUrl ? publicUrl.replace(/\/$/, '') : `${req.protocol}://${req.get('host')}`);
  const MIN = 60_000;

  app.set('trust proxy', trustProxy);
  app.disable('x-powered-by');
  app.use(requestLogger());
  const monitor = metrics({ db, dbFile: db.location?.() || '', reads: { stats: () => app.locals.reads?.stats() } });
  app.use(monitor.middleware);
  app.get('/metrics', monitor.handler);
  healthRoutes(app, { db, uploadDir, version: VERSION });

  // Safety headers on every response.
  app.use((req, res, next) => {
    res.set('X-Content-Type-Options', 'nosniff');
    // Viewer file URLs carry a session key: never leak them to other sites through the Referer header.
    res.set('Referrer-Policy', 'no-referrer');
    // Nobody else may put our pages in a frame (stops click-jacking of the share and sign-in screens).
    res.set('Content-Security-Policy', "frame-ancestors 'self'");
    res.set('X-Frame-Options', 'SAMEORIGIN');
    if (req.secure) res.set('Strict-Transport-Security', 'max-age=15552000; includeSubDomains');
    next();
  });
  app.use(express.json({ limit: '100kb' }));
  app.use('/scim/v2', (req, res, next) => { if (req.method !== 'GET') res.on('finish', () => app.locals.reads?.changed()); next(); },
    createScim({ db, audit, limits, publicUrl: () => publicUrl }));
  app.use('/api', (req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD' && !req.path.startsWith('/public/')) {
      app.locals.reads?.changed();
      res.on('finish', () => app.locals.reads?.changed()); // and again once the change is saved
    }
    next();
  });
  app.use(express.text({ type: 'text/plain', limit: '10kb' })); // sendBeacon payloads

  const upload = multer({
    storage: multer.diskStorage({
      destination: uploadDir,
      filename: (_req, _file, cb) => cb(null, randomToken(18)),
    }),
    limits: { fileSize: MAX_UPLOAD_BYTES },
  });

  const bad = (res, msg, code = 400, extra = {}) => res.status(code).json({ error: msg, ...extra });
  const email = (s) => (typeof s === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s.trim()) ? s.trim().toLowerCase() : null);

  // "a@b.com, @acme.com\nglobex.com" -> ['a@b.com', 'acme.com', 'globex.com']
  const parseList = (text) => String(text || '').split(/[\s,;]+/).map((x) => x.trim().toLowerCase().replace(/^@/, '')).filter(Boolean).slice(0, 200);
  const listText = (text) => { const l = parseList(text); return l.length ? l.join('\n') : null; };
  const inList = (mail, text) => {
    const list = parseList(text);
    const domain = mail.split('@')[1];
    return list.some((e) => (e.includes('@') ? e === mail : domain === e || domain.endsWith(`.${e}`)));
  };

  // In-app alerts for the person who shared the link.
  const addNotification = db.prepare(`INSERT INTO notifications (user_id, type, title, body, link_id, document_id, room_id, created_at) VALUES (?,?,?,?,?,?,?,?)`);
  // viewerEmail: the person who did it (not the link's recipient), when known.
  function notify(link, type, title, body, documentId, viewerEmail) {
    // The sharer's own alerts (bell, email, Slack/Teams) follow their per-link setting; company
    // integrations (webhooks, CRM sync) always get the event.
    const personal = !!link.notify || ['blocked', 'locked', 'busy', 'question', 'screenshot'].includes(type);
    if (personal) {
      addNotification.run(link.created_by, type, title.slice(0, 300), body ? String(body).slice(0, 500) : null, link.id,
        documentId || link.document_id || null, link.room_id || null, Date.now());
      emailAlerts.onAlert(link.created_by, { type, title, body }); // instant email, if the person chose that
    }
    integrations.onAlert(link, type, title, body, { documentId, personal, viewer: viewerEmail ? { email: String(viewerEmail).toLowerCase() } : null });
  }
  // The email inside an alert identity ("jonas@x.com", "Jonas (jonas@x.com)"); none for anonymous visitors.
  const emailIn = (identity) => (String(identity || '').startsWith('anon:') ? null : (/[^\s()<>]+@[^\s()<>]+\.[^\s()<>]+/.exec(String(identity || '')) || [null])[0]);
  const who = (mail, name) => (name && mail ? `${name} (${mail})` : name || mail || 'An anonymous visitor');

  // Alerts that strangers can trigger (opens, blocked emails) are de-duplicated and capped, so
  // nobody can flood a rep's alerts by scripting the public link.
  //   - the same viewer on the same link: at most one alert of each kind per 30 minutes
  //   - per link: at most 10 such alerts an hour, then one "unusual activity" alert
  function visitorAlert(link, type, title, body, identity, documentId) {
    if (!limits.take(`alert:${link.id}:${identity}:${type}`, 1, 30 * MIN)) return;
    if (!limits.take(`alerts:${link.id}`, 10, 60 * MIN)) {
      if (limits.take(`busy:${link.id}`, 1, 60 * MIN)) {
        notify(link, 'busy', `Unusually many opens of “${link.title}”`,
          `More than 10 new viewers in the last hour on link “${link.label || 'Untitled'}”. If you didn't expect this, disable the link.`);
      }
      return;
    }
    notify(link, type, title, body, documentId, emailIn(identity));
  }

  // Link passcodes: 10 wrong tries per link+IP per 10 minutes, and 50 per link per hour from
  // ALL addresses together (so spreading guesses over many IPs doesn't help).
  const PASS_IP = [10, 10 * MIN], PASS_LINK = [50, 60 * MIN];
  function tooManyAttempts(link, ip) {
    return limits.count(`pw:${link.id}:${ip}`, PASS_IP[1]) >= PASS_IP[0] || limits.count(`pw:${link.id}`, PASS_LINK[1]) >= PASS_LINK[0];
  }
  function recordFailure(link, ip) {
    limits.add(`pw:${link.id}:${ip}`, PASS_IP[1]);
    if (limits.add(`pw:${link.id}`, PASS_LINK[1]) === PASS_LINK[0]) {
      notify(link, 'locked', `“${link.title}” was locked after many wrong passcodes`,
        `${PASS_LINK[0]} wrong passcodes in an hour on link “${link.label || 'Untitled'}”. It unlocks by itself within the hour; disable the link if this wasn't your recipient.`);
    }
  }

  // Staff login: 5 wrong passwords per account per 15 minutes, 30 per IP per 15 minutes.
  const LOGIN_USER = [5, 15 * MIN], LOGIN_IP = [30, 15 * MIN];
  const loginBlocked = (mail, ip) => limits.count(`login:${mail}`, LOGIN_USER[1]) >= LOGIN_USER[0] || limits.count(`loginip:${ip}`, LOGIN_IP[1]) >= LOGIN_IP[0];

  // Public opens: 20 per link per IP per 10 minutes, 300 per link per hour.
  const OPEN_IP = [20, 10 * MIN], OPEN_LINK = [300, 60 * MIN];
  const tooManyOpens = (link, ip) => !limits.take(`open:${link.id}:${ip}`, OPEN_IP[0], OPEN_IP[1]) || !limits.take(`open:${link.id}`, OPEN_LINK[0], OPEN_LINK[1]);

  // ───────────────────────────── Auth ─────────────────────────────

  app.post('/api/auth/register-org', (req, res) => {
    const { orgName, name, password } = req.body || {};
    const mail = email(req.body?.email);
    if (!orgName || !name || !mail || !password || password.length < 8)
      return bad(res, 'Organization, name, valid email and a password of 8+ characters are required');
    if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(mail)) return bad(res, 'Email already registered', 409);
    const userId = tx(db, () => {
      const org = db.prepare('INSERT INTO organizations (name, created_at) VALUES (?,?)').run(orgName, Date.now());
      return db.prepare('INSERT INTO users (org_id, name, email, password_hash, role, created_at) VALUES (?,?,?,?,?,?)')
        .run(org.lastInsertRowid, name, mail, hashPassword(password), 'admin', Date.now()).lastInsertRowid;
    });
    const token = createSession(db, userId);
    setSessionCookie(req, res, token, cookieSecure);
    res.status(201).json({ token });
  });

  app.post('/api/auth/login', (req, res) => {
    const mail = email(req.body?.email);
    // Checked before the password, so a locked account can't be probed even with the right one.
    if (loginBlocked(mail || '-', req.ip)) {
      return bad(res, 'Too many failed sign-ins. Wait 15 minutes and try again.', 429);
    }
    const user = mail && db.prepare('SELECT id, password_hash FROM users WHERE email = ? AND active = 1').get(mail);
    if (!user || !verifyPassword(String(req.body?.password || ''), user.password_hash)) {
      limits.add(`login:${mail || '-'}`, LOGIN_USER[1]);
      limits.add(`loginip:${req.ip}`, LOGIN_IP[1]);
      const known = mail && db.prepare('SELECT id, org_id FROM users WHERE email = ?').get(mail);
      if (known) audit.log(req, 'auth.login_failed', 'user', known.id, null, { orgId: known.org_id, userId: known.id });
      return bad(res, 'Wrong email or password', 401);
    }
    limits.reset(`login:${mail}`);
    const full = db.prepare('SELECT id, org_id, email, role FROM users WHERE id = ?').get(user.id);
    if (sso.passwordBlocked(full)) return bad(res, 'Your company signs in with single sign-on. Use "Sign in with SSO".', 403, { sso: true });
    audit.log(req, 'auth.login', 'user', user.id, null, { orgId: db.prepare('SELECT org_id FROM users WHERE id = ?').get(user.id).org_id, userId: user.id });
    const token = createSession(db, user.id);
    setSessionCookie(req, res, token, cookieSecure);
    res.json({ token });
  });

  app.get('/api/auth/demo-users', (_req, res) => {
    if (!demoLogin) return res.json([]);
    res.json(db.prepare(`SELECT u.name, u.email, u.role, u.title, t.name AS team_name FROM users u
      LEFT JOIN teams t ON t.id = u.team_id
      WHERE u.active = 1
      ORDER BY CASE u.role WHEN 'admin' THEN 0 WHEN 'manager' THEN 1 ELSE 2 END, u.id`).all());
  });

  app.post('/api/auth/demo-login', (req, res) => {
    if (!demoLogin) return bad(res, 'Demo sign-in is turned off', 403);
    const mail = email(req.body?.email);
    const user = mail && db.prepare('SELECT id FROM users WHERE email = ? AND active = 1').get(mail);
    if (!user) return bad(res, 'No demo user with that email', 404);
    const token = createSession(db, user.id);
    setSessionCookie(req, res, token, cookieSecure);
    res.json({ token });
  });

  app.get('/api/auth/config', (_req, res) => res.json({ demoLogin }));

  app.post('/api/auth/logout', auth, (req, res) => {
    db.prepare('DELETE FROM auth_sessions WHERE token = ?').run(req.authToken);
    audit.log(req, 'auth.logout', 'user', req.user.id);
    res.clearCookie('ut_session');
    res.json({ ok: true });
  });

  app.get('/api/me', auth, (req, res) => res.json(req.user));

  // ───────────────────────────── Team (admin) ─────────────────────────────

  app.get('/api/users', auth, requireAdmin, (req, res) => {
    res.json(db.prepare(`SELECT u.id, u.name, u.email, u.role, u.title, u.team_id, t.name AS team_name, u.created_at, u.active, u.deactivated_at,
        (SELECT COUNT(*) FROM share_links l WHERE l.created_by = u.id AND l.revoked_at IS NULL) AS live_links,
        (SELECT COUNT(*) FROM data_rooms r WHERE r.created_by = u.id AND r.archived_at IS NULL) AS rooms
      FROM users u LEFT JOIN teams t ON t.id = u.team_id WHERE u.org_id = ?
      ORDER BY u.active DESC, CASE u.role WHEN 'admin' THEN 0 WHEN 'manager' THEN 1 ELSE 2 END, u.name`).all(req.user.org_id));
  });

  const orgUser = (req, id) => db.prepare('SELECT * FROM users WHERE id = ? AND org_id = ?').get(Number(id) || 0, req.user.org_id);
  const activeAdmins = (orgId) => db.prepare("SELECT COUNT(*) AS n FROM users WHERE org_id = ? AND role = 'admin' AND active = 1").get(orgId).n;

  // Edit a person: name, job title, role, team.
  app.patch('/api/users/:id', auth, requireAdmin, (req, res) => {
    const u = orgUser(req, req.params.id);
    if (!u) return bad(res, 'Person not found', 404);
    const role = req.body?.role !== undefined ? (ROLES.includes(req.body.role) ? req.body.role : null) : u.role;
    if (!role) return bad(res, 'Unknown role');
    if (u.role === 'admin' && role !== 'admin' && u.active && activeAdmins(u.org_id) <= 1) return bad(res, 'Keep at least one admin');
    let teamId = u.team_id;
    if (req.body?.teamId !== undefined) {
      teamId = req.body.teamId ? Number(req.body.teamId) : null;
      if (teamId && !db.prepare('SELECT 1 FROM teams WHERE id = ? AND org_id = ?').get(teamId, u.org_id)) return bad(res, 'Team not found', 404);
    }
    const name = req.body?.name !== undefined ? String(req.body.name).trim().slice(0, 120) : u.name;
    if (!name) return bad(res, 'Name is required');
    const title = req.body?.title !== undefined ? (String(req.body.title).trim().slice(0, 120) || null) : u.title;
    tx(db, () => {
      db.prepare('UPDATE users SET name = ?, title = ?, role = ?, team_id = ? WHERE id = ?').run(name, title, role, teamId, u.id);
      // Someone who is no longer a manager can't lead a team.
      if (role !== 'manager') db.prepare('UPDATE teams SET manager_id = NULL WHERE manager_id = ?').run(u.id);
      // A manager moved into a team without a manager leads it.
      if (role === 'manager' && teamId) db.prepare('UPDATE teams SET manager_id = ? WHERE id = ? AND manager_id IS NULL').run(u.id, teamId);
    });
    audit.log(req, 'user.update', 'user', u.id, { name, title, role, teamId, previousRole: u.role });
    res.json({ ok: true });
  });

  // Deactivate someone who left: they can no longer sign in (existing sign-ins end now).
  // Optionally hand their share links and data rooms to a colleague (so alerts and follow-ups go
  // to someone who is still here), or disable their links altogether.
  app.post('/api/users/:id/deactivate', auth, requireAdmin, (req, res) => {
    const u = orgUser(req, req.params.id);
    if (!u) return bad(res, 'Person not found', 404);
    if (u.id === req.user.id) return bad(res, "You can't deactivate yourself");
    if (!u.active) return bad(res, 'Already deactivated');
    if (u.role === 'admin' && activeAdmins(u.org_id) <= 1) return bad(res, 'Keep at least one admin');
    let to = null;
    if (req.body?.transferTo) {
      to = orgUser(req, req.body.transferTo);
      if (!to || !to.active || to.id === u.id) return bad(res, 'Choose an active colleague to hand the links to');
    }
    const nowMs = Date.now();
    const moved = tx(db, () => {
      db.prepare('UPDATE users SET active = 0, deactivated_at = ? WHERE id = ?').run(nowMs, u.id);
      db.prepare('DELETE FROM auth_sessions WHERE user_id = ?').run(u.id);
      db.prepare('UPDATE teams SET manager_id = ? WHERE manager_id = ?').run(to && to.role === 'manager' ? to.id : null, u.id);
      // Disable first (only THEIR links), then hand over - never touching the colleague's own links.
      let disabled = 0, links = 0, rooms = 0;
      if (req.body?.disableLinks) {
        disabled = db.prepare('UPDATE share_links SET revoked_at = ? WHERE created_by = ? AND revoked_at IS NULL').run(nowMs, u.id).changes;
      }
      if (to) {
        links = db.prepare('UPDATE share_links SET created_by = ? WHERE created_by = ?').run(to.id, u.id).changes;
        rooms = db.prepare('UPDATE data_rooms SET created_by = ? WHERE created_by = ?').run(to.id, u.id).changes;
      }
      return { links, rooms, disabled };
    });
    audit.log(req, 'user.deactivate', 'user', u.id, { email: u.email, transferTo: to ? to.id : null, ...moved });
    res.json({ ok: true, ...moved });
  });

  app.post('/api/users/:id/reactivate', auth, requireAdmin, (req, res) => {
    const u = orgUser(req, req.params.id);
    if (!u) return bad(res, 'Person not found', 404);
    db.prepare('UPDATE users SET active = 1, deactivated_at = NULL WHERE id = ?').run(u.id);
    audit.log(req, 'user.reactivate', 'user', u.id, { email: u.email });
    res.json({ ok: true });
  });

  app.post('/api/users', auth, requireAdmin, (req, res) => {
    const { name, password, title } = req.body || {};
    const mail = email(req.body?.email);
    const role = ROLES.includes(req.body?.role) ? req.body.role : 'sales';
    if (!name || !mail || !password || password.length < 8)
      return bad(res, 'Name, valid email and a password of 8+ characters are required');
    if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(mail)) return bad(res, 'Email already registered', 409);
    const team = req.body?.teamId ? db.prepare('SELECT * FROM teams WHERE id = ? AND org_id = ?').get(Number(req.body.teamId), req.user.org_id) : null;
    if (req.body?.teamId && !team) return bad(res, 'Team not found', 404);
    const id = tx(db, () => {
      const r = db.prepare('INSERT INTO users (org_id, team_id, name, title, email, password_hash, role, created_at) VALUES (?,?,?,?,?,?,?,?)')
        .run(req.user.org_id, team ? team.id : null, name, title || null, mail, hashPassword(password), role, Date.now());
      // A manager added to a team without a manager becomes its manager.
      if (team && role === 'manager' && !team.manager_id) db.prepare('UPDATE teams SET manager_id = ? WHERE id = ?').run(r.lastInsertRowid, team.id);
      return Number(r.lastInsertRowid);
    });
    audit.log(req, 'user.create', 'user', id, { email: mail, role });
    res.status(201).json({ id, name, email: mail, role });
  });

  app.get('/api/teams', auth, (req, res) => {
    res.json(db.prepare(`SELECT t.id, t.name, t.manager_id, m.name AS manager_name,
        (SELECT COUNT(*) FROM users x WHERE x.team_id = t.id) AS members
      FROM teams t LEFT JOIN users m ON m.id = t.manager_id WHERE t.org_id = ? ORDER BY t.name`).all(req.user.org_id));
  });

  app.post('/api/teams', auth, requireAdmin, (req, res) => {
    const name = String(req.body?.name || '').trim();
    if (!name) return bad(res, 'Team name is required');
    let managerId = null;
    if (req.body?.managerId) {
      const m = db.prepare("SELECT id FROM users WHERE id = ? AND org_id = ? AND role = 'manager'").get(Number(req.body.managerId), req.user.org_id);
      if (!m) return bad(res, 'Manager not found');
      managerId = m.id;
    }
    const r = db.prepare('INSERT INTO teams (org_id, name, manager_id, created_at) VALUES (?,?,?,?)').run(req.user.org_id, name, managerId, Date.now());
    if (managerId) db.prepare('UPDATE users SET team_id = ? WHERE id = ?').run(r.lastInsertRowid, managerId);
    audit.log(req, 'team.create', 'team', r.lastInsertRowid, { name });
    res.status(201).json({ id: Number(r.lastInsertRowid), name });
  });

  // ───────────────────────────── Documents ─────────────────────────────

  app.get('/api/documents', auth, report(async (req, res) => res.json(await reads.run('documents', req.user))));
  // Views per day (last 14 days) per document, for the sparkline on document cards.
  app.get('/api/documents/activity', auth, report(async (req, res) => res.json(await reads.run('documentActivity', req.user))));

  app.post('/api/documents', auth, (req, res) => {
    upload.single('file')(req, res, (err) => {
      if (err) return bad(res, err.code === 'LIMIT_FILE_SIZE' ? 'File is larger than 50 MB' : err.message);
      if (!req.file) return bad(res, 'Choose a file to upload');
      const title = (req.body.title || '').trim() || req.file.originalname;
      const r = db.prepare(`INSERT INTO documents
        (org_id, uploaded_by, title, original_name, mime_type, size_bytes, storage_name, created_at)
        VALUES (?,?,?,?,?,?,?,?)`).run(
        req.user.org_id, req.user.id, title, req.file.originalname,
        req.file.mimetype || 'application/octet-stream', req.file.size, req.file.filename, Date.now());
      const id = Number(r.lastInsertRowid);
      pageCounts.set(id, refreshPageCount(db, uploadDir, id)); // counted on the server, in the background
      if (isOffice(req.file.originalname)) startPreview(id);   // Word/PowerPoint/Excel -> PDF for viewing
      audit.log(req, 'document.upload', 'document', id, { title, file: req.file.originalname, size: req.file.size });
      res.status(201).json({ id, title });
    });
  });

  // Bulk upload: up to 25 files at once, each becomes its own document (title = file name).
  // With roomId (and an optional folder) they are also added to that data room.
  const BULK_MAX = 25;
  app.post('/api/documents/bulk', auth, (req, res) => {
    upload.array('files', BULK_MAX)(req, res, (err) => {
      const files = req.files || [];
      const discard = () => { for (const f of files) fs.rm(f.path, { force: true }, () => {}); };
      if (err) {
        discard();
        return bad(res, err.code === 'LIMIT_FILE_SIZE' ? 'One of the files is larger than 50 MB' : err.code === 'LIMIT_UNEXPECTED_FILE' ? `Upload at most ${BULK_MAX} files at a time` : err.message);
      }
      if (!files.length) return bad(res, 'Choose at least one file');
      let room = null;
      if (req.body.roomId) {
        room = analytics.roomFor(req.user, req.body.roomId);
        if (!room || room.archived_at) { discard(); return bad(res, 'Data room not found', 404); }
      }
      const folder = room ? cleanFolder(req.body.folder) : null;
      const made = [];
      tx(db, () => {
        for (const f of files) {
          const title = f.originalname.replace(/\.[^.]+$/, '').replace(/[_]+/g, ' ').trim() || f.originalname;
          const r = db.prepare(`INSERT INTO documents (org_id, uploaded_by, title, original_name, mime_type, size_bytes, storage_name, created_at)
            VALUES (?,?,?,?,?,?,?,?)`).run(req.user.org_id, req.user.id, title, f.originalname, f.mimetype || 'application/octet-stream', f.size, f.filename, Date.now());
          const id = Number(r.lastInsertRowid);
          if (room) addItem(req.user, room.id, id, folder);
          made.push({ id, title, file: f.originalname });
        }
      });
      for (const d of made) {
        pageCounts.set(d.id, refreshPageCount(db, uploadDir, d.id));
        if (isOffice(d.file)) startPreview(d.id);
      }
      if (room) db.prepare('UPDATE data_rooms SET updated_at = ? WHERE id = ?').run(Date.now(), room.id);
      audit.log(req, 'document.upload', 'document', made[0].id, { files: made.length, titles: made.map((d) => d.title).join(', ').slice(0, 300), room: room ? room.name : null, folder });
      res.status(201).json({ documents: made, room: room ? { id: room.id, folder } : null });
    });
  });

  // Uploader or admin can remove a document; all its links stop working.
  app.delete('/api/documents/:id', auth, (req, res) => {
    const doc = db.prepare('SELECT * FROM documents WHERE id = ? AND org_id = ? AND deleted_at IS NULL').get(req.params.id, req.user.org_id);
    if (!doc) return bad(res, 'Document not found', 404);
    if (req.user.role !== 'admin' && doc.uploaded_by !== req.user.id) return bad(res, 'Only the uploader or an admin can delete this', 403);
    db.prepare('UPDATE documents SET deleted_at = ? WHERE id = ?').run(Date.now(), doc.id);
    audit.log(req, 'document.delete', 'document', doc.id, { title: doc.title });
    res.json({ ok: true });
  });

  // Replace the file with a new version. Existing links keep working and now show the new file.
  app.post('/api/documents/:id/versions', auth, (req, res) => {
    const doc = db.prepare('SELECT * FROM documents WHERE id = ? AND org_id = ? AND deleted_at IS NULL').get(req.params.id, req.user.org_id);
    if (!doc) return bad(res, 'Document not found', 404);
    if (req.user.role === 'sales' && doc.uploaded_by !== req.user.id) return bad(res, 'Only the uploader, a manager or an admin can upload a new version', 403);
    upload.single('file')(req, res, (err) => {
      if (err) return bad(res, err.code === 'LIMIT_FILE_SIZE' ? 'File is larger than 50 MB' : err.message);
      if (!req.file) return bad(res, 'Choose a file to upload');
      const nowMs = Date.now();
      tx(db, () => {
        db.prepare(`INSERT INTO document_versions (document_id, version, original_name, mime_type, size_bytes, storage_name, uploaded_by, created_at)
          VALUES (?,?,?,?,?,?,?,?)`).run(doc.id, doc.version || 1, doc.original_name, doc.mime_type, doc.size_bytes, doc.storage_name, doc.uploaded_by, doc.updated_at || doc.created_at);
        db.prepare(`UPDATE documents SET version = ?, original_name = ?, mime_type = ?, size_bytes = ?, storage_name = ?,
          page_count = NULL, updated_at = ? WHERE id = ?`).run((doc.version || 1) + 1, req.file.originalname,
          req.file.mimetype || 'application/octet-stream', req.file.size, req.file.filename, nowMs, doc.id);
      });
      pageCounts.set(doc.id, refreshPageCount(db, uploadDir, doc.id));
      db.prepare('UPDATE documents SET preview_name = NULL, preview_status = NULL, preview_error = NULL WHERE id = ?').run(doc.id);
      if (isOffice(req.file.originalname)) startPreview(doc.id);
      audit.log(req, 'document.version', 'document', doc.id, { version: (doc.version || 1) + 1, file: req.file.originalname });
      res.status(201).json({ id: doc.id, version: (doc.version || 1) + 1 });
    });
  });

  // Office -> PDF conversion in the background. Status: pending -> ready | failed, or
  // "unavailable" when LibreOffice isn't installed (the file can still be downloaded).
  function startPreview(docId) {
    const doc = db.prepare('SELECT id, storage_name, original_name, version FROM documents WHERE id = ?').get(docId);
    if (!doc) return;
    if (!officeConverter.available) {
      db.prepare("UPDATE documents SET preview_status = 'unavailable', preview_error = ? WHERE id = ?")
        .run('Install LibreOffice on the server to preview Word, PowerPoint and Excel files.', doc.id);
      return;
    }
    db.prepare("UPDATE documents SET preview_status = 'pending', preview_error = NULL WHERE id = ?").run(doc.id);
    const job = (async () => {
      try {
        const pdf = await officeConverter.convert(path.join(uploadDir, doc.storage_name), doc.original_name);
        const name = randomToken(18);
        fs.renameSync(pdf, path.join(uploadDir, name));
        const pages = await pdfPageCount(path.join(uploadDir, name));
        // Only if the file wasn't replaced meanwhile.
        db.prepare("UPDATE documents SET preview_name = ?, preview_status = 'ready', page_count = ? WHERE id = ? AND version = ?")
          .run(name, pages, doc.id, doc.version);
      } catch (err) {
        db.prepare("UPDATE documents SET preview_status = 'failed', preview_error = ? WHERE id = ? AND version = ?")
          .run(String(err.message || err).slice(0, 300), doc.id, doc.version);
      }
    })();
    previews.set(doc.id, job);
  }

  // Internal preview for signed-in org members (not tracked).
  app.get('/api/documents/:id/file', auth, (req, res) => {
    const doc = db.prepare('SELECT * FROM documents WHERE id = ? AND org_id = ? AND deleted_at IS NULL').get(req.params.id, req.user.org_id);
    if (!doc) return bad(res, 'Document not found', 404);
    sendDoc(res, doc, false);
  });

  // ───────────────────────────── Share links ─────────────────────────────

  app.get('/api/links', auth, report(async (req, res) => res.json(await reads.run('links', req.user, { documentId: req.query.documentId, sharedBy: req.query.sharedBy, teamId: req.query.teamId }))));

  // ── Detail views (all scoped own/team/all) ──
  // Full picture of one document: viewing now, past viewers, every visit, every link.
  app.get('/api/documents/:id/detail', auth, report(async (req, res) => {
    const d = await reads.run('documentDetail', req.user, req.params.id);
    if (!d) return bad(res, 'Document not found', 404);
    d.questions = listQuestions(req.user, { documentId: d.document.id });
    res.json(d);
  }));

  // Everyone who viewed, grouped by person. Filters: documentId, linkId, sharedBy.
  app.get('/api/viewers', auth, report(async (req, res) => {
    const f = { documentId: req.query.documentId, linkId: req.query.linkId, sharedBy: req.query.sharedBy, teamId: req.query.teamId };
    res.json(await reads.run('viewers', req.user, f));
  }));

  // Most engaged viewers (follow-up list) for the dashboard.
  app.get('/api/hot-viewers', auth, report(async (req, res) => res.json(await reads.run('hotViewers', req.user))));

  // Before sharing: has a colleague already shared with this person / company? (org-wide, see insights.js)
  app.get('/api/overlap', auth, (req, res) => res.json(insights.overlap(req.user, { email: req.query.email, company: req.query.company })));

  // Log a follow-up with a viewer (email or anonymous browser key), so the team sees it was handled.
  app.post('/api/followups', auth, (req, res) => {
    const key = String(req.body?.viewerKey || '').trim();
    if (!key) return bad(res, 'Which viewer?');
    insights.logFollowUp(req.user, key, req.body?.note);
    audit.log(req, 'followup.create', 'viewer', null, { viewer: key });
    res.status(201).json({ ok: true });
  });

  // CSV export of visits (same scope as the dashboard). Filters: documentId, linkId.
  app.get('/api/export/visits.csv', auth, (req, res) => {
    const rows = analytics.visits(req.user, { documentId: req.query.documentId, linkId: req.query.linkId, roomId: req.query.roomId, limit: 2000 });
    const cols = ['opened_at', 'viewer', 'company', 'document', 'data_room', 'version', 'link', 'shared_by', 'seconds_on_screen', 'pages_viewed', 'page_count', 'downloaded', 'forwarded', 'location', 'device'];
    const cell = (v) => {
      let s = String(v ?? '');
      if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // stop spreadsheet formula injection
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const lines = [cols.join(',')].concat(rows.map((v) => [
      new Date(v.started_at).toISOString(), v.viewer_email || `anonymous ${v.visitor_id.slice(0, 8)}`, v.recipient_company,
      v.document_title, v.room_name, v.doc_version, v.label, v.created_by_name, v.active_seconds, v.pages_viewed, v.page_count,
      v.downloaded_at ? 'yes' : 'no', v.forwarded ? 'yes' : 'no', [v.city, v.country].filter(Boolean).join(', '), v.user_agent,
    ].map(cell).join(',')));
    audit.log(req, 'export.visits_csv', null, null, { rows: rows.length, documentId: req.query.documentId || null, linkId: req.query.linkId || null, roomId: req.query.roomId || null });
    res.set('Content-Type', 'text/csv; charset=utf-8');
    res.set('Content-Disposition', `attachment; filename="document-visits-${new Date().toISOString().slice(0, 10)}.csv"`);
    res.send(`﻿${lines.join('\r\n')}`);
  });

  // ── Notifications ──
  app.get('/api/notifications', auth, (req, res) => {
    const items = db.prepare(`SELECT n.*, d.title AS document_title FROM notifications n LEFT JOIN documents d ON d.id = n.document_id
      WHERE n.user_id = ? ORDER BY n.created_at DESC LIMIT 40`).all(req.user.id);
    const unread = db.prepare('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL').get(req.user.id).n;
    res.json({ unread, items, openQuestions: openQuestionCount(req.user) });
  });
  app.post('/api/notifications/read', auth, (req, res) => {
    db.prepare('UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL').run(Date.now(), req.user.id);
    res.json({ ok: true });
  });

  // Creates a share link for ONE document (documentId) or for a DATA ROOM (roomId).
  app.post('/api/links', auth, (req, res) => createLink(req, res));

  // ── Link presets: saved share settings. Your own, plus the company's shared ones (made by admins). ──
  const PRESET_KEYS = { requireName: 'bool', notify: 'bool', allowDownload: 'bool', screenshotProtect: 'bool', watermark: 'bool', allowQuestions: 'bool',
    verifyEmail: 'bool', expiresInDays: 'days', ndaText: 'text', allowList: 'text', blockList: 'text' };
  function cleanPreset(input) {
    const out = {};
    for (const [k, type] of Object.entries(PRESET_KEYS)) {
      if (!(k in (input || {}))) continue;
      const v = input[k];
      if (type === 'bool') out[k] = v === true;
      else if (type === 'days') out[k] = [1, 7, 30, 90].includes(Number(v)) ? Number(v) : null;
      else out[k] = String(v ?? '').slice(0, 4000);
    }
    return out;
  }
  app.get('/api/link-presets', auth, (req, res) => {
    res.json(db.prepare(`SELECT p.id, p.name, p.settings, p.shared, p.user_id, u.name AS created_by_name, p.created_at
      FROM link_presets p JOIN users u ON u.id = p.user_id
      WHERE p.org_id = ? AND (p.shared = 1 OR p.user_id = ?) ORDER BY p.shared DESC, p.name`).all(req.user.org_id, req.user.id)
      .map((p) => ({ ...p, settings: JSON.parse(p.settings), mine: p.user_id === req.user.id })));
  });
  app.post('/api/link-presets', auth, (req, res) => {
    const name = String(req.body?.name || '').trim().slice(0, 60);
    if (!name) return bad(res, 'Give the preset a name');
    const shared = req.body?.shared === true;
    if (shared && req.user.role !== 'admin') return bad(res, 'Only admins can share presets with the whole company', 403);
    const settings = cleanPreset(req.body?.settings);
    if (!Object.keys(settings).length) return bad(res, 'Nothing to save');
    if (db.prepare('SELECT COUNT(*) AS n FROM link_presets WHERE org_id = ? AND user_id = ?').get(req.user.org_id, req.user.id).n >= 50) return bad(res, 'You have 50 presets already. Delete one first.');
    const r = db.prepare('INSERT INTO link_presets (org_id, user_id, name, settings, shared, created_at) VALUES (?,?,?,?,?,?)')
      .run(req.user.org_id, req.user.id, name, JSON.stringify(settings), shared ? 1 : 0, Date.now());
    audit.log(req, 'preset.create', 'preset', r.lastInsertRowid, { name, shared });
    res.status(201).json({ id: Number(r.lastInsertRowid), name, settings, shared });
  });
  app.delete('/api/link-presets/:id', auth, (req, res) => {
    const p = db.prepare('SELECT * FROM link_presets WHERE id = ? AND org_id = ?').get(Number(req.params.id) || 0, req.user.org_id);
    if (!p || (p.user_id !== req.user.id && !(p.shared && req.user.role === 'admin'))) return bad(res, 'Preset not found', 404);
    db.prepare('DELETE FROM link_presets WHERE id = ?').run(p.id);
    audit.log(req, 'preset.delete', 'preset', p.id, { name: p.name });
    res.json({ ok: true });
  });
  function createLink(req, res) {
    const { documentId, roomId, label, recipientCompany, requireEmail, allowDownload, expiresInDays, password, ndaText } = req.body || {};
    let doc = null, room = null;
    if (roomId) {
      room = analytics.roomFor(req.user, roomId);
      if (!room || room.archived_at) return bad(res, 'Data room not found', 404);
      const n = db.prepare('SELECT COUNT(*) AS n FROM data_room_items ri JOIN documents d ON d.id = ri.document_id AND d.deleted_at IS NULL WHERE ri.room_id = ?').get(room.id).n;
      if (!n) return bad(res, 'Add at least one document to the data room before sharing it');
    } else {
      doc = db.prepare('SELECT id FROM documents WHERE id = ? AND org_id = ? AND deleted_at IS NULL').get(Number(documentId) || 0, req.user.org_id);
      if (!doc) return bad(res, 'Document not found', 404);
    }
    const folders = room ? cleanFolders(room.id, req.body?.roomFolders) : { value: null };
    if (folders.error) return bad(res, folders.error);
    const recipient = req.body?.recipientEmail ? email(req.body.recipientEmail) : null;
    if (req.body?.recipientEmail && !recipient) return bad(res, 'Recipient email is not valid');
    if (password && String(password).length < 4) return bad(res, 'Passcode must be at least 4 characters');
    const days = Number(expiresInDays);
    const expiresAt = days > 0 ? Date.now() + days * 86400_000 : null;
    const token = randomToken(12);
    const r = db.prepare(`INSERT INTO share_links
      (org_id, document_id, room_id, created_by, token, label, recipient_company, recipient_email, require_email, allow_download, expires_at, created_at,
       password_hash, allow_list, block_list, nda_text, watermark, notify, verify_email, allow_questions, screenshot_protect, require_name, room_folders)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      req.user.org_id, doc ? doc.id : null, room ? room.id : null, req.user.id, token, (label || '').trim() || null,
      String(recipientCompany || '').trim().slice(0, 200) || null, recipient,
      requireEmail || req.body?.requireName ? 1 : 0, allowDownload ? 1 : 0, expiresAt, Date.now(),
      password ? hashPassword(String(password)) : null, listText(req.body?.allowList), listText(req.body?.blockList),
      String(ndaText || '').trim().slice(0, 4000) || null, req.body?.watermark ? 1 : 0, req.body?.notify === false ? 0 : 1,
      // An allowed list only means something if emails are proven, so verification is on by default with one.
      (req.body?.verifyEmail ?? !!listText(req.body?.allowList)) ? 1 : 0,
      req.body?.allowQuestions === false ? 0 : 1, req.body?.screenshotProtect ? 1 : 0, req.body?.requireName ? 1 : 0, folders.value);
    audit.log(req, 'link.create', 'link', r.lastInsertRowid, { documentId: doc ? doc.id : null, roomId: room ? room.id : null, label: (label || '').trim() || null,
      protections: { passcode: !!password, verifyEmail: !!(req.body?.verifyEmail ?? listText(req.body?.allowList)), nda: !!ndaText, watermark: !!req.body?.watermark, screenshot: !!req.body?.screenshotProtect } });
    integrations.emit(req.user.org_id, 'link.created', { link: { id: Number(r.lastInsertRowid), label: (label || '').trim() || null, recipient_email: recipient,
      recipient_company: String(recipientCompany || '').trim() || null, url: `${baseUrl(req)}/v/${token}` }, document_id: doc ? doc.id : null, room_id: room ? room.id : null,
      shared_by: { id: req.user.id, name: req.user.name, email: req.user.email } });
    res.status(201).json({ id: Number(r.lastInsertRowid), token, url: `/v/${token}` });
  }

  app.get('/api/links/:id', auth, (req, res) => {
    const detail = analytics.linkDetail(req.user, req.params.id);
    if (!detail) return bad(res, 'Link not found', 404); // also hides other employees' links
    res.json(detail);
  });

  // Change what viewers may do on a link that was already sent (applies from their next open).
  const LINK_SWITCHES = { allowDownload: 'allow_download', screenshotProtect: 'screenshot_protect', requireName: 'require_name', requireEmail: 'require_email', watermark: 'watermark', allowQuestions: 'allow_questions' };
  app.patch('/api/links/:id', auth, (req, res) => {
    const s = scope(req.user);
    const link = db.prepare(`SELECT l.id, l.room_id FROM share_links l WHERE l.id = :id AND ${s.sql}`).get({ ...s.params, id: Number(req.params.id) || 0 });
    if (!link) return bad(res, 'Link not found', 404);
    const changes = {};
    if (req.body && 'roomFolders' in req.body) {
      if (!link.room_id) return bad(res, 'Only data room links have folders');
      const f = cleanFolders(link.room_id, req.body.roomFolders);
      if (f.error) return bad(res, f.error);
      changes.room_folders = f.value;
    }
    for (const [k, col] of Object.entries(LINK_SWITCHES)) if (typeof req.body?.[k] === 'boolean') changes[col] = req.body[k] ? 1 : 0;
    if (changes.require_name === 1) changes.require_email = 1; // a name always comes with an email
    if (changes.require_email === 0) changes.require_name = 0;
    if (!Object.keys(changes).length) return bad(res, 'Nothing to change');
    db.prepare(`UPDATE share_links SET ${Object.keys(changes).map((c) => `${c} = ?`).join(', ')} WHERE id = ?`).run(...Object.values(changes), link.id);
    audit.log(req, 'link.update', 'link', link.id, changes);
    res.json({ ok: true, ...changes });
  });

  app.post('/api/links/:id/revoke', auth, (req, res) => {
    // Same visibility as the dashboard: own (sales), team (manager), all (admin).
    const s = scope(req.user);
    const link = db.prepare(`SELECT l.id FROM share_links l WHERE l.id = :id AND ${s.sql}`).get({ ...s.params, id: Number(req.params.id) || 0 });
    if (!link) return bad(res, 'Link not found', 404);
    db.prepare('UPDATE share_links SET revoked_at = COALESCE(revoked_at, ?) WHERE id = ?').run(Date.now(), link.id);
    audit.log(req, 'link.revoke', 'link', link.id);
    integrations.emit(req.user.org_id, 'link.revoked', { link: { id: link.id }, by: { id: req.user.id, name: req.user.name, email: req.user.email } });
    res.json({ ok: true });
  });

  // ───────────────────────────── Data rooms ─────────────────────────────
  // A data room is a set of library documents (optionally in folders) shared through one link.
  // Who sees a room follows the CRM rule on its creator: own (sales), team (manager), all (admin).

  app.get('/api/rooms', auth, (req, res) => res.json(analytics.rooms(req.user)));

  app.post('/api/rooms', auth, (req, res) => {
    const name = String(req.body?.name || '').trim().slice(0, 200);
    if (!name) return bad(res, 'Give the data room a name');
    const nowMs = Date.now();
    const id = tx(db, () => {
      const r = db.prepare('INSERT INTO data_rooms (org_id, name, description, created_by, created_at, updated_at) VALUES (?,?,?,?,?,?)')
        .run(req.user.org_id, name, String(req.body?.description || '').trim().slice(0, 2000) || null, req.user.id, nowMs, nowMs);
      const roomId = Number(r.lastInsertRowid);
      for (const docId of Array.isArray(req.body?.documentIds) ? req.body.documentIds : []) addItem(req.user, roomId, docId, null);
      return roomId;
    });
    audit.log(req, 'room.create', 'room', id, { name });
    res.status(201).json({ id, name });
  });

  app.get('/api/rooms/:id', auth, (req, res) => {
    const d = analytics.roomDetail(req.user, req.params.id);
    if (!d) return bad(res, 'Data room not found', 404);
    withFollowUps(req.user, d.viewers);
    res.json(d);
  });

  app.patch('/api/rooms/:id', auth, (req, res) => {
    const room = analytics.roomFor(req.user, req.params.id);
    if (!room) return bad(res, 'Data room not found', 404);
    const name = req.body?.name !== undefined ? String(req.body.name).trim().slice(0, 200) : room.name;
    if (!name) return bad(res, 'Give the data room a name');
    const description = req.body?.description !== undefined ? (String(req.body.description).trim().slice(0, 2000) || null) : room.description;
    db.prepare('UPDATE data_rooms SET name = ?, description = ?, updated_at = ? WHERE id = ?').run(name, description, Date.now(), room.id);
    audit.log(req, 'room.update', 'room', room.id, { name });
    res.json({ ok: true });
  });

  // Archive: every link to the room stops working. Visits stay for reporting.
  app.delete('/api/rooms/:id', auth, (req, res) => {
    const room = analytics.roomFor(req.user, req.params.id);
    if (!room) return bad(res, 'Data room not found', 404);
    db.prepare('UPDATE data_rooms SET archived_at = COALESCE(archived_at, ?) WHERE id = ?').run(Date.now(), room.id);
    audit.log(req, 'room.archive', 'room', room.id, { name: room.name });
    res.json({ ok: true });
  });

  function addItem(user, roomId, documentId, folder) {
    const doc = db.prepare('SELECT id FROM documents WHERE id = ? AND org_id = ? AND deleted_at IS NULL').get(Number(documentId) || 0, user.org_id);
    if (!doc) return false;
    const pos = db.prepare('SELECT COALESCE(MAX(position), 0) + 1 AS p FROM data_room_items WHERE room_id = ?').get(roomId).p;
    db.prepare(`INSERT INTO data_room_items (room_id, document_id, folder, position, added_at) VALUES (?,?,?,?,?)
      ON CONFLICT(room_id, document_id) DO UPDATE SET folder = excluded.folder`).run(roomId, doc.id, folder || null, pos, Date.now());
    return true;
  }
  const cleanFolder = (f) => String(f || '').trim().replace(/\s+/g, ' ').slice(0, 100) || null;

  // Add documents (any library document; everyone can see the whole library) into an optional folder.
  app.post('/api/rooms/:id/items', auth, (req, res) => {
    const room = analytics.roomFor(req.user, req.params.id);
    if (!room || room.archived_at) return bad(res, 'Data room not found', 404);
    const ids = Array.isArray(req.body?.documentIds) ? req.body.documentIds : [req.body?.documentId];
    let added = 0;
    tx(db, () => { for (const id of ids) if (addItem(req.user, room.id, id, cleanFolder(req.body?.folder))) added++; });
    if (!added) return bad(res, 'Document not found', 404);
    db.prepare('UPDATE data_rooms SET updated_at = ? WHERE id = ?').run(Date.now(), room.id);
    audit.log(req, 'room.add_documents', 'room', room.id, { added, folder: cleanFolder(req.body?.folder) });
    res.status(201).json({ added });
  });

  // Move a document to another folder.
  app.patch('/api/rooms/:id/items/:docId', auth, (req, res) => {
    const room = analytics.roomFor(req.user, req.params.id);
    if (!room) return bad(res, 'Data room not found', 404);
    const r = db.prepare('UPDATE data_room_items SET folder = ? WHERE room_id = ? AND document_id = ?').run(cleanFolder(req.body?.folder), room.id, Number(req.params.docId) || 0);
    if (!r.changes) return bad(res, 'Document is not in this room', 404);
    audit.log(req, 'room.move_document', 'room', room.id, { documentId: Number(req.params.docId), folder: cleanFolder(req.body?.folder) });
    res.json({ ok: true });
  });

  app.delete('/api/rooms/:id/items/:docId', auth, (req, res) => {
    const room = analytics.roomFor(req.user, req.params.id);
    if (!room) return bad(res, 'Data room not found', 404);
    db.prepare('DELETE FROM data_room_items WHERE room_id = ? AND document_id = ?').run(room.id, Number(req.params.docId) || 0);
    audit.log(req, 'room.remove_document', 'room', room.id, { documentId: Number(req.params.docId) });
    db.prepare('UPDATE data_rooms SET updated_at = ? WHERE id = ?').run(Date.now(), room.id);
    res.json({ ok: true });
  });

  // ───────────────────────────── Dashboard ─────────────────────────────

  app.get('/api/dashboard', auth, report(async (req, res) => {
    const d = await reads.run('dashboard', req.user);
    res.json({ me: req.user, ...d, openQuestions: openQuestionCount(req.user), serverTime: Date.now() });
  }));

  // ───────────────────────────── Public viewer (tracking) ─────────────────────────────

  const linkByToken = db.prepare(`
    SELECT l.*, COALESCE(d.title, r.name) AS title, d.mime_type, d.original_name, d.storage_name, d.size_bytes, d.deleted_at,
           d.version AS doc_version, d.page_count AS doc_page_count, d.preview_name, d.preview_status,
           o.brand_name, o.brand_color, o.brand_logo,
           r.name AS room_name, r.description AS room_description, r.archived_at AS room_archived_at,
           u.name AS shared_by, o.name AS org_name
    FROM share_links l
    LEFT JOIN documents d ON d.id = l.document_id
    LEFT JOIN data_rooms r ON r.id = l.room_id
    JOIN users u ON u.id = l.created_by
    JOIN organizations o ON o.id = l.org_id
    WHERE l.token = ?`);

  function liveLink(token) {
    const link = linkByToken.get(String(token));
    if (!link) return { error: 'This link does not exist.', code: 404 };
    if (link.revoked_at) return { error: 'This link has been disabled by the sender.', code: 410 };
    if (link.room_id ? link.room_archived_at : link.deleted_at) return { error: `This ${link.room_id ? 'data room' : 'document'} is no longer available.`, code: 410 };
    if (link.expires_at && link.expires_at < Date.now()) return { error: 'This link has expired.', code: 410 };
    return { link };
  }

  // Documents currently in a room (what the viewer may open).
  const roomItems = db.prepare(`
    SELECT d.id, d.title, d.mime_type, d.original_name, d.size_bytes, d.page_count, d.preview_status, ri.folder
    FROM data_room_items ri JOIN documents d ON d.id = ri.document_id AND d.deleted_at IS NULL
    WHERE ri.room_id = ? ORDER BY COALESCE(ri.folder, ''), ri.position, d.title`);

  // Folder access per data room link: NULL = the whole room, else only the listed folders.
  const linkFolders = (link) => { try { const f = JSON.parse(link.room_folders || 'null'); return Array.isArray(f) ? f : null; } catch { return null; } };
  const folderOk = (link, folder) => { const f = linkFolders(link); return !f || f.includes(folder || ''); };
  const roomItemsFor = (link) => roomItems.all(link.room_id).filter((i) => folderOk(link, i.folder));
  // Checks a requested folder list against the room: [] or null means everything.
  function cleanFolders(roomId, list) {
    if (list == null) return { value: null };
    if (!Array.isArray(list)) return { error: 'roomFolders must be a list of folder names' };
    const have = new Set(db.prepare('SELECT DISTINCT COALESCE(folder, \'\') AS f FROM data_room_items WHERE room_id = ?').all(roomId).map((r) => r.f));
    const want = [...new Set(list.map((x) => String(x ?? '').trim()))];
    const unknown = want.filter((x) => !have.has(x));
    if (unknown.length) return { error: `Unknown folder: ${unknown.map((x) => x || '(no folder)').join(', ')}` };
    if (!want.length || want.length === have.size) return { value: null }; // all folders = the whole room (also covers folders added later)
    return { value: JSON.stringify(want.sort()) };
  }

  app.get('/api/public/links/:token', (req, res) => {
    const { link, error, code } = liveLink(req.params.token);
    if (error) return bad(res, error, code);
    const base = {
      kind: link.room_id ? 'room' : 'document',
      title: link.title, sharedBy: link.shared_by, orgName: link.brand_name || link.org_name,
      brand: brandOf(link),
      allowQuestions: !!link.allow_questions, screenshotProtect: !!link.screenshot_protect,
      requirePassword: !!link.password_hash,
      requireEmail: needsEmail(link),
      requireName: !!link.require_name,
      verifyEmail: !!link.verify_email,
      ndaText: link.nda_text || null,
      watermark: !!link.watermark, allowDownload: !!link.allow_download,
    };
    if (link.room_id) {
      // The list of files is only revealed after the gates are passed.
      return res.json({ ...base, description: link.room_description || null, documentCount: roomItemsFor(link).length });
    }
    res.json({ ...base, mimeType: viewMime(link), fileName: link.original_name, sizeBytes: link.size_bytes, version: link.doc_version,
      previewNote: previewNote(link) });
  });

  const needsEmail = (link) => !!(link.require_email || link.require_name || link.allow_list || link.block_list || link.verify_email);
  const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
  const CODE_TTL = 10 * MIN, VERIFIED_TTL = 30 * 24 * 60 * MIN;

  // Gate 1: passcode. Returns a fail tuple or null.
  function checkPassword(link, req) {
    if (!link.password_hash) return null;
    if (tooManyAttempts(link, req.ip)) return [429, 'Too many wrong passcodes. Try again later.', { need: 'password' }];
    if (!req.body?.password || !verifyPassword(String(req.body.password), link.password_hash)) {
      if (req.body?.password) recordFailure(link, req.ip);
      return [401, req.body?.password ? 'Wrong passcode' : `This ${link.room_id ? 'data room' : 'document'} is protected by a passcode`, { need: 'password' }];
    }
    return null;
  }
  // Gate 2: email present, valid, and allowed. Returns {viewerEmail} or {fail}.
  function checkEmail(link, req) {
    let viewerEmail = null;
    if (req.body?.email) {
      viewerEmail = email(req.body.email);
      if (!viewerEmail) return { fail: [400, 'Please enter a valid email', { need: 'email' }] };
    }
    if (needsEmail(link) && !viewerEmail) return { fail: [401, 'Email is required to view this', { need: 'email' }] };
    const blocked = viewerEmail && ((link.block_list && inList(viewerEmail, link.block_list)) || (link.allow_list && !inList(viewerEmail, link.allow_list)));
    if (blocked) {
      if (limits.take(`blocked:${link.id}:${viewerEmail}`, 1, 60 * MIN) && limits.take(`blockedlink:${link.id}`, 10, 60 * MIN)) {
        notify(link, 'blocked', `${viewerEmail} was blocked from “${link.title}”`, `Not on the allowed list for link “${link.label || 'Untitled'}”.`, null, viewerEmail);
      }
      return { fail: [403, 'This email address does not have access. Ask the sender to share it with you.', { need: 'email' }] };
    }
    return { viewerEmail };
  }
  // Gate 3: proof of email - a one-time code, or a token from an earlier verified visit.
  // Returns {verified, verifyToken?} or {fail}.
  function checkCode(link, req, viewerEmail) {
    if (!link.verify_email || !viewerEmail) return { verified: false };
    const nowMs = Date.now();
    if (req.body?.verifyToken) {
      const ok = db.prepare('SELECT 1 FROM email_verifications WHERE token_hash = ? AND link_id = ? AND email = ? AND expires_at > ?')
        .get(sha(req.body.verifyToken), link.id, viewerEmail, nowMs);
      if (ok) return { verified: true };
    }
    if (!req.body?.code) return { fail: [401, `Enter the 6-digit code we emailed to ${viewerEmail}`, { need: 'code' }] };
    const row = db.prepare(`SELECT * FROM email_codes WHERE link_id = ? AND email = ? AND used_at IS NULL AND expires_at > ?
      ORDER BY created_at DESC LIMIT 1`).get(link.id, viewerEmail, nowMs);
    if (!row || row.attempts >= 5) return { fail: [401, 'That code has expired. Send a new one.', { need: 'code', expired: true }] };
    const given = sha(`${link.id}:${viewerEmail}:${String(req.body.code).replace(/\D/g, '')}`);
    if (!crypto.timingSafeEqual(Buffer.from(given), Buffer.from(row.code_hash))) {
      db.prepare('UPDATE email_codes SET attempts = attempts + 1 WHERE id = ?').run(row.id);
      return { fail: [401, 'Wrong code. Check the email and try again.', { need: 'code' }] };
    }
    db.prepare('UPDATE email_codes SET used_at = ? WHERE id = ?').run(nowMs, row.id);
    const verifyToken = randomToken(24);
    db.prepare('INSERT INTO email_verifications (token_hash, link_id, email, created_at, expires_at) VALUES (?,?,?,?,?)')
      .run(sha(verifyToken), link.id, viewerEmail, nowMs, nowMs + VERIFIED_TTL);
    return { verified: true, verifyToken };
  }

  // Runs every gate for a link: passcode, email (+ allow/block list), email code, NDA.
  // Returns {viewerEmail, verified, verifyToken} or {fail: [status, message, extra]}.
  function checkGates(link, req) {
    const pw = checkPassword(link, req);
    if (pw) return { fail: pw };
    const em = checkEmail(link, req);
    if (em.fail) return em;
    const code = checkCode(link, req, em.viewerEmail);
    if (code.fail) return code;
    const viewerName = String(req.body?.name || '').replace(/\s+/g, ' ').trim().slice(0, 100) || null;
    if (link.require_name && !viewerName) return { fail: [401, 'Please enter your name', { need: 'email' }] };
    if (link.nda_text && req.body?.ndaAccepted !== true) return { fail: [401, 'Please accept the terms to continue', { need: 'nda' }] };
    return { viewerEmail: em.viewerEmail, viewerName, verified: code.verified, verifyToken: code.verifyToken };
  }

  // Emails a one-time code. The passcode (if any) and the allowed list are checked first, so
  // strangers can't use this to send email to arbitrary people.
  app.post('/api/public/links/:token/email-code', async (req, res) => {
    const { link, error, code } = liveLink(req.params.token);
    if (error) return bad(res, error, code);
    if (!link.verify_email) return bad(res, 'This link does not use email codes');
    const pw = checkPassword(link, req);
    if (pw) return bad(res, pw[1], pw[0], pw[2]);
    const em = checkEmail(link, req);
    if (em.fail) return bad(res, em.fail[1], em.fail[0], em.fail[2]);
    const mail = em.viewerEmail;
    if (!limits.take(`code:${link.id}:${mail}`, 3, 10 * MIN) || !limits.take(`codeip:${req.ip}`, 10, 10 * MIN)) {
      return bad(res, 'Too many codes requested. Wait a few minutes and try again.', 429, { need: 'code' });
    }
    const otp = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
    const nowMs = Date.now();
    db.prepare('INSERT INTO email_codes (link_id, email, code_hash, created_at, expires_at) VALUES (?,?,?,?,?)')
      .run(link.id, mail, sha(`${link.id}:${mail}:${otp}`), nowMs, nowMs + CODE_TTL);
    try {
      await mailer.send({
        to: mail,
        subject: `Your code to view “${link.title}”: ${otp}`,
        text: `${otp} is your code to view “${link.title}”, shared by ${link.shared_by} (${link.brand_name || link.org_name}).\n\nIt expires in 10 minutes. If you didn't ask for it, ignore this email.`,
      });
    } catch (err) {
      console.error('[mail] send failed:', err.message);
      return bad(res, "We couldn't send the email right now. Try again in a minute.", 502, { need: 'code' });
    }
    // Demo mode without a mail server: hand the code back so the demo can be tried end to end.
    res.json({ sent: true, email: mail, ...(demoLogin && mailer.dev ? { devCode: otp } : {}) });
  });

  const insertSession = db.prepare(`INSERT INTO view_sessions
    (link_id, document_id, room_visit_id, session_key, visitor_id, viewer_email, ip, user_agent, started_at, last_seen_at, last_active_at, doc_version, nda_accepted_at, tz, email_verified, viewer_name)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  // Room visits whose email was verified (documents opened inside inherit it).
  const roomVerified = {
    set: (id) => db.prepare('UPDATE room_visits SET email_verified = 1 WHERE id = ?').run(id),
    get: (id) => !!db.prepare('SELECT email_verified FROM room_visits WHERE id = ?').get(id)?.email_verified,
  };

  // "Back after a while": a returning viewer whose previous visit was 7+ days ago.
  const DORMANT_MS = 7 * 86400_000;
  function lastSeenBefore(linkId, visitorId, viewerEmail, table) {
    return db.prepare(`SELECT MAX(last_seen_at) AS t FROM ${table} WHERE link_id = ? AND (visitor_id = ? OR (? IS NOT NULL AND viewer_email = ?))`)
      .get(linkId, visitorId, viewerEmail, viewerEmail).t;
  }
  function openAlert(link, viewerEmail, returning, prevSeen, nowMs, what, where, identity) {
    if (returning && prevSeen && nowMs - prevSeen >= DORMANT_MS) {
      const days = Math.round((nowMs - prevSeen) / 86400_000);
      return visitorAlert(link, 'reengaged', `${who(viewerEmail)} is back on ${what} after ${days} days`, `A good moment to follow up. Link: ${where || 'Untitled'}`, identity);
    }
    visitorAlert(link, returning ? 'return' : 'open', `${who(viewerEmail)} ${returning ? 'came back to' : 'opened'} ${what}`,
      `${returning ? `Visit #${returning + 1}. ` : ''}Link: ${where || 'Untitled'}`, identity);
  }
  const forwardedAlert = (link, viewerEmail, what, where) => visitorAlert(link, 'forwarded', `${viewerEmail} opened ${what} — it looks forwarded`,
    `This link was sent to ${link.recipient_email}. Link: ${where}`, viewerEmail);

  // Opening a link. For a document: starts a view session. For a data room: starts a room visit
  // and returns the room's documents; each document opened inside is then its own view session.
  // A failed gate answers {error, need: 'password'|'email'|'nda'} so the viewer shows the right form.
  app.post('/api/public/links/:token/sessions', (req, res) => {
    const { link, error, code } = liveLink(req.params.token);
    if (error) return bad(res, error, code);
    const visitorId = String(req.body?.visitorId || '').slice(0, 64) || randomToken(12);
    if (tooManyOpens(link, req.ip)) return bad(res, 'Too many requests for this link. Wait a few minutes and try again.', 429);
    const gate = checkGates(link, req);
    if (gate.fail) return bad(res, gate.fail[1], gate.fail[0], gate.fail[2]);
    const { viewerEmail, viewerName, verified, verifyToken } = gate;
    const shown = viewerName ? who(viewerEmail, viewerName) : viewerEmail; // how alerts name this viewer
    const identity = viewerEmail || `anon:${visitorId}`;

    const key = randomToken(24);
    const nowMs = Date.now();
    const ua = String(req.get('user-agent') || '').slice(0, 300);
    const forwarded = viewerEmail && link.recipient_email && viewerEmail !== link.recipient_email;
    const where = [link.label, link.recipient_company].filter(Boolean).join(' · ');

    if (link.room_id) {
      const returning = db.prepare('SELECT COUNT(*) AS n FROM room_visits WHERE link_id = ? AND (visitor_id = ? OR (? IS NOT NULL AND viewer_email = ?))')
        .get(link.id, visitorId, viewerEmail, viewerEmail).n;
      const prevSeen = lastSeenBefore(link.id, visitorId, viewerEmail, 'room_visits');
      const r = db.prepare(`INSERT INTO room_visits (link_id, session_key, visitor_id, viewer_email, ip, user_agent, started_at, last_seen_at, nda_accepted_at, viewer_name)
        VALUES (?,?,?,?,?,?,?,?,?,?)`).run(link.id, key, visitorId, viewerEmail, req.ip, ua, nowMs, nowMs, link.nda_text ? nowMs : null, viewerName);
      if (forwarded && !returning) forwardedAlert(link, shown, `data room “${link.title}”`, where);
      else openAlert(link, shown, returning, prevSeen, nowMs, `data room “${link.title}”`, where, identity);
      if (verified) roomVerified.set(Number(r.lastInsertRowid), true);
      return res.status(201).json({
        kind: 'room', roomVisitId: Number(r.lastInsertRowid), key, visitorId, viewerEmail, viewerName, verifyToken,
        documents: roomItemsFor(link).map((d) => ({ id: d.id, title: d.title, mimeType: viewMime(d), fileName: d.original_name, sizeBytes: d.size_bytes, pageCount: d.page_count, folder: d.folder, previewNote: previewNote(d) })),
      });
    }

    const returning = db.prepare('SELECT COUNT(*) AS n FROM view_sessions WHERE link_id = ? AND (visitor_id = ? OR (? IS NOT NULL AND viewer_email = ?))')
      .get(link.id, visitorId, viewerEmail, viewerEmail).n;
    const prevSeen = lastSeenBefore(link.id, visitorId, viewerEmail, 'view_sessions');
    const r = insertSession.run(link.id, link.document_id, null, key, visitorId, viewerEmail, req.ip, ua, nowMs, nowMs, nowMs,
      link.doc_version || 1, link.nda_text ? nowMs : null, validTz(req.body?.tz), verified ? 1 : 0, viewerName);
    setLocation(r.lastInsertRowid, req);
    if (forwarded && !returning) forwardedAlert(link, shown, `“${link.title}”`, where);
    else openAlert(link, shown, returning, prevSeen, nowMs, `“${link.title}”`, where, identity);
    res.status(201).json({ kind: 'document', sessionId: Number(r.lastInsertRowid), key, visitorId, viewerEmail, viewerName, verifyToken });
  });

  // Opening one document inside a data room (after the room's gates were passed).
  app.post('/api/public/room-visits/:id/documents/:docId/sessions', (req, res) => {
    const rv = db.prepare('SELECT * FROM room_visits WHERE id = ?').get(Number(req.params.id) || 0);
    if (!rv || rv.session_key !== req.body?.key) return bad(res, 'Open the data room link again', 403);
    if (!limits.take(`roomdoc:${rv.id}`, 100, 10 * MIN)) return bad(res, 'Too many requests. Wait a few minutes and try again.', 429);
    const link = db.prepare('SELECT token FROM share_links WHERE id = ?').get(rv.link_id);
    const { link: live, error, code } = liveLink(link.token);
    if (error) return bad(res, error, code);
    const doc = db.prepare(`SELECT d.id, d.title, d.version, ri.folder FROM data_room_items ri JOIN documents d ON d.id = ri.document_id AND d.deleted_at IS NULL
      WHERE ri.room_id = ? AND ri.document_id = ?`).get(live.room_id, Number(req.params.docId) || 0);
    if (!doc || !folderOk(live, doc.folder)) return bad(res, 'This document is no longer in the data room', 404);
    const key = randomToken(24);
    const nowMs = Date.now();
    const r = insertSession.run(live.id, doc.id, rv.id, key, rv.visitor_id, rv.viewer_email, req.ip, String(req.get('user-agent') || '').slice(0, 300),
      nowMs, nowMs, nowMs, doc.version || 1, rv.nda_accepted_at, validTz(req.body?.tz), roomVerified.get(rv.id) ? 1 : 0, rv.viewer_name || null);
    setLocation(r.lastInsertRowid, req);
    db.prepare('UPDATE room_visits SET last_seen_at = ? WHERE id = ?').run(nowMs, rv.id);
    res.status(201).json({ sessionId: Number(r.lastInsertRowid), key });
  });

  // Heartbeat: {key, seconds, visible, ended, pages: {pageNo: seconds}, pageCount}. Accepts JSON or text (sendBeacon).
  app.post('/api/public/sessions/:id/heartbeat', (req, res) => {
    let body = req.body;
    if (typeof body === 'string') { try { body = JSON.parse(body); } catch { body = {}; } }
    const s = db.prepare('SELECT * FROM view_sessions WHERE id = ?').get(Number(req.params.id) || 0);
    if (!s || s.session_key !== body?.key) return bad(res, 'Unknown session', 404);
    if (s.ended_at) return res.json({ ok: true, ended: true });
    const nowMs = Date.now();
    // Never credit more time than really passed since the last ping (anti-inflation).
    const elapsed = Math.ceil((nowMs - s.last_seen_at) / 1000) + 2;
    // `seconds` = time the page was visible since the previous ping (the client only counts visible time).
    const credited = Math.max(0, Math.min(Math.floor(Number(body.seconds) || 0), elapsed, MAX_HEARTBEAT_SECONDS));

    // Page-by-page time, scaled down so pages never add up to more than the credited time.
    // The document's page count is counted on the server; the browser's number is only a
    // fallback for this one visit (e.g. non-PDF files) and never changes the document.
    const docPages = db.prepare('SELECT page_count FROM documents WHERE id = ?').get(s.document_id)?.page_count;
    const pageCount = docPages || Math.max(0, Math.min(5000, Math.floor(Number(body.pageCount) || 0))) || s.page_count || null;
    const pages = Object.entries(body.pages && typeof body.pages === 'object' ? body.pages : {})
      .map(([p, sec]) => [Math.floor(Number(p)), Math.max(0, Number(sec) || 0)])
      .filter(([p, sec]) => p >= 1 && p <= (pageCount || 5000) && sec > 0)
      .slice(0, 200);
    const pageTotal = pages.reduce((a, [, sec]) => a + sec, 0);
    const factor = pageTotal > credited && pageTotal > 0 ? credited / pageTotal : 1;

    tx(db, () => {
      const upsert = db.prepare(`INSERT INTO view_pages (session_id, page, seconds) VALUES (?,?,?)
        ON CONFLICT(session_id, page) DO UPDATE SET seconds = seconds + excluded.seconds`);
      for (const [p, sec] of pages) {
        const add = Math.round(sec * factor);
        if (add > 0) upsert.run(s.id, p, add);
      }
      const viewed = db.prepare('SELECT COUNT(*) AS n FROM view_pages WHERE session_id = ? AND seconds > 0').get(s.id).n;
      // `visible` = is the viewer looking at it right now. Hidden tab => drop out of "active now" immediately.
      db.prepare(`UPDATE view_sessions SET
          active_seconds = active_seconds + ?, last_seen_at = ?, last_active_at = ?,
          ended_at = CASE WHEN ? THEN ? ELSE NULL END, pages_viewed = ?, page_count = ?, current_page = ?
        WHERE id = ?`).run(credited, nowMs, body.visible && !body.ended ? nowMs : 0, body.ended ? 1 : 0, nowMs, viewed, pageCount,
        Math.max(1, Math.min(pageCount || 5000, Math.floor(Number(body.currentPage) || s.current_page || 1))), s.id);
      if (s.room_visit_id) db.prepare('UPDATE room_visits SET last_seen_at = ? WHERE id = ?').run(nowMs, s.room_visit_id);

      // Tell the sharer once when someone has seen every page.
      if (pageCount > 1 && viewed >= pageCount && !s.completed_notified) {
        db.prepare('UPDATE view_sessions SET completed_notified = 1 WHERE id = ?').run(s.id);
        const link = db.prepare('SELECT l.*, r.name AS room_name FROM share_links l LEFT JOIN data_rooms r ON r.id = l.room_id WHERE l.id = ?').get(s.link_id);
        const title = db.prepare('SELECT title FROM documents WHERE id = ?').get(s.document_id).title;
        notify(link, 'completed', `${who(s.viewer_email, s.viewer_name)} read every page of “${title}”`,
          `${pageCount} pages · ${link.room_name ? `Data room: ${link.room_name}` : `Link: ${link.label || 'Untitled'}`}`, s.document_id, s.viewer_email);
      }
    });
    res.json({ ok: true });
  });

  // The file itself — only served to an open view session, so every view is counted.
  // For data rooms the session decides which document is served (and it must still be in the room).
  app.get('/api/public/links/:token/file', (req, res) => {
    const { link, error, code } = liveLink(req.params.token);
    if (error) return bad(res, error, code);
    const s = db.prepare('SELECT id, session_key, viewer_email, viewer_name, downloaded_at, document_id, ended_at, last_seen_at FROM view_sessions WHERE id = ? AND link_id = ?').get(Number(req.query.session) || 0, link.id);
    if (!s || s.session_key !== req.query.key) return bad(res, 'Open the link to view this document', 403);
    // The file URL only works while that visit is open: the viewer pings every 10 s (about once a
    // minute in a background tab), so a closed or abandoned visit's URL stops working. Copying
    // the URL out of the page therefore doesn't give lasting, untracked access.
    if (s.ended_at || s.last_seen_at < Date.now() - FILE_URL_GRACE) return bad(res, 'This viewing session has ended. Open the link again.', 403);
    let doc = link;
    if (link.room_id) {
      doc = db.prepare(`SELECT d.*, ri.folder AS room_folder FROM data_room_items ri JOIN documents d ON d.id = ri.document_id AND d.deleted_at IS NULL
        WHERE ri.room_id = ? AND ri.document_id = ?`).get(link.room_id, s.document_id);
      if (doc && !folderOk(link, doc.room_folder)) doc = null; // the sender narrowed this link's folders since
      if (!doc) return bad(res, 'This document is no longer in the data room', 404);
    }
    const download = req.query.download === '1';
    if (download && !link.allow_download) return bad(res, 'Downloading is turned off for this link', 403);
    if (download && !s.downloaded_at) {
      db.prepare('UPDATE view_sessions SET downloaded_at = ? WHERE id = ?').run(Date.now(), s.id);
      notify(link, 'download', `${who(s.viewer_email, s.viewer_name)} downloaded “${doc.title}”`,
        link.room_id ? `Data room: ${link.title}` : `Link: ${link.label || 'Untitled'}`, s.document_id, s.viewer_email);
    }
    sendDoc(res, doc, download);
  });

  function sendDoc(res, doc, asAttachment) {
    if (!asAttachment && doc.preview_status === 'ready' && doc.preview_name) {
      // Viewing an Office file: show the PDF made from it (download still gives the original).
      doc = { ...doc, storage_name: doc.preview_name, mime_type: 'application/pdf', original_name: `${String(doc.original_name).replace(/\.[^.]+$/, '')}.pdf` };
    }
    const file = path.join(uploadDir, doc.storage_name);
    if (!fs.existsSync(file)) return bad(res, 'File missing on server', 404);
    res.set('Cache-Control', 'no-store');
    res.set('X-Content-Type-Options', 'nosniff');
    // Never let an uploaded file run script on our origin.
    const risky = /html|xml|svg|javascript|ecmascript/i.test(doc.mime_type);
    res.set('Content-Type', risky ? 'text/plain; charset=utf-8' : doc.mime_type);
    const safeName = encodeURIComponent(doc.original_name);
    res.set('Content-Disposition', `${asAttachment ? 'attachment' : 'inline'}; filename*=UTF-8''${safeName}`);
    fs.createReadStream(file).pipe(res);
  }

  // ── helpers for the public viewer ──
  // What the viewer should render: Office files with a ready PDF preview are shown as PDF.
  function viewMime(d) { return d.preview_status === 'ready' ? 'application/pdf' : d.mime_type; }
  function previewNote(d) {
    if (d.preview_status === 'pending') return 'This file is being prepared for viewing. Try again in a minute.';
    if (d.preview_status === 'failed' || d.preview_status === 'unavailable') return 'This file can\'t be previewed in the browser.';
    return null;
  }
  function brandOf(row) {
    return {
      name: row.brand_name || row.org_name,
      color: /^#[0-9a-f]{6}$/i.test(row.brand_color || '') ? row.brand_color : null,
      logo: row.brand_logo ? `/api/public/brand/${row.org_id}/logo?v=${encodeURIComponent(row.brand_logo.slice(0, 8))}` : null,
    };
  }
  function setLocation(sessionId, req) {
    const loc = locate(req, validTz(req.body?.tz), !!trustProxy);
    if (loc.source) db.prepare('UPDATE view_sessions SET country = ?, region = ?, city = ?, location_source = ? WHERE id = ?')
      .run(loc.country, loc.region, loc.city, loc.source, Number(sessionId));
  }
  const openSession = (id, key) => {
    const s = db.prepare('SELECT * FROM view_sessions WHERE id = ?').get(Number(id) || 0);
    return s && s.session_key === key ? s : null;
  };

  // ───────────────────── Screenshot deterrent ─────────────────────
  // The viewer reports screenshot shortcuts (Print Screen, Cmd+Shift+3/4/5, Win+Shift+S) on links
  // with screenshot protection. It can't stop a phone camera, but the sharer learns about attempts.
  app.post('/api/public/sessions/:id/screenshot', (req, res) => {
    const s = openSession(req.params.id, req.body?.key);
    if (!s) return bad(res, 'Unknown session', 404);
    db.prepare('UPDATE view_sessions SET screenshot_attempts = screenshot_attempts + 1 WHERE id = ?').run(s.id);
    if (limits.take(`shot:${s.id}`, 1, 10 * MIN)) {
      const link = db.prepare('SELECT * FROM share_links WHERE id = ?').get(s.link_id);
      const title = db.prepare('SELECT title FROM documents WHERE id = ?').get(s.document_id)?.title || 'a document';
      notify(link, 'screenshot', `${who(s.viewer_email, s.viewer_name)} tried to take a screenshot of “${title}”`, `Link: ${link.label || 'Untitled'}`, s.document_id, s.viewer_email);
    }
    res.json({ ok: true });
  });

  // ───────────────────── Questions (Q&A inside documents) ─────────────────────
  // A viewer sees only their own questions (same browser, or the same verified email).
  function viewerQuestions(s) {
    return db.prepare(`SELECT q.id, q.page, q.body, q.created_at, q.answer, q.answered_at, u.name AS answered_by_name
      FROM questions q LEFT JOIN users u ON u.id = q.answered_by
      WHERE q.link_id = ? AND (q.visitor_id = ? OR (? = 1 AND q.viewer_email = ? AND q.email_verified = 1))
      ORDER BY q.created_at`).all(s.link_id, s.visitor_id, s.email_verified ? 1 : 0, s.viewer_email);
  }
  app.get('/api/public/sessions/:id/questions', (req, res) => {
    const s = openSession(req.params.id, req.query.key);
    if (!s) return bad(res, 'Unknown session', 404);
    res.json(viewerQuestions(s));
  });
  app.post('/api/public/sessions/:id/questions', (req, res) => {
    const s = openSession(req.params.id, req.body?.key);
    if (!s || s.ended_at) return bad(res, 'Open the link again to ask a question', 404);
    const link = db.prepare('SELECT l.*, COALESCE(d.title, r.name) AS title FROM share_links l LEFT JOIN documents d ON d.id = l.document_id LEFT JOIN data_rooms r ON r.id = l.room_id WHERE l.id = ?').get(s.link_id);
    if (!link.allow_questions || link.revoked_at) return bad(res, 'Questions are turned off for this link', 403);
    const body = String(req.body?.body || '').trim().slice(0, 2000);
    if (!body) return bad(res, 'Write your question first');
    if (!limits.take(`q:${s.id}`, 10, 10 * MIN)) return bad(res, 'Too many questions at once. Wait a few minutes.', 429);
    let viewerEmail = s.viewer_email;
    if (!viewerEmail && req.body?.email) { viewerEmail = email(req.body.email); if (!viewerEmail) return bad(res, 'Please enter a valid email'); }
    const page = Math.max(1, Math.min(5000, Math.floor(Number(req.body?.page) || 0))) || null;
    const docTitle = db.prepare('SELECT title FROM documents WHERE id = ?').get(s.document_id)?.title || link.title;
    const r = db.prepare(`INSERT INTO questions (link_id, document_id, session_id, visitor_id, viewer_email, email_verified, page, body, created_at)
      VALUES (?,?,?,?,?,?,?,?,?)`).run(link.id, s.document_id, s.id, s.visitor_id, viewerEmail, s.email_verified && viewerEmail === s.viewer_email ? 1 : 0, page, body, Date.now());
    notify(link, 'question', `${who(viewerEmail)} asked about “${docTitle}”${page ? ` (page ${page})` : ''}`, body.slice(0, 300), s.document_id, viewerEmail);
    res.status(201).json({ id: Number(r.lastInsertRowid), questions: viewerQuestions(s) });
  });

  // Staff side: questions on links they may see (own / team / all).
  function listQuestions(user, { status, documentId } = {}) {
    const sc = scope(user);
    const where = [sc.sql];
    const params = { ...sc.params };
    if (status === 'open') where.push('q.answered_at IS NULL');
    if (documentId) { where.push('q.document_id = :doc'); params.doc = Number(documentId); }
    return db.prepare(`SELECT q.*, l.label, l.recipient_company, l.created_by, cu.name AS created_by_name, au.name AS answered_by_name,
        d.title AS document_title, r.name AS room_name
      FROM questions q JOIN share_links l ON l.id = q.link_id
      JOIN users cu ON cu.id = l.created_by LEFT JOIN users au ON au.id = q.answered_by
      LEFT JOIN documents d ON d.id = q.document_id LEFT JOIN data_rooms r ON r.id = l.room_id
      WHERE ${where.join(' AND ')} ORDER BY q.answered_at IS NOT NULL, q.created_at DESC LIMIT 500`).all(params);
  }
  function openQuestionCount(user) {
    const sc = scope(user);
    return db.prepare(`SELECT COUNT(*) AS n FROM questions q JOIN share_links l ON l.id = q.link_id WHERE ${sc.sql} AND q.answered_at IS NULL`).get(sc.params).n;
  }
  app.get('/api/questions', auth, (req, res) => res.json(listQuestions(req.user, { status: req.query.status, documentId: req.query.documentId })));
  app.post('/api/questions/:id/answer', auth, async (req, res) => {
    const sc = scope(req.user);
    const q = db.prepare(`SELECT q.*, l.created_by, COALESCE(d.title, r.name) AS title, o.name AS org_name, o.brand_name
      FROM questions q JOIN share_links l ON l.id = q.link_id LEFT JOIN documents d ON d.id = q.document_id
      LEFT JOIN data_rooms r ON r.id = l.room_id JOIN organizations o ON o.id = l.org_id
      WHERE q.id = :id AND ${sc.sql}`).get({ ...sc.params, id: Number(req.params.id) || 0 });
    if (!q) return bad(res, 'Question not found', 404);
    const answer = String(req.body?.answer || '').trim().slice(0, 4000);
    if (!answer) return bad(res, 'Write an answer first');
    db.prepare('UPDATE questions SET answer = ?, answered_by = ?, answered_at = ? WHERE id = ?').run(answer, req.user.id, Date.now(), q.id);
    audit.log(req, 'question.answer', 'question', q.id, { documentId: q.document_id });
    integrations.emit(req.user.org_id, 'question.answered', { question: { id: q.id, body: q.body, page: q.page, answer }, viewer: { email: q.viewer_email },
      document_id: q.document_id, answered_by: { id: req.user.id, name: req.user.name, email: req.user.email } });
    // The viewer sees the answer next time they open the document; we also email it when we know their address.
    let emailed = false;
    if (q.viewer_email) {
      try {
        await mailer.send({ to: q.viewer_email, subject: `Answer to your question about “${q.title}”`,
          text: `You asked${q.page ? ` (page ${q.page})` : ''}:\n> ${q.body}\n\n${req.user.name} (${q.brand_name || q.org_name}) answered:\n${answer}\n\nYou'll also see this answer when you open the document again.` });
        emailed = true;
      } catch (err) { console.error('[mail] answer failed:', err.message); }
    }
    // Without a mail server (dev mode) the email only goes to the server log - say so honestly.
    res.json({ ok: true, emailed: emailed && !mailer.dev, loggedOnly: emailed && !!mailer.dev });
  });

  // ───────────────────── Companies ─────────────────────
  app.get('/api/companies', auth, report(async (req, res) => res.json(await reads.run('companies', req.user))));
  app.get('/api/companies/:key', auth, report(async (req, res) => {
    const d = await reads.run('company', req.user, String(req.params.key).toLowerCase());
    if (!d) return bad(res, 'Company not found', 404);
    res.json(d);
  }));

  // ───────────────────── My settings: email alerts & daily summary ─────────────────────
  app.get('/api/me/settings', auth, (req, res) => {
    const u = db.prepare('SELECT email_alerts, last_digest_at, chat_webhook FROM users WHERE id = ?').get(req.user.id);
    const chatHost = u.chat_webhook ? (/slack/i.test(u.chat_webhook) ? 'Slack channel' : 'Teams channel') : null;
    res.json({ emailAlerts: u.email_alerts, lastDigestAt: u.last_digest_at, mailConfigured: !mailer.dev, chatConnected: !!u.chat_webhook, chatHost });
  });
  app.patch('/api/me/settings', auth, (req, res) => {
    const v = req.body?.emailAlerts;
    if (!['instant', 'daily', 'off'].includes(v)) return bad(res, 'Choose instant, daily or off');
    db.prepare('UPDATE users SET email_alerts = ? WHERE id = ?').run(v, req.user.id);
    audit.log(req, 'settings.email_alerts', 'user', req.user.id, { emailAlerts: v });
    res.json({ ok: true });
  });
  app.get('/api/me/digest', auth, (req, res) => res.json(emailAlerts.buildDigest(req.user.id)));
  app.post('/api/me/digest/send', auth, async (req, res) => {
    if (!limits.take(`digest:${req.user.id}`, 3, 60 * MIN)) return bad(res, 'You can send yourself 3 summaries an hour.', 429);
    try { await emailAlerts.sendDigest(req.user.id); res.json({ ok: true, to: req.user.email, dev: !!mailer.dev }); }
    catch (err) { bad(res, `Couldn't send the email: ${err.message}`, 502); }
  });

  // ───────────────────── Branding (admin) ─────────────────────
  const logoUpload = multer({
    storage: multer.diskStorage({ destination: uploadDir, filename: (_r, _f, cb) => cb(null, `logo-${randomToken(12)}`) }),
    limits: { fileSize: 1024 * 1024 },
    fileFilter: (_r, file, cb) => cb(null, ['image/png', 'image/jpeg', 'image/webp'].includes(file.mimetype)), // no SVG: it can carry script
  });
  app.get('/api/org/branding', auth, (req, res) => {
    const o = db.prepare('SELECT id AS org_id, name AS org_name, brand_name, brand_color, brand_logo FROM organizations WHERE id = ?').get(req.user.org_id);
    res.json({ ...brandOf(o), brandName: o.brand_name, orgName: o.org_name });
  });
  app.put('/api/org/branding', auth, requireAdmin, (req, res) => {
    const name = String(req.body?.brandName || '').trim().slice(0, 80) || null;
    const color = req.body?.brandColor ? String(req.body.brandColor).trim() : null;
    if (color && !/^#[0-9a-f]{6}$/i.test(color)) return bad(res, 'Colour must look like #0e7c66');
    db.prepare('UPDATE organizations SET brand_name = ?, brand_color = ? WHERE id = ?').run(name, color, req.user.org_id);
    audit.log(req, 'branding.update', 'organization', req.user.org_id, { brandName: name, brandColor: color });
    res.json({ ok: true });
  });
  app.post('/api/org/branding/logo', auth, requireAdmin, (req, res) => {
    logoUpload.single('logo')(req, res, (err) => {
      if (err) return bad(res, err.code === 'LIMIT_FILE_SIZE' ? 'Logo must be under 1 MB' : err.message);
      if (!req.file) return bad(res, 'Upload a PNG, JPG or WebP image');
      const old = db.prepare('SELECT brand_logo FROM organizations WHERE id = ?').get(req.user.org_id).brand_logo;
      db.prepare('UPDATE organizations SET brand_logo = ? WHERE id = ?').run(`${req.file.filename}|${req.file.mimetype}`, req.user.org_id);
      if (old) fs.rm(path.join(uploadDir, old.split('|')[0]), () => {});
      audit.log(req, 'branding.logo', 'organization', req.user.org_id, { size: req.file.size });
      res.status(201).json({ ok: true });
    });
  });
  app.delete('/api/org/branding/logo', auth, requireAdmin, (req, res) => {
    const old = db.prepare('SELECT brand_logo FROM organizations WHERE id = ?').get(req.user.org_id).brand_logo;
    db.prepare('UPDATE organizations SET brand_logo = NULL WHERE id = ?').run(req.user.org_id);
    if (old) fs.rm(path.join(uploadDir, old.split('|')[0]), () => {});
    audit.log(req, 'branding.logo_removed', 'organization', req.user.org_id);
    res.json({ ok: true });
  });
  app.get('/api/public/brand/:orgId/logo', (req, res) => {
    const o = db.prepare('SELECT brand_logo FROM organizations WHERE id = ?').get(Number(req.params.orgId) || 0);
    if (!o || !o.brand_logo) return res.status(404).end();
    const [file, mime] = o.brand_logo.split('|');
    res.set('Content-Type', mime || 'image/png');
    res.set('Cache-Control', 'public, max-age=3600');
    res.sendFile(path.join(uploadDir, file));
  });

  // ───────────────────── Audit log (admin) ─────────────────────
  app.get('/api/audit', auth, requireAdmin, (req, res) => res.json(audit.list(req.user.org_id, req.query)));
  app.get('/api/audit.csv', auth, requireAdmin, (req, res) => {
    const rows = audit.list(req.user.org_id, { ...req.query, limit: 5000 });
    audit.log(req, 'export.audit_csv', null, null, { rows: rows.length });
    const cell = (v) => { let t = String(v ?? ''); if (/^[=+\-@\t\r]/.test(t)) t = `'${t}`; return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
    const lines = ['time,person,email,action,target,details,ip'].concat(rows.map((r) => [new Date(r.created_at).toISOString(), r.user_name, r.user_email,
      r.action, r.target_type ? `${r.target_type} ${r.target_id ?? ''}`.trim() : '', r.details ? JSON.stringify(r.details) : '', r.ip].map(cell).join(',')));
    res.set('Content-Type', 'text/csv; charset=utf-8');
    res.set('Content-Disposition', `attachment; filename="audit-log-${new Date().toISOString().slice(0, 10)}.csv"`);
    res.send(`\uFEFF${lines.join('\r\n')}`);
  });

  // Small runtime config for the dashboard.
  app.get('/api/config', auth, (_req, res) => res.json({
    shareBaseUrl: process.env.SHARE_BASE_URL || null, // e.g. https://docs.yourcompany.com - your own domain for share links
    officePreview: officeConverter.available, mailConfigured: !mailer.dev,
  }));

  // ───────────────────── Single sign-on (OpenID Connect) ─────────────────────
  const ssoRedirect = (req) => `${baseUrl(req)}/api/auth/sso/callback`;
  // Login page asks: does this email sign in with SSO?
  app.get('/api/auth/sso/check', (req, res) => {
    const o = sso.orgForEmail(req.query.email);
    res.json({ sso: !!o, enforced: !!(o && o.sso_enforced) });
  });
  app.post('/api/auth/sso/start', async (req, res) => {
    if (!limits.take(`ssostart:${req.ip}`, 30, 10 * MIN)) return bad(res, 'Too many attempts. Wait a few minutes.', 429);
    const mail = email(req.body?.email);
    const o = mail && sso.orgForEmail(mail);
    if (!o) return bad(res, "Single sign-on isn't set up for this email. Sign in with your password.", 404);
    try { res.json({ url: saml.configured(saml.config(o.id)) ? await saml.start(saml.config(o.id), baseUrl(req), mail) : await sso.start(o, ssoRedirect(req), mail) }); }
    catch (err) { bad(res, err.message, 502); }
  });
  app.get('/api/auth/sso/callback', async (req, res) => {
    if (req.query.error) return res.redirect(`/login?sso_error=${encodeURIComponent(String(req.query.error_description || req.query.error).slice(0, 200))}`);
    try {
      const user = await sso.finish({ code: req.query.code, state: req.query.state }, ssoRedirect(req));
      const token = createSession(db, user.id);
      setSessionCookie(req, res, token, cookieSecure);
      audit.log(req, 'auth.sso_login', 'user', user.id, null, { orgId: user.org_id, userId: user.id });
      res.redirect('/app');
    } catch (err) {
      res.redirect(`/login?sso_error=${encodeURIComponent(String(err.message).slice(0, 200))}`);
    }
  });
  // ── SAML 2.0 ──
  // The identity provider posts its signed answer here.
  app.post('/api/auth/saml/acs', express.urlencoded({ extended: false, limit: '512kb' }), async (req, res) => {
    if (!limits.take(`samlacs:${req.ip}`, 60, 10 * MIN)) return res.redirect('/login?sso_error=Too%20many%20attempts');
    try {
      const user = await saml.finish({ SAMLResponse: req.body?.SAMLResponse, RelayState: req.body?.RelayState }, baseUrl(req));
      const token = createSession(db, user.id);
      setSessionCookie(req, res, token, cookieSecure);
      audit.log(req, 'auth.sso_login', 'user', user.id, { protocol: 'saml' }, { orgId: user.org_id, userId: user.id });
      res.redirect('/app');
    } catch (err) {
      res.redirect(`/login?sso_error=${encodeURIComponent(String(err.message).slice(0, 200))}`);
    }
  });
  // Our side of the SAML setup, for the identity provider (also our entity ID).
  app.get('/api/auth/saml/metadata/:orgId', (req, res) => {
    const xml = saml.metadata(Number(req.params.orgId) || 0, baseUrl(req));
    if (!xml) return res.status(404).type('text/plain').send('SAML is not set up for this company');
    res.type('application/samlmetadata+xml').send(xml);
  });
  function samlInfo(req) {
    const o = saml.config(req.user.org_id);
    let certInfo = null;
    if (o.saml_idp_cert) { try { const c = new crypto.X509Certificate(o.saml_idp_cert); certInfo = { subject: c.subject, validTo: c.validTo }; } catch { /* stored ones are checked */ } }
    return { configured: saml.configured(o), entryPoint: o.saml_entry_point || '', idpIssuer: o.saml_idp_issuer || '', cert: certInfo,
      acsUrl: saml.acsUrl(baseUrl(req)), entityId: saml.entityId(baseUrl(req), req.user.org_id), metadataUrl: saml.entityId(baseUrl(req), req.user.org_id) };
  }
  app.put('/api/org/saml', auth, requireAdmin, (req, res) => {
    const entry = String(req.body?.entryPoint || '').trim();
    if (!entry) { // turn SAML off (domains stay if OIDC uses them)
      const keep = sso.oidcConfigured(sso.config(req.user.org_id));
      db.prepare(`UPDATE organizations SET saml_entry_point = NULL, saml_idp_cert = NULL, saml_idp_issuer = NULL${keep ? '' : ', sso_domains = NULL, sso_enforced = 0'} WHERE id = ?`).run(req.user.org_id);
      audit.log(req, 'sso.disable', 'organization', req.user.org_id, { protocol: 'saml' });
      return res.json({ ok: true, configured: false });
    }
    if (!/^https:\/\//.test(entry) && !allowPrivateWebhooks) return bad(res, 'The sign-in URL must start with https://');
    const current = saml.config(req.user.org_id);
    const cert = req.body?.idpCert ? saml.cleanCert(req.body.idpCert) : current.saml_idp_cert;
    if (!cert) return bad(res, "Paste the identity provider's signing certificate (PEM or base64)");
    const domains = String(req.body?.domains || '').split(/[\s,;]+/).map((d) => d.trim().toLowerCase().replace(/^@/, '')).filter(Boolean);
    if (!domains.length) return bad(res, 'Add at least one email domain, e.g. yourcompany.com');
    db.prepare('UPDATE organizations SET saml_entry_point = ?, saml_idp_cert = ?, saml_idp_issuer = ?, sso_domains = ?, sso_enforced = ? WHERE id = ?')
      .run(entry, cert, String(req.body?.idpIssuer || '').trim() || null, domains.join(','), req.body?.enforced ? 1 : 0, req.user.org_id);
    audit.log(req, 'sso.update', 'organization', req.user.org_id, { protocol: 'saml', entryPoint: entry, domains: domains.join(','), enforced: !!req.body?.enforced });
    res.json({ ok: true, configured: true });
  });

  // Admin: set up SSO. The client secret is never sent back.
  app.get('/api/org/sso', auth, requireAdmin, (req, res) => {
    const o = sso.config(req.user.org_id);
    const scim = db.prepare('SELECT scim_token_hash FROM organizations WHERE id = ?').get(req.user.org_id);
    res.json({ issuer: o.sso_issuer || '', clientId: o.sso_client_id || '', hasSecret: !!o.sso_client_secret, domains: o.sso_domains || '',
      enforced: !!o.sso_enforced, configured: sso.configured(o), redirectUri: ssoRedirect(req),
      scim: { enabled: !!scim.scim_token_hash, url: `${(publicUrl || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '')}/scim/v2` },
      saml: samlInfo(req) });
  });
  // SCIM provisioning token: shown once, stored hashed. Creating a new one replaces the old one.
  app.post('/api/org/scim-token', auth, requireAdmin, (req, res) => {
    const token = `scim_${randomToken(32)}`;
    db.prepare('UPDATE organizations SET scim_token_hash = ? WHERE id = ?').run(scimSha(token), req.user.org_id);
    audit.log(req, 'integration.scim_token', 'organization', req.user.org_id, { action: 'created' });
    res.status(201).json({ token });
  });
  app.delete('/api/org/scim-token', auth, requireAdmin, (req, res) => {
    db.prepare('UPDATE organizations SET scim_token_hash = NULL WHERE id = ?').run(req.user.org_id);
    audit.log(req, 'integration.scim_token', 'organization', req.user.org_id, { action: 'revoked' });
    res.json({ ok: true });
  });
  app.put('/api/org/sso', auth, requireAdmin, async (req, res) => {
    const o = sso.config(req.user.org_id);
    const issuer = String(req.body?.issuer || '').trim().replace(/\/$/, '');
    const clientId = String(req.body?.clientId || '').trim();
    const secret = req.body?.clientSecret ? String(req.body.clientSecret) : o.sso_client_secret;
    const domains = String(req.body?.domains || '').split(/[\s,;]+/).map((d) => d.trim().toLowerCase().replace(/^@/, '')).filter(Boolean);
    if (!issuer && !clientId) { // turn OIDC off (the email domains stay if SAML uses them)
      const keep = saml.configured(saml.config(req.user.org_id));
      db.prepare(`UPDATE organizations SET sso_issuer = NULL, sso_client_id = NULL, sso_client_secret = NULL${keep ? '' : ', sso_domains = NULL, sso_enforced = 0'} WHERE id = ?`).run(req.user.org_id);
      audit.log(req, 'sso.disable', 'organization', req.user.org_id);
      return res.json({ ok: true, configured: false });
    }
    if (!/^https:\/\//.test(issuer) && !allowPrivateWebhooks) return bad(res, 'The issuer URL must start with https://');
    if (!clientId || !secret) return bad(res, 'Client ID and client secret are required');
    if (!domains.length) return bad(res, 'Add at least one email domain, e.g. yourcompany.com');
    try { await sso.discover(issuer); } catch (err) { return bad(res, `Couldn't reach the identity provider: ${err.message}`); }
    db.prepare('UPDATE organizations SET sso_issuer = ?, sso_client_id = ?, sso_client_secret = ?, sso_domains = ?, sso_enforced = ? WHERE id = ?')
      .run(issuer, clientId, secret, domains.join(','), req.body?.enforced ? 1 : 0, req.user.org_id);
    audit.log(req, 'sso.update', 'organization', req.user.org_id, { issuer, domains: domains.join(','), enforced: !!req.body?.enforced });
    res.json({ ok: true, configured: true });
  });

  // ───────────────────── CRM sync: HubSpot / Salesforce (admin) ─────────────────────
  const crmSync = createCrmSync({ db, publicUrl, ...crmOptions });
  app.locals.crmSync = crmSync;
  integrations.onEvent((orgId, event, data) => crmSync.enqueue(orgId, event, data));
  const sfRedirect = (req) => `${baseUrl(req)}/api/crm/salesforce/callback`;
  app.get('/api/crm', auth, requireAdmin, (req, res) => res.json({ ...crmSync.overview(req.user.org_id), salesforceRedirect: sfRedirect(req) }));
  app.put('/api/crm/hubspot', auth, requireAdmin, async (req, res) => {
    try { await crmSync.connectHubspot(req.user, req.body?.token, req.body?.events); }
    catch (err) { return bad(res, err.message); }
    audit.log(req, 'integration.crm_connect', 'organization', req.user.org_id, { provider: 'hubspot' });
    res.json({ ok: true });
  });
  app.post('/api/crm/salesforce/connect', auth, requireAdmin, (req, res) => {
    try { res.json({ url: crmSync.salesforceStart(req.user, sfRedirect(req), req.body?.events) }); }
    catch (err) { bad(res, err.message); }
  });
  app.get('/api/crm/salesforce/callback', async (req, res) => {
    if (req.query.error) return res.redirect(`/app#integrations?crm_error=${encodeURIComponent(String(req.query.error_description || req.query.error).slice(0, 200))}`);
    try {
      const s = await crmSync.salesforceFinish({ code: req.query.code, state: req.query.state }, sfRedirect(req));
      audit.log(req, 'integration.crm_connect', 'organization', s.orgId, { provider: 'salesforce' }, { orgId: s.orgId, userId: s.userId });
      res.redirect('/app#integrations');
    } catch (err) { res.redirect(`/app#integrations?crm_error=${encodeURIComponent(String(err.message).slice(0, 200))}`); }
  });
  app.put('/api/crm/:provider/events', auth, requireAdmin, (req, res) => {
    if (!crmSync.setEvents(req.user.org_id, req.params.provider, req.body?.events)) return bad(res, 'Not connected', 404);
    res.json({ ok: true });
  });
  app.delete('/api/crm/:provider', auth, requireAdmin, (req, res) => {
    if (!['hubspot', 'salesforce'].includes(req.params.provider)) return bad(res, 'Unknown CRM', 404);
    crmSync.disconnect(req.user.org_id, req.params.provider);
    audit.log(req, 'integration.crm_disconnect', 'organization', req.user.org_id, { provider: req.params.provider });
    res.json({ ok: true });
  });

  // ───────────────────── Integrations (admin) ─────────────────────
  app.get('/api/integrations', auth, requireAdmin, (req, res) => res.json({
    events: integrations.EVENTS, webhooks: integrations.listWebhooks(req.user.org_id), apiKeys: integrations.listApiKeys(req.user.org_id),
    embed: { secret: integrations.embedSecret(req.user.org_id), origins: process.env.EMBED_ORIGINS || '' },
  }));
  app.post('/api/integrations/webhooks', auth, requireAdmin, async (req, res) => {
    try {
      const r = await integrations.addWebhook(req.user, req.body?.url, req.body?.events);
      audit.log(req, 'integration.webhook_add', 'webhook', r.id, { url: String(req.body?.url).slice(0, 200) });
      res.status(201).json(r);
    } catch (err) { bad(res, err.message); }
  });
  app.delete('/api/integrations/webhooks/:id', auth, requireAdmin, (req, res) => {
    if (!integrations.removeWebhook(req.user.org_id, req.params.id)) return bad(res, 'Webhook not found', 404);
    audit.log(req, 'integration.webhook_remove', 'webhook', req.params.id);
    res.json({ ok: true });
  });
  app.post('/api/integrations/webhooks/:id/test', auth, requireAdmin, async (req, res) => {
    const r = await integrations.testWebhook(req.user.org_id, req.params.id);
    if (!r) return bad(res, 'Webhook not found', 404);
    res.json(r);
  });
  app.get('/api/integrations/webhooks/:id/deliveries', auth, requireAdmin, (req, res) => res.json(integrations.deliveries(req.user.org_id, req.params.id)));
  app.post('/api/integrations/api-keys', auth, requireAdmin, (req, res) => {
    const r = integrations.createApiKey(req.user, req.body?.name, req.body?.scope);
    audit.log(req, 'integration.api_key_create', 'api_key', r.id, { name: req.body?.name, scope: req.body?.scope === 'write' ? 'write' : 'read' });
    res.status(201).json(r);
  });
  app.delete('/api/integrations/api-keys/:id', auth, requireAdmin, (req, res) => {
    if (!integrations.revokeApiKey(req.user.org_id, req.params.id)) return bad(res, 'Key not found', 404);
    audit.log(req, 'integration.api_key_revoke', 'api_key', req.params.id);
    res.json({ ok: true });
  });
  app.post('/api/integrations/embed/rotate', auth, requireAdmin, (req, res) => {
    integrations.embedSecret(req.user.org_id, true);
    audit.log(req, 'integration.embed_rotate', 'organization', req.user.org_id);
    res.json({ ok: true });
  });
  // Make a ready-to-use widget URL for one contact (handy for testing; a CRM backend signs its own).
  app.post('/api/integrations/embed/sign', auth, requireAdmin, (req, res) => {
    const mail = email(req.body?.email);
    if (!mail) return bad(res, 'Enter a valid email');
    const p = integrations.signEmbed(req.user.org_id, mail, Math.min(Number(req.body?.ttlSec) || 30 * 86400, 90 * 86400));
    res.json({ url: `${baseUrl(req)}/embed/contact?${new URLSearchParams(p)}` });
  });

  // Personal chat alerts (Slack / Teams incoming webhook).
  app.put('/api/me/chat', auth, async (req, res) => {
    const url = String(req.body?.url || '').trim();
    if (!url) { db.prepare('UPDATE users SET chat_webhook = NULL WHERE id = ?').run(req.user.id); return res.json({ ok: true, connected: false }); }
    try {
      const checked = await integrations.checkChatUrl(url);
      db.prepare('UPDATE users SET chat_webhook = ? WHERE id = ?').run(checked, req.user.id);
      audit.log(req, 'settings.chat_alerts', 'user', req.user.id, { host: new URL(checked).hostname });
      res.json({ ok: true, connected: true });
    } catch (err) { bad(res, err.message); }
  });
  app.post('/api/me/chat/test', auth, async (req, res) => {
    const u = db.prepare('SELECT chat_webhook FROM users WHERE id = ?').get(req.user.id);
    if (!u.chat_webhook) return bad(res, 'Connect Slack or Teams first');
    if (!limits.take(`chattest:${req.user.id}`, 5, 10 * MIN)) return bad(res, 'Wait a few minutes before testing again', 429);
    try {
      const code = await integrations.sendChat(u.chat_webhook, 'Unifiedtree Documents is connected', 'You will get your document alerts here.', `${baseUrl(req)}/app#alerts`);
      if (code < 200 || code >= 300) return bad(res, `Slack/Teams answered HTTP ${code}`, 502);
      res.json({ ok: true });
    } catch (err) { bad(res, `Couldn't reach Slack/Teams: ${err.message}`, 502); }
  });

  // ───────────────────── REST API v1 (API keys) ─────────────────────
  // Authorization: Bearer utk_...   Keys act with their owner's visibility (own / team / all).
  const v1 = express.Router();
  v1.use((req, res, next) => {
    const key = (req.get('authorization') || '').replace(/^Bearer\s+/i, '');
    const u = integrations.apiKeyUser(key);
    if (!u) return res.status(401).json({ error: 'Missing or invalid API key' });
    if (!limits.take(`api:${u.key_id}`, 600, 10 * MIN)) return res.status(429).json({ error: 'Rate limit: 600 requests per 10 minutes' });
    if (req.method !== 'GET' && u.scope !== 'write') return res.status(403).json({ error: 'This API key is read-only' });
    req.user = u;
    next();
  });
  const page = (rows, req) => { const limit = Math.min(Number(req.query.limit) || 100, 1000); const offset = Math.max(0, Number(req.query.offset) || 0); return { data: rows.slice(offset, offset + limit), total: rows.length, limit, offset }; };
  v1.get('/documents', (req, res) => res.json(page(analytics.documents(req.user), req)));
  v1.get('/links', (req, res) => res.json(page(analytics.links(req.user, { documentId: req.query.documentId }).map(({ token, ...l }) => ({ ...l, url: `${baseUrl(req)}/v/${token}` })), req)));
  v1.get('/visits', (req, res) => res.json(page(analytics.visits(req.user, { documentId: req.query.documentId, since: req.query.since ? Date.parse(req.query.since) || Number(req.query.since) : undefined, limit: 2000 }), req)));
  v1.get('/viewers', (req, res) => res.json(page(analytics.viewers(req.user, { documentId: req.query.documentId }), req)));
  v1.get('/companies', (req, res) => res.json(page(companies.group(req.user), req)));
  v1.get('/contacts/:email/activity', (req, res) => {
    const a = crm.contactActivity(req.user, req.params.email);
    if (!a) return res.status(400).json({ error: 'Invalid email' });
    res.json(a);
  });
  app.use('/api/v1', v1);
  // API-key requests to create links reuse the dashboard route (same checks, same audit).
  app.post('/api/v1/links', (req, res) => {
    const key = (req.get('authorization') || '').replace(/^Bearer\s+/i, '');
    const u = integrations.apiKeyUser(key);
    if (!u || u.scope !== 'write') return res.status(u ? 403 : 401).json({ error: u ? 'This API key is read-only' : 'Missing or invalid API key' });
    req.user = u;
    createLink(req, res);
  });

  // ───────────────────── CRM widget ─────────────────────
  // <iframe src="https://docs.yourcompany.com/embed/contact?org=1&email=...&exp=...&sig=..."></iframe>
  // The URL is signed with the embed secret (Integrations page) by your CRM's server, so it can't be
  // forged for other contacts. EMBED_ORIGINS lists the sites allowed to frame it.
  app.get('/embed/contact', (req, res) => {
    res.removeHeader('X-Frame-Options');
    res.set('Content-Security-Policy', `default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; frame-ancestors ${(process.env.EMBED_ORIGINS || "'self'").trim()}`);
    if (!integrations.verifyEmbed(req.query)) return res.status(403).type('text/plain').send('This widget link is invalid or has expired.');
    const orgUser = { id: 0, org_id: Number(req.query.org), role: 'admin' }; // a contact's whole history in the company
    const a = crm.contactActivity(orgUser, req.query.email);
    const o = db.prepare('SELECT id AS org_id, name AS org_name, brand_name, brand_color, brand_logo FROM organizations WHERE id = ?').get(orgUser.org_id);
    res.type('html').send(crm.widgetHtml(a, brandOf(o)));
  });

  // ───────────────────────────── Pages ─────────────────────────────

  const pub = path.join(__dirname, '..', 'public');
  // App files are always re-checked with the server (cheap: unchanged files answer 304), so a
  // reload never runs an old copy. Open tabs learn about a new version from /api/version.
  const fresh = { setHeaders: (res) => res.set('Cache-Control', 'no-cache') };
  const sendPage = (file) => (_req, res) => res.sendFile(path.join(pub, file), { headers: { 'Cache-Control': 'no-cache' } });
  const fileStamp = (f) => { try { return fs.statSync(path.join(pub, f)).mtimeMs; } catch { return 0; } };
  const version = () => Math.max(...['app.html', 'static/app.js', 'static/app.css'].map(fileStamp)).toString(36);
  app.get('/api/version', (_req, res) => { res.set('Cache-Control', 'no-store'); res.json({ version: version() }); });
  app.get('/v/:token', sendPage('viewer.html'));
  app.get('/', (_req, res) => res.redirect('/app'));
  app.get('/app', sendPage('app.html'));
  app.get('/login', sendPage('login.html'));
  app.use('/static', express.static(path.join(pub, 'static'), fresh));
  // PDF.js (renders pages in the viewer so we can time each page). .mjs must be served as JavaScript.
  app.use('/vendor/pdfjs', express.static(path.join(path.dirname(require.resolve('pdfjs-dist/package.json')), 'build'), {
    setHeaders: (res, file) => { if (file.endsWith('.mjs')) res.set('Content-Type', 'text/javascript; charset=utf-8'); },
  }));

  app.use(errorHandler());
  return app;
}

// Secure (HTTPS-only) whenever the request came over HTTPS, or always with cookieSecure.
// Behind a proxy that terminates HTTPS, set TRUST_PROXY so req.secure is detected.
function setSessionCookie(req, res, token, cookieSecure) {
  res.cookie('ut_session', token, { httpOnly: true, sameSite: 'lax', secure: !!(cookieSecure || req.secure), maxAge: 7 * 24 * 3600 * 1000 });
}

module.exports = { createApp };
