// Static demo for GitHub Pages: answers the app's API calls in the browser from data recorded by
// scripts/build-demo.js (the real app, seeded with sample data, per role). Nothing is saved.
//   - GET requests return the recorded answer for the chosen role (Admin, Manager or Sales).
//   - Dates move forward with the clock, so "2 h ago" and "viewing now" stay true to the demo.
//   - Anything that would change data answers "This is a demo: changes aren't saved."
(() => {
  const ROLE_KEY = 'ut_demo_role';
  const base = new URL('.', document.currentScript.src.replace(/static\/demo\.js.*$/, '')).href;
  const realFetch = window.fetch.bind(window);
  let data = null, ready = null;
  const load = () => (data ||= realFetch(`${base}data/demo.json`).then((r) => r.json()).then((d) => { ready = d; return d; }));
  load();
  // Document files are copied next to the page (files/<id>.<ext>).
  window.__demoFile = (id) => `${base}${(ready && ready.files[id]) || `files/${id}.pdf`}`;

  const role = () => { try { return localStorage.getItem(ROLE_KEY); } catch { return null; } };
  const setRole = (email) => { try { if (email) localStorage.setItem(ROLE_KEY, email); else localStorage.removeItem(ROLE_KEY); } catch { /* private mode */ } };

  // Shift recorded times so the demo always looks current.
  function shift(value, delta, days) {
    if (Array.isArray(value)) return value.map((v) => shift(v, delta, days));
    if (value && typeof value === 'object') { const o = {}; for (const [k, v] of Object.entries(value)) o[k] = shift(v, delta, days); return o; }
    if (typeof value === 'number' && value > 1.5e12 && value < 2.5e12) return value + delta;
    if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
      const d = new Date(`${value}T12:00:00`); d.setDate(d.getDate() + days);
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    }
    return value;
  }
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const DEMO_NOTE = "This is a demo with sample data: changes aren't saved.";

  async function answer(url, method) {
    const d = await load();
    const u = new URL(url, location.href);
    const path = u.pathname.replace(/^.*?\/api\//, '/api/');
    const full = path + (u.search || '');
    // Sign-in, as on the real demo login page.
    if (path === '/api/auth/demo-users') return json(d.demoUsers);
    if (path === '/api/auth/demo-login' && method === 'POST') return null; // handled with the body below
    if (path === '/api/auth/logout') { setRole(null); return json({ ok: true }); }
    if (path === '/api/auth/sso/check') return json({ sso: false, enforced: false });
    if (path === '/api/version') return json({ version: 'demo' });
    if (method !== 'GET' && method !== 'HEAD') { toast(DEMO_NOTE); return json({ error: DEMO_NOTE }, 403); }
    const who = role();
    const rec = who && d.roles[who];
    if (!rec) return json({ error: 'Pick a role to open the demo' }, 401);
    const delta = Date.now() - d.builtAt;
    const days = Math.round(delta / 86400000);
    let hit = rec[full];
    if (hit === undefined) hit = rec[path]; // e.g. audit filters: show the unfiltered list
    if (hit === undefined) {
      if (path === '/api/overlap') return json([]);
      return json({ error: 'Not part of the demo' }, 404);
    }
    return json(shift(hit, delta, days));
  }

  window.fetch = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input.url;
    if (!/\/api\//.test(url)) return realFetch(input, init);
    const method = String(init.method || (typeof input === 'object' && input.method) || 'GET').toUpperCase();
    const u = new URL(url, location.href);
    if (u.pathname.endsWith('/api/auth/demo-login')) {
      const d = await load();
      let email = null; try { email = JSON.parse(init.body || '{}').email; } catch { /* ignore */ }
      if (!d.roles[email]) return json({ error: 'Pick one of the roles above' }, 400);
      setRole(email);
      return json({ ok: true });
    }
    if (u.pathname.endsWith('/api/auth/login')) return json({ error: 'This demo has no passwords: pick a role above.' }, 400);
    return answer(url, method);
  };

  // Downloads and exports don't exist in the demo.
  document.addEventListener('click', (e) => {
    const a = e.target.closest && e.target.closest('a[href*="/api/"]');
    if (!a) return;
    e.preventDefault();
    toast('Exports are not part of the demo.');
  }, true);

  function toast(text) {
    let t = document.getElementById('demoToast');
    if (!t) { t = Object.assign(document.createElement('div'), { id: 'demoToast', className: 'demo-toast' }); document.body.appendChild(t); }
    t.textContent = text; t.hidden = false;
    clearTimeout(toast.timer); toast.timer = setTimeout(() => { t.hidden = true; }, 3500);
  }

  const style = document.createElement('style');
  style.textContent = `.demo-ribbon { position: fixed; left: 50%; bottom: 0; transform: translateX(-50%); z-index: 80; padding: 4px 12px; border-radius: 8px 8px 0 0;
      background: #15211e; color: #e8f1ee; font: 500 12px/1.4 Inter, system-ui, sans-serif; box-shadow: 0 -2px 10px rgba(0,0,0,.2); white-space: nowrap; }
    .demo-ribbon a { color: #6fdcc4; }
    .demo-toast { position: fixed; left: 50%; top: 16px; transform: translateX(-50%); z-index: 90; max-width: calc(100vw - 32px); padding: 10px 14px; border-radius: 10px;
      background: #15211e; color: #fff; font: 500 13.5px/1.4 Inter, system-ui, sans-serif; box-shadow: 0 10px 30px rgba(0,0,0,.25); }
    @media (max-width: 640px) { .demo-ribbon { font-size: 11px; white-space: normal; text-align: center; width: calc(100vw - 16px); } }`;
  document.head.appendChild(style);

  // A thin ribbon so nobody mistakes the demo for the real thing.
  document.addEventListener('DOMContentLoaded', () => {
    const bar = document.createElement('div');
    bar.className = 'demo-ribbon';
    bar.innerHTML = 'Demo with sample data · nothing you do is saved · <a href="https://github.com/aniledulakanti24/documentSharing" target="_blank" rel="noopener">Get the code</a>';
    document.body.appendChild(bar);
  });
})();
