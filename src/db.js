// Database layer — uses Node's built-in SQLite (node:sqlite, Node >= 22.13).
const path = require('node:path');
const fs = require('node:fs');
const { DatabaseSync } = require('node:sqlite');

const SCHEMA = `
PRAGMA foreign_keys = ON;
PRAGMA journal_mode = WAL;

CREATE TABLE IF NOT EXISTS organizations (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  name        TEXT NOT NULL,
  created_at  INTEGER NOT NULL
);

-- Mirrors Unifiedtree CRM: teams are led by a manager.
CREATE TABLE IF NOT EXISTS teams (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  org_id      INTEGER NOT NULL REFERENCES organizations(id),
  name        TEXT NOT NULL,
  manager_id  INTEGER,
  created_at  INTEGER NOT NULL
);

-- Roles follow the CRM: admin (scope all), manager (scope team), sales (scope own).
CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  org_id        INTEGER NOT NULL REFERENCES organizations(id),
  team_id       INTEGER REFERENCES teams(id),
  name          TEXT NOT NULL,
  title         TEXT,
  email         TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  role          TEXT NOT NULL CHECK (role IN ('admin','manager','sales')),
  created_at    INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS auth_sessions (
  token       TEXT PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at  INTEGER NOT NULL
);

-- Documents belong to the organization (a shared library).
CREATE TABLE IF NOT EXISTS documents (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  org_id         INTEGER NOT NULL REFERENCES organizations(id),
  uploaded_by    INTEGER NOT NULL REFERENCES users(id),
  title          TEXT NOT NULL,
  original_name  TEXT NOT NULL,
  mime_type      TEXT NOT NULL,
  size_bytes     INTEGER NOT NULL,
  storage_name   TEXT NOT NULL,
  created_at     INTEGER NOT NULL,
  deleted_at     INTEGER
);

-- Data room: a set of documents (optionally in folders) shared through ONE link.
-- Rooms are sharing objects, so they follow the own/team/all scope of their creator.
CREATE TABLE IF NOT EXISTS data_rooms (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  org_id       INTEGER NOT NULL REFERENCES organizations(id),
  name         TEXT NOT NULL,
  description  TEXT,
  created_by   INTEGER NOT NULL REFERENCES users(id),
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER,
  archived_at  INTEGER
);
CREATE TABLE IF NOT EXISTS data_room_items (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  room_id      INTEGER NOT NULL REFERENCES data_rooms(id),
  document_id  INTEGER NOT NULL REFERENCES documents(id),
  folder       TEXT,
  position     INTEGER NOT NULL DEFAULT 0,
  added_at     INTEGER NOT NULL,
  UNIQUE (room_id, document_id)
);

-- A share link is owned by the employee who created it.
-- Many employees can create many links for the same document.
-- A link points at EITHER one document (document_id) OR a data room (room_id).
CREATE TABLE IF NOT EXISTS share_links (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  org_id           INTEGER NOT NULL REFERENCES organizations(id),
  document_id      INTEGER REFERENCES documents(id),
  room_id          INTEGER REFERENCES data_rooms(id),
  created_by       INTEGER NOT NULL REFERENCES users(id),
  token            TEXT NOT NULL UNIQUE,
  label            TEXT,              -- recipient name, e.g. "Jonas Silva"
  recipient_company TEXT,             -- CRM customer, e.g. "Northwind Foods"
  recipient_email  TEXT,
  require_email    INTEGER NOT NULL DEFAULT 0,
  allow_download   INTEGER NOT NULL DEFAULT 0,
  expires_at       INTEGER,
  revoked_at       INTEGER,
  created_at       INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_links_owner ON share_links(org_id, created_by);
CREATE INDEX IF NOT EXISTS idx_links_doc   ON share_links(document_id);

-- One row per "open" of a link. Heartbeats extend it while the viewer watches.
CREATE TABLE IF NOT EXISTS view_sessions (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  link_id         INTEGER NOT NULL REFERENCES share_links(id),
  session_key     TEXT NOT NULL,
  visitor_id      TEXT NOT NULL,
  viewer_email    TEXT,
  ip              TEXT,
  user_agent      TEXT,
  started_at      INTEGER NOT NULL,
  last_seen_at    INTEGER NOT NULL,   -- any heartbeat (tab open)
  last_active_at  INTEGER NOT NULL,   -- heartbeat while the tab was visible
  active_seconds  INTEGER NOT NULL DEFAULT 0,
  ended_at        INTEGER
);
CREATE INDEX IF NOT EXISTS idx_views_link ON view_sessions(link_id);
CREATE INDEX IF NOT EXISTS idx_views_active ON view_sessions(last_active_at);

-- Seconds each visit spent on each page (page-by-page analytics).
CREATE TABLE IF NOT EXISTS view_pages (
  session_id  INTEGER NOT NULL REFERENCES view_sessions(id) ON DELETE CASCADE,
  page        INTEGER NOT NULL,
  seconds     INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (session_id, page)
);

-- Earlier files of a document; links always serve the latest one.
CREATE TABLE IF NOT EXISTS document_versions (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  document_id    INTEGER NOT NULL REFERENCES documents(id),
  version        INTEGER NOT NULL,
  original_name  TEXT NOT NULL,
  mime_type      TEXT NOT NULL,
  size_bytes     INTEGER NOT NULL,
  storage_name   TEXT NOT NULL,
  uploaded_by    INTEGER NOT NULL REFERENCES users(id),
  created_at     INTEGER NOT NULL
);

-- In-app alerts for the person who shared the link.
CREATE TABLE IF NOT EXISTS notifications (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id      INTEGER NOT NULL REFERENCES users(id),
  type         TEXT NOT NULL,
  title        TEXT NOT NULL,
  body         TEXT,
  link_id      INTEGER,
  document_id  INTEGER,
  created_at   INTEGER NOT NULL,
  read_at      INTEGER
);
CREATE INDEX IF NOT EXISTS idx_notif_user ON notifications(user_id, created_at);

-- Someone opening a data-room link. Each document they open inside it is a normal
-- view_session with document_id + room_visit_id, so page/time tracking works the same.
CREATE TABLE IF NOT EXISTS room_visits (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  link_id          INTEGER NOT NULL REFERENCES share_links(id),
  session_key      TEXT NOT NULL,
  visitor_id       TEXT NOT NULL,
  viewer_email     TEXT,
  ip               TEXT,
  user_agent       TEXT,
  started_at       INTEGER NOT NULL,
  last_seen_at     INTEGER NOT NULL,
  nda_accepted_at  INTEGER
);
CREATE INDEX IF NOT EXISTS idx_room_visits_link ON room_visits(link_id);

-- A rep logging that they followed up with a viewer (by viewer identity: email or anon browser).
-- CRM sync (HubSpot / Salesforce): one connection per company and CRM, plus a delivery queue.
CREATE TABLE IF NOT EXISTS crm_connections (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  org_id        INTEGER NOT NULL REFERENCES organizations(id),
  provider      TEXT NOT NULL CHECK (provider IN ('hubspot','salesforce')),
  access_token  TEXT NOT NULL,
  refresh_token TEXT,
  instance_url  TEXT,
  events        TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'connected',
  last_status   TEXT,
  last_sync_at  INTEGER,
  connected_by  INTEGER REFERENCES users(id),
  created_at    INTEGER NOT NULL,
  UNIQUE (org_id, provider)
);
CREATE TABLE IF NOT EXISTS crm_deliveries (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  org_id          INTEGER NOT NULL,
  provider        TEXT NOT NULL,
  event           TEXT NOT NULL,
  email           TEXT NOT NULL,
  payload         TEXT NOT NULL,
  status          TEXT NOT NULL DEFAULT 'pending',  -- pending | delivered | skipped | failed
  attempts        INTEGER NOT NULL DEFAULT 0,
  error           TEXT,
  record_id       TEXT,
  created_at      INTEGER NOT NULL,
  next_attempt_at INTEGER NOT NULL,
  delivered_at    INTEGER
);
CREATE INDEX IF NOT EXISTS idx_crm_due ON crm_deliveries(status, next_attempt_at);
CREATE INDEX IF NOT EXISTS idx_crm_org ON crm_deliveries(org_id, id);

-- Saved share settings ("Investor", "Customer quote"...). shared = 1: everyone in the company can use it.
CREATE TABLE IF NOT EXISTS link_presets (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  org_id      INTEGER NOT NULL REFERENCES organizations(id),
  user_id     INTEGER NOT NULL REFERENCES users(id),
  name        TEXT NOT NULL,
  settings    TEXT NOT NULL,             -- JSON, only the keys in PRESET_KEYS (never a passcode)
  shared      INTEGER NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_presets_org ON link_presets(org_id, shared, user_id);

CREATE TABLE IF NOT EXISTS follow_ups (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  org_id      INTEGER NOT NULL REFERENCES organizations(id),
  user_id     INTEGER NOT NULL REFERENCES users(id),
  viewer_key  TEXT NOT NULL,
  note        TEXT,
  created_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_followups ON follow_ups(org_id, viewer_key, created_at);

-- One-time codes emailed to viewers to prove they own the address they typed.
CREATE TABLE IF NOT EXISTS email_codes (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  link_id     INTEGER NOT NULL REFERENCES share_links(id),
  email       TEXT NOT NULL,
  code_hash   TEXT NOT NULL,
  attempts    INTEGER NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL,
  expires_at  INTEGER NOT NULL,
  used_at     INTEGER
);
CREATE INDEX IF NOT EXISTS idx_email_codes ON email_codes(link_id, email, created_at);

-- Questions viewers ask inside a document (optionally about a page), and the rep's answer.
CREATE TABLE IF NOT EXISTS questions (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  link_id       INTEGER NOT NULL REFERENCES share_links(id),
  document_id   INTEGER REFERENCES documents(id),
  session_id    INTEGER,
  visitor_id    TEXT NOT NULL,
  viewer_email  TEXT,
  email_verified INTEGER NOT NULL DEFAULT 0,
  page          INTEGER,
  body          TEXT NOT NULL,
  created_at    INTEGER NOT NULL,
  answer        TEXT,
  answered_by   INTEGER REFERENCES users(id),
  answered_at   INTEGER
);
CREATE INDEX IF NOT EXISTS idx_questions_link ON questions(link_id, created_at);

-- Who did what, for admins (sign-ins, uploads, shares, user changes, exports...).
CREATE TABLE IF NOT EXISTS audit_log (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  org_id       INTEGER NOT NULL,
  user_id      INTEGER,
  action       TEXT NOT NULL,
  target_type  TEXT,
  target_id    INTEGER,
  details      TEXT,
  ip           TEXT,
  created_at   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_org ON audit_log(org_id, created_at);

-- Outgoing webhooks: your CRM / Zapier / any system gets signed JSON events.
CREATE TABLE IF NOT EXISTS webhooks (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  org_id           INTEGER NOT NULL,
  url              TEXT NOT NULL,
  secret           TEXT NOT NULL,
  events           TEXT NOT NULL DEFAULT '*',   -- comma list or *
  active           INTEGER NOT NULL DEFAULT 1,
  created_by       INTEGER,
  created_at       INTEGER NOT NULL,
  last_status      TEXT,
  last_delivery_at INTEGER
);
CREATE TABLE IF NOT EXISTS webhook_deliveries (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  webhook_id      INTEGER NOT NULL REFERENCES webhooks(id) ON DELETE CASCADE,
  event           TEXT NOT NULL,
  payload         TEXT NOT NULL,
  status          TEXT NOT NULL DEFAULT 'pending', -- pending | delivered | failed
  attempts        INTEGER NOT NULL DEFAULT 0,
  response_code   INTEGER,
  error           TEXT,
  created_at      INTEGER NOT NULL,
  next_attempt_at INTEGER NOT NULL,
  delivered_at    INTEGER
);
CREATE INDEX IF NOT EXISTS idx_deliveries_due ON webhook_deliveries(status, next_attempt_at);

-- API keys for the REST API (/api/v1). Only a hash is stored; the key is shown once.
CREATE TABLE IF NOT EXISTS api_keys (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  org_id        INTEGER NOT NULL,
  user_id       INTEGER NOT NULL,     -- acts with this person's visibility
  name          TEXT NOT NULL,
  prefix        TEXT NOT NULL,
  key_hash      TEXT NOT NULL UNIQUE,
  scope         TEXT NOT NULL DEFAULT 'read', -- read | write
  created_at    INTEGER NOT NULL,
  last_used_at  INTEGER,
  revoked_at    INTEGER
);

-- Single sign-on handshakes in progress (OpenID Connect state / nonce / PKCE), 10 minutes max.
CREATE TABLE IF NOT EXISTS sso_states (
  state          TEXT PRIMARY KEY,
  org_id         INTEGER NOT NULL,
  nonce          TEXT NOT NULL,
  code_verifier  TEXT NOT NULL,
  created_at     INTEGER NOT NULL
);

-- After a correct code, the viewer's browser gets a token so they don't need a new code
-- on every visit (30 days, same link + same email).
CREATE TABLE IF NOT EXISTS email_verifications (
  token_hash  TEXT PRIMARY KEY,
  link_id     INTEGER NOT NULL REFERENCES share_links(id),
  email       TEXT NOT NULL,
  created_at  INTEGER NOT NULL,
  expires_at  INTEGER NOT NULL
);
`;

