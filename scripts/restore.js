// Check or restore a backup.
//
//   npm run backup:check                  check the newest backup (safe, changes nothing)
//   npm run backup:check -- <file.db>     check a specific backup
//   npm run restore -- latest --yes       put the newest backup back   (STOP THE SERVER FIRST)
//   npm run restore -- <file.db> --yes    put a specific backup back
//
// Restoring keeps the current database as documents.db.before-restore-<time>, so it can be undone.
const path = require('node:path');
const { verifyBackup, restoreBackup, latestBackup } = require('../src/ops');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const BACKUP_DIR = process.env.BACKUP_DIR || path.join(DATA_DIR, 'backups');
const args = process.argv.slice(2);
const checkOnly = args.includes('--check');
const pick = args.find((a) => !a.startsWith('--'));
const file = !pick || pick === 'latest' ? latestBackup(BACKUP_DIR) : path.resolve(pick);
if (!file) { console.error(`No backups found in ${BACKUP_DIR}. Run "npm run backup" first.`); process.exit(1); }
const uploads = path.join(path.dirname(file), 'uploads');

const show = (c) => {
  console.log(`Backup:      ${c.file}`);
  console.log(`Integrity:   ${c.integrity || c.error}`);
  console.log(`Contents:    ${Object.entries(c.counts).map(([k, v]) => `${v} ${k}`).join(', ')}`);
  console.log(`Files:       ${c.missingFiles.length ? `${c.missingFiles.length} MISSING (${c.missingFiles.slice(0, 5).join(', ')}${c.missingFiles.length > 5 ? ', …' : ''})` : 'all present'}`);
  console.log(c.ok ? 'Result:      OK - this backup can be restored' : 'Result:      PROBLEM - see above');
};

if (checkOnly) {
  const c = verifyBackup(file, uploads);
  show(c);
  process.exit(c.ok ? 0 : 1);
}
if (!args.includes('--yes')) {
  console.error('Restoring replaces the live database. Stop the server, then run again with --yes.');
  process.exit(1);
}
try {
  const r = restoreBackup({ file, dataDir: DATA_DIR, uploadsFrom: uploads });
  show(r.check);
  console.log(`Restored to: ${r.restored}`);
  if (r.keptAs) console.log(`Previous database kept as: ${r.keptAs}`);
  if (r.files) console.log(`Uploaded files restored: ${r.files.copied} copied, ${r.files.total} in the backup`);
  console.log('Start the server again.');
} catch (err) {
  console.error(`Restore failed: ${err.message}`);
  process.exit(1);
}
