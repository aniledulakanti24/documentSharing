// A background thread that answers report requests (see reports.js) from its own read-only
// database connection. SQLite in WAL mode lets these read while the main thread writes.
const { parentPort, workerData } = require('node:worker_threads');
const { DatabaseSync } = require('node:sqlite');
const { reportsFor } = require('./reports');

const db = new DatabaseSync(workerData.file, { readOnly: true });
db.exec('PRAGMA busy_timeout = 5000; PRAGMA temp_store = MEMORY;');
const reports = reportsFor(db);

parentPort.on('message', ({ id, name, args }) => {
  try {
    if (typeof reports[name] !== 'function') throw new Error(`Unknown report: ${name}`);
    parentPort.postMessage({ id, result: reports[name](...args) });
  } catch (err) {
    parentPort.postMessage({ id, error: err.message });
  }
});