// Columns added after the first release. Added in place so existing databases keep working.
const ADDED_COLUMNS = {
  documents: {
    version: 'INTEGER NOT NULL DEFAULT 1',
    page_count: 'INTEGER',
    updated_at: 'INTEGER',
  },
  share_links: {
    room_id: 'INTEGER',             // set for data-room links
    verify_email: 'INTEGER NOT NULL DEFAULT 0', // viewers must prove their email with a one-time code
    password_hash: 'TEXT',          // passcode protection
    allow_list: 'TEXT',             // emails / domains allowed, one per line
    block_list: 'TEXT',             // emails / domains blocked, one per line
    nda_text: 'TEXT',               // terms the viewer must accept first
    watermark: 'INTEGER NOT NULL DEFAULT 0',
    notify: 'INTEGER NOT NULL DEFAULT 1',
    require_name: 'INTEGER NOT NULL DEFAULT 0', // viewer must give their name (and email) first
    room_folders: 'TEXT',           // data room links: JSON list of folders this link may see (NULL = all; "" = documents without a folder)
  },
  view_sessions: {
    document_id: 'INTEGER',         // the document actually viewed (needed for data rooms)
    current_page: 'INTEGER',        // page on screen at the last ping (live follow-along)
    email_verified: 'INTEGER NOT NULL DEFAULT 0', // viewer proved the email with a code
    tz: 'TEXT',                     // viewer's time zone, for "best time to reach"
    room_visit_id: 'INTEGER',
    doc_version: 'INTEGER',
    pages_viewed: 'INTEGER NOT NULL DEFAULT 0',
    page_count: 'INTEGER',
    downloaded_at: 'INTEGER',
    nda_accepted_at: 'INTEGER',
    completed_notified: 'INTEGER NOT NULL DEFAULT 0',
    viewer_name: 'TEXT',            // name the viewer typed at the gate
  },
};

