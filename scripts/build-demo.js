// Builds the static demo for GitHub Pages into ./site:   npm run build:demo
//
// 1. Seeds a throw-away copy of the app with the sample data and starts the real server.
// 2. Signs in as each demo role (admin, manager, sales) and records every API answer the screens
//    use: dashboard, lists, and the detail page of every document, room, company, link, person
//    and team that role can see.
// 3. Copies the front end, the document files and PDF.js, adjusts paths so the site works from
//    any folder (https://<user>.github.io/<repo>/), and adds demo/demo.js, which answers the app's
//    requests from the recording in the browser. Nothing in the demo can change data.
const { spawn, spawnSync } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'site');
const PORT = 4700 + Math.floor(Math.random() * 200);
const BASE = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'docs-demo-'));
  const env = { ...process.env, DATA_DIR: dataDir, PORT: String(PORT), BACKUP_DISABLED: '1', READ_WORKERS: '0', SMTP_URL: '', PUBLIC_URL: '' };
  const seeded = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'seed.js')], { env, encoding: 'utf8' });
  if (seeded.status !== 0) throw new Error(`Seeding failed:\n${seeded.stderr}`);
  const server = spawn(process.execPath, [path.join(ROOT, 'src', 'server.js'), '--demo'], { env, stdio: ['ignore', 'ignore', 'pipe'] });
  let errors = '';
  server.stderr.on('data', (d) => { errors += d; });
  try {
    for (let i = 0; i < 100; i++) { try { if ((await fetch(`${BASE}/healthz`)).ok) break; } catch { /* starting */ } await sleep(100); }
    await sleep(1500); // let the background page counts finish

    const demoUsers = await (await fetch(`${BASE}/api/auth/demo-users`)).json();
    const people = ['admin', 'manager', 'sales'].map((r) => demoUsers.find((u) => u.role === r)).filter(Boolean);
    const roles = {};
    let adminCookie = null;
    // Two customers reading right now, so "Viewing now" shows the live feature (pinged again
    // before each role is recorded, as the 30-second live window is short).
    const adminLogin = await fetch(`${BASE}/api/auth/demo-login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: people[0].email }) });
    const allLinks = await (await fetch(`${BASE}/api/links`, { headers: { cookie: (adminLogin.headers.get('set-cookie') || '').split(';')[0] } })).json();
    const open = allLinks.filter((l) => !l.revoked_at && !l.has_password && !l.allow_list && !l.nda_text && !l.verify_email && l.recipient_email).slice(0, 2);
    const readers = [];
    for (const [i, l] of open.entries()) {
      const s = await (await fetch(`${BASE}/api/public/links/${l.token}/sessions`, { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ visitorId: `demo-live-${i}`, email: l.recipient_email, name: l.label || undefined, tz: 'Europe/London' }) })).json();
      if (s.sessionId) readers.push({ s, page: 2 + i }); else console.warn(`Live reader on ${l.label} could not open: ${s.error}`);
    }
    if (!readers.length) throw new Error('No live readers could open a sample link');
    const ping = () => Promise.all(readers.map(({ s, page }) => fetch(`${BASE}/api/public/sessions/${s.sessionId}/heartbeat`, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ key: s.key, seconds: 10, visible: true, pages: { [page]: 10 }, pageCount: 3, currentPage: page }) })));
    for (let i = 0; i < 6; i++) { await ping(); await sleep(150); } // a minute or so of reading
    for (const u of people) {
      await ping();
      const login = await fetch(`${BASE}/api/auth/demo-login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: u.email }) });
      const cookie = (login.headers.get('set-cookie') || '').split(';')[0];
      if (!login.ok || !cookie) throw new Error(`Could not sign in as ${u.email}`);
      if (u.role === 'admin') adminCookie = cookie;
      const rec = {};
      const get = async (url) => {
        if (url in rec) return rec[url];
        const r = await fetch(BASE + url, { headers: { cookie } });
        if (!r.ok) return null;
        rec[url] = await r.json();
        return rec[url];
      };
      for (const url of ['/api/me', '/api/config', '/api/dashboard', '/api/documents', '/api/documents/activity', '/api/links', '/api/rooms',
        '/api/companies', '/api/viewers', '/api/notifications', '/api/me/settings', '/api/me/digest', '/api/link-presets', '/api/teams',
        '/api/questions', '/api/questions?status=open']) await get(url);
      for (const d of rec['/api/documents'] || []) { await get(`/api/documents/${d.id}/detail`); await get(`/api/links?documentId=${d.id}`); }
      for (const r of rec['/api/rooms'] || []) await get(`/api/rooms/${r.id}`);
      const comps = rec['/api/companies'];
      for (const c of (Array.isArray(comps) ? comps : comps?.companies || [])) await get(`/api/companies/${encodeURIComponent(c.key)}`);
      for (const l of rec['/api/links'] || []) await get(`/api/links/${l.id}`);
      if (u.role === 'admin') {
        for (const url of ['/api/users', '/api/org/sso', '/api/org/branding', '/api/integrations', '/api/crm', '/api/audit?limit=100']) await get(url);
        for (const w of rec['/api/integrations']?.webhooks || []) await get(`/api/integrations/webhooks/${w.id}/deliveries`);
      }
      // Person and team pages (opened from "By person", "By team", "Users & teams").
      const dash = rec['/api/dashboard'] || {};
      const userIds = new Set([...(dash.byEmployee || []).map((x) => x.id), ...(rec['/api/users'] || []).map((x) => x.id)]);
      for (const id of userIds) { await get(`/api/viewers?sharedBy=${id}`); await get(`/api/links?sharedBy=${id}`); }
      for (const t of dash.byTeam || []) { await get(`/api/viewers?teamId=${t.id}`); await get(`/api/links?teamId=${t.id}`); }
      roles[u.email] = rec;
      console.log(`Recorded ${Object.keys(rec).length} answers as ${u.role} (${u.email})`);
    }

    // ── Site ──
    fs.rmSync(OUT, { recursive: true, force: true });
    fs.mkdirSync(path.join(OUT, 'static'), { recursive: true });
    fs.mkdirSync(path.join(OUT, 'data'), { recursive: true });
    fs.mkdirSync(path.join(OUT, 'files'), { recursive: true });
    fs.mkdirSync(path.join(OUT, 'vendor', 'pdfjs'), { recursive: true });

    // Document files (as the admin sees the whole library).
    const files = {};
    for (const d of roles[people[0].email]['/api/documents'] || []) {
      const r = await fetch(`${BASE}/api/documents/${d.id}/file`, { headers: { cookie: adminCookie } });
      if (!r.ok) continue;
      const ext = (String(d.original_name).split('.').pop() || 'bin').toLowerCase().replace(/[^a-z0-9]/g, '') || 'bin';
      fs.writeFileSync(path.join(OUT, 'files', `${d.id}.${ext}`), Buffer.from(await r.arrayBuffer()));
      files[d.id] = `files/${d.id}.${ext}`;
    }
    fs.writeFileSync(path.join(OUT, 'data', 'demo.json'), JSON.stringify({ builtAt: Date.now(), demoUsers: people, files, roles }));

    // Front end, with paths that work from any folder.
    const must = (text, from, to, file) => { if (!text.includes(from)) throw new Error(`${file}: expected to find ${from}`); return text.split(from).join(to); };
    const pdfjs = (s, file) => must(must(s, "import('/vendor/pdfjs/pdf.min.mjs')", "import(new URL('vendor/pdfjs/pdf.min.mjs', document.baseURI).href)", file),
      "'/vendor/pdfjs/pdf.worker.min.mjs'", "new URL('vendor/pdfjs/pdf.worker.min.mjs', document.baseURI).href", file);
    let js = fs.readFileSync(path.join(ROOT, 'public', 'static', 'app.js'), 'utf8');
    js = pdfjs(js, 'app.js');
    js = js.replace(/\/api\/documents\/\$\{([^}]+)\}\/file/g, (m, id) => `\${window.__demoFile(${id})}`);
    js = must(js, "location.href = '/login'", "location.href = 'index.html'", 'app.js');
    fs.writeFileSync(path.join(OUT, 'static', 'app.js'), js);
    fs.copyFileSync(path.join(ROOT, 'public', 'static', 'app.css'), path.join(OUT, 'static', 'app.css'));
    fs.copyFileSync(path.join(ROOT, 'demo', 'demo.js'), path.join(OUT, 'static', 'demo.js'));
    const page = (name, out) => {
      let h = fs.readFileSync(path.join(ROOT, 'public', name), 'utf8');
      h = must(h, '"/static/', '"static/', name);
      h = h.split("location.href = '/app'").join("location.href = 'app.html'");
      h = must(h, '<link rel="stylesheet" href="static/app.css">', '<link rel="stylesheet" href="static/app.css">\n<script src="static/demo.js"></script>', name);
      h = h.replace(/<title>([^<]*)<\/title>/, '<title>$1 (demo)</title>');
      fs.writeFileSync(path.join(OUT, out), h);
    };
    page('login.html', 'index.html');
    page('app.html', 'app.html');
    const pdfDir = path.join(path.dirname(require.resolve('pdfjs-dist/package.json')), 'build');
    for (const f of ['pdf.min.mjs', 'pdf.worker.min.mjs']) fs.copyFileSync(path.join(pdfDir, f), path.join(OUT, 'vendor', 'pdfjs', f));
    fs.writeFileSync(path.join(OUT, '.nojekyll'), ''); // serve files as they are
    fs.writeFileSync(path.join(OUT, '404.html'), '<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="0; url=./"><title>Demo</title><a href="./">Open the demo</a>');

    const size = (dir) => fs.readdirSync(dir, { withFileTypes: true }).reduce((n, e) => n + (e.isDirectory() ? size(path.join(dir, e.name)) : fs.statSync(path.join(dir, e.name)).size), 0);
    console.log(`Demo site written to ${OUT} (${(size(OUT) / 1048576).toFixed(1)} MB). Open site/index.html through a web server, e.g. npx serve site`);
  } finally {
    server.kill('SIGTERM');
    await sleep(300);
    fs.rmSync(dataDir, { recursive: true, force: true });
    if (errors.trim()) console.error(errors.split('\n').filter((l) => !l.startsWith('[config]')).join('\n').trim());
  }
}
main().catch((err) => { console.error(err); process.exit(1); });
