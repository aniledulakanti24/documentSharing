// One-off backup:  npm run backup
// Writes a consistent copy of the database (VACUUM INTO) and copies new uploaded files into
// BACKUP_DIR (default data/backups), keeps the newest BACKUP_KEEP (14) database copies, then
// opens the new copy on its own to prove it can be restored.
const path = require('node:path');
const { openDb } = require('../src/db');
const { backupAll } = require('../src/ops');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const db = openDb(path.join(DATA_DIR, 'documents.db'));
const b = backupAll({ db, dir: process.env.BACKUP_DIR || path.join(DATA_DIR, 'backups'), keep: Number(process.env.BACKUP_KEEP || 14), uploadDir: path.join(DATA_DIR, 'uploads') });
db.close();
console.log(`Backup written: ${b.file}`);
console.log(`Uploaded files: ${b.files.copied} new, ${b.files.total} in total`);
console.log(b.check.ok ? `Verified: integrity ok, ${b.check.counts.documents} documents, ${b.check.counts.share_links} links, ${b.check.counts.view_sessions} visits, all files present`
  : `NOT VERIFIED: ${b.check.error || b.check.integrity}${b.check.missingFiles.length ? `, ${b.check.missingFiles.length} files missing` : ''}`);
process.exit(b.check.ok ? 0 : 1);
