const crypto = require('node:crypto');

const SESSION_TTL_MS = 7 * 24 * 3600 * 1000;

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

function verifyPassword(password, stored) {
  const [salt, hash] = String(stored).split(':');
  if (!salt || !hash) return false;
  const test = crypto.scryptSync(password, salt, 64);
  const known = Buffer.from(hash, 'hex');
  return known.length === test.length && crypto.timingSafeEqual(known, test);
}

function randomToken(bytes = 24) {
  return crypto.randomBytes(bytes).toString('base64url');
}

function createSession(db, userId) {
  const token = randomToken(32);
  db.prepare('INSERT INTO auth_sessions (token, user_id, expires_at) VALUES (?,?,?)')
    .run(token, userId, Date.now() + SESSION_TTL_MS);
  return token;
}

// Express middleware: resolves the bearer token / cookie to req.user.
function requireAuth(db) {
  const stmt = db.prepare(`
    SELECT u.id, u.org_id, u.name, u.email, u.role, u.title, u.team_id,
           t.name AS team_name, o.name AS org_name,
           (SELECT GROUP_CONCAT(name, ', ') FROM teams WHERE manager_id = u.id) AS manages
    FROM auth_sessions s
    JOIN users u ON u.id = s.user_id
    JOIN organizations o ON o.id = u.org_id
    LEFT JOIN teams t ON t.id = u.team_id
    WHERE s.token = ? AND s.expires_at > ? AND u.active = 1`);
  return (req, res, next) => {
    const header = req.get('authorization') || '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : readCookie(req, 'ut_session');
    const user = token && stmt.get(token, Date.now());
    if (!user) return res.status(401).json({ error: 'Not signed in' });
    req.user = user;
    req.authToken = token;
    next();
  };
}

function requireAdmin(req, res, next) {
  if (req.user.role !== 'admin') return res.status(403).json({ error: 'Admins only' });
  next();
}

function readCookie(req, name) {
  const raw = req.get('cookie') || '';
  for (const part of raw.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return decodeURIComponent(v.join('='));
  }
  return null;
}

module.exports = { hashPassword, verifyPassword, randomToken, createSession, requireAuth, requireAdmin, readCookie };
