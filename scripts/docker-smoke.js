// Docker smoke test:  npm run docker:smoke      (needs Docker; works on Windows, macOS and Linux)
//
// Builds the production image and proves it works end to end:
//   1. the container starts and reports healthy (/readyz)
//   2. sign-up, upload a PDF, share it, open the link as a customer, see the view counted
//   3. a backup made inside the container passes its restore check
//   4. after a restart the data is still there (the volume works)
//   5. it stops cleanly within the timeout (graceful shutdown)
// Everything it creates (container, volume) is removed at the end. The image is kept.
const { execFileSync } = require('node:child_process');
const { makePdf } = require('../test/fixtures');

const IMAGE = process.env.IMAGE || 'unifiedtree-documents:smoke';
const NAME = `ut-smoke-${Date.now()}`;
const VOLUME = `${NAME}-data`;
const PORT = Number(process.env.SMOKE_PORT || 4599);
const BASE = `http://127.0.0.1:${PORT}`;
const sh = (args, opts = {}) => execFileSync('docker', args, { encoding: 'utf8', stdio: opts.quiet ? 'pipe' : ['ignore', 'pipe', 'inherit'], ...opts }).trim();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const step = (msg) => console.log(`\n▶ ${msg}`);
const ok = (msg) => console.log(`  ✔ ${msg}`);
function check(cond, msg) { if (!cond) throw new Error(msg); ok(msg); }

async function waitReady(seconds = 90) {
  for (let i = 0; i < seconds * 2; i++) {
    try { const r = await fetch(`${BASE}/readyz`); if (r.ok) return await r.json(); } catch { /* starting */ }
    await sleep(500);
  }
  throw new Error(`Container not ready after ${seconds} s. Logs:\n${sh(['logs', '--tail', '50', NAME], { quiet: true })}`);
}
async function api(method, path, { token, body, form } = {}) {
  const headers = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (body) headers['content-type'] = 'application/json';
  const r = await fetch(BASE + path, { method, headers, body: form || (body && JSON.stringify(body)) });
  return { status: r.status, json: await r.json().catch(() => null) };
}
const run = () => sh(['run', '-d', '--name', NAME, '-p', `${PORT}:4000`, '-v', `${VOLUME}:/data`,
  '-e', 'PUBLIC_URL=http://localhost', '-e', 'BACKUP_DISABLED=1', '--init', IMAGE]);

async function main() {
  try { sh(['version', '--format', '{{.Server.Version}}'], { quiet: true }); } catch {
    console.error('Docker is not available. Install Docker Desktop (or Docker Engine) and try again.');
    process.exit(2);
  }
  step(`Building ${IMAGE} (the first build downloads Node and LibreOffice; it can take a few minutes)`);
  execFileSync('docker', ['build', '-t', IMAGE, '.'], { stdio: 'inherit' });
  ok('image built');

  step('Starting the container');
  run();
  const ready = await waitReady();
  check(ready.ok && ready.checks.database === 'ok' && ready.checks.storage === 'ok', 'healthy: database and storage ok');
  const user = sh(['exec', NAME, 'id', '-un'], { quiet: true });
  check(user === 'node', `runs as a non-root user (${user})`);
  const soffice = sh(['exec', NAME, 'sh', '-c', 'command -v soffice || true'], { quiet: true });
  check(Boolean(soffice), `LibreOffice is installed for Office previews (${soffice})`);

  step('Using the app');
  const admin = (await api('POST', '/api/auth/register-org', { body: { orgName: 'Smoke Co', name: 'Admin', email: 'admin@smoke.test', password: 'smoke-test-pass-1' } })).json?.token;
  check(Boolean(admin), 'created a company and signed in');
  const form = new FormData();
  form.append('title', 'Smoke test');
  form.append('file', new Blob([makePdf('Smoke test', ['One', 'Two'])], { type: 'application/pdf' }), 'smoke.pdf');
  const doc = (await api('POST', '/api/documents', { token: admin, form })).json;
  check(doc?.id, 'uploaded a PDF');
  const link = (await api('POST', '/api/links', { token: admin, body: { documentId: doc.id, label: 'Customer' } })).json;
  check(link?.token, 'created a share link');
  const s = (await api('POST', `/api/public/links/${link.token}/sessions`, { body: { visitorId: 'smoke' } })).json;
  check(s?.sessionId, 'opened the link as a customer');
  await api('POST', `/api/public/sessions/${s.sessionId}/heartbeat`, { body: { key: s.key, seconds: 3, visible: true } });
  const dash = (await api('GET', '/api/dashboard', { token: admin })).json;
  check(dash?.summary?.views === 1, 'the view shows on the dashboard');

  step('Backup inside the container');
  console.log(sh(['exec', NAME, 'npm', 'run', '--silent', 'backup'], { quiet: true }).split('\n').map((l) => `  ${l}`).join('\n'));
  sh(['exec', NAME, 'npm', 'run', '--silent', 'backup:check'], { quiet: true });
  ok('backup written and verified (integrity + files)');

  step('Restarting (data must survive on the volume)');
  const t0 = Date.now();
  sh(['stop', '-t', '20', NAME], { quiet: true });
  const stopSecs = (Date.now() - t0) / 1000;
  check(stopSecs < 15, `stopped cleanly in ${stopSecs.toFixed(1)} s (graceful shutdown, not killed)`);
  const logs = execFileSync('docker', ['logs', '--tail', '10', NAME], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  check(/Stopped cleanly/.test(logs), 'shutdown log says "Stopped cleanly"');
  sh(['start', NAME], { quiet: true });
  await waitReady();
  const login = (await api('POST', '/api/auth/login', { body: { email: 'admin@smoke.test', password: 'smoke-test-pass-1' } })).json?.token;
  check(Boolean(login), 'sign-in still works after restart');
  const docs = (await api('GET', '/api/documents', { token: login })).json;
  check(docs?.length === 1 && docs[0].views === 1, 'document and its view are still there');
  const file = await fetch(`${BASE}/api/documents/${doc.id}/file`, { headers: { authorization: `Bearer ${login}` } });
  check(file.ok, 'the uploaded file is still served');

  console.log('\nDocker smoke test passed.');
}

main()
  .catch((err) => { console.error(`\n✖ ${err.message}`); process.exitCode = 1; })
  .finally(() => {
    try { execFileSync('docker', ['rm', '-f', NAME], { stdio: 'ignore' }); } catch { /* not created */ }
    try { execFileSync('docker', ['volume', 'rm', VOLUME], { stdio: 'ignore' }); } catch { /* not created */ }
  });
