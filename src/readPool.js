// Runs reports (reports.js) either inline or on a pool of worker threads.
//
//   createReadPool({ file, size })    worker threads, each with a read-only connection to `file`
//   createInlineReads(reports)        same interface, runs on the calling thread (tests, :memory:)
//
// The pool also shares work: identical requests arriving together (the same person with two tabs,
// or every admin of a company, whose reports are identical) are computed once and reused for
// FRESH_MS. Any change made by staff (a non-GET API call) starts a new generation, so people
// always see their own changes straight away; only viewer activity can be up to FRESH_MS old.
const path = require('node:path');
const os = require('node:os');
const { Worker } = require('node:worker_threads');

const FRESH_MS = 2000;
const TIMEOUT_MS = 30_000;

// What a report depends on: who is asking (their visibility) and the arguments.
// Admins of one company share a key, since they all see the same data.
function keyOf(name, [user, ...rest]) {
  const who = user ? (user.role === 'admin' ? `org${user.org_id}:all` : `u${user.id}:${user.role}:${user.team_id ?? ''}`) : '';
  return `${name}|${who}|${JSON.stringify(rest)}`;
}

function createReadPool({ file, size = Math.max(1, Math.min(6, os.availableParallelism() - 1)) }) {
  const workers = [];
  let seq = 0, generation = 0;
  const cache = new Map();
  // One shared queue: whichever worker is free takes the next job, so a quick report never waits
  // behind a slow one that happened to be sent to the same worker.
  const queue = [];
  function pump() {
    for (const slot of workers) {
      if (!queue.length) return;
      if (slot.job) continue;
      const job = queue.shift();
      slot.job = job;
      slot.w.postMessage({ id: job.id, name: job.name, args: job.args });
    }
  }

  function spawn(i) {
    const w = new Worker(path.join(__dirname, 'readWorker.js'), { workerData: { file } });
    const slot = { w, job: null };
    w.on('message', ({ id, result, error }) => {
      const job = slot.job;
      slot.job = null;
      if (job && job.id === id && !job.done) {
        job.done = true;
        clearTimeout(job.timer);
        error ? job.reject(new Error(error)) : job.resolve(result);
      }
      pump();
    });
    const fail = (err) => {
      const job = slot.job;
      slot.job = null;
      if (job && !job.done) { job.done = true; clearTimeout(job.timer); job.reject(err); }
      if (!closed) { workers[i] = spawn(i); pump(); } // replace a crashed worker
    };
    w.on('error', fail);
    w.on('exit', (code) => { if (code !== 0) fail(new Error(`Report worker stopped (${code})`)); });
    w.unref();
    return slot;
  }
  let closed = false;
  for (let i = 0; i < size; i++) workers.push(spawn(i));

  function send(name, args) {
    return new Promise((resolve, reject) => {
      const job = { id: ++seq, name, args, resolve, reject, done: false };
      job.timer = setTimeout(() => {
        if (job.done) return;
        job.done = true;
        const at = queue.indexOf(job);
        if (at >= 0) queue.splice(at, 1);
        reject(new Error('The report took too long. Try again in a moment.'));
      }, TIMEOUT_MS);
      queue.push(job);
      pump();
    });
  }

  return {
    mode: `${size} worker thread${size === 1 ? '' : 's'}`,
    run(name, ...args) {
      const key = `${generation}|${keyOf(name, args)}`;
      const hit = cache.get(key);
      if (hit && Date.now() - hit.at < FRESH_MS) return hit.p;
      const p = send(name, args);
      cache.set(key, { at: Date.now(), p });
      p.catch(() => cache.delete(key));
      if (cache.size > 2000) for (const [k, v] of cache) if (Date.now() - v.at >= FRESH_MS) cache.delete(k);
      return p;
    },
    changed() { generation++; cache.clear(); },
    stats: () => ({ workers: workers.length, busy: workers.filter((s) => s.job).length, queued: queue.length, cached: cache.size }),
    async close() { closed = true; await Promise.all(workers.map((s) => s.w.terminate())); },
  };
}

function createInlineReads(reports) {
  return {
    mode: 'inline',
    run(name, ...args) {
      try { return Promise.resolve(reports[name](...args)); } catch (err) { return Promise.reject(err); }
    },
    changed() {},
    stats: () => ({ workers: 0, busy: 0, queued: 0, cached: 0 }),
    async close() {},
  };
}

module.exports = { createReadPool, createInlineReads };