function migrate(db) {
  ADDED_COLUMNS.notifications = { room_id: 'INTEGER' };
  ADDED_COLUMNS.room_visits = { email_verified: 'INTEGER NOT NULL DEFAULT 0', viewer_name: 'TEXT' };
  // Deactivated people can't sign in; their history stays for reporting.
  ADDED_COLUMNS.users = {
    active: 'INTEGER NOT NULL DEFAULT 1', deactivated_at: 'INTEGER',
    email_alerts: "TEXT NOT NULL DEFAULT 'instant'", // instant | daily | off
    last_digest_at: 'INTEGER',
    updated_at: 'INTEGER',
    scim_external_id: 'TEXT',                  // the identity provider's id for this person (SCIM)
  };
  // Branding shown to customers on the viewer.
  ADDED_COLUMNS.organizations = {
    brand_name: 'TEXT', brand_color: 'TEXT', brand_logo: 'TEXT',
    // Single sign-on (OpenID Connect): Microsoft Entra ID, Okta, Google Workspace, Auth0...
    sso_issuer: 'TEXT', sso_client_id: 'TEXT', sso_client_secret: 'TEXT',
    sso_domains: 'TEXT',                       // email domains that sign in this way
    sso_enforced: 'INTEGER NOT NULL DEFAULT 0', // non-admins of those domains can't use a password
    embed_secret: 'TEXT',                      // signs CRM widget URLs
    scim_token_hash: 'TEXT',                   // SCIM provisioning token (sha256; the token itself is shown once)
    saml_entry_point: 'TEXT', saml_idp_cert: 'TEXT', saml_idp_issuer: 'TEXT', // SAML single sign-on (instead of OIDC)
  };
  ADDED_COLUMNS.users.chat_webhook = 'TEXT';   // personal Slack / Teams incoming-webhook for alerts
  Object.assign(ADDED_COLUMNS.share_links, {
    allow_questions: 'INTEGER NOT NULL DEFAULT 1',
    screenshot_protect: 'INTEGER NOT NULL DEFAULT 0',
  });
  Object.assign(ADDED_COLUMNS.documents, {
    preview_name: 'TEXT',      // PDF made from an Office file, shown in the viewer
    preview_status: 'TEXT',    // pending | ready | failed | unavailable
    preview_error: 'TEXT',
  });
  Object.assign(ADDED_COLUMNS.view_sessions, {
    country: 'TEXT', region: 'TEXT', city: 'TEXT', location_source: 'TEXT', // proxy | timezone
    screenshot_attempts: 'INTEGER NOT NULL DEFAULT 0',
  });
  for (const [table, cols] of Object.entries(ADDED_COLUMNS)) {
    const have = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name));
    for (const [name, def] of Object.entries(cols)) {
      if (!have.has(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${def}`);
    }
  }

  // Older databases have share_links.document_id NOT NULL; data-room links need it nullable.
  // SQLite cannot drop a constraint, so rebuild the table keeping every row and id.
  const docCol = db.prepare('PRAGMA table_info(share_links)').all().find((c) => c.name === 'document_id');
  if (docCol && docCol.notnull) {
    const cols = db.prepare('PRAGMA table_info(share_links)').all().map((c) => c.name);
    const ddl = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'share_links'").get().sql
      .replace(/CREATE TABLE "?share_links"?/, 'CREATE TABLE share_links_new')
      .replace(/document_id\s+INTEGER\s+NOT NULL/, 'document_id INTEGER');
    db.exec('PRAGMA foreign_keys = OFF');
    db.exec('BEGIN');
    try {
      db.exec(ddl);
      db.exec(`INSERT INTO share_links_new (${cols.join(',')}) SELECT ${cols.join(',')} FROM share_links`);
      db.exec('DROP TABLE share_links');
      db.exec('ALTER TABLE share_links_new RENAME TO share_links');
      db.exec('CREATE INDEX IF NOT EXISTS idx_links_owner ON share_links(org_id, created_by)');
      db.exec('CREATE INDEX IF NOT EXISTS idx_links_doc ON share_links(document_id)');
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    } finally {
      db.exec('PRAGMA foreign_keys = ON');
    }
  }
  db.exec('CREATE INDEX IF NOT EXISTS idx_links_room ON share_links(room_id)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_views_doc ON view_sessions(document_id)');

  // Every visit records which document was viewed (older rows: the link's document).
  db.exec(`UPDATE view_sessions SET document_id = (SELECT document_id FROM share_links WHERE share_links.id = view_sessions.link_id)
    WHERE document_id IS NULL`);
}

function openDb(file) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  // Wait up to 5 s for a lock (background jobs, a backup or a second process) instead of failing.
  // In WAL mode, synchronous=NORMAL is crash-safe for the database and much faster per write.
  db.exec('PRAGMA busy_timeout = 5000; PRAGMA synchronous = NORMAL; PRAGMA temp_store = MEMORY;');
  db.exec(SCHEMA);
  migrate(db);
  // First start with running totals, or after an upgrade of how they are kept: (re)create the
  // triggers and build the totals once from the visits.
  db.exec('CREATE TABLE IF NOT EXISTS app_meta (key TEXT PRIMARY KEY, value TEXT)');
  const current = db.prepare("SELECT value FROM app_meta WHERE key = 'totals_version'").get()?.value === TOTALS_VERSION;
  if (!current) db.exec('DROP TRIGGER IF EXISTS totals_visit_insert; DROP TRIGGER IF EXISTS totals_visit_update; DROP TRIGGER IF EXISTS totals_visit_delete;');
  db.exec(TOTALS_SQL);
  if (!current) rebuildTotals(db);
  // Lookups by viewer email and by recipient (names, returning visitors, forwarded links, companies).
  db.exec(`CREATE INDEX IF NOT EXISTS idx_views_email ON view_sessions(viewer_email, started_at);
    CREATE INDEX IF NOT EXISTS idx_views_started ON view_sessions(started_at);
    CREATE INDEX IF NOT EXISTS idx_links_recipient ON share_links(org_id, recipient_email COLLATE NOCASE);
    CREATE INDEX IF NOT EXISTS idx_views_visitor ON view_sessions(link_id, visitor_id);
    CREATE INDEX IF NOT EXISTS idx_views_link_started ON view_sessions(link_id, started_at);
    PRAGMA optimize;`);
  return db;
}

// ── Running totals ──
// All-time numbers (views, reading time, downloads, read-through, distinct viewers) per link and
// document, so dashboards don't recount every visit on each refresh. Triggers keep them exact on
// every insert, update and delete of a visit, whatever code (or script) makes the change.
// rebuildTotals() recomputes them from scratch (on first start, or with npm run totals:rebuild).
const READ = (r) => `(CASE WHEN ${r}.page_count > 0 THEN MIN(1.0, 1.0 * ${r}.pages_viewed / ${r}.page_count) ELSE 0 END)`;
const KEY = (r) => `COALESCE(${r}.viewer_email, 'anon:' || ${r}.visitor_id)`;
const ADD = (r) => `
    INSERT INTO link_stats (link_id, document_id, views, seconds, downloads, read_sum, read_n, last_seen_at)
    VALUES (${r}.link_id, COALESCE(${r}.document_id, 0), 1, COALESCE(${r}.active_seconds, 0), ${r}.downloaded_at IS NOT NULL,
            ${READ(r)}, COALESCE(${r}.page_count, 0) > 0, ${r}.last_seen_at)
    ON CONFLICT (link_id, document_id) DO UPDATE SET
      views = views + 1, seconds = seconds + excluded.seconds, downloads = downloads + excluded.downloads,
      read_sum = read_sum + excluded.read_sum, read_n = read_n + excluded.read_n,
      last_seen_at = MAX(COALESCE(last_seen_at, 0), COALESCE(excluded.last_seen_at, 0));
    INSERT OR IGNORE INTO link_viewers (link_id, document_id, viewer_key) VALUES (${r}.link_id, COALESCE(${r}.document_id, 0), ${KEY(r)});`;
const REMOVE = (r) => `
    UPDATE link_stats SET views = views - 1, seconds = seconds - COALESCE(${r}.active_seconds, 0),
      downloads = downloads - (${r}.downloaded_at IS NOT NULL), read_sum = read_sum - ${READ(r)}, read_n = read_n - (COALESCE(${r}.page_count, 0) > 0)
    WHERE link_id = ${r}.link_id AND document_id = COALESCE(${r}.document_id, 0);`;
const RELAST = (cond) => `
    UPDATE link_stats SET last_seen_at = (SELECT MAX(x.last_seen_at) FROM view_sessions x
        WHERE x.link_id = OLD.link_id AND COALESCE(x.document_id, 0) = COALESCE(OLD.document_id, 0))
    WHERE link_id = OLD.link_id AND document_id = COALESCE(OLD.document_id, 0)
      AND OLD.last_seen_at >= COALESCE(last_seen_at, 0) AND ${cond};`;
const FORGET_VIEWER = `
    DELETE FROM link_viewers WHERE link_id = OLD.link_id AND document_id = COALESCE(OLD.document_id, 0) AND viewer_key = ${KEY('OLD')}
      AND NOT EXISTS (SELECT 1 FROM view_sessions x WHERE x.link_id = OLD.link_id AND COALESCE(x.document_id, 0) = COALESCE(OLD.document_id, 0)
                      AND ${KEY('x')} = ${KEY('OLD')});`;
const TOTALS_SQL = `
CREATE TABLE IF NOT EXISTS app_meta (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS link_stats (
  link_id      INTEGER NOT NULL,
  document_id  INTEGER NOT NULL,          -- 0 when unknown (very old visits)
  views        INTEGER NOT NULL DEFAULT 0,
  seconds      INTEGER NOT NULL DEFAULT 0,
  downloads    INTEGER NOT NULL DEFAULT 0,
  read_sum     REAL    NOT NULL DEFAULT 0, -- sum of per-visit read-through (0..1) ...
  read_n       INTEGER NOT NULL DEFAULT 0, -- ... over visits whose page count is known
  last_seen_at INTEGER,
  PRIMARY KEY (link_id, document_id)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS link_viewers (
  link_id     INTEGER NOT NULL,
  document_id INTEGER NOT NULL,
  viewer_key  TEXT    NOT NULL,             -- email, or anon:<browser id>
  PRIMARY KEY (link_id, document_id, viewer_key)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_link_stats_doc ON link_stats(document_id);
CREATE INDEX IF NOT EXISTS idx_link_viewers_doc ON link_viewers(document_id, viewer_key);

CREATE TRIGGER IF NOT EXISTS totals_visit_insert AFTER INSERT ON view_sessions BEGIN${ADD('NEW')}
END;
CREATE TRIGGER IF NOT EXISTS totals_visit_update
AFTER UPDATE OF link_id, document_id, active_seconds, pages_viewed, page_count, downloaded_at, last_seen_at, viewer_email, visitor_id ON view_sessions
BEGIN${REMOVE('OLD')}${RELAST("(OLD.link_id <> NEW.link_id OR COALESCE(OLD.document_id, 0) <> COALESCE(NEW.document_id, 0) OR NEW.last_seen_at < OLD.last_seen_at)")}${ADD('NEW')}
  -- a visit moved to another link/document or person (not done by the app, but keep exact)
  DELETE FROM link_viewers WHERE (OLD.link_id <> NEW.link_id OR COALESCE(OLD.document_id, 0) <> COALESCE(NEW.document_id, 0) OR ${KEY('OLD')} <> ${KEY('NEW')})
    AND link_id = OLD.link_id AND document_id = COALESCE(OLD.document_id, 0) AND viewer_key = ${KEY('OLD')}
    AND NOT EXISTS (SELECT 1 FROM view_sessions x WHERE x.link_id = OLD.link_id AND COALESCE(x.document_id, 0) = COALESCE(OLD.document_id, 0) AND ${KEY('x')} = ${KEY('OLD')});
END;
CREATE TRIGGER IF NOT EXISTS totals_visit_delete AFTER DELETE ON view_sessions BEGIN${REMOVE('OLD')}${RELAST('1')}${FORGET_VIEWER}
END;
`;
const TOTALS_VERSION = '2'; // bump when the tables or triggers change: they are recreated and rebuilt

function rebuildTotals(db) {
  db.exec('BEGIN');
  try {
    db.exec(`DELETE FROM link_stats; DELETE FROM link_viewers;
      INSERT INTO link_stats (link_id, document_id, views, seconds, downloads, read_sum, read_n, last_seen_at)
        SELECT v.link_id, COALESCE(v.document_id, 0), COUNT(*), COALESCE(SUM(v.active_seconds), 0), COUNT(v.downloaded_at),
               COALESCE(SUM(${READ('v')}), 0), SUM(COALESCE(v.page_count, 0) > 0), MAX(v.last_seen_at)
        FROM view_sessions v GROUP BY v.link_id, COALESCE(v.document_id, 0);
      INSERT INTO link_viewers (link_id, document_id, viewer_key)
        SELECT DISTINCT v.link_id, COALESCE(v.document_id, 0), ${KEY('v')} FROM view_sessions v;`);
    db.prepare("INSERT INTO app_meta (key, value) VALUES ('totals_version', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(TOTALS_VERSION);
    db.exec('COMMIT');
  } catch (err) { db.exec('ROLLBACK'); throw err; }
  return db.prepare('SELECT COUNT(*) AS links, COALESCE(SUM(views), 0) AS views FROM link_stats').get();
}

// Small transaction helper.
function tx(db, fn) {
  db.exec('BEGIN');
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

module.exports = { openDb, tx, rebuildTotals };
