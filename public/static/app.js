// Documents module for Unifiedtree CRM.
// The server decides what each person may see (same model as the CRM):
//   sales -> own links, manager -> their team's links, admin -> every link.
(() => {
  const REFRESH_MS = 5000;
  const state = { me: null, page: 'insights', linkDoc: '', linkPerson: '', detailLinkId: null, docs: [], liveCount: 0 };
  const $ = (sel, root = document) => root.querySelector(sel);
  const main = $('#main');

  // ── icons (lucide paths) ──
  const ICONS = {
    sprout: '<path d="M12 21V11"/><path d="M12 15c-4 0-6-2.5-6-6.5 3.5 0 6 2 6 6.5Z"/><path d="M12 12c0-4 2.5-6.5 6.5-6.5 0 4-2.5 6.5-6.5 6.5Z"/>',
    dashboard: '<rect width="7" height="9" x="3" y="3" rx="1"/><rect width="7" height="5" x="14" y="3" rx="1"/><rect width="7" height="9" x="14" y="12" rx="1"/><rect width="7" height="5" x="3" y="16" rx="1"/>',
    file: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M16 13H8"/><path d="M16 17H8"/><path d="M10 9H8"/>',
    link: '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>',
    eye: '<path d="M2.06 12.35a1 1 0 0 1 0-.7 10.75 10.75 0 0 1 19.88 0 1 1 0 0 1 0 .7 10.75 10.75 0 0 1-19.88 0"/><circle cx="12" cy="12" r="3"/>',
    users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
    user: '<circle cx="12" cy="8" r="5"/><path d="M20 21a8 8 0 0 0-16 0"/>',
    clock: '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',
    timer: '<path d="M10 2h4"/><path d="M12 14l3-3"/><circle cx="12" cy="14" r="8"/>',
    radio: '<path d="M4.9 19.1C1 15.2 1 8.8 4.9 4.9"/><path d="M7.8 16.2c-2.3-2.3-2.3-6.1 0-8.5"/><circle cx="12" cy="12" r="2"/><path d="M16.2 7.8c2.3 2.3 2.3 6.1 0 8.5"/><path d="M19.1 4.9C23 8.8 23 15.1 19.1 19"/>',
    plus: '<path d="M5 12h14"/><path d="M12 5v14"/>',
    logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="m16 17 5-5-5-5"/><path d="M21 12H9"/>',
    panel: '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M9 3v18"/>',
    info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/>',
    upload: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m17 8-5-5-5 5"/><path d="M12 3v12"/>',
    copy: '<rect width="14" height="14" x="8" y="8" rx="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>',
    chevron: '<path d="m9 18 6-6-6-6"/>',
    palette: '<circle cx="13.5" cy="6.5" r="1"/><circle cx="17.5" cy="10.5" r="1"/><circle cx="8.5" cy="7.5" r="1"/><circle cx="6.5" cy="12.5" r="1"/><path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.93 0 1.65-.75 1.65-1.69 0-.44-.18-.84-.44-1.13-.29-.29-.44-.65-.44-1.13a1.64 1.64 0 0 1 1.67-1.67h2c3.05 0 5.56-2.5 5.56-5.55C21.97 6.01 17.46 2 12 2Z"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/>',
    moon: '<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/>',
    monitor: '<rect width="20" height="14" x="2" y="3" rx="2"/><path d="M8 21h8"/><path d="M12 17v4"/>',
    check: '<path d="M20 6 9 17l-5-5"/>',
    search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
    printer: '<path d="M6 9V2h12v7"/><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><rect width="12" height="8" x="6" y="14"/>',
    mail: '<rect width="20" height="16" x="2" y="4" rx="2"/><path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7"/>',
    layers: '<path d="m12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83Z"/><path d="m22 17.65-9.17 4.16a2 2 0 0 1-1.66 0L2 17.65"/><path d="m22 12.65-9.17 4.16a2 2 0 0 1-1.66 0L2 12.65"/>',
    folder: '<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>',
    building: '<path d="M6 22V4a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v18Z"/><path d="M6 12H4a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2h2"/><path d="M18 9h2a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-2"/><path d="M10 6h4"/><path d="M10 10h4"/><path d="M10 14h4"/><path d="M10 18h4"/>',
    chat: '<path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/>',
    palette: '<circle cx="13.5" cy="6.5" r=".5"/><circle cx="17.5" cy="10.5" r=".5"/><circle cx="8.5" cy="7.5" r=".5"/><circle cx="6.5" cy="12.5" r=".5"/><path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.93 0 1.65-.75 1.65-1.69 0-.44-.18-.84-.44-1.13-.29-.29-.44-.65-.44-1.13a1.64 1.64 0 0 1 1.67-1.67h2c3.05 0 5.56-2.5 5.56-5.55C21.97 6.01 17.46 2 12 2z"/>',
    list: '<path d="M8 6h13"/><path d="M8 12h13"/><path d="M8 18h13"/><path d="M3 6h.01"/><path d="M3 12h.01"/><path d="M3 18h.01"/>',
    camera: '<path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z"/><circle cx="12" cy="13" r="3"/>',
    plug: '<path d="M12 22v-5"/><path d="M9 8V2"/><path d="M15 8V2"/><path d="M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8Z"/>',
    key: '<circle cx="7.5" cy="15.5" r="5.5"/><path d="m21 2-9.6 9.6"/><path d="m15.5 7.5 3 3L22 7l-3-3"/>',
    pin: '<path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="3"/>',
    bell: '<path d="M10.27 21a2 2 0 0 0 3.46 0"/><path d="M3.26 15.33A1 1 0 0 0 4 17h16a1 1 0 0 0 .74-1.67C19.41 13.96 18 12.5 18 8A6 6 0 0 0 6 8c0 4.5-1.41 5.96-2.74 7.33"/>',
  };
  const icon = (n) => `<svg class="i" viewBox="0 0 24 24" aria-hidden="true">${ICONS[n] || ''}</svg>`;

  // ── helpers ──
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmtNum = (n) => Number(n || 0).toLocaleString();
  function fmtDur(sec) {
    sec = Math.round(sec || 0);
    if (sec < 60) return `${sec}s`;
    const m = Math.floor(sec / 60), s = sec % 60;
    if (m < 60) return s ? `${m}m ${s}s` : `${m}m`;
    return `${Math.floor(m / 60)}h ${m % 60}m`;
  }
  function ago(ts) {
    if (!ts) return '—';
    const d = (Date.now() - ts) / 1000;
    if (d < 45) return 'just now';
    if (d < 3600) return `${Math.round(d / 60)} min ago`;
    if (d < 86400) return `${Math.round(d / 3600)} h ago`;
    if (d < 86400 * 7) return `${Math.round(d / 86400)} d ago`;
    return new Date(ts).toLocaleDateString();
  }
  const fmtDate = (ts) => (ts ? new Date(ts).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—');
  const fmtSize = (b) => (b > 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);
  const linkUrl = (token) => `${(state.config && state.config.shareBaseUrl) || location.origin}/v/${token}`;
  const role = () => state.me?.role;
  const ROLE_LABEL = { admin: 'Admin', manager: 'Manager', sales: 'Sales Person' };
  const WORKSPACE = { admin: 'Admin console', manager: 'Manager workspace', sales: 'Sales workspace' };
  const SCOPE_WORD = { admin: 'All', manager: 'Team', sales: 'My' };
  const AVATAR_COLORS = ['#a23b72', '#0e7c66', '#3b6e8f', '#2f7d32', '#7a4fbf', '#b5541c', '#1d62b5', '#8a6d00', '#4c5a56'];
  function avatar(name, size = 28) {
    const n = String(name || '?');
    let h = 0; for (const c of n) h = (h * 31 + c.charCodeAt(0)) >>> 0;
    const ini = n.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase();
    return `<span class="avatar" style="width:${size}px;height:${size}px;font-size:${Math.round(size * 0.38)}px;background:${AVATAR_COLORS[h % AVATAR_COLORS.length]}">${esc(ini)}</span>`;
  }
  const person = (name, sub) => `<span class="person">${avatar(name, 24)}<span class="grow"><b>${esc(name)}</b>${sub ? `<div class="small muted">${esc(sub)}</div>` : ''}</span></span>`;
  const viewerName = (v) => {
    const name = v.name || v.viewer_name, mail = v.email || v.viewer_email;
    return name && mail ? `${name} (${mail})` : name || mail || 'Anonymous visitor';
  };
  // Name in bold with the email under it (the name the viewer typed when the link asked for it).
  const whoHtml = (v) => {
    const name = v.name || v.viewer_name, mail = v.email || v.viewer_email;
    return name ? `<b>${esc(name)}</b>${mail ? `<div class="small muted">${esc(mail)}</div>` : ''}` : `<b>${esc(mail || 'Anonymous visitor')}</b>`;
  };
  const recipient = (l) => [l.recipient_company, l.recipient_email].filter(Boolean).join(' · ');

  async function api(method, url, body) {
    const opts = { method, headers: {} };
    if (body instanceof FormData) opts.body = body;
    else if (body) { opts.headers['content-type'] = 'application/json'; opts.body = JSON.stringify(body); }
    const r = await fetch(url, opts);
    if (r.status === 401) { location.href = '/login'; throw new Error('signed out'); }
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || `Request failed (${r.status})`);
    return j;
  }
  function toast(msg) {
    const t = document.createElement('div');
    t.className = 'toast'; t.textContent = msg; document.body.appendChild(t);
    setTimeout(() => t.remove(), 1800);
  }
  async function copy(text) {
    try { await navigator.clipboard.writeText(text); toast('Link copied'); } catch { prompt('Copy this link', text); }
  }
  function linkStatus(l) {
    if (l.revoked_at) return '<span class="badge bad">Disabled</span>';
    if (l.expires_at && l.expires_at < Date.now()) return '<span class="badge warn">Expired</span>';
    return '<span class="badge good">Live</span>';
  }
  const liveCell = (n) => (n > 0 ? `<span class="row" style="justify-content:flex-end"><span class="live-dot pulse"></span>${fmtNum(n)}</span>` : '0');
  const pageHead = (title, sub, actions = '') => {
    const sec = sectionOf(state.page);
    const eyebrow = sec ? `<div class="eyebrow">${sec.step ? `<span class="nav-step">${sec.step}</span>Step ${sec.step} of 4 · ` : ''}${esc(sec.sec)}${sec.hint ? `<span class="eyebrow-hint"> — ${esc(sec.hint)}</span>` : ''}</div>` : '';
    return `<div class="page-head"><div class="grow">${eyebrow}<h1 class="page-title">${title}</h1><div class="sub">${sub}</div></div>${actions}</div>`;
  };
  const today = () => new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });
  function scopeNote() {
    const msg = {
      admin: 'You are an <b>admin</b>: you see every link shared by everyone in the company, broken down by team and by person.',
      manager: `You are a <b>manager</b>: you see the links shared by you and your team${state.me.manages ? ` (<b>${esc(state.me.manages)}</b>)` : ''}. Other teams' shares stay private to them.`,
      sales: 'You see only the links <b>you</b> created and the people <b>you</b> shared with. Colleagues sharing the same document see only their own data.',
    }[role()];
    return `<div class="scope-note">${icon('info')}<div>${msg}</div></div>`;
  }

  // ── navigation ──
  // Two kinds of sections, like the CRM sidebar:
  //   DOCUMENTS - the company library, identical for every role (everyone sees every document)
  //   MY / TEAM / ALL SHARING - share links and viewing data, scoped own / team / all
  function navItems() {
    const r = role();
    const mine = (a, m, s) => ({ admin: a, manager: m, sales: s }[r]);
    const items = [
      { sec: 'Overview' },
      { id: 'insights', icon: 'dashboard', label: mine('Dashboard', 'Team dashboard', 'My dashboard') },
      { sec: 'Documents', step: 1, hint: 'Upload once, everyone can use it' },
      { id: 'upload', icon: 'upload', label: 'Upload document' },
      { id: 'library', icon: 'file', label: 'All documents' },
      { sec: 'Share', step: 2, hint: 'One link per customer' },
      { id: 'links', icon: 'link', label: mine('All share links', 'Team share links', 'My share links') },
      { id: 'rooms', icon: 'folder', label: mine('All data rooms', 'Team data rooms', 'My data rooms') },
      { sec: 'Track', step: 3, hint: 'Who opened it, and for how long' },
      { id: 'live', icon: 'radio', label: 'Viewing now', count: 'live' },
      { id: 'companies', icon: 'building', label: mine('All companies', 'Team companies', 'My companies') },
      { sec: 'Follow up', step: 4, hint: 'Answer and reach out' },
      { id: 'questions', icon: 'chat', label: 'Questions', count: 'questions' },
      { id: 'alerts', icon: 'bell', label: 'My alerts', count: 'alerts' },
    ];
    if (r === 'admin') items.push({ sec: 'Settings' }, { id: 'people', icon: 'users', label: 'Users & teams' },
      { id: 'branding', icon: 'palette', label: 'Branding' }, { id: 'sso', icon: 'key', label: 'Single sign-on' },
      { id: 'integrations', icon: 'plug', label: 'Integrations' }, { id: 'audit', icon: 'list', label: 'Audit log' });
    return items;
  }
  // Which sidebar section a page belongs to (for the "Step 2 · Share" line above page titles).
  function sectionOf(page) {
    let sec = null;
    for (const it of navItems()) { if (it.sec) sec = it; else if (it.id === page) return sec; }
    return null;
  }
  function renderNav() {
    const cur = navItems().find((it) => it.id === state.page);
    if ($('#topTitle')) $('#topTitle').textContent = cur ? cur.label : '';
    const counts = { live: state.liveCount, alerts: state.notes?.unread || 0, questions: state.openQuestions || 0 };
    $('#nav').innerHTML = navItems().map((it) => (it.sec
      ? `<div class="nav-sec" ${it.hint ? `title="${esc(it.hint)}"` : ''}>${it.step ? `<span class="nav-step">${it.step}</span>` : ''}${esc(it.sec)}</div>`
      : `<button class="nav-item ${state.page === it.id ? 'active' : ''}" data-page="${it.id}">${icon(it.icon)}<span>${esc(it.label)}</span>${it.count && counts[it.count] ? `<span class="count ${it.count === 'live' ? 'live' : ''}">${counts[it.count]}</span>` : ''}</button>`)).join('');
  }
  $('#nav').addEventListener('click', (e) => {
    const b = e.target.closest('[data-page]');
    if (b) go(b.dataset.page);
  });
  function go(page) {
    if (state.panel) closePanel(true);
    if (state.detailLinkId) closeDetail(true);
    state.page = page;
    $('#shell').classList.remove('nav-open');
    try { history.replaceState(null, '', `#${page}`); } catch { /* ignore */ }
    renderNav(); render();
  }
  // Full-page detail views sit just under the top bar, whatever its height.
  try {
    const bar = document.querySelector('.topbar');
    new ResizeObserver(() => document.documentElement.style.setProperty('--topbar-h', `${bar.offsetHeight}px`)).observe(bar);
  } catch { /* old browser: CSS fallback */ }
  // ── Colour theme (per person, kept in this browser) ──
  const ACCENTS = [['teal', 'Teal', '#0e7c66'], ['blue', 'Blue', '#1d64c8'], ['indigo', 'Indigo', '#4f46e5'], ['violet', 'Violet', '#8a3fc2'], ['rose', 'Rose', '#c23a5f'], ['orange', 'Orange', '#c2560f']];
  const theme = (() => { try { return { mode: 'system', accent: 'teal', ...JSON.parse(localStorage.getItem('ut_theme') || '{}') }; } catch { return { mode: 'system', accent: 'teal' }; } })();
  function applyTheme() {
    const r = document.documentElement;
    if (theme.mode === 'system') delete r.dataset.theme; else r.dataset.theme = theme.mode;
    if (theme.accent === 'teal') delete r.dataset.accent; else r.dataset.accent = theme.accent;
    try { localStorage.setItem('ut_theme', JSON.stringify(theme)); } catch { /* private mode */ }
    drawThemeMenu();
  }
  function drawThemeMenu() {
    const name = (ACCENTS.find((a) => a[0] === theme.accent) || ACCENTS[0])[1];
    $('#themeMenu').innerHTML = `<h3>Appearance</h3>
      <div class="seg" role="group" aria-label="Mode">${[['light', 'sun', 'Light'], ['dark', 'moon', 'Dark'], ['system', 'monitor', 'System']]
        .map(([k, ic, l]) => `<button data-theme-mode="${k}" class="${theme.mode === k ? 'on' : ''}" aria-pressed="${theme.mode === k}">${icon(ic)}${l}</button>`).join('')}</div>
      <h3>Accent colour</h3>
      <div class="swatches" role="group" aria-label="Accent colour">${ACCENTS.map(([k, l, c]) => `<button class="swatch ${theme.accent === k ? 'on' : ''}" data-theme-accent="${k}" style="background:${c}" title="${l}" aria-label="${l}" aria-pressed="${theme.accent === k}">${icon('check')}</button>`).join('')}</div>
      <div class="small muted theme-name">${name} · saved for you on this device</div>`;
  }
  $('#themeBtn').innerHTML = icon('palette');
  $('#themeBtn').onclick = (e) => { e.stopPropagation(); const m = $('#themeMenu'); m.hidden = !m.hidden; $('#themeBtn').setAttribute('aria-expanded', String(!m.hidden)); };
  $('#themeMenu').onclick = (e) => {
    e.stopPropagation();
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.themeMode) theme.mode = b.dataset.themeMode;
    if (b.dataset.themeAccent) theme.accent = b.dataset.themeAccent;
    applyTheme();
  };
  document.addEventListener('click', () => { $('#themeMenu').hidden = true; $('#themeBtn').setAttribute('aria-expanded', 'false'); });
  applyTheme();

  // A newer version of the app was deployed while this tab was open: offer a reload.
  let appVersion = null;
  async function checkVersion() {
    try {
      const { version } = await fetch('/api/version', { cache: 'no-store' }).then((r) => r.json());
      if (!appVersion) { appVersion = version; return; }
      if (version !== appVersion && !document.getElementById('updateBar')) {
        const bar = document.createElement('div');
        bar.id = 'updateBar'; bar.className = 'update-bar'; bar.setAttribute('role', 'status');
        bar.innerHTML = `<span>A new version of Documents is available.</span><button class="btn sm primary" id="updateNow">Reload</button>`;
        document.body.appendChild(bar);
        $('#updateNow').onclick = () => location.reload();
      }
    } catch { /* offline: try again later */ }
  }
  checkVersion();
  setInterval(checkVersion, 60_000);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') checkVersion(); });

  $('#menuBtn').innerHTML = icon('panel');
  $('#menuBtn').onclick = () => $('#shell').classList.toggle('nav-open');
  $('#navBackdrop').onclick = () => $('#shell').classList.remove('nav-open');

  // Phones: tables turn into stacked cards (see .table.stack in app.css). Each cell gets its
  // column name as a label, so a row reads "Views 12 · People 3 ..." instead of scrolling sideways.
  function stackTables(root = document) {
    root.querySelectorAll('table.table:not(.stack)').forEach((t) => {
      const heads = [...t.querySelectorAll('thead th')].map((th) => th.textContent.trim());
      t.querySelectorAll('tbody tr').forEach((tr) => {
        let i = 0;
        for (const td of tr.children) {
          if (td.colSpan > 1) { i += td.colSpan; continue; }
          if (heads[i]) td.setAttribute('data-label', heads[i]);
          // Long or rich values (lists, meters, buttons, menus) take a full line; short numbers pair up.
          if (td.textContent.trim().length > 14 || td.querySelector('button, select, .score, .badge, .hbar, .person')) td.classList.add('wide');
          i += 1;
        }
      });
      t.classList.add('stack');
    });
  }
  new MutationObserver(() => stackTables()).observe(document.body, { childList: true, subtree: true });
  $('#logo').innerHTML = icon('sprout');
  $('#logout').innerHTML = icon('logout');
  $('#logout').onclick = async () => { await api('POST', '/api/auth/logout').catch(() => {}); location.href = '/login'; };
  $('#newShare').innerHTML = `${icon('plus')}<span>Share a document</span>`;
  $('#newShare').onclick = async () => { if (!state.docs.length) state.docs = await api('GET', '/api/documents'); openShareModal(null); };

  // ── Insights ──
  function flowSteps(s, docs, d) {
    const open = state.openQuestions || 0;
    const hot = (d.hot || []).length;
    const steps = [
      { n: 1, t: 'Upload', ic: 'upload', done: docs.length > 0, v: `${fmtNum(docs.length)} document${docs.length === 1 ? '' : 's'} in the library`, btn: ['upload', docs.length ? 'Add another' : 'Upload first document'] },
      { n: 2, t: 'Share', ic: 'link', done: s.links > 0, v: `${fmtNum(s.links)} link${s.links === 1 ? '' : 's'} shared`, btn: ['share', 'Share a document'] },
      { n: 3, t: 'Track', ic: 'eye', done: s.views > 0, v: `${fmtNum(s.views)} views · ${fmtNum(s.active_now)} viewing now`, btn: ['live', 'See who is viewing'] },
      { n: 4, t: 'Follow up', ic: 'chat', done: s.views > 0 && !open, v: open ? `${open} question${open === 1 ? '' : 's'} waiting for you` : hot ? `${hot} engaged viewer${hot === 1 ? '' : 's'} to call` : 'Nothing waiting', btn: [open ? 'questions' : 'hot', open ? 'Answer questions' : 'Who to follow up'], warn: open > 0 },
    ];
    // The first unfinished step is "next"; finished steps get a tick.
    const next = steps.find((x) => !x.done || x.warn);
    return steps.map((x) => `<div class="flow-step ${x.done && !x.warn ? 'done' : ''} ${x === next ? 'next' : ''}">
      <div class="flow-top"><span class="flow-n">${x.done && !x.warn ? icon('check') : x.n}</span><b>${x.t}</b>${x === next ? '<span class="badge info">Next</span>' : ''}</div>
      <div class="small muted">${x.v}</div>
      <button class="btn sm ${x === next ? 'primary' : ''}" data-flow="${x.btn[0]}">${icon(x.ic)}${x.btn[1]}</button></div>`).join('');
  }

  async function renderInsights(first) {
    const [d, docs, allLinks] = await Promise.all([api('GET', '/api/dashboard'), api('GET', '/api/documents'), api('GET', '/api/links').catch(() => [])]);
    state.docs = docs;
    setLive(d.live.length);
    if (state.page !== 'insights') return;
    const s = d.summary;
    const showBy = role() !== 'sales';
    const title = { admin: 'Dashboard', manager: 'Team dashboard', sales: 'My dashboard' }[role()];
    if (first) {
      main.innerHTML = `
        ${pageHead(title, `${esc(state.me.org_name)} · ${today()}`, `<button class="btn" data-print>${icon('printer')}Print / PDF report</button>`)}
        ${scopeNote()}
        <div class="flow" id="flow"></div>
        <div class="grid stats" id="stats"></div>
        <div class="grid two">
          <div class="card"><div class="card-head"><h2 class="grow">Views over the last 14 days</h2><span class="sub">Each bar = links opened that day</span></div><div class="chart" id="chart"></div></div>
          <div class="card"><div class="card-head"><span class="live-dot pulse"></span><h2 class="grow">Viewing right now</h2><button class="btn sm" data-goto="live">See all</button></div><div id="liveBox"></div></div>
        </div>
        <div id="coldBox"></div><div id="unopenedBox"></div><div id="hotBox"></div><div id="teamBox"></div><div id="peopleBox"></div><div id="docBox"></div>`;
    }
    $('#flow').innerHTML = flowSteps(s, docs, d);
    $('#stats').innerHTML = statCards(s, false, { trends: d.trends, timeline: d.timeline });
    drawBars($('#chart'), d.timeline);
    $('#liveBox').innerHTML = liveTable(d.live.slice(0, 6), true);

    // Who to follow up: the most engaged viewers of the last 14 days.
    $('#hotBox').innerHTML = `<div class="card" style="margin-bottom:14px"><div class="card-head"><h2 class="grow">Who to follow up</h2>
      <span class="sub">Most engaged viewers in the last 14 days: how much they read, how long, how often they came back</span></div>
      ${d.hot.length ? `<div class="table-wrap"><table class="table"><thead><tr><th>Viewer</th><th>Engagement</th><th class="r">Read</th><th class="r">Visits</th><th class="r">Total time</th><th>Documents</th>${showBy ? '<th>Shared by</th>' : ''}<th>Last viewed</th><th>Best time to reach</th><th>Follow-up</th></tr></thead><tbody>
      ${d.hot.map((v) => `<tr class="click" data-hot-key="${esc(v.viewer_key)}" title="See their visits">
        <td>${whoHtml(v)}<div class="small muted">${esc(v.company || '')}</div>${flags(v)}</td>
        <td>${scoreCell(v.score)}</td><td class="r num">${pct(v.completion)}</td><td class="r num">${fmtNum(v.views)}</td><td class="r num">${fmtDur(v.total_seconds)}</td>
        <td>${listOf(v.documents)}</td>${showBy ? `<td>${listOf(v.shared_by)}</td>` : ''}
        <td class="nowrap">${v.active_now ? '<span class="badge good"><span class="live-dot pulse"></span>Viewing now</span>' : ago(v.last_seen_at)}</td>
        <td class="nowrap">${bestCell(v.best_time)}</td><td class="nowrap">${followCell(v)}</td></tr>`).join('')}
      </tbody></table></div>` : `<div class="empty">${icon('user')}Nobody has viewed in the last 14 days.</div>`}</div>`;

    // Sent but never opened (2+ days): the quiet links worth a nudge.
    const unopened = allLinks.filter((l) => !l.views && !l.revoked_at && (!l.expires_at || l.expires_at > Date.now()) && Date.now() - l.created_at > 2 * 86400_000)
      .sort((a, b) => a.created_at - b.created_at);
    state.unopened = unopened;
    $('#unopenedBox').innerHTML = unopened.length ? `<div class="card" style="margin-bottom:14px"><div class="card-head">${icon('mail')}<h2 class="grow">Sent but not opened</h2>
      <span class="sub">${unopened.length} link${unopened.length === 1 ? '' : 's'} nobody has opened for 2+ days. A short nudge usually works.</span></div>
      <div class="table-wrap"><table class="table"><thead><tr><th>Sent to</th><th>Document</th>${showBy ? '<th>Shared by</th>' : ''}<th>Sent</th><th>Protection</th><th></th></tr></thead><tbody>
      ${unopened.slice(0, 8).map((l) => `<tr class="click" data-link-row="${l.id}" title="Open link details">
        <td><div class="title">${esc(l.label || 'Untitled link')}</div><div class="small muted">${esc(recipient(l))}</div></td>
        <td>${docOrRoom(l, true)}</td>${showBy ? `<td>${person(l.created_by_name)}</td>` : ''}
        <td class="nowrap"><span class="badge warn">${Math.floor((Date.now() - l.created_at) / 86400_000)} days ago</span></td>
        <td class="small muted">${l.require_name || l.require_email ? 'Asks for email' : 'Open link'}${l.has_password ? ' · passcode' : ''}</td>
        <td><div class="actions"><button class="btn sm primary" data-nudge="${l.id}">${icon('copy')}Copy reminder</button></div></td></tr>`).join('')}
      </tbody></table></div>${unopened.length > 8 ? `<div class="card-foot small muted">and ${unopened.length - 8} more in Share links</div>` : ''}</div>` : '';

    // Hot leads nobody followed up: engaged, quiet for a day+, no follow-up logged since.
    const nf = d.needsFollowUp || [];
    $('#coldBox').innerHTML = nf.length ? `<div class="card attention" style="margin-bottom:14px"><div class="card-head">${icon('info')}<h2 class="grow">${
      { admin: 'Hot leads nobody has followed up', manager: 'Hot leads your team has not followed up', sales: 'Hot leads waiting for your follow-up' }[role()]}</h2>
      <span class="sub">Read a lot, quiet for a day or more, and no follow-up logged since</span></div>
      <div class="table-wrap"><table class="table"><thead><tr><th>Viewer</th><th>Engagement</th><th>Last viewed</th>${showBy ? '<th>Owner</th>' : ''}<th>Best time to reach</th><th></th></tr></thead><tbody>
      ${nf.map((v) => `<tr class="click" data-open="person|${esc(v.viewer_key)}" title="See their visits"><td>${whoHtml(v)}<div class="small muted">${esc(v.company || '')} · ${listOf(v.documents)}</div></td>
        <td>${scoreCell(v.score)}</td><td class="nowrap">${ago(v.last_seen_at)}</td>${showBy ? `<td>${listOf(v.shared_by)}</td>` : ''}
        <td class="nowrap">${bestCell(v.best_time)}</td><td class="nowrap">${followCell(v)}</td></tr>`).join('')}
      </tbody></table></div></div>` : '';

    if (d.byTeam) {
      $('#teamBox').innerHTML = `<div class="card" style="margin-bottom:14px"><div class="card-head"><h2 class="grow">By team</h2><span class="sub">Team totals include the manager's own links</span></div>
        <div class="table-wrap"><table class="table"><thead><tr><th>Team</th><th class="r">Links</th><th class="r">Views</th><th class="r">People</th><th class="r">Viewing now</th><th class="r">Total time</th><th class="r">Avg / view</th></tr></thead><tbody>
        ${d.byTeam.map((t) => `<tr class="click" data-open="team|${t.id}" data-name="${esc(t.name)}" title="Open this team's activity"><td><b>${esc(t.name)}</b><div class="small muted">Led by ${esc(t.manager_name || '—')}</div></td>
          <td class="r num">${fmtNum(t.links)}</td><td class="r num">${fmtNum(t.views)}</td><td class="r num">${fmtNum(t.unique_viewers)}</td>
          <td class="r num">${liveCell(t.active_now)}</td><td class="r num">${fmtDur(t.total_seconds)}</td><td class="r num">${fmtDur(t.avg_seconds)}</td></tr>`).join('')}
        </tbody></table></div></div>`;
    }
    if (d.byEmployee) {
      $('#peopleBox').innerHTML = `<div class="card" style="margin-bottom:14px"><div class="card-head"><h2 class="grow">${role() === 'admin' ? 'By person' : 'My team'}</h2><span class="sub">How each person's shared links are doing</span></div>
        <div class="table-wrap"><table class="table"><thead><tr><th>Person</th>${role() === 'admin' ? '<th>Team</th>' : ''}<th class="r">Links</th><th class="r">Views</th><th class="r">People</th><th class="r">Viewing now</th><th class="r">Total time</th><th class="r">Avg / view</th><th>Last view</th><th></th></tr></thead><tbody>
        ${d.byEmployee.map((u) => `<tr class="click" data-open="by|${u.id}" data-name="${esc(u.name)}" title="Open ${esc(u.name)}'s activity"><td>${person(u.name, u.title || ROLE_LABEL[u.role])}</td>${role() === 'admin' ? `<td>${esc(u.team_name || '—')}</td>` : ''}
          <td class="r num">${fmtNum(u.links)}</td><td class="r num">${fmtNum(u.views)}</td><td class="r num">${fmtNum(u.unique_viewers)}</td>
          <td class="r num">${liveCell(u.active_now)}</td><td class="r num">${fmtDur(u.total_seconds)}</td><td class="r num">${fmtDur(u.avg_seconds)}</td>
          <td class="nowrap">${ago(u.last_viewed_at)}</td><td>${u.links ? `<button class="btn sm" data-person="${u.id}">Links</button>` : ''}</td></tr>`).join('')}
        </tbody></table></div></div>`;
    }
    const shared = docs.filter((x) => x.links > 0);
    $('#docBox').innerHTML = `<div class="card"><div class="card-head"><h2 class="grow">By document</h2><span class="sub">${{ admin: 'All links', manager: "Your team's links", sales: 'Your links' }[role()]}</span></div>
      ${shared.length ? `<div class="table-wrap"><table class="table"><thead><tr><th>Document</th><th class="r">Links</th><th class="r">Views</th><th class="r">People</th><th class="r">Viewing now</th><th class="r">Total time</th><th class="r">Avg / view</th><th></th></tr></thead><tbody>
      ${shared.map((x) => `<tr class="click" data-open="doc|${x.id}"><td><button class="linklike title" data-doc="${x.id}">${esc(x.title)}</button></td><td class="r num">${fmtNum(x.links)}</td><td class="r num">${fmtNum(x.views)}</td>
        <td class="r num">${fmtNum(x.unique_viewers)}</td><td class="r num">${liveCell(x.active_now)}</td><td class="r num">${fmtDur(x.total_seconds)}</td><td class="r num">${fmtDur(x.avg_seconds)}</td>
        <td><div class="actions"><button class="btn sm" data-doc="${x.id}">${icon("eye")}Viewers</button><button class="btn sm" data-links="${x.id}">Links</button></div></td></tr>`).join('')}</tbody></table></div>`
      : `<div class="empty">${icon('link')}Nothing shared yet. Open the <b>Document library</b> and create a share link.</div>`}</div>`;
  }

  function liveTable(rows, compact) {
    if (!rows.length) return `<div class="empty">${icon('eye')}Nobody is viewing ${role() === 'sales' ? 'your' : role() === 'manager' ? "your team's" : 'shared'} documents right now.</div>`;
    const showBy = role() !== 'sales';
    return `<div class="table-wrap"><table class="table"><thead><tr><th>Viewer</th><th>Document</th>${showBy && !compact ? '<th>Shared by</th>' : ''}${compact ? '' : '<th>Opened</th>'}<th>Reading now</th><th class="r">On screen</th></tr></thead><tbody>
      ${rows.map((v) => `<tr class="click" data-open="link|${v.link_id}" title="Open this link"><td><span class="row"><span class="live-dot pulse"></span><span><b>${esc(viewerName(v))}</b>${v.recipient_company ? `<div class="small muted">${esc(v.recipient_company)}</div>` : ''}</span></span></td>
        <td><button class="linklike" data-doc="${v.document_id}">${esc(v.document_title)}</button>${v.room_name ? `<div class="small muted">in data room ${esc(v.room_name)}</div>` : ''}<div class="small muted">Link: ${esc(v.label || 'Untitled')}${showBy && compact ? ` · by ${esc(v.created_by_name)}` : ''}</div></td>
        ${showBy && !compact ? `<td>${person(v.created_by_name)}</td>` : ''}${compact ? '' : `<td class="nowrap">${fmtDate(v.started_at)}</td>`}
        <td class="nowrap">${readingCell(v)}</td><td class="r num">${fmtDur(v.active_seconds)}</td></tr>`).join('')}</tbody></table></div>`;
  }

  // ── Clickable stat cards (dashboard + detail panel) ──
  // Each card opens the details panel on the tab that explains that number.
  const CARD_TAB = { links: ['links'], views: ['visits', 'recent'], people: ['people', 'recent'], live: ['live'], time: ['people', 'time'], avg: ['visits', 'time'], read: ['people', 'score'] };
  const pct = (x) => (x == null ? '—' : `${Math.round(x * 100)}%`);
  // Small single-series line for the last 14 days (no axes; the numbers are in the tooltip).
  function sparkline(values, label, fmt = fmtNum) {
    const vals = values.map((v) => (v == null ? 0 : Number(v)));
    if (!vals.length || vals.every((v) => v === 0)) return `<div class="spark empty" aria-hidden="true"></div>`;
    const max = Math.max(...vals), min = 0, w = 100, h = 28, n = vals.length;
    const x = (i) => (n === 1 ? w : (i / (n - 1)) * w);
    const y = (v) => h - 2 - ((v - min) / (max - min || 1)) * (h - 4);
    const pts = vals.map((v, i) => `${x(i).toFixed(2)},${y(v).toFixed(2)}`).join(' ');
    const tip = `${label}, last 14 days: ${vals.map((v) => fmt(v)).join(', ')}`;
    return `<svg class="spark" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" role="img" aria-label="${esc(tip)}"><title>${esc(tip)}</title>
      <polygon class="spark-area" points="0,${h} ${pts} ${w},${h}"/><polyline class="spark-line" points="${pts}"/>
      <path class="spark-dot" d="M${x(n - 1)} ${y(vals[n - 1]).toFixed(2)}h0"/></svg>`;
  }
  // Change against the previous 7 days: "▲ 24%" (or "+5 pts" for percentages).
  function trendBadge(cur, prev, { points = false } = {}) {
    if (cur == null && prev == null) return '';
    const c = cur || 0, p = prev || 0;
    let text, dir;
    if (points) { const d = Math.round((c - p) * 100); dir = Math.sign(d); text = `${d > 0 ? '+' : ''}${d} pts`; }
    else if (p === 0) { if (c === 0) return '<span class="trend flat">No change</span>'; dir = 1; text = 'New'; }
    else { const d = Math.round(((c - p) / p) * 100); dir = Math.sign(d); text = `${Math.abs(d)}%`; }
    const arrow = dir > 0 ? '▲' : dir < 0 ? '▼' : '';
    return `<span class="trend ${dir > 0 ? 'up' : dir < 0 ? 'down' : 'flat'}" title="Last 7 days compared with the 7 days before">${arrow} ${text}<span class="trend-sub"> vs prior 7 days</span></span>`;
  }

  // extra = { trends, timeline } on the dashboard; the detail panels show the plain numbers.
  function statCards(s, compact, extra) {
    const t = extra && extra.trends, tl = extra && extra.timeline;
    const series = (k) => (tl ? tl.map((d) => d[k]) : null);
    const card = (key, ic, label, value, sub, opts = {}) => `<button type="button" class="card stat clickable ${opts.live ? 'is-live' : ''}" data-card="${key}" title="See details">
      <div class="stat-top"><span class="stat-ico ${opts.live ? 'live' : ''}">${icon(ic)}</span><span class="grow">${label}</span><span class="stat-more">${icon('chevron')}</span></div>
      <div class="stat-val" ${compact ? 'style="font-size:21px"' : ''}>${value}</div>
      ${compact ? '' : `${opts.trend || ''}<div class="stat-sub">${sub}</div>${opts.spark || ''}`}</button>`;
    const avgSeries = tl ? tl.map((d) => (d.views ? Math.round(d.seconds / d.views) : 0)) : null;
    return [
      card('links', 'link', 'Links shared', fmtNum(s.links), { admin: 'Across the company', manager: 'By you and your team', sales: 'Created by you' }[role()],
        t && { trend: trendBadge(t.current.links, t.previous.links), spark: sparkline(series('links'), 'New links per day') }),
      card('views', 'eye', 'Total views', fmtNum(s.views), 'Every time a link was opened',
        t && { trend: trendBadge(t.current.views, t.previous.views), spark: sparkline(series('views'), 'Views per day') }),
      card('people', 'user', 'People who viewed', fmtNum(s.unique_viewers), 'Unique viewers',
        t && { trend: trendBadge(t.current.people, t.previous.people), spark: sparkline(series('people'), 'People per day') }),
      card('live', 'radio', 'Viewing now', fmtNum(s.active_now), s.active_now > 0 ? 'Open on screen right now' : 'Nobody right now', { live: s.active_now > 0 }),
      card('time', 'clock', 'Total viewing time', fmtDur(s.total_seconds), 'Time the document was on screen',
        t && { trend: trendBadge(t.current.seconds, t.previous.seconds), spark: sparkline(series('seconds'), 'Reading time per day', fmtDur) }),
      card('avg', 'timer', 'Avg. time per view', fmtDur(s.avg_seconds), s.last_viewed_at ? `Last view ${ago(s.last_viewed_at)}` : 'No views yet',
        t && { trend: trendBadge(t.current.avg_seconds, t.previous.avg_seconds), spark: sparkline(avgSeries, 'Average time per view', fmtDur) }),
      card('read', 'file', 'Avg. read-through', pct(s.avg_completion), `Share of pages seen${s.downloads ? ` · ${fmtNum(s.downloads)} download${s.downloads === 1 ? '' : 's'}` : ''}`,
        t && { trend: trendBadge(t.current.read, t.previous.read, { points: true }), spark: sparkline(series('read').map((v) => (v == null ? 0 : Math.round(v * 100))), 'Read-through per day (%)', (v) => `${v}%`) }),
    ].join('');
  }

  // ── Click anywhere on a row or card to open what it is about ──
  // data-open="doc|5" | "room|3" | "company|key" | "person|viewerKey" | "by|userId" | "team|teamId" | "link|7"
  // Where an audit-log row leads (nothing for deleted things).
  function auditTarget(r) {
    if (/delete|remove/.test(r.action)) return null;
    const id = r.target_id;
    return { document: id && `doc|${id}`, link: id && `link|${id}`, room: id && `room|${id}`, question: 'page|questions', user: id && `by|${id}`,
      api_key: 'page|integrations', webhook: 'page|integrations', organization: r.action.includes('sso') ? 'page|sso' : 'page|branding', team: 'page|people' }[r.target_type] || null;
  }
  function personSummary(visits) {
    const reads = visits.filter((v) => v.page_count > 0).map((v) => Math.min(1, v.pages_viewed / v.page_count));
    const total = visits.reduce((a, v) => a + (v.active_seconds || 0), 0);
    return {
      links: new Set(visits.map((v) => v.link_id)).size, views: visits.length, unique_viewers: visits.length ? 1 : 0,
      active_now: visits.some((v) => v.active_now) ? 1 : 0, total_seconds: total, avg_seconds: visits.length ? Math.round(total / visits.length) : 0,
      avg_completion: reads.length ? reads.reduce((a, x) => a + x, 0) / reads.length : null,
      downloads: visits.filter((v) => v.downloaded_at).length, last_viewed_at: Math.max(0, ...visits.map((v) => v.last_seen_at || 0)) || null,
    };
  }
  function openTarget(kind, val, name) {
    if (kind === 'page') return go(val);
    if (kind === 'doc') openPanel({ docId: Number(val), tab: 'people' });
    else if (kind === 'room') openPanel({ roomId: Number(val), tab: 'contents' });
    else if (kind === 'company') openPanel({ companyKey: val, tab: 'people' });
    else if (kind === 'person') openPanel({ tab: 'visits', person: val });
    else if (kind === 'by') openPanel({ sharedBy: Number(val), name, tab: 'people' });
    else if (kind === 'team') openPanel({ teamId: Number(val), name, tab: 'people' });
    else if (kind === 'link') openDetail(Number(val));
  }
  // Returns true when the click was on an openable row/card (and not on a control inside it).
  function openFromClick(e, before) {
    const el = e.target.closest('[data-open]');
    if (!el || e.target.closest('button:not([data-open]), a, input, select, textarea, label, details')) return false;
    const [kind, ...rest] = el.dataset.open.split('|');
    if (before) before();
    openTarget(kind, rest.join('|'), el.dataset.name);
    return true;
  }

  // ── Details panel: who is viewing now, who viewed before, every visit, every link ──
  // panel = { docId|null, tab: live|people|visits|links, sort: recent|time, person: viewer_key|null }
  // Detail views open as a full page in the content area. A history entry is added so the
  // browser's Back button (or a phone's back gesture) returns to the page underneath.
  const enterView = () => { try { if (!history.state?.utView) history.pushState({ utView: 1 }, ''); } catch { /* ignore */ } };
  const leaveView = () => { try { if (history.state?.utView) { history.back(); return true; } } catch { /* ignore */ } return false; };
  window.addEventListener('popstate', () => { if (state.panel) closePanel(true); if (state.detailLinkId) closeDetail(true); });
  const backBar = (label) => `<div class="view-back"><button class="btn sm ghost" data-close>${icon('chevron')}<span>Back to ${esc(label)}</span></button></div>`;
  const pageLabel = () => ({ library: 'All documents', insights: 'insights', links: 'share links', rooms: 'data rooms', companies: 'companies', live: 'Viewing now' }[state.page] || 'previous page');

  function openPanel(opts) {
    const wasOpen = !!state.panel;
    state.panel = { docId: null, tab: 'people', sort: 'recent', person: null, ...opts };
    state.panelData = null;
    $('#modalRoot').innerHTML = `<div class="overlay page-view"><div class="modal wide panel" role="region" aria-label="Viewing details">${backBar(pageLabel())}<div id="panelBody"><div class="empty">Loading…</div></div></div></div>`;
    if (!wasOpen) enterView();
    window.scrollTo(0, 0);
    $('#modalRoot .overlay').addEventListener('click', onPanelClick);
    refreshPanel();
  }
  function closePanel(fromHistory) {
    if (!fromHistory && leaveView()) return; // popstate finishes the close
    state.panel = null; state.panelData = null; $('#modalRoot').innerHTML = '';
  }

  async function refreshPanel() {
    const p = state.panel;
    if (!p) return;
    let data;
    try {
      if (p.docId) data = await api('GET', `/api/documents/${p.docId}/detail`);
      else if (p.roomId) { data = await api('GET', `/api/rooms/${p.roomId}`); if (!state.docs.length) state.docs = await api('GET', '/api/documents'); }
      else if (p.companyKey) data = await api('GET', `/api/companies/${encodeURIComponent(p.companyKey)}`);
      else {
        const q = p.sharedBy ? `?sharedBy=${p.sharedBy}` : p.teamId ? `?teamId=${p.teamId}` : '';
        const [v, links] = await Promise.all([api('GET', `/api/viewers${q}`), api('GET', `/api/links${q}`)]);
        data = { ...v, links };
      }
    } catch (err) {
      if ($('#panelBody')) $('#panelBody').innerHTML = `<div class="empty">${esc(err.message)}</div>`;
      return;
    }
    if (state.panel !== p) return;
    // A viewer's name, once known from any link, labels all of their visits.
    if (data.viewers && data.visits) {
      const names = new Map(data.viewers.filter((v) => v.name).map((v) => [v.viewer_key, v.name]));
      data.visits = data.visits.map((v) => (v.viewer_name ? v : { ...v, viewer_name: names.get(keyOf(v)) || null }));
    }
    // A person's page: only their visits, the links they came through, and their own numbers.
    if (p.person && !p.docId && !p.roomId && !p.companyKey) {
      const vis = data.visits.filter((v) => keyOf(v) === p.person);
      const ids = new Set(vis.map((v) => v.link_id));
      data = { ...data, visits: vis, viewers: data.viewers.filter((v) => v.viewer_key === p.person), links: data.links.filter((l) => ids.has(l.id)), summary: personSummary(vis) };
    }
    state.panelData = data;
    drawPanel();
  }

  function drawPanel() {
    const p = state.panel, d = state.panelData, body = $('#panelBody');
    if (!p || !d || !body) return;
    const scroller = body.querySelector('.panel-scroll');
    const keepScroll = scroller ? scroller.scrollTop : 0;
    // Keep what the user is typing in the room's "add document" fields across auto-refresh.
    const keep = { doc: $('#addDoc')?.value, folder: $('#addFolder')?.value, focus: document.activeElement?.id };
    // Opened on one viewer (from a row about a person): their own profile and numbers, not everyone's.
    const personOnly = p.person && !d.document && !d.room && !p.companyKey;
    const mine = personOnly ? d.visits.filter((v) => keyOf(v) === p.person) : null;
    const prof = personOnly ? (d.viewers.find((v) => v.viewer_key === p.person) || {}) : null;
    const s = personOnly ? personSummary(mine) : d.summary;
    const liveVisits = d.visits.filter((v) => v.active_now);
    const doc = d.document;
    const room = d.room;
    const company = p.companyKey ? d.company : null;
    const title = company ? `${icon('building')} ${esc(company.name)}` : doc ? esc(doc.title) : room ? `${icon('folder')} ${esc(room.name)}`
      : personOnly ? `${icon('user')} ${esc(prof.name || mine[0]?.viewer_name || prof.email || mine[0]?.viewer_email || 'Anonymous visitor')}`
      : p.sharedBy ? `${icon('user')} ${esc(p.name || 'Person')}` : p.teamId ? `${icon('users')} ${esc(p.name || 'Team')}` : { admin: 'All document activity', manager: 'Team document activity', sales: 'My document activity' }[role()];
    const sub = company
      ? `<span class="badge info">Company</span> ${company.domain ? `${esc(company.domain)} · ` : ''}${company.people} ${company.people === 1 ? 'person' : 'people'} · talking to: ${listOf(company.shared_by)} · first seen ${ago(company.first_seen_at)}`
      : room
      ? `${room.archived_at ? '<span class="badge bad">Archived</span> ' : '<span class="badge info">Data room</span> '}${d.items.length} document${d.items.length === 1 ? '' : 's'} · created by ${esc(room.created_by_name)} ${ago(room.created_at)} · opened ${fmtNum(d.opens.opens)} time${d.opens.opens === 1 ? '' : 's'} by ${fmtNum(d.opens.people)} ${d.opens.people === 1 ? 'person' : 'people'}${room.description ? `<div style="margin-top:4px">${esc(room.description)}</div>` : ''}`
      : doc
      ? `<span class="badge info">Version ${doc.version || 1}</span> ${esc(doc.original_name)} · ${fmtSize(doc.size_bytes)}${doc.page_count ? ` · ${doc.page_count} pages` : ''} · uploaded by ${esc(doc.uploaded_by_name)} ${ago(doc.created_at)}${doc.updated_at ? ` · updated ${ago(doc.updated_at)}` : ''}`
      : personOnly ? `<span class="badge info">Viewer</span> ${[(prof.name || mine[0]?.viewer_name) ? esc(prof.email || mine[0]?.viewer_email || '') : '', esc(prof.company || ''), prof.score != null ? `engagement ${prof.score}/100` : '', mine.length ? `first opened ${ago(Math.min(...mine.map((v) => v.started_at)))}` : '', `documents: ${listOf([...new Set(mine.map((v) => v.document_title))])}`].filter(Boolean).join(' · ')}`
      : p.sharedBy ? `Everything ${esc(p.name || 'this person')} shared: who opened it, for how long, and every link`
      : p.teamId ? `Every link shared by ${esc(p.name || 'this team')}, including the manager's own`
      : { admin: 'Every document, every link, everyone in the company', manager: 'Links shared by you and your team', sales: 'Links you shared' }[role()];
    const tabs = [
      ...(room ? [['contents', 'Documents in room', d.items.length]] : []),
      ['live', `Viewing now`, liveVisits.length],
      ['people', 'People who viewed', d.viewers.length],
      ['visits', 'All visits', d.visits.length],
      ...(doc ? [['pages', 'Page by page', d.pages.pages.length]] : []),
      ['links', 'Share links', d.links.length],
      ...(doc && d.versions.length ? [['versions', 'Versions', d.versions.length + 1]] : []),
      ...(doc ? [['questions', 'Questions', (d.questions || []).length]] : []),
    ];
    const canVersion = doc && (role() !== 'sales' || doc.uploaded_by === state.me.id);
    const csv = `/api/export/visits.csv${doc ? `?documentId=${doc.id}` : room ? `?roomId=${room.id}` : ''}`;
    const showCsv = !company; // a company spans many links; export from its documents instead
    body.innerHTML = `
      <div class="modal-head"><div class="grow"><h2>${title}</h2><div class="sub">${sub}</div></div>
        <button class="btn sm" data-print>${icon('printer')}Print / PDF</button>
        ${showCsv ? `<a class="btn sm" href="${csv}" download>Export CSV</a>` : ''}
        ${doc ? `<a class="btn sm" href="/api/documents/${doc.id}/file" target="_blank" rel="noopener">Preview</a>
          ${canVersion ? `<button class="btn sm" data-version="${doc.id}">${icon('upload')}New version</button>` : ''}
          <button class="btn sm primary" data-share="${doc.id}">${icon('link')}Share</button>` : ''}
        ${room && !room.archived_at ? `<button class="btn sm" data-room-edit="${room.id}">Rename</button>
          <button class="btn sm" data-room-upload="${room.id}">${icon('upload')}Upload files</button>
          <button class="btn sm danger" data-room-archive="${room.id}">Archive</button>
          <button class="btn sm primary" data-share-room="${room.id}">${icon('link')}Share room</button>` : ''}</div>
      ${scopeNote()}
      ${doc && d.outdated && d.outdated.length ? `<div class="scope-note attention-note">${icon('info')}<div class="grow">${d.outdated.length} ${d.outdated.length === 1 ? 'person has' : 'people have'} only seen an older version of this document.</div><button class="btn sm" data-tab="versions">See who</button></div>` : ''}
      <div class="grid stats">${statCards(s, true)}</div>
      <div class="tabbar" role="tablist">${tabs.map(([k, label, n]) => `<button role="tab" class="tab ${p.tab === k ? 'on' : ''}" data-tab="${k}" aria-selected="${p.tab === k}">
        ${k === 'live' && n ? '<span class="live-dot pulse"></span>' : ''}${label}<span class="tab-n">${n}</span></button>`).join('')}</div>
      <div class="panel-scroll">${panelTab(d, liveVisits)}</div>`;
    const sc = body.querySelector('.panel-scroll');
    if (sc) sc.scrollTop = keepScroll;
    if ($('#addDoc') && keep.doc) $('#addDoc').value = keep.doc;
    if ($('#addFolder') && keep.folder) $('#addFolder').value = keep.folder;
    if (keep.focus && ['addDoc', 'addFolder'].includes(keep.focus)) $(`#${keep.focus}`)?.focus();
  }

  function sortRows(rows, sort, timeKey, recentKey) {
    if (sort === 'score') return [...rows].sort((a, b) => (b.score || 0) - (a.score || 0));
    return [...rows].sort((a, b) => (sort === 'time' ? (b[timeKey] || 0) - (a[timeKey] || 0) : (b.active_now - a.active_now) || ((b[recentKey] || 0) - (a[recentKey] || 0))));
  }
  const sortSeg = (sort, withScore) => `<div class="seg" role="group" aria-label="Sort"><button data-sort="recent" class="${sort === 'recent' ? 'on' : ''}">Most recent</button><button data-sort="time" class="${sort === 'time' ? 'on' : ''}">Most time</button>${withScore ? `<button data-sort="score" class="${sort === 'score' ? 'on' : ''}">Most engaged</button>` : ''}</div>`;
  // Engagement score 0-100 as a small meter + number.
  const scoreCell = (s) => `<span class="score" title="Engagement score: read-through, time, return visits and recency"><span class="meter"><i style="width:${Math.max(4, s || 0)}%"></i></span><b>${s ?? 0}</b></span>`;
  // "Munich, Germany" from the CDN, or "Berlin area" (approximate, from their time zone).
  const placeText = (v) => (v.location_source === 'proxy' ? [v.city, v.country].filter(Boolean).join(', ')
    : v.location_source === 'timezone' && v.city ? `${v.city} area` : '');
  const flags = (v) => [
    v.screenshot_attempts ? `<span class="badge bad" title="Tried to take a screenshot">${icon('camera')} ${v.screenshot_attempts} screenshot${v.screenshot_attempts === 1 ? '' : 's'}</span>` : '',
    v.email_verified ? '<span class="badge good" title="Proved this email with a code">Verified</span>' : '',
    v.forwarded ? '<span class="badge warn" title="Opened by someone other than the person it was sent to">Forwarded</span>' : '',
    v.downloaded_at ? '<span class="badge violet" title="Downloaded the file">Downloaded</span>' : '',
  ].join(' ');
  // Live follow-along: the page someone is reading right now.
  const readingCell = (v) => (v.current_page && v.page_count > 1
    ? `<span class="reading" title="Updates within seconds as they scroll"><span class="live-dot pulse"></span>Page <b>${v.current_page}</b> of ${v.page_count}</span>`
    : '<span class="small muted">Reading</span>');
  // Best time to reach: their usual reading days and hours, in their own time zone.
  const bestCell = (b) => (b
    ? `<span title="${b.confident ? 'Based on' : 'Only'} ${b.visits} visit${b.visits === 1 ? '' : 's'}${b.tz ? ` · their time zone ${esc(b.tz)}` : ''}">${esc(b.label)}${b.confident ? '' : ' <span class="small muted">(early)</span>'}${b.tz ? `<div class="small muted">${esc(b.tz.split('/').pop().replace(/_/g, ' '))} time</div>` : ''}</span>`
    : '—');
  // Follow-up status, or a button to log one.
  const followCell = (v) => (v.follow_up && v.follow_up.after_last_view
    ? `<span class="badge good" title="${esc(v.follow_up.note || '')}">Followed up</span><div class="small muted">${esc(v.follow_up.by)} · ${ago(v.follow_up.at)}</div>`
    : `${v.follow_up ? `<div class="small muted">Last: ${esc(v.follow_up.by)} · ${ago(v.follow_up.at)}</div>` : ''}<button class="btn sm" data-followup="${esc(v.viewer_key)}">Log follow-up</button>`);
  const pagesCell = (v) => (v.page_count ? `${v.pages_viewed || 0} / ${v.page_count}` : '—');
  const listOf = (arr) => (arr.length <= 2 ? arr.map(esc).join(', ') : `${esc(arr[0])}, ${esc(arr[1])} +${arr.length - 2}`);

  function panelTab(d, liveVisits) {
    const p = state.panel;
    const showBy = role() !== 'sales';
    const showDoc = !p.docId;

    if (p.tab === 'live') {
      // (rows link to the person's visits)
      if (!liveVisits.length) return `<div class="empty">${icon('eye')}Nobody has this open right now.<div class="small" style="margin-top:4px">People appear here within 10 seconds of opening a link, and drop off about 30 seconds after they close it or switch tabs.</div></div>`;
      return `<div class="table-wrap"><table class="table"><thead><tr><th>Viewer</th>${showDoc ? '<th>Document</th>' : ''}<th>Shared via link</th>${showBy ? '<th>Shared by</th>' : ''}<th>Opened</th><th>Reading now</th><th class="r">On screen so far</th><th>Device</th></tr></thead><tbody>
        ${liveVisits.map((v) => `<tr class="click" data-person-key="${esc(keyOf(v))}">
          <td><span class="row"><span class="live-dot pulse"></span><span>${whoHtml(v)}${v.recipient_company ? `<div class="small muted">${esc(v.recipient_company)}</div>` : ''}</span></span></td>
          ${showDoc ? `<td><button class="linklike" data-doc="${v.document_id}">${esc(v.document_title)}</button></td>` : ''}
          <td>${esc(v.label || 'Untitled')}</td>${showBy ? `<td>${person(v.created_by_name)}</td>` : ''}
          <td class="nowrap">${fmtDate(v.started_at)}<div class="small muted">${ago(v.started_at)}</div></td>
          <td class="nowrap">${readingCell(v)}</td><td class="r num"><b>${fmtDur(v.active_seconds)}</b></td><td class="small muted">${esc(device(v.user_agent))}</td></tr>`).join('')}
        </tbody></table></div>`;
    }

    if (p.tab === 'people') {
      if (!d.viewers.length) return `<div class="empty">${icon('user')}Nobody has opened ${p.docId ? 'this document' : 'a shared link'} yet.</div>`;
      const rows = sortRows(d.viewers, p.sort, 'total_seconds', 'last_seen_at');
      return `<div class="tab-tools"><span class="sub grow">Click a person to see each of their visits.</span>${sortSeg(p.sort, true)}</div>
        <div class="table-wrap"><table class="table"><thead><tr><th>Viewer</th><th>Status</th><th>Engagement</th><th class="r">Read</th>${showDoc ? '<th>Documents</th>' : ''}<th>Via link</th>${showBy ? '<th>Shared by</th>' : ''}
          <th class="r">Visits</th><th class="r">Total time</th><th class="r">Avg / visit</th><th>First viewed</th><th>Last viewed</th><th>Best time to reach</th><th>Follow-up</th></tr></thead><tbody>
        ${rows.map((v) => `<tr class="click" data-person-key="${esc(v.viewer_key)}">
          <td>${whoHtml(v)}<div class="small muted">${esc(v.company || (v.email ? '' : `Browser ${v.viewer_key.slice(5, 13)}`))}${placeText(v) ? ` · ${esc(placeText(v))}` : ''}</div>${flags(v)}</td>
          <td>${v.active_now ? `<span class="badge good"><span class="live-dot pulse"></span>Viewing now · ${fmtDur(v.current_seconds)}</span>` : '<span class="badge">Viewed before</span>'}</td>
          <td>${scoreCell(v.score)}</td><td class="r num">${pct(v.completion)}</td>
          ${showDoc ? `<td>${listOf(v.documents)}</td>` : ''}<td>${listOf(v.links)}</td>${showBy ? `<td>${listOf(v.shared_by)}</td>` : ''}
          <td class="r num">${fmtNum(v.views)}</td><td class="r num"><b>${fmtDur(v.total_seconds)}</b></td><td class="r num">${fmtDur(v.views ? v.total_seconds / v.views : 0)}</td>
          <td class="nowrap">${fmtDate(v.first_seen_at)}</td><td class="nowrap">${v.active_now ? 'now' : ago(v.last_seen_at)}</td>
          <td class="nowrap">${bestCell(v.best_time)}</td><td class="nowrap">${followCell(v)}</td></tr>`).join('')}
        </tbody></table></div>`;
    }

    if (p.tab === 'visits') {
      let rows = p.person ? d.visits.filter((v) => keyOf(v) === p.person) : d.visits;
      rows = sortRows(rows, p.sort, 'active_seconds', 'started_at');
      const who = p.person ? (p.person.startsWith('anon:') ? `Anonymous visitor (browser ${p.person.slice(5, 13)})` : (rows[0] ? viewerName(rows[0]) : p.person)) : '';
      return `<div class="tab-tools">${p.person ? `<span class="chip">Visits by <b>${esc(who)}</b><button data-clear-person aria-label="Show everyone">×</button></span>` : '<span class="sub">One row per time a link was opened.</span>'}<span class="grow"></span>${sortSeg(p.sort)}</div>
        ${rows.length ? `<div class="table-wrap"><table class="table"><thead><tr><th>Viewer</th>${showDoc ? '<th>Document</th>' : ''}<th>Via link</th>${showBy ? '<th>Shared by</th>' : ''}<th>Opened</th><th class="r">On screen</th><th class="r">Pages seen</th><th>Device · place</th><th>Status</th></tr></thead><tbody>
        ${rows.map((v) => `<tr class="click" data-person-key="${esc(keyOf(v))}">
          <td>${whoHtml(v)}${v.recipient_company ? `<div class="small muted">${esc(v.recipient_company)}</div>` : ''}${flags(v)}</td>
          ${showDoc ? `<td><button class="linklike" data-doc="${v.document_id}">${esc(v.document_title)}</button>${v.doc_version > 1 ? ` <span class="small muted">v${v.doc_version}</span>` : ''}</td>` : ''}
          <td>${esc(v.label || 'Untitled')}</td>${showBy ? `<td>${esc(v.created_by_name)}</td>` : ''}
          <td class="nowrap">${fmtDate(v.started_at)}${!showDoc && v.doc_version ? `<div class="small muted">Version ${v.doc_version}</div>` : ''}</td><td class="r num"><b>${fmtDur(v.active_seconds)}</b></td><td class="r num">${pagesCell(v)}</td>
          <td class="small muted">${esc(device(v.user_agent))}${placeText(v) ? `<div>${icon('pin')} ${esc(placeText(v))}</div>` : ''}</td>
          <td>${v.active_now ? '<span class="badge good"><span class="live-dot pulse"></span>Viewing now</span>' : v.ended_at ? '<span class="badge">Closed</span>' : '<span class="badge">Left</span>'}</td></tr>`).join('')}
        </tbody></table></div>` : `<div class="empty">${icon('eye')}No visits yet.</div>`}`;
    }

    if (p.tab === 'pages') return pagesTab(d.pages, d.document);
    if (p.tab === 'contents') return roomContents(d);
    if (p.tab === 'questions') return questionList(d.questions || [], false);

    if (p.tab === 'versions') {
      const all = [{ version: d.document.version || 1, original_name: d.document.original_name, size_bytes: d.document.size_bytes, created_at: d.document.updated_at || d.document.created_at, current: true }, ...d.versions];
      const visitsBy = (ver) => d.visits.filter((v) => (v.doc_version || 1) === ver);
      return `<div class="tab-tools"><span class="sub">Every share link always shows the latest version. Visits are counted against the version that was open.</span></div>
        <div class="table-wrap"><table class="table"><thead><tr><th>Version</th><th>File</th><th>Uploaded</th><th class="r">Visits</th><th class="r">Time on screen</th></tr></thead><tbody>
        ${all.map((v) => { const vs = visitsBy(v.version); return `<tr><td><b>v${v.version}</b> ${v.current ? '<span class="badge good">Current</span>' : ''}</td>
          <td>${esc(v.original_name)}<div class="small muted">${fmtSize(v.size_bytes)}</div></td><td class="nowrap">${fmtDate(v.created_at)}${v.uploaded_by_name ? `<div class="small muted">${esc(v.uploaded_by_name)}</div>` : ''}</td>
          <td class="r num">${fmtNum(vs.length)}</td><td class="r num">${fmtDur(vs.reduce((a, x) => a + x.active_seconds, 0))}</td></tr>`; }).join('')}
        </tbody></table></div>
        ${outdatedList(d.outdated || [])}`;
    }

    // links
    if (!d.links.length) return `<div class="empty">${icon('link')}No share links yet.${p.docId ? ` <button class="btn sm primary" data-share="${p.docId}">Create one</button>` : ''}</div>`;
    return `<div class="table-wrap"><table class="table"><thead><tr><th>Shared with</th>${showDoc ? '<th>Document</th>' : ''}${showBy ? '<th>Shared by</th>' : ''}<th class="r">Views</th><th class="r">People</th><th class="r">Viewing now</th><th class="r">Total time</th><th>Last view</th><th>Status</th><th></th></tr></thead><tbody>
      ${d.links.map((l) => `<tr class="click" data-link-row="${l.id}" title="Open link details">
        <td><div class="title">${esc(l.label || 'Untitled link')}</div><div class="small muted">${esc(recipient(l))}</div></td>
        ${showDoc ? `<td>${docOrRoom(l, true)}</td>` : ''}${showBy ? `<td>${person(l.created_by_name)}</td>` : ''}
        <td class="r num">${fmtNum(l.views)}</td><td class="r num">${fmtNum(l.unique_viewers)}</td><td class="r num">${liveCell(l.active_now)}</td>
        <td class="r num">${fmtDur(l.total_seconds)}</td><td class="nowrap">${ago(l.last_viewed_at)}</td><td>${linkStatus(l)}</td>
        <td><div class="actions"><button class="btn sm" data-detail="${l.id}">Details</button>${l.revoked_at ? '' : `<button class="btn sm" data-copy="${esc(l.token)}" title="Copy link">${icon('copy')}</button>`}</div></td></tr>`).join('')}
      </tbody></table></div>`;
  }
  const keyOf = (v) => v.viewer_email || `anon:${v.visitor_id}`;

  // People who read an older version and have not seen the latest one.
  function outdatedList(rows) {
    if (!rows.length) return '';
    const emails = rows.map((r) => r.email).filter(Boolean);
    return `<div class="card attention" style="margin-top:14px"><div class="card-head">${icon('info')}<h2 class="grow">Haven't seen the latest version</h2>
      ${emails.length ? `<button class="btn sm" data-copy-emails="${esc(emails.join(', '))}">${icon('copy')}Copy ${emails.length} email${emails.length === 1 ? '' : 's'}</button>` : ''}</div>
      <div class="table-wrap"><table class="table"><thead><tr><th>Viewer</th><th>Last read</th><th>When</th>${role() !== 'sales' ? '<th>Shared by</th>' : ''}<th>Follow-up</th></tr></thead><tbody>
      ${rows.map((r) => `<tr class="click" data-person-key="${esc(r.viewer_key)}"><td>${whoHtml(r)}<div class="small muted">${esc(r.company || '')}</div></td>
        <td>Version ${r.last_version || 1}</td><td class="nowrap">${ago(r.last_seen_at)}</td>${role() !== 'sales' ? `<td>${listOf(r.shared_by)}</td>` : ''}
        <td><button class="btn sm" data-followup="${esc(r.viewer_key)}">Log follow-up</button></td></tr>`).join('')}
      </tbody></table></div></div>`;
  }

  // Log a follow-up with a viewer (shared by the panel and the dashboard).
  async function logFollowUp(viewerKey) {
    const note = prompt(`Log a follow-up with ${viewerKey.startsWith('anon:') ? 'this anonymous visitor' : viewerKey}.\nNote (optional):`, '');
    if (note === null) return;
    try { await api('POST', '/api/followups', { viewerKey, note }); toast('Follow-up logged'); refreshPanel(); if (state.page === 'insights') render(); }
    catch (err) { alert(err.message); }
  }

  // Page-by-page: how far people get (reach) and where they spend time.
  function pagesTab(stats, doc) {
    const pages = stats.pages;
    if (!pages.length || !stats.tracked_visits) {
      return `<div class="empty">${icon('file')}No page-level data yet.<div class="small" style="margin-top:4px">${doc.mime_type === 'application/pdf'
        ? 'It appears as soon as someone opens a link to this PDF.' : 'Page-by-page tracking works for PDF files. Upload a PDF version to get it.'}</div></div>`;
    }
    const maxAvg = Math.max(1, ...pages.map((p) => p.avg_seconds));
    const top = [...pages].sort((a, b) => b.avg_seconds - a.avg_seconds)[0];
    let drop = null;
    for (let i = 1; i < pages.length; i++) {
      const fall = pages[i - 1].reach - pages[i].reach;
      if (fall > 0 && (!drop || fall > drop.fall)) drop = { after: pages[i - 1].page, fall };
    }
    return `<div class="insight-row">
        <div class="insight"><span class="small muted">Most time spent on</span><b>Page ${top.page}</b><span class="small muted">${fmtDur(top.avg_seconds)} on average</span></div>
        <div class="insight"><span class="small muted">Read to the last page</span><b>${pct(pages[pages.length - 1].reach)}</b><span class="small muted">of ${fmtNum(stats.tracked_visits)} tracked visits</span></div>
        <div class="insight"><span class="small muted">Biggest drop-off</span><b>${drop ? `After page ${drop.after}` : 'None'}</b><span class="small muted">${drop ? `${pct(drop.fall)} of visits stopped there` : 'Readers keep going'}</span></div>
      </div>
      <div class="table-wrap"><table class="table pages-table"><thead><tr><th>Page</th><th>Reached by</th><th>Avg. time on page</th><th class="r">Total time</th></tr></thead><tbody>
      ${pages.map((p) => `<tr><td><b>${p.page}</b></td>
        <td><span class="hbar" title="${p.visits} of ${stats.tracked_visits} visits"><i style="width:${Math.max(p.reach ? 2 : 0, p.reach * 100)}%"></i></span><span class="num small">${pct(p.reach)} · ${fmtNum(p.visits)}</span></td>
        <td><span class="hbar alt"><i style="width:${Math.max(p.avg_seconds ? 2 : 0, (p.avg_seconds / maxAvg) * 100)}%"></i></span><span class="num small">${fmtDur(p.avg_seconds)}</span></td>
        <td class="r num">${fmtDur(p.seconds)}</td></tr>`).join('')}
      </tbody></table></div>`;
  }

  // Upload a new file for a document; every existing link starts showing it.
  function pickNewVersion(docId) {
    const input = document.createElement('input');
    input.type = 'file';
    input.onchange = async () => {
      if (!input.files[0]) return;
      if (!confirm(`Replace the file with “${input.files[0].name}”? Every existing share link will show the new version.`)) return;
      const fd = new FormData();
      fd.append('file', input.files[0]);
      try { const r = await api('POST', `/api/documents/${docId}/versions`, fd); toast(`Version ${r.version} uploaded`); refreshPanel(); if (state.page === 'library') renderLibrary(false); }
      catch (err) { alert(err.message); }
    };
    input.click();
  }

  function onPanelClick(e) {
    const p = state.panel;
    if (!p) return;
    if (e.target.closest('[data-close]')) return closePanel();
    const lr = e.target.closest('tr[data-link-row]');
    if (lr && !e.target.closest('button, a, input, select')) { closePanel(true); openDetail(Number(lr.dataset.linkRow)); return; }
    if (e.target.closest('[data-open]') && openFromClick(e, () => closePanel(true))) return;
    const t = e.target.closest('button, tr.click');
    if (!t) return;
    if (t.dataset.tab) { p.tab = t.dataset.tab; drawPanel(); return; }
    if (t.dataset.roomUpload) {
      // Pick files, then a folder, and upload them straight into this room.
      const pickr = Object.assign(document.createElement('input'), { type: 'file', multiple: true });
      pickr.onchange = async () => {
        const list = [...pickr.files]; if (!list.length) return;
        const known = [...new Set((state.panelData?.items || []).map((i) => i.folder).filter(Boolean))];
        const folder = prompt(`Folder for ${list.length} file${list.length === 1 ? '' : 's'} (leave empty for none)${known.length ? `\nExisting folders: ${known.join(', ')}` : ''}`, known.length === 1 ? known[0] : '');
        if (folder === null) return;
        const fd = new FormData();
        for (const f of list) fd.append('files', f);
        fd.append('roomId', t.dataset.roomUpload); fd.append('folder', folder);
        try {
          const r = await api('POST', '/api/documents/bulk', fd);
          toast(`Added ${r.documents.length} file${r.documents.length === 1 ? '' : 's'} to the room`);
          p.tab = 'contents'; refreshPanel();
        } catch (err) { alert(err.message); }
      };
      pickr.click();
      return;
    }
    if (t.dataset.card) { const [tab, sort] = CARD_TAB[t.dataset.card]; p.tab = tab; if (sort) p.sort = sort; p.person = null; drawPanel(); return; }
    if (t.dataset.sort) { p.sort = t.dataset.sort; drawPanel(); return; }
    if (t.hasAttribute('data-clear-person')) { if (!p.docId && !p.roomId && !p.companyKey) { closePanel(); return; } p.person = null; drawPanel(); return; }
    if (t.dataset.doc) { openPanel({ docId: Number(t.dataset.doc), tab: p.tab === 'links' ? 'people' : p.tab }); return; }
    if (t.dataset.version) { pickNewVersion(Number(t.dataset.version)); return; }
    if (t.dataset.followup) { logFollowUp(t.dataset.followup); return; }
    if (t.dataset.copyEmails) { navigator.clipboard?.writeText(t.dataset.copyEmails).then(() => toast('Emails copied')).catch(() => prompt('Copy these emails', t.dataset.copyEmails)); return; }
    if (t.dataset.room) { openPanel({ roomId: Number(t.dataset.room), tab: 'contents' }); return; }
    if (t.dataset.shareRoom) { const id = Number(t.dataset.shareRoom); closePanel(); openShareModal(null, id); return; }
    if (t.dataset.roomEdit) { editRoom(Number(t.dataset.roomEdit)); return; }
    if (t.dataset.answer) { sendAnswer(Number(t.dataset.answer)); return; }
    if (t.dataset.roomArchive) { archiveRoom(Number(t.dataset.roomArchive)); return; }
    if (t.dataset.itemRemove) { removeItem(Number(t.dataset.itemRemove)); return; }
    if (t.dataset.itemFolder) { moveItem(Number(t.dataset.itemFolder)); return; }
    if (t.hasAttribute('data-add-items')) { addItems(); return; }
    if (t.dataset.share) { const id = Number(t.dataset.share); closePanel(); openShareModal(id); return; }
    if (t.dataset.detail) { closePanel(true); openDetail(Number(t.dataset.detail)); return; }
    if (t.dataset.copy) { copy(linkUrl(t.dataset.copy)); return; }
    if (t.dataset.personKey && p.tab !== 'visits' && !e.target.closest('button')) { p.person = t.dataset.personKey; p.tab = 'visits'; p.sort = 'recent'; drawPanel(); }
  }

  // Single-series bar chart with hover tooltips.
  function drawBars(el, data) {
    const W = Math.max(320, el.clientWidth - 32), H = 210, padL = 30, padB = 22, padT = 10;
    const max = Math.max(1, ...data.map((d) => d.views));
    const step = niceStep(max), top = Math.ceil(max / step) * step;
    const iw = W - padL, ih = H - padB - padT, bw = iw / data.length;
    const barW = Math.max(4, Math.min(26, bw - 8));
    const y = (v) => padT + ih - (v / top) * ih;
    let g = '';
    for (let v = 0; v <= top; v += step) {
      g += `<line class="grid-line" x1="${padL}" x2="${W}" y1="${y(v)}" y2="${y(v)}"/><text class="axis-label" x="${padL - 6}" y="${y(v) + 4}" text-anchor="end">${v}</text>`;
    }
    data.forEach((d, i) => {
      const cx = padL + bw * i + bw / 2, h = (d.views / top) * ih;
      g += `<rect class="hit" data-i="${i}" x="${padL + bw * i}" y="${padT}" width="${bw}" height="${ih}" fill="transparent"/>`;
      if (d.views > 0) {
        const x0 = cx - barW / 2, yt = padT + ih - h, r = Math.min(4, h / 2, barW / 2);
        g += `<path class="bar" pointer-events="none" d="M${x0},${padT + ih} V${yt + r} Q${x0},${yt} ${x0 + r},${yt} H${x0 + barW - r} Q${x0 + barW},${yt} ${x0 + barW},${yt + r} V${padT + ih} Z"/>`;
      }
      if ((data.length - 1 - i) % 2 === 0) g += `<text class="axis-label" x="${cx}" y="${H - 5}" text-anchor="middle">${new Date(`${d.day}T12:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}</text>`;
    });
    el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Views per day, last 14 days">${g}</svg><div class="tooltip" hidden></div>`;
    const tip = $('.tooltip', el);
    el.querySelectorAll('.hit').forEach((r) => {
      r.addEventListener('mouseenter', () => {
        const d = data[r.dataset.i];
        tip.innerHTML = `<b>${new Date(`${d.day}T12:00`).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })}</b><br>${fmtNum(d.views)} view${d.views === 1 ? '' : 's'} · ${fmtDur(d.seconds)}`;
        tip.hidden = false;
        const box = el.getBoundingClientRect(), rb = r.getBoundingClientRect();
        tip.style.left = `${rb.left - box.left + rb.width / 2}px`;
        tip.style.top = `${Math.max(36, y(d.views) * (rb.height / ih))}px`;
      });
      r.addEventListener('mouseleave', () => { tip.hidden = true; });
    });
  }
  function niceStep(max) {
    const raw = max / 4, p = 10 ** Math.floor(Math.log10(raw)), n = raw / p;
    return Math.max(1, (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * p);
  }

  // ── Document library ──
  // ── Upload document (its own page in the Documents section) ──
  async function renderUpload(first) {
    if (first) {
      main.innerHTML = `
        ${pageHead('Upload documents', 'Add files to the company library. Everyone in the company can see them and create their own share links.')}
        <div class="card pad" style="margin-bottom:14px;max-width:720px">
          <form id="upload">
            <label class="drop" id="drop">
              ${icon('upload')}
              <b>Drop files here, or click to choose</b>
              <span class="small muted">Up to 25 files, 50 MB each. PDF works best (page-by-page tracking, watermark); Word, PowerPoint and Excel are converted.</span>
              <input name="files" type="file" multiple required>
            </label>
            <ul class="file-list" id="fileList" hidden></ul>
            <label class="field" id="titleField"><span>Title (optional, for a single file)</span><input name="title" placeholder="e.g. Product brochure 2027"></label>
            <div class="form-row">
              <label class="field"><span>Also add to a data room (optional)</span><select name="roomId" id="upRoom"><option value="">No data room</option></select></label>
              <label class="field" id="upFolderField" hidden><span>Folder in the room</span><input name="folder" id="upFolder" list="upFolders" placeholder="e.g. Legal"><datalist id="upFolders"></datalist></label>
            </div>
            <div class="error" id="upErr"></div>
            <button class="btn primary" id="upBtn">${icon('upload')}Upload</button>
          </form>
          <div id="upDone" hidden></div>
        </div>
        <div class="card" style="max-width:720px"><div class="card-head"><h2 class="grow">Recently added</h2><button class="btn sm" data-goto="library">All documents</button></div><div class="table-wrap" id="recentDocs"></div></div>`;
      const form = $('#upload'), input = form.files;
      const showFiles = () => {
        const list = [...input.files];
        $('#fileList').hidden = !list.length;
        $('#fileList').innerHTML = list.map((f) => `<li>${icon('file')}<span class="grow">${esc(f.name)}</span><span class="small muted">${fmtSize(f.size)}</span>${f.size > 50 * 1048576 ? '<span class="badge bad">Too large</span>' : ''}</li>`).join('');
        $('#titleField').hidden = list.length > 1;
        $('#upBtn').innerHTML = `${icon('upload')}Upload${list.length > 1 ? ` ${list.length} files` : ''}`;
      };
      input.addEventListener('change', showFiles);
      const drop = $('#drop');
      ['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); }));
      ['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('over'); }));
      drop.addEventListener('drop', (e) => { if (e.dataTransfer?.files?.length) { input.files = e.dataTransfer.files; showFiles(); } });
      // Rooms this person may add to, and the folders already in the chosen room.
      api('GET', '/api/rooms').then((rooms) => {
        state.rooms = rooms;
        $('#upRoom').insertAdjacentHTML('beforeend', rooms.filter((r) => !r.archived_at).map((r) => `<option value="${r.id}">${esc(r.name)}</option>`).join(''));
      }).catch(() => {});
      $('#upRoom').addEventListener('change', async (e) => {
        $('#upFolderField').hidden = !e.target.value;
        if (!e.target.value) return;
        const d = await api('GET', `/api/rooms/${e.target.value}`).catch(() => null);
        const folders = [...new Set((d?.items || []).map((i) => i.folder).filter(Boolean))];
        $('#upFolders').innerHTML = folders.map((f) => `<option value="${esc(f)}">`).join('');
      });
      form.onsubmit = async (e) => {
        e.preventDefault();
        const btn = $('#upBtn'); btn.disabled = true; $('#upErr').textContent = '';
        const list = [...input.files];
        try {
          let made, room = null;
          if (list.length === 1 && !form.roomId.value) {
            const fd = new FormData(); fd.append('title', form.title.value); fd.append('file', list[0]);
            const r = await api('POST', '/api/documents', fd);
            made = [{ id: r.id, title: r.title }];
          } else {
            const fd = new FormData();
            for (const f of list) fd.append('files', f);
            if (form.roomId.value) { fd.append('roomId', form.roomId.value); fd.append('folder', form.folder.value); }
            btn.innerHTML = `${icon('upload')}Uploading ${list.length} file${list.length === 1 ? '' : 's'}…`;
            const r = await api('POST', '/api/documents/bulk', fd);
            made = r.documents; room = r.room;
          }
          const roomName = room ? (state.rooms || []).find((x) => x.id === room.id)?.name : null;
          form.reset(); showFiles(); $('#upFolderField').hidden = true;
          toast(`Uploaded ${made.length} file${made.length === 1 ? '' : 's'}`);
          $('#upDone').hidden = false;
          $('#upDone').innerHTML = `<div class="notice-ok" style="margin-top:12px">${icon('check')}<div class="grow">${made.length === 1 ? `“${esc(made[0].title)}” is` : `${made.length} documents are`} in the library${roomName ? ` and in the data room “${esc(roomName)}”${room.folder ? ` (folder ${esc(room.folder)})` : ''}` : ''}.</div>
            ${room ? `<button class="btn sm primary" data-room="${room.id}">${icon('folder')}Open room</button>` : ''}</div>
            <ul class="file-list">${made.map((d) => `<li>${icon('file')}<span class="grow">${esc(d.title)}</span><button class="btn sm" data-share="${d.id}">${icon('link')}Share</button></li>`).join('')}</ul>`;
          renderUpload(false);
        } catch (err) { $('#upErr').textContent = err.message; } finally { btn.disabled = false; showFiles(); }
      };
    }
    const docs = await api('GET', '/api/documents');
    state.docs = docs;
    if (state.page !== 'upload') return;
    const recent = [...docs].sort((a, b) => (b.updated_at || b.created_at) - (a.updated_at || a.created_at)).slice(0, 6);
    $('#recentDocs').innerHTML = recent.length ? `<table class="table"><tbody>${recent.map((d) => `<tr class="click" data-open="doc|${d.id}">
      <td><button class="linklike title" data-doc="${d.id}">${esc(d.title)}</button> ${d.version > 1 ? `<span class="badge info">v${d.version}</span>` : ''}<div class="small muted">${esc(d.original_name)} · ${fmtSize(d.size_bytes)}</div></td>
      <td>${person(d.uploaded_by_name, ago(d.updated_at || d.created_at))}</td>
      <td><div class="actions"><button class="btn sm primary" data-share="${d.id}">${icon('link')}Share</button></div></td></tr>`).join('')}</tbody></table>`
      : `<div class="empty">${icon('file')}Nothing uploaded yet.</div>`;
  }

  // ── All documents (company library, same for every role) ──
  // Cards (default) or a list; search, type filter and sort are remembered in this browser.
  const LIB_KEY = 'ut_library_view';
  const libPrefs = (() => { try { return { q: '', type: 'all', sort: 'recent', view: 'grid', ...JSON.parse(localStorage.getItem(LIB_KEY) || '{}'), q: '' }; } catch { return { q: '', type: 'all', sort: 'recent', view: 'grid' }; } })();
  const saveLibPrefs = () => { try { localStorage.setItem(LIB_KEY, JSON.stringify({ type: libPrefs.type, sort: libPrefs.sort, view: libPrefs.view })); } catch { /* private mode */ } };
  const extOf = (d) => String(d.original_name || '').split('.').pop().toLowerCase();
  function kindOf(d) {
    const m = d.mime_type || '', e = extOf(d);
    if (m === 'application/pdf') return 'pdf';
    if (['doc', 'docx', 'ppt', 'pptx', 'pps', 'ppsx', 'xls', 'xlsx', 'odt', 'odp', 'ods', 'rtf'].includes(e)) return 'office';
    if (m.startsWith('image/')) return 'image';
    if (m.startsWith('video/') || m.startsWith('audio/')) return 'media';
    return 'other';
  }
  const KIND_LABEL = { all: 'All', pdf: 'PDF', office: 'Office', image: 'Images', media: 'Video & audio', other: 'Other' };
  const SORTS = {
    recent: ['Recently added', (a, b) => (b.updated_at || b.created_at) - (a.updated_at || a.created_at)],
    viewed: ['Most viewed', (a, b) => b.views - a.views],
    engaged: ['Best read-through', (a, b) => (b.avg_completion ?? -1) - (a.avg_completion ?? -1)],
    time: ['Most reading time', (a, b) => b.total_seconds - a.total_seconds],
    active: ['Last viewed', (a, b) => (b.last_viewed_at || 0) - (a.last_viewed_at || 0)],
    name: ['Name (A–Z)', (a, b) => a.title.localeCompare(b.title)],
  };

  async function renderLibrary(first) {
    if (first) {
      main.innerHTML = `
        ${pageHead('All documents', 'The company library. Everyone sees every document here and can create their own share links.',
          `<button class="btn primary" data-goto="upload">${icon('upload')}Upload document</button>`)}
        <div class="lib-toolbar">
          <label class="search"><span class="sr-only">Search documents</span>${icon('eye')}<input id="libSearch" type="search" placeholder="Search by title or file name" autocomplete="off"></label>
          <div class="chips" id="libTypes" role="group" aria-label="File type"></div>
          <select id="libSort" aria-label="Sort">${Object.entries(SORTS).map(([k, [l]]) => `<option value="${k}">${l}</option>`).join('')}</select>
          <div class="seg" role="group" aria-label="View"><button data-libview="grid" title="Cards">${icon('dashboard')}</button><button data-libview="list" title="List">${icon('list')}</button></div>
        </div>
        <p class="sub lib-note">Numbers count ${{ admin: '<b>all</b> links', manager: "<b>your team's</b> links", sales: '<b>your</b> links' }[role()]}.</p>
        <div id="docGrid"></div>`;
      $('#libSearch').addEventListener('input', (e) => { libPrefs.q = e.target.value; drawLibrary(); });
      $('#libSort').value = libPrefs.sort;
      $('#libSort').addEventListener('change', (e) => { libPrefs.sort = e.target.value; saveLibPrefs(); drawLibrary(); });
      state.libKey = null;
    }
    const [docs, activity] = await Promise.all([api('GET', '/api/documents'), api('GET', '/api/documents/activity').catch(() => ({}))]);
    state.docs = docs;
    state.docActivity = activity;
    if (state.page !== 'library') return;
    drawLibrary();
  }

  function drawLibrary() {
    const docs = state.docs || [];
    if (!$('#docGrid')) return;
    if (document.querySelector('#docGrid details.menu[open]')) return; // don't close a menu someone is using
    // Type chips with counts.
    const counts = docs.reduce((a, d) => { a[kindOf(d)] = (a[kindOf(d)] || 0) + 1; return a; }, {});
    $('#libTypes').innerHTML = ['all', 'pdf', 'office', 'image', 'media', 'other'].filter((k) => k === 'all' || counts[k])
      .map((k) => `<button class="chip-btn ${libPrefs.type === k ? 'on' : ''}" data-libtype="${k}">${KIND_LABEL[k]} <span>${k === 'all' ? docs.length : counts[k]}</span></button>`).join('');
    document.querySelectorAll('[data-libview]').forEach((b) => b.classList.toggle('on', b.dataset.libview === libPrefs.view));
    const q = libPrefs.q.trim().toLowerCase();
    const list = docs.filter((d) => (libPrefs.type === 'all' || kindOf(d) === libPrefs.type)
      && (!q || d.title.toLowerCase().includes(q) || String(d.original_name).toLowerCase().includes(q)))
      .sort(SORTS[libPrefs.sort][1]);
    // Skip identical redraws (the page refreshes every few seconds) so thumbnails don't flicker.
    const key = JSON.stringify([libPrefs, list.map((d) => [d.id, d.views, d.unique_viewers, d.active_now, d.total_seconds, d.avg_completion, d.version, d.preview_status, d.title]), state.docActivity]);
    if (key === state.libKey) return;
    state.libKey = key;
    if (!docs.length) { $('#docGrid').innerHTML = `<div class="card empty">${icon('file')}No documents yet. Use <b>Upload document</b> to add the first one.</div>`; return; }
    if (!list.length) { $('#docGrid').innerHTML = `<div class="card empty">${icon('eye')}No documents match “${esc(libPrefs.q)}”.</div>`; return; }
    $('#docGrid').innerHTML = libPrefs.view === 'list' ? `<div class="card"><div class="table-wrap" id="docTable"></div></div>` : `<div class="doc-grid">${list.map(docCard).join('')}</div>`;
    if (libPrefs.view === 'list') drawDocTable(list); else loadThumbs();
  }

  function docCard(d) {
    const kind = kindOf(d);
    const canVersion = role() !== 'sales' || d.uploaded_by === state.me.id;
    const canDelete = role() === 'admin' || d.uploaded_by === state.me.id;
    const series = (state.docActivity || {})[d.id];
    const read = d.avg_completion;
    return `<article class="card doc-card" data-open="doc|${d.id}">
      <button class="doc-thumb kind-${kind}" data-doc="${d.id}" aria-label="Open ${esc(d.title)}">
        <span class="thumb" data-thumb="${d.id}" data-kind="${kind}" data-ver="${d.version || 1}" data-ps="${esc(d.preview_status || '')}">
          <span class="thumb-ph">${icon('file')}<b>${esc(extOf(d).toUpperCase() || 'FILE')}</b></span></span>
        <span class="thumb-badges"><span class="badge">${esc(extOf(d).toUpperCase() || 'FILE')}</span>${d.page_count ? `<span class="badge">${d.page_count} p</span>` : ''}${d.version > 1 ? `<span class="badge info">v${d.version}</span>` : ''}</span>
        ${d.active_now ? `<span class="thumb-live"><span class="live-dot pulse"></span>${d.active_now} viewing</span>` : ''}
      </button>
      <div class="doc-body">
        <button class="linklike doc-title" data-doc="${d.id}" title="${esc(d.title)}">${esc(d.title)}</button>
        <div class="small muted doc-meta">${esc(d.uploaded_by_name)} · ${ago(d.updated_at || d.created_at)} · ${fmtSize(d.size_bytes)}${d.rooms ? ` · ${d.rooms} data room${d.rooms === 1 ? '' : 's'}` : ''}</div>
        ${previewBadge(d)}
        <div class="doc-stats">
          <div><b>${fmtNum(d.views)}</b><span>Views</span></div>
          <div><b>${fmtNum(d.unique_viewers)}</b><span>People</span></div>
          <div><b>${fmtDur(d.total_seconds)}</b><span>Reading</span></div>
          <div><b>${fmtNum(d.links)}</b><span>Links</span></div>
        </div>
        <div class="doc-read" title="Average share of pages seen per visit">
          <span class="small muted">Read-through</span><span class="readbar"><i style="width:${read == null ? 0 : Math.round(read * 100)}%"></i></span><b class="small">${pct(read)}</b>
        </div>
        <div class="doc-spark">${series ? sparkline(series, 'Views per day') : '<span class="small muted">No views in the last 14 days</span>'}
          <span class="small muted">${d.last_viewed_at ? `Last view ${ago(d.last_viewed_at)}` : 'Not opened yet'}</span></div>
      </div>
      <footer class="doc-actions">
        <button class="btn sm primary" data-share="${d.id}">${icon('link')}Share</button>
        <button class="btn sm" data-doc="${d.id}">${icon('eye')}Viewers</button>
        <details class="menu"><summary class="btn sm" aria-label="More actions">More</summary>
          <div class="menu-list" role="menu">
            <button data-bulk="${d.id}" role="menuitem">${icon('layers')}Share with many people</button>
            <button data-links="${d.id}" role="menuitem">${icon('link')}Share links</button>
            <a href="/api/documents/${d.id}/file" target="_blank" rel="noopener" role="menuitem">${icon('eye')}Preview</a>
            ${canVersion ? `<button data-version="${d.id}" role="menuitem">${icon('upload')}New version</button>` : ''}
            ${canDelete ? `<button class="danger" data-del="${d.id}" role="menuitem">Delete</button>` : ''}
          </div></details>
      </footer>
    </article>`;
  }

  // First-page thumbnails: drawn once with PDF.js (PDFs and converted Office files), cached in memory.
  const thumbCache = new Map();
  let pdfjsLib = null;
  const loadPdfjs = () => (pdfjsLib ||= import('/vendor/pdfjs/pdf.min.mjs').then((m) => { m.GlobalWorkerOptions.workerSrc = '/vendor/pdfjs/pdf.worker.min.mjs'; return m; }));
  const thumbQueue = [];
  let thumbBusy = 0;
  function loadThumbs() {
    const io = state.thumbIO || (state.thumbIO = new IntersectionObserver((entries) => {
      for (const e of entries) if (e.isIntersecting) { state.thumbIO.unobserve(e.target); queueThumb(e.target); }
    }, { rootMargin: '300px 0px' }));
    document.querySelectorAll('#docGrid .thumb[data-thumb]').forEach((el) => {
      const key = `${el.dataset.thumb}:${el.dataset.ver}:${el.dataset.ps}`;
      if (thumbCache.has(key)) return showThumb(el, thumbCache.get(key));
      if (el.dataset.kind === 'image') return showThumb(el, `/api/documents/${el.dataset.thumb}/file`);
      if (el.dataset.kind === 'pdf' || (el.dataset.kind === 'office' && el.dataset.ps === 'ready')) io.observe(el);
    });
  }
  function showThumb(el, src) { if (src) el.innerHTML = `<img src="${esc(src)}" alt="" loading="lazy">`; }
  function queueThumb(el) { thumbQueue.push(el); pumpThumbs(); }
  async function pumpThumbs() {
    while (thumbBusy < 2 && thumbQueue.length) {
      const el = thumbQueue.shift();
      const key = `${el.dataset.thumb}:${el.dataset.ver}:${el.dataset.ps}`;
      thumbBusy++;
      (async () => {
        try {
          if (!thumbCache.has(key)) {
            const lib = await loadPdfjs();
            const pdf = await lib.getDocument({ url: `/api/documents/${el.dataset.thumb}/file`, isEvalSupported: false }).promise;
            const page = await pdf.getPage(1);
            const base = page.getViewport({ scale: 1 });
            const vp = page.getViewport({ scale: 400 / base.width });
            const c = document.createElement('canvas');
            c.width = Math.floor(vp.width); c.height = Math.floor(vp.height);
            await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
            thumbCache.set(key, c.toDataURL('image/jpeg', 0.85));
            pdf.destroy();
          }
          // The grid may have been redrawn meanwhile: update every matching tile.
          document.querySelectorAll(`#docGrid .thumb[data-thumb="${el.dataset.thumb}"]`).forEach((t) => showThumb(t, thumbCache.get(key)));
        } catch { thumbCache.set(key, null); /* keep the file-type placeholder */ }
        finally { thumbBusy--; pumpThumbs(); }
      })();
    }
  }

  function drawDocTable(docs) {
    $('#docTable').innerHTML = docs.length ? `<table class="table"><thead><tr>
      <th>Document</th><th>Uploaded by</th><th class="r">${SCOPE_WORD[role()]} links</th><th class="r">Views</th><th class="r">People</th><th class="r">Viewing now</th><th class="r">Total time</th><th></th></tr></thead><tbody>
      ${docs.map((d) => `<tr class="click" data-open="doc|${d.id}">
        <td><button class="linklike title" data-doc="${d.id}">${esc(d.title)}</button> ${d.version > 1 ? `<span class="badge info">v${d.version}</span>` : ''}
          <div class="small muted">${esc(d.original_name)} · ${fmtSize(d.size_bytes)}${d.page_count ? ` · ${d.page_count} pages` : ''}${d.avg_completion != null ? ` · ${pct(d.avg_completion)} read on average` : ''}${d.rooms ? ` · in ${d.rooms} data room${d.rooms === 1 ? '' : 's'}` : ''}</div>${previewBadge(d)}</td>
        <td>${person(d.uploaded_by_name, ago(d.created_at))}</td>
        <td class="r num">${fmtNum(d.links)}</td><td class="r num">${fmtNum(d.views)}</td><td class="r num">${fmtNum(d.unique_viewers)}</td>
        <td class="r num">${liveCell(d.active_now)}</td><td class="r num">${fmtDur(d.total_seconds)}</td>
        <td><div class="actions">
          <button class="btn sm primary" data-share="${d.id}">${icon('link')}Share</button>
          <button class="btn sm" data-doc="${d.id}">${icon("eye")}Viewers</button>
          <button class="btn sm" data-links="${d.id}">Links</button>
          <a class="btn sm" href="/api/documents/${d.id}/file" target="_blank" rel="noopener">Preview</a>
          ${role() !== 'sales' || d.uploaded_by === state.me.id ? `<button class="btn sm" data-version="${d.id}" title="Replace the file; links keep working">${icon('upload')}New version</button>` : ''}
          ${role() === 'admin' || d.uploaded_by === state.me.id ? `<button class="btn sm danger" data-del="${d.id}">Delete</button>` : ''}
        </div></td></tr>`).join('')}
      </tbody></table>` : `<div class="empty">${icon('file')}No documents yet. Use <b>Upload document</b> to add the first one.</div>`;
  }

  // ── Share links ──
  async function renderLinks(first) {
    if (first) {
      if (!state.docs.length) state.docs = await api('GET', '/api/documents');
      const title = { admin: 'All share links', manager: 'Team share links', sales: 'My share links' }[role()];
      main.innerHTML = `
        ${pageHead(title, 'Who you sent each document to, how often it was opened, and for how long.')}
        ${scopeNote()}
        <div class="card"><div class="card-head">
          <select id="docFilter" style="width:auto;max-width:260px"><option value="">All documents</option>${state.docs.map((d) => `<option value="${d.id}">${esc(d.title)}</option>`).join('')}</select>
          ${role() !== 'sales' ? '<select id="personFilter" style="width:auto;max-width:220px"><option value="">Everyone</option></select>' : ''}
          <div class="grow"></div><span class="sub" id="linkCount"></span></div>
          <div class="table-wrap" id="linkTable"></div></div>`;
      $('#docFilter').value = state.linkDoc;
      $('#docFilter').onchange = (e) => { state.linkDoc = e.target.value; renderLinks(false); };
      if ($('#personFilter')) $('#personFilter').onchange = (e) => { state.linkPerson = e.target.value; renderLinks(false); };
    }
    const all = await api('GET', `/api/links${state.linkDoc ? `?documentId=${encodeURIComponent(state.linkDoc)}` : ''}`);
    if (state.page !== 'links') return;
    const pf = $('#personFilter');
    if (pf) {
      const people = [...new Map(all.map((l) => [String(l.created_by), l.created_by_name])).entries()].sort((a, b) => a[1].localeCompare(b[1]));
      pf.innerHTML = `<option value="">Everyone</option>${people.map(([id, n]) => `<option value="${id}">${esc(n)}</option>`).join('')}`;
      pf.value = people.some(([id]) => id === state.linkPerson) ? state.linkPerson : '';
    }
    const links = all.filter((l) => !state.linkPerson || String(l.created_by) === state.linkPerson);
    $('#linkCount').textContent = `${links.length} link${links.length === 1 ? '' : 's'}`;
    const showBy = role() !== 'sales';
    $('#linkTable').innerHTML = links.length ? `<table class="table"><thead><tr>
      <th>Shared with</th><th>Document</th>${showBy ? '<th>Shared by</th>' : ''}<th class="r">Views</th><th class="r">People</th>
      <th class="r">Viewing now</th><th class="r">Total time</th><th class="r">Avg / view</th><th>Last view</th><th>Status</th><th></th></tr></thead><tbody>
      ${links.map((l) => `<tr class="click" data-link-row="${l.id}" title="Open link details">
        <td><div class="title">${esc(l.label || 'Untitled link')}</div><div class="small muted">${esc(recipient(l))}</div>${protections(l)}</td>
        <td>${docOrRoom(l, true)}</td>${showBy ? `<td>${person(l.created_by_name)}</td>` : ''}
        <td class="r num">${fmtNum(l.views)}</td><td class="r num">${fmtNum(l.unique_viewers)}</td><td class="r num">${liveCell(l.active_now)}</td>
        <td class="r num">${fmtDur(l.total_seconds)}</td><td class="r num">${fmtDur(l.avg_seconds)}</td><td class="nowrap">${ago(l.last_viewed_at)}</td><td>${linkStatus(l)}</td>
        <td><div class="actions"><button class="btn sm" data-detail="${l.id}">Details</button>
          ${l.revoked_at ? '' : `<button class="btn sm" data-copy="${esc(l.token)}" title="Copy link">${icon('copy')}</button><button class="btn sm danger" data-revoke="${l.id}">Disable</button>`}</div></td>
      </tr>`).join('')}</tbody></table>`
      : `<div class="empty">${icon('link')}No share links here yet. Use <b>Share a document</b> at the top.</div>`;
  }

  // Small badges showing which protections a link has.
  function protections(l) {
    const b = [];
    if (l.has_password) b.push('Passcode');
    if (l.verify_email) b.push('Email verified by code');
    else if (l.require_name) b.push('Name & email required');
    else if (l.require_email || l.allow_list || l.block_list) b.push('Email required');
    if (l.allow_list) b.push('Allowed list');
    if (l.block_list) b.push('Blocked list');
    if (l.nda_text) b.push('NDA');
    if (l.watermark) b.push('Watermark');
    if (l.screenshot_protect) b.push('Screenshot protection');
    if (l.allow_questions === 0) b.push('Questions off');
    if (l.allow_download) b.push('Download on');
    if (l.room_folders) { try { b.push(`Folders: ${JSON.parse(l.room_folders).map((f) => f || 'no folder').join(', ')}`); } catch { /* ignore */ } }
    if (l.expires_at) b.push(`Expires ${new Date(l.expires_at).toLocaleDateString()}`);
    return b.length ? `<div class="prot">${b.map((x) => `<span class="badge">${esc(x)}</span>`).join('')}</div>` : '';
  }

  // ── Viewing now ──
  async function renderLive(first) {
    const d = await api('GET', '/api/dashboard');
    setLive(d.live.length);
    if (state.page !== 'live') return;
    if (first) main.innerHTML = `${pageHead('Viewing now', 'People who have one of the shared documents open on their screen right now. Refreshes every 5 seconds.')}${scopeNote()}<div class="card" id="liveAll"></div>`;
    $('#liveAll').innerHTML = liveTable(d.live, false);
  }
  function setLive(n) {
    if (state.liveCount !== n) { state.liveCount = n; renderNav(); }
  }

  // ── Users & teams (admin) ──
  async function renderPeople(first) {
    const [users, teams] = await Promise.all([api('GET', '/api/users'), api('GET', '/api/teams')]);
    if (state.page !== 'people') return;
    const teamOpts = teams.map((t) => `<option value="${t.id}">${esc(t.name)}</option>`).join('');
    if (first) {
      main.innerHTML = `
        ${pageHead('Users & teams', 'Roles decide what each person sees: Sales Person sees their own shares, Manager sees their team\'s, Admin sees everything.')}
        <div class="grid two">
          <div class="card pad"><h2 style="margin-bottom:12px">Add a person</h2>
            <form id="addUser">
              <div class="form-row"><label class="field"><span>Name</span><input name="name" required></label><label class="field"><span>Email</span><input name="email" type="email" required></label></div>
              <div class="form-row"><label class="field"><span>Job title</span><input name="title" placeholder="Account Executive"></label><label class="field"><span>Temporary password (8+)</span><input name="password" type="text" minlength="8" required></label></div>
              <div class="form-row"><label class="field"><span>Role</span><select name="role"><option value="sales">Sales Person</option><option value="manager">Manager</option><option value="admin">Admin</option></select></label>
                <label class="field"><span>Team</span><select name="teamId" id="teamSel"><option value="">No team</option>${teamOpts}</select></label></div>
              <div class="error" id="userErr"></div><button class="btn primary">${icon('plus')}Add person</button>
            </form></div>
          <div class="card pad"><h2 style="margin-bottom:12px">Teams</h2><div id="teamList"></div>
            <form id="addTeam" class="form-row" style="margin-top:12px"><label class="field" style="margin:0"><span>New team</span><input name="name" placeholder="e.g. Partner Channel" required></label>
              <div style="flex:0 0 auto"><button class="btn">${icon('plus')}Add team</button></div></form><div class="error" id="teamErr"></div></div>
        </div>
        <div class="card"><div class="table-wrap" id="userTable"></div></div>`;
      $('#addUser').onsubmit = async (e) => {
        e.preventDefault(); $('#userErr').textContent = '';
        try { await api('POST', '/api/users', Object.fromEntries(new FormData(e.target))); e.target.reset(); toast('Person added'); renderPeople(false); }
        catch (err) { $('#userErr').textContent = err.message; }
      };
      $('#addTeam').onsubmit = async (e) => {
        e.preventDefault(); $('#teamErr').textContent = '';
        try { await api('POST', '/api/teams', Object.fromEntries(new FormData(e.target))); e.target.reset(); toast('Team added'); renderPeople(false); }
        catch (err) { $('#teamErr').textContent = err.message; }
      };
    } else {
      const sel = $('#teamSel'); const v = sel.value; sel.innerHTML = `<option value="">No team</option>${teamOpts}`; sel.value = v;
    }
    $('#teamList').innerHTML = teams.length ? teams.map((t) => `<div class="row" style="padding:8px 0;border-top:1px solid var(--line)"><b class="grow">${esc(t.name)}</b>
      <span class="small muted">${t.manager_name ? `Led by ${esc(t.manager_name)}` : 'No manager'} · ${t.members} people</span></div>`).join('') : '<div class="muted">No teams yet.</div>';
    state.users = users;
    const roleSel = (u) => `<select data-user-role="${u.id}" aria-label="Role of ${esc(u.name)}" ${u.active ? '' : 'disabled'}>${['sales', 'manager', 'admin']
      .map((r) => `<option value="${r}" ${u.role === r ? 'selected' : ''}>${ROLE_LABEL[r]}</option>`).join('')}</select>`;
    const teamSel = (u) => `<select data-user-team="${u.id}" aria-label="Team of ${esc(u.name)}" ${u.active ? '' : 'disabled'}><option value="">No team</option>${teams
      .map((t) => `<option value="${t.id}" ${u.team_id === t.id ? 'selected' : ''}>${esc(t.name)}</option>`).join('')}</select>`;
    $('#userTable').innerHTML = `<table class="table"><thead><tr><th>Person</th><th>Email</th><th>Role</th><th>Team</th><th class="r">Live links</th><th class="r">Data rooms</th><th>Status</th><th></th></tr></thead><tbody>
      ${users.map((u) => `<tr class="click ${u.active ? '' : 'inactive'}" data-open="by|${u.id}" data-name="${esc(u.name)}" title="Open ${esc(u.name)}'s activity"><td>${person(u.name, u.title)}</td><td>${esc(u.email)}</td>
        <td>${roleSel(u)}</td><td>${teamSel(u)}</td><td class="r num">${fmtNum(u.live_links)}</td><td class="r num">${fmtNum(u.rooms)}</td>
        <td class="nowrap">${u.active ? '<span class="badge good">Active</span>' : `<span class="badge bad">Deactivated</span><div class="small muted">${ago(u.deactivated_at)}</div>`}</td>
        <td><div class="actions">${u.id === state.me.id ? '<span class="small muted">You</span>'
          : u.active ? `<button class="btn sm danger" data-deactivate="${u.id}">Deactivate</button>` : `<button class="btn sm" data-reactivate="${u.id}">Reactivate</button>`}</div></td></tr>`).join('')}
      </tbody></table>`;
  }

  // Someone left: block sign-in, and hand their links and data rooms to a colleague so alerts
  // and follow-ups keep reaching someone (or disable their links).
  function openDeactivate(userId) {
    const u = state.users.find((x) => x.id === userId);
    const others = state.users.filter((x) => x.active && x.id !== userId);
    const root = $('#modalRoot');
    root.innerHTML = `<div class="overlay"><div class="card modal" role="dialog" aria-modal="true" aria-labelledby="deTitle">
      <div class="modal-head"><div class="grow"><h2 id="deTitle">Deactivate ${esc(u.name)}</h2>
        <div class="sub">They can't sign in any more, and any open sign-ins end now. Their viewing history stays in the reports.</div></div>
        <button class="btn sm ghost" data-close>Close</button></div>
      <form id="deForm">
        <label class="field"><span>Hand their ${fmtNum(u.live_links)} live link${u.live_links === 1 ? '' : 's'} and ${fmtNum(u.rooms)} data room${u.rooms === 1 ? '' : 's'} to</span>
          <select name="transferTo"><option value="">Nobody (links stay as they are)</option>${others.map((o) => `<option value="${o.id}">${esc(o.name)} · ${ROLE_LABEL[o.role]}${o.team_name ? `, ${esc(o.team_name)}` : ''}</option>`).join('')}</select></label>
        <p class="small muted" style="margin-top:-6px">The new owner gets their alerts and sees these links in their own dashboard. Customers keep the same links.</p>
        <label class="check"><input type="checkbox" name="disableLinks"> Also disable all of their links (customers can no longer open them)</label>
        <div class="error" id="deErr"></div>
        <button class="btn primary danger-fill">Deactivate</button>
      </form></div></div>`;
    const close = () => { root.innerHTML = ''; };
    root.querySelector('[data-close]').onclick = close;
    root.querySelector('.overlay').onclick = (e) => { if (e.target.classList.contains('overlay')) close(); };
    $('#deForm').onsubmit = async (e) => {
      e.preventDefault();
      const f = new FormData(e.target);
      try {
        const r = await api('POST', `/api/users/${userId}/deactivate`, { transferTo: f.get('transferTo') || null, disableLinks: f.get('disableLinks') === 'on' });
        close();
        toast(`${u.name} deactivated${r.links ? ` · ${r.links} link${r.links === 1 ? '' : 's'} handed over` : ''}${r.disabled ? ` · ${r.disabled} disabled` : ''}`);
        renderPeople(false);
      } catch (err) { $('#deErr').textContent = err.message; }
    };
  }
  main.addEventListener('change', async (e) => {
    const t = e.target;
    const id = t.dataset.userRole || t.dataset.userTeam;
    if (!id) return;
    const body = t.dataset.userRole ? { role: t.value } : { teamId: t.value || null };
    try { await api('PATCH', `/api/users/${id}`, body); toast('Saved'); } catch (err) { alert(err.message); }
    renderPeople(false);
  });

  // ── shared click handling ──
  main.addEventListener('click', async (e) => {
    const hot = e.target.closest('tr[data-hot-key]');
    if (hot && !e.target.closest('button')) { openPanel({ tab: 'visits', person: hot.dataset.hotKey }); return; }
    const linkRow = e.target.closest('tr[data-link-row]');
    if (linkRow && !e.target.closest('button, a, input, select')) { openDetail(Number(linkRow.dataset.linkRow)); return; }
    if (openFromClick(e)) return;
    const step = e.target.closest('.flow-step');
    if (step && !e.target.closest('button')) { step.querySelector('[data-flow]')?.click(); return; }
    // Close any open "More" menu once something is picked or the click lands elsewhere.
    document.querySelectorAll('details.menu[open]').forEach((m) => { if (!m.contains(e.target) || e.target.closest('.menu-list')) m.open = false; });
    const t = e.target.closest('button');
    if (!t) return;
    if (t.hasAttribute('data-print')) { printReport(); return; }
    if (t.dataset.bulk) { openBulkShare(Number(t.dataset.bulk)); return; }
    if (t.dataset.nudge) {
      const l = (state.unopened || []).find((x) => x.id === Number(t.dataset.nudge));
      if (l) copy(nudgeText(l));
      return;
    }
    if (t.dataset.flow) {
      const f = t.dataset.flow;
      if (f === 'share') $('#newShare').click();
      else if (f === 'hot') $('#hotBox')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      else go(f);
      return;
    }
    if (t.dataset.libtype) { libPrefs.type = t.dataset.libtype; saveLibPrefs(); drawLibrary(); return; }
    if (t.dataset.libview) { libPrefs.view = t.dataset.libview; saveLibPrefs(); drawLibrary(); return; }
    if (t.dataset.version) { pickNewVersion(Number(t.dataset.version)); return; }
    if (t.dataset.followup) { logFollowUp(t.dataset.followup); return; }
    if (t.dataset.deactivate) { openDeactivate(Number(t.dataset.deactivate)); return; }
    if (t.dataset.reactivate) { await api('POST', `/api/users/${t.dataset.reactivate}/reactivate`).catch((err) => alert(err.message)); toast('Reactivated'); renderPeople(false); return; }
    if (t.hasAttribute('data-read-all-page')) { await api('POST', '/api/notifications/read').catch(() => {}); pollNotes(); return; }
    if (t.dataset.noteDoc || t.dataset.noteRoom) { api('POST', '/api/notifications/read').then(pollNotes).catch(() => {}); openNote(t.dataset); return; }
    if (t.dataset.goto) go(t.dataset.goto);
    if (t.dataset.card) { const [tab, sort] = CARD_TAB[t.dataset.card]; openPanel({ tab, sort: sort || 'recent' }); return; }
    if (t.dataset.doc) { openPanel({ docId: Number(t.dataset.doc), tab: t.dataset.tab || 'people' }); return; }
    if (t.dataset.room) { openPanel({ roomId: Number(t.dataset.room), tab: 'contents' }); return; }
    if (t.dataset.shareRoom) { openShareModal(null, Number(t.dataset.shareRoom)); return; }
    if (t.hasAttribute('data-new-room')) { openRoomModal(); return; }
    if (t.dataset.company) { openPanel({ companyKey: t.dataset.company, tab: 'people' }); return; }
    if (t.dataset.answer) { sendAnswer(Number(t.dataset.answer)); return; }
    if (t.dataset.qfilter) { state.qFilter = t.dataset.qfilter; renderQuestions(true); return; }
    if (t.hasAttribute('data-digest-preview')) { showDigest(); return; }
    if (t.hasAttribute('data-digest-send')) { sendDigestNow(); return; }
    if (t.hasAttribute('data-logo-remove')) { await api('DELETE', '/api/org/branding/logo').catch((err) => alert(err.message)); renderBranding(true); return; }
    if (t.hasAttribute('data-audit-more')) { loadAudit(true); return; }
    if (t.dataset.hookTest || t.dataset.hookDel || t.dataset.keyRevoke || t.dataset.hookLog) { hookAction(t); return; }
    if (t.dataset.copyText) { const el = $(t.dataset.copyText); if (el) copy(el.value || el.textContent); return; }
    if (t.dataset.share) openShareModal(Number(t.dataset.share));
    if (t.dataset.links) { state.linkDoc = t.dataset.links; state.linkPerson = ''; go('links'); }
    if (t.dataset.person) { state.linkPerson = t.dataset.person; state.linkDoc = ''; go('links'); }
    if (t.dataset.del && confirm('Delete this document? Every share link to it will stop working.')) {
      await api('DELETE', `/api/documents/${t.dataset.del}`).catch((err) => alert(err.message));
      renderLibrary(false);
    }
    if (t.dataset.copy) copy(linkUrl(t.dataset.copy));
    if (t.dataset.detail) openDetail(Number(t.dataset.detail));
    if (t.dataset.revoke && confirm('Disable this link? People who have it will no longer be able to open the document.')) {
      await api('POST', `/api/links/${t.dataset.revoke}/revoke`).catch((err) => alert(err.message));
      renderLinks(false);
    }
  });

  // ── Share modal ──
  function openShareModal(docId, roomId) {
    const root = $('#modalRoot');
    const doc = state.docs.find((d) => d.id === docId);
    const room = roomId ? (state.rooms || []).find((r) => r.id === roomId) || (state.panelData?.room?.id === roomId ? state.panelData.room : { id: roomId, name: 'data room' }) : null;
    root.innerHTML = `<div class="overlay"><div class="card modal" role="dialog" aria-modal="true" aria-labelledby="shareTitle">
      <div class="modal-head"><div class="grow"><h2 id="shareTitle">${room ? `Share data room “${esc(room.name)}”` : doc ? `Share “${esc(doc.title)}”` : 'Share a document'}</h2>
        <div class="sub">${room ? 'One link opens every document in the room. Each document they open is tracked separately.' : 'Create one link per person, so you can see exactly who opened it.'}</div></div><button class="btn sm ghost" data-close>Close</button></div>
      <form id="shareForm">
        <div class="preset-row">
          <label class="field" style="margin:0;flex:1"><span>Settings</span><select id="presetSel"><option value="">Default settings</option></select></label>
          <button type="button" class="btn sm ghost" id="presetSaveOpen">${icon('check')}Save as preset</button>
        </div>
        <div class="preset-save" id="presetSave" hidden>
          <input id="presetName" maxlength="60" placeholder="Preset name, e.g. Investor deck">
          ${role() === 'admin' ? '<label class="check" style="margin:0"><input type="checkbox" id="presetShared"> Share with everyone</label>' : ''}
          <button type="button" class="btn sm primary" id="presetSaveBtn">Save</button>
          <button type="button" class="btn sm ghost" id="presetDel" hidden>Delete this preset</button>
        </div>
        ${doc || room ? '' : `<label class="field"><span>Document</span><select name="documentId" required>${state.docs.length ? state.docs.map((d) => `<option value="${d.id}">${esc(d.title)}</option>`).join('') : '<option value="">Upload a document first</option>'}</select></label>`}
        <div class="form-row"><label class="field"><span>Recipient name</span><input name="label" placeholder="e.g. Jonas Silva" required></label>
          <label class="field"><span>Company</span><input name="recipientCompany" placeholder="e.g. Northwind Foods"></label></div>
        <label class="field"><span>Recipient email (optional, for your reference)</span><input name="recipientEmail" type="email"></label>
        <div id="overlapBox"></div>
        ${room ? '<fieldset class="perm-group" id="folderBox"><legend>Which folders can they see?</legend><div class="small muted">Loading folders…</div></fieldset>' : ''}
        <fieldset class="perm-group"><legend>Before they open it</legend>
          <label class="check"><input type="checkbox" name="requireName" checked> <span>Ask for their <b>name and email</b> <span class="small muted">— you'll see who each viewer is</span></span></label>
          <label class="check"><input type="checkbox" name="notify" checked> Alert me when someone opens, returns, finishes or downloads</label>
        </fieldset>
        <fieldset class="perm-group"><legend>What they can do</legend>
          <label class="switch-row"><span><b>Download</b><span class="small muted">Let them save a copy of the file</span></span><input type="checkbox" class="switch" name="allowDownload"></label>
          <label class="switch-row"><span><b>Block screenshots &amp; printing</b><span class="small muted">Blurs the page when they switch away, blocks print, alerts you on screenshot attempts</span></span><input type="checkbox" class="switch" name="screenshotProtect"></label>
          <label class="switch-row"><span><b>Watermark</b><span class="small muted">Stamp every page with their name, email and the date</span></span><input type="checkbox" class="switch" name="watermark" checked></label>
          <label class="switch-row"><span><b>Ask questions</b><span class="small muted">They can ask you questions inside the document</span></span><input type="checkbox" class="switch" name="allowQuestions" checked></label>
          <p class="small muted" style="margin:0">You can change these later from the link's details.</p>
        </fieldset>
        <label class="field"><span>Link expires after</span>
          <select name="expiresInDays"><option value="">Never</option><option value="1">1 day</option><option value="7">7 days</option><option value="30">30 days</option><option value="90">90 days</option></select></label>
        <details class="more">
          <summary>Security options <span class="small muted">passcode, who can view, NDA, email code</span></summary>
          <label class="field"><span>Passcode (optional)</span><input name="password" type="text" minlength="4" autocomplete="off" placeholder="Viewers must enter this to open"></label>
          <label class="field"><span>Only these people can view (emails or domains, one per line)</span><textarea name="allowList" rows="2" placeholder="jonas@northwindfoods.com&#10;northwindfoods.com"></textarea></label>
          <label class="field"><span>Never let these view (emails or domains)</span><textarea name="blockList" rows="2" placeholder="competitor.com"></textarea></label>
          <label class="field"><span>NDA / terms viewers must accept (optional)</span><textarea name="ndaText" rows="3" placeholder="This document is confidential and shared for evaluation only…"></textarea></label>
          <label class="check"><input type="checkbox" name="verifyEmail"> Verify viewers' email with a one-time code (turned on automatically with an allowed list)</label>
          <p class="small muted" style="margin:0">Setting an allowed or blocked list makes viewers enter their email.</p>
        </details>
        <div class="error" id="shareErr"></div>
        <div class="row wrap"><button class="btn primary">${icon('link')}Create link</button>${room ? '' : `<button type="button" class="btn ghost" id="toBulk">${icon('layers')}Sending to several people? Create links in bulk</button>`}</div>
      </form>
      <div id="shareDone" hidden>
        <p>Your link is ready. Send it to the recipient. Every view will show up in your insights.</p>
        <div class="copybox"><input id="newUrl" readonly><button class="btn primary" id="copyNew">${icon('copy')}Copy</button></div>
      </div></div></div>`;
    const close = () => { root.innerHTML = ''; render(); };
    root.querySelector('[data-close]').onclick = close;
    root.querySelector('.overlay').onclick = (e) => { if (e.target.classList.contains('overlay')) close(); };
    // Warn before sending if a colleague already shared with this person or company.
    let ovTimer;
    const checkOverlap = () => {
      clearTimeout(ovTimer);
      ovTimer = setTimeout(async () => {
        const fm = $('#shareForm');
        if (!fm) return;
        const emailV = fm.recipientEmail.value.trim(), companyV = fm.recipientCompany.value.trim();
        if (!emailV && !companyV) { $('#overlapBox').innerHTML = ''; return; }
        const rows = await api('GET', `/api/overlap?email=${encodeURIComponent(emailV)}&company=${encodeURIComponent(companyV)}`).catch(() => []);
        if (!$('#overlapBox')) return;
        $('#overlapBox').innerHTML = rows.length ? `<div class="overlap">${icon('info')}<div><b>Heads up: a colleague already shared with this company</b>
          <ul>${rows.slice(0, 4).map((o) => `<li><b>${esc(o.shared_by)}</b> shared ${o.is_room ? 'data room ' : ''}“${esc(o.shared_what)}” with ${esc(o.recipient || 'them')} ${ago(o.created_at)} ·
            ${o.opened ? `opened${o.last_viewed_at ? ` ${ago(o.last_viewed_at)}` : ''}` : 'not opened yet'}${o.disabled ? ' · link disabled' : ''}</li>`).join('')}</ul>
          <span class="small">Talk to them first so the customer doesn't hear from two people.</span></div></div>` : '';
      }, 400);
    };
    $('#shareForm').recipientEmail.addEventListener('input', checkOverlap);
    $('#shareForm').recipientCompany.addEventListener('input', checkOverlap);
    // An allowed list is only safe if emails are proven, so tick verification when one is typed.
    $('#shareForm').allowList.addEventListener('input', (e) => { if (e.target.value.trim()) $('#shareForm').verifyEmail.checked = true; });
    // ── Presets: fill the form from saved settings, or save the current ones ──
    const fm = $('#shareForm');
    const PRESET_FIELDS = { requireName: 'check', notify: 'check', allowDownload: 'check', screenshotProtect: 'check', watermark: 'check', allowQuestions: 'check',
      verifyEmail: 'check', expiresInDays: 'value', ndaText: 'value', allowList: 'value', blockList: 'value' };
    const readForm = () => Object.fromEntries(Object.entries(PRESET_FIELDS).map(([k, t]) => [k, t === 'check' ? fm[k].checked : (k === 'expiresInDays' ? (fm[k].value ? Number(fm[k].value) : null) : fm[k].value)]));
    const fillForm = (st) => { for (const [k, t] of Object.entries(PRESET_FIELDS)) if (k in st) { if (t === 'check') fm[k].checked = !!st[k]; else fm[k].value = st[k] ?? ''; } };
    let presets = [];
    const drawPresets = (selected) => {
      $('#presetSel').innerHTML = `<option value="">Default settings</option>${presets.map((x) => `<option value="${x.id}" ${x.id === selected ? 'selected' : ''}>${esc(x.name)}${x.shared ? ' · company' : ''}</option>`).join('')}`;
    };
    api('GET', '/api/link-presets').then((list) => { presets = list; drawPresets(); }).catch(() => {});
    const defaults = readForm();
    $('#presetSel').onchange = (e) => {
      const x = presets.find((y) => y.id === Number(e.target.value));
      fillForm(x ? { ...defaults, ...x.settings } : defaults);
      if (x?.settings.ndaText || x?.settings.allowList || x?.settings.blockList) fm.querySelector('details.more').open = true;
      $('#presetDel').hidden = !(x && (x.mine || (x.shared && role() === 'admin')));
      $('#presetSave').hidden = !x; if (x) $('#presetName').value = x.name;
    };
    $('#presetSaveOpen').onclick = () => { $('#presetSave').hidden = !$('#presetSave').hidden; $('#presetName').focus(); };
    $('#presetSaveBtn').onclick = async () => {
      try {
        const r = await api('POST', '/api/link-presets', { name: $('#presetName').value, shared: !!$('#presetShared')?.checked, settings: readForm() });
        presets = await api('GET', '/api/link-presets'); drawPresets(r.id);
        $('#presetSave').hidden = true; toast(`Preset “${r.name}” saved`);
      } catch (err) { $('#shareErr').textContent = err.message; }
    };
    $('#presetDel').onclick = async () => {
      const id = Number($('#presetSel').value); if (!id) return;
      try { await api('DELETE', `/api/link-presets/${id}`); presets = presets.filter((x) => x.id !== id); drawPresets(); fillForm(defaults); $('#presetSave').hidden = true; toast('Preset deleted'); }
      catch (err) { $('#shareErr').textContent = err.message; }
    };
    // ── Data room: choose folders (all ticked = the whole room, including folders added later) ──
    if (room) {
      api('GET', `/api/rooms/${room.id}`).then((d) => {
        const folders = [...new Set((d.items || []).map((i) => i.folder || ''))].sort((a, b) => (a === '') - (b === '') || a.localeCompare(b));
        const count = (f) => (d.items || []).filter((i) => (i.folder || '') === f).length;
        $('#folderBox').innerHTML = `<legend>Which folders can they see?</legend>${folders.length > 1
          ? folders.map((f) => `<label class="check"><input type="checkbox" name="roomFolder" value="${esc(f)}" checked> ${icon('folder')} ${f ? esc(f) : '<i>No folder</i>'} <span class="small muted">· ${count(f)} document${count(f) === 1 ? '' : 's'}</span></label>`).join('')
            + '<p class="small muted" style="margin:0">Untick a folder to keep it hidden from this person. You can change this later.</p>'
          : `<div class="small muted">Everything in the room (${(d.items || []).length} document${(d.items || []).length === 1 ? '' : 's'}). Put documents in folders to share only some of them.</div>`}`;
      }).catch(() => { $('#folderBox').hidden = true; });
    }
    $('#toBulk')?.addEventListener('click', () => openBulkShare(docId || Number($('#shareForm').documentId?.value) || state.docs[0]?.id));
    $('#shareForm').onsubmit = async (e) => {
      e.preventDefault();
      const f = new FormData(e.target);
      try {
        const r = await api('POST', '/api/links', {
          ...(room ? { roomId: room.id } : { documentId: docId || Number(f.get('documentId')) }), label: f.get('label'), recipientCompany: f.get('recipientCompany'),
          recipientEmail: f.get('recipientEmail') || null, requireName: f.get('requireName') === 'on', requireEmail: f.get('requireName') === 'on',
          allowDownload: f.get('allowDownload') === 'on', expiresInDays: f.get('expiresInDays') || null,
          notify: f.get('notify') === 'on', password: f.get('password') || null, allowList: f.get('allowList'),
          blockList: f.get('blockList'), ndaText: f.get('ndaText'), watermark: f.get('watermark') === 'on',
          verifyEmail: f.get('verifyEmail') === 'on',
          allowQuestions: f.get('allowQuestions') === 'on', screenshotProtect: f.get('screenshotProtect') === 'on',
          ...(room ? { roomFolders: f.getAll('roomFolder') } : {}),
        });
        e.target.hidden = true; $('#shareDone').hidden = false;
        $('#newUrl').value = linkUrl(r.token); $('#newUrl').select();
        $('#copyNew').onclick = () => copy(linkUrl(r.token));
      } catch (err) { $('#shareErr').textContent = err.message; }
    };
  }

  // ── Link detail (who viewed, for how long) ──
  async function openDetail(id) {
    state.detailLinkId = id;
    const root = $('#modalRoot');
    const wasOpen = !!state.detailLinkId && !!$('#detailBody');
    root.innerHTML = `<div class="overlay page-view"><div class="modal wide" role="region" aria-label="Link details">${backBar(pageLabel())}<div id="detailBody"><div class="empty">Loading…</div></div></div></div>`;
    root.querySelector('.overlay').onclick = (e) => {
      if (e.target.closest('[data-close]')) return closeDetail();
      const j = e.target.closest('[data-jump]');
      if (j) return document.getElementById(j.dataset.jump)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      if (openFromClick(e, () => closeDetail(true))) return;
    };
    if (!wasOpen) enterView();
    window.scrollTo(0, 0);
    await refreshDetail();
  }
  function closeDetail(fromHistory) {
    if (!fromHistory && leaveView()) return;
    state.detailLinkId = null; $('#modalRoot').innerHTML = '';
  }
  async function refreshDetail() {
    if (!state.detailLinkId) return;
    let d;
    try { d = await api('GET', `/api/links/${state.detailLinkId}`); } catch (err) { if ($('#detailBody')) $('#detailBody').innerHTML = `<div class="empty">${esc(err.message)}</div>`; return; }
    const body = $('#detailBody');
    if (!body) return;
    const l = d.link;
    const mini = (ic, k, v, live, to = 'dVisits') => `<button type="button" class="card stat clickable" data-jump="${to}"><div class="stat-top"><span class="stat-ico ${live ? 'live' : ''}">${icon(ic)}</span>${k}</div><div class="stat-val" style="font-size:21px">${v}</div></button>`;
    body.innerHTML = `
      <div class="modal-head"><div class="grow"><h2>${esc(l.label || 'Untitled link')} ${linkStatus(l)}</h2>
        <div class="sub">${esc(recipient(l) || 'No company')} · ${esc(l.document_title)} · shared by ${esc(l.created_by_name)} on ${fmtDate(l.created_at)}</div>${protections(l)}</div>
        <button class="btn sm" data-print>${icon('printer')}Print / PDF</button>
        <a class="btn sm" href="/api/export/visits.csv?linkId=${l.id}" download>Export CSV</a></div>
      <div class="copybox" style="margin-bottom:14px"><input readonly value="${esc(linkUrl(l.token))}"><button class="btn sm" id="dCopy">${icon('copy')}Copy</button></div>
      ${l.revoked_at ? '' : `<div class="perm-bar" aria-label="What viewers can do">
        ${[['requireName', l.require_name, 'Ask name & email'], ['allowDownload', l.allow_download, 'Download'], ['screenshotProtect', l.screenshot_protect, 'Block screenshots'], ['watermark', l.watermark, 'Watermark'], ['allowQuestions', l.allow_questions, 'Questions']]
          .map(([k, on, label]) => `<label class="perm-pill"><input type="checkbox" class="switch" data-perm="${k}" ${on ? 'checked' : ''}><span>${label}</span></label>`).join('')}
        <span class="small muted">Applies the next time they open the link.</span></div>`}
      ${l.room_id && !l.revoked_at ? '<div class="perm-bar" id="dFolders"><span class="small muted">Loading folders…</span></div>' : ''}
      <div class="grid stats">${mini('eye', 'Views', fmtNum(l.views))}${mini('user', 'People', fmtNum(l.unique_viewers), false, 'dViewers')}${mini('radio', 'Viewing now', fmtNum(l.active_now), l.active_now > 0, 'dViewers')}${mini('clock', 'Total time', fmtDur(l.total_seconds))}${mini('timer', 'Avg / view', fmtDur(l.avg_seconds))}</div>
      <div class="card" id="dViewers" style="margin-bottom:14px"><div class="card-head"><h2>People who viewed</h2></div><div class="table-wrap">${d.viewers.length ? `<table class="table"><thead><tr><th>Viewer</th><th class="r">Views</th><th class="r">Total time</th><th>First seen</th><th>Last seen</th><th></th></tr></thead><tbody>
        ${d.viewers.map((v) => `<tr class="click" data-open="person|${esc(v.viewer_key)}" title="See all their visits"><td>${whoHtml(v)}${v.email ? '' : `<div class="small muted">Browser ${esc(v.viewer_key.slice(5, 13))}</div>`}</td>
        <td class="r num">${fmtNum(v.views)}</td><td class="r num">${fmtDur(v.total_seconds)}</td><td class="nowrap">${fmtDate(v.first_seen_at)}</td><td class="nowrap">${ago(v.last_seen_at)}</td>
        <td>${v.active_now ? '<span class="badge good"><span class="live-dot pulse"></span>Viewing</span>' : ''}</td></tr>`).join('')}</tbody></table>` : `<div class="empty">${icon('eye')}Nobody has opened this link yet.</div>`}</div></div>
      <div class="card" id="dVisits"><div class="card-head"><h2>Every visit</h2></div><div class="table-wrap">${d.sessions.length ? `<table class="table"><thead><tr><th>Viewer</th><th>Opened</th><th class="r">On screen</th><th>Device</th><th>Status</th></tr></thead><tbody>
        ${d.sessions.map((s) => `<tr class="click" data-open="person|${esc(s.viewer_email || `anon:${s.visitor_id}`)}" title="See all their visits"><td>${whoHtml(s)}</td><td class="nowrap">${fmtDate(s.started_at)}</td><td class="r num">${fmtDur(s.active_seconds)}</td>
        <td class="small muted">${esc(device(s.user_agent))}</td><td>${s.active_now ? '<span class="badge good">Viewing now</span>' : s.ended_at ? '<span class="badge">Closed</span>' : '<span class="badge">Idle</span>'}</td></tr>`).join('')}</tbody></table>` : `<div class="empty">No visits yet.</div>`}</div></div>`;
    $('#dCopy').onclick = () => copy(linkUrl(l.token));
    // Data room links: which folders this person can see (ticked = visible).
    if (l.room_id && !l.revoked_at) {
      const cache = state.detailRoom;
      const load = cache && cache.id === l.room_id && Date.now() - cache.at < 30_000 ? Promise.resolve(cache.d) : api('GET', `/api/rooms/${l.room_id}`);
      load.then((d) => {
        state.detailRoom = { id: l.room_id, at: Date.now(), d };
        const box = $('#dFolders'); if (!box) return;
        const folders = [...new Set((d.items || []).map((i) => i.folder || ''))].sort((a, b) => (a === '') - (b === '') || a.localeCompare(b));
        let allowed = null; try { allowed = JSON.parse(l.room_folders || 'null'); } catch { /* all */ }
        if (folders.length < 2) { box.innerHTML = `<span class="small muted">${icon('folder')} Sees the whole room. Put documents in folders to share only some of them.</span>`; return; }
        box.innerHTML = `<b class="small">${icon('folder')} Folders they can see</b>${folders.map((f) => `<label class="perm-pill"><input type="checkbox" class="switch" data-folder="${esc(f)}" ${!allowed || allowed.includes(f) ? 'checked' : ''}><span>${f ? esc(f) : 'No folder'}</span></label>`).join('')}`;
        box.querySelectorAll('[data-folder]').forEach((el) => {
          el.onchange = async () => {
            const on = [...box.querySelectorAll('[data-folder]:checked')].map((x) => x.dataset.folder);
            if (!on.length) { el.checked = true; toast('Leave at least one folder visible, or disable the link'); return; }
            try { await api('PATCH', `/api/links/${l.id}`, { roomFolders: on }); toast(on.length === folders.length ? 'They can see the whole room' : `Visible: ${on.map((f) => f || 'no folder').join(', ')}`); }
            catch (err) { el.checked = !el.checked; alert(err.message); }
            refreshDetail();
          };
        });
      }).catch(() => { const box = $('#dFolders'); if (box) box.hidden = true; });
    }
    body.querySelectorAll('[data-perm]').forEach((el) => {
      el.onchange = async () => {
        try {
          await api('PATCH', `/api/links/${l.id}`, { [el.dataset.perm]: el.checked });
          toast(`${el.nextElementSibling.textContent} ${el.checked ? 'on' : 'off'}`);
        } catch (err) { el.checked = !el.checked; alert(err.message); }
        refreshDetail();
      };
    });
  }
  function device(ua = '') {
    const os = /Windows/.test(ua) ? 'Windows' : /iPhone|iPad/.test(ua) ? 'iOS' : /Android/.test(ua) ? 'Android' : /Mac OS/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : '';
    const br = /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : '';
    return [br, os].filter(Boolean).join(' on ') || 'Unknown';
  }

  // A share link's target: a document, or a data room.
  function docOrRoom(l, plain) {
    if (plain) return l.room_id
      ? `<span class="row" style="gap:4px">${icon('folder')}<b class="doc-name">${esc(l.room_name || l.document_title)}</b></span><div class="small muted">Data room${l.room_archived_at ? ' · archived' : ''}</div>`
      : `<b class="doc-name">${esc(l.document_title)}</b>`;
    if (l.room_id) return `<button class="linklike" data-room="${l.room_id}">${icon('folder')} ${esc(l.room_name || l.document_title)}</button><div class="small muted">Data room${l.room_archived_at ? ' · archived' : ''}</div>`;
    return `<button class="linklike" data-doc="${l.document_id}">${esc(l.document_title)}</button>`;
  }

  // ── Data rooms page ──
  async function renderRooms(first) {
    const title = { admin: 'All data rooms', manager: 'Team data rooms', sales: 'My data rooms' }[role()];
    if (first) {
      main.innerHTML = `
        ${pageHead(title, 'A data room puts several documents behind one link, in folders. Every document opened inside is tracked on its own.',
          `<button class="btn primary" data-new-room>${icon('plus')}New data room</button>`)}
        ${scopeNote()}
        <div class="card"><div class="table-wrap" id="roomTable"></div></div>`;
    }
    const rooms = await api('GET', '/api/rooms');
    state.rooms = rooms;
    if (state.page !== 'rooms') return;
    const showBy = role() !== 'sales';
    $('#roomTable').innerHTML = rooms.length ? `<table class="table"><thead><tr><th>Data room</th>${showBy ? '<th>Created by</th>' : ''}
      <th class="r">Documents</th><th class="r">Links</th><th class="r">Room opens</th><th class="r">Document views</th><th class="r">People</th>
      <th class="r">Viewing now</th><th class="r">Total time</th><th>Last activity</th><th></th></tr></thead><tbody>
      ${rooms.map((r) => `<tr class="click" data-open="room|${r.id}">
        <td><button class="linklike title" data-room="${r.id}">${icon('folder')} ${esc(r.name)}</button> ${r.archived_at ? '<span class="badge bad">Archived</span>' : ''}
          ${r.description ? `<div class="small muted clamp">${esc(r.description)}</div>` : ''}</td>
        ${showBy ? `<td>${person(r.created_by_name)}</td>` : ''}
        <td class="r num">${fmtNum(r.documents)}</td><td class="r num">${fmtNum(r.links)}</td><td class="r num">${fmtNum(r.room_opens)}</td>
        <td class="r num">${fmtNum(r.views)}</td><td class="r num">${fmtNum(r.unique_viewers)}</td><td class="r num">${liveCell(r.active_now)}</td>
        <td class="r num">${fmtDur(r.total_seconds)}</td><td class="nowrap">${ago(r.last_viewed_at || r.updated_at)}</td>
        <td><div class="actions"><button class="btn sm" data-room="${r.id}">Open</button>
          ${r.archived_at ? '' : `<button class="btn sm primary" data-share-room="${r.id}">${icon('link')}Share</button>`}</div></td></tr>`).join('')}
      </tbody></table>`
      : `<div class="empty">${icon('folder')}No data rooms yet.<div style="margin-top:10px"><button class="btn primary" data-new-room>${icon('plus')}New data room</button></div></div>`;
  }

  // New data room: name, description, pick documents from the library, optional folder.
  async function openRoomModal() {
    if (!state.docs.length) state.docs = await api('GET', '/api/documents');
    const root = $('#modalRoot');
    root.innerHTML = `<div class="overlay"><div class="card modal" role="dialog" aria-modal="true" aria-labelledby="roomTitle">
      <div class="modal-head"><div class="grow"><h2 id="roomTitle">New data room</h2>
        <div class="sub">Pick documents from the company library. You can add more, and sort them into folders, later.</div></div>
        <button class="btn sm ghost" data-close>Close</button></div>
      <form id="roomForm">
        <label class="field"><span>Name</span><input name="name" required placeholder="e.g. Northwind Foods – renewal 2027"></label>
        <label class="field"><span>Description (shown to viewers, optional)</span><textarea name="description" rows="2" placeholder="Everything you need for the renewal decision."></textarea></label>
        <div class="field"><span class="small muted" style="display:block;margin-bottom:4px;font-weight:550">Documents</span>
          <div class="pick-list">${state.docs.map((d) => `<label class="check"><input type="checkbox" name="doc" value="${d.id}"> ${esc(d.title)} <span class="small muted">${esc(d.original_name)}</span></label>`).join('') || '<div class="muted">The library is empty. Upload a document first.</div>'}</div></div>
        <div class="error" id="roomErr"></div>
        <button class="btn primary">${icon('folder')}Create data room</button>
      </form></div></div>`;
    const close = () => { root.innerHTML = ''; };
    root.querySelector('[data-close]').onclick = close;
    root.querySelector('.overlay').onclick = (e) => { if (e.target.classList.contains('overlay')) close(); };
    $('#roomForm').onsubmit = async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      try {
        const r = await api('POST', '/api/rooms', { name: fd.get('name'), description: fd.get('description'), documentIds: fd.getAll('doc').map(Number) });
        close(); toast('Data room created');
        if (state.page === 'rooms') renderRooms(false);
        openPanel({ roomId: r.id, tab: 'contents' });
      } catch (err) { $('#roomErr').textContent = err.message; }
    };
  }

  // "Documents in room" tab: per-document numbers inside this room, folders, add/remove.
  function roomContents(d) {
    const room = d.room;
    const inRoom = new Set(d.items.map((i) => i.id));
    const folders = [...new Set(d.items.map((i) => i.folder).filter(Boolean))];
    const available = state.docs.filter((x) => !inRoom.has(x.id));
    const add = room.archived_at ? '' : `<div class="add-items">
        <select id="addDoc"><option value="">Add a document from the library…</option>${available.map((x) => `<option value="${x.id}">${esc(x.title)}</option>`).join('')}</select>
        <input id="addFolder" list="roomFolders" placeholder="Folder (optional)">
        <datalist id="roomFolders">${folders.map((x) => `<option value="${esc(x)}">`).join('')}</datalist>
        <button type="button" class="btn primary" data-add-items>${icon('plus')}Add</button></div>`;
    if (!d.items.length) return `${add}<div class="empty">${icon('folder')}This room is empty. Add documents above, then share it.</div>`;
    let lastFolder = null;
    const rows = d.items.map((i) => {
      const head = i.folder !== lastFolder ? `<tr class="folder-row"><td colspan="9">${icon('folder')} ${esc(i.folder || 'No folder')}</td></tr>` : '';
      lastFolder = i.folder;
      return `${head}<tr class="click" data-open="doc|${i.id}">
        <td><button class="linklike title" data-doc="${i.id}">${esc(i.title)}</button><div class="small muted">${esc(i.original_name)}${i.page_count ? ` · ${i.page_count} pages` : ''}</div></td>
        <td class="r num">${fmtNum(i.views)}</td><td class="r num">${fmtNum(i.unique_viewers)}</td><td class="r num">${liveCell(i.active_now)}</td>
        <td class="r num">${fmtDur(i.total_seconds)}</td><td class="r num">${pct(i.avg_completion)}</td><td class="nowrap">${ago(i.last_viewed_at)}</td>
        <td><div class="actions">${room.archived_at ? '' : `<button class="btn sm" data-item-folder="${i.id}">Move</button><button class="btn sm danger" data-item-remove="${i.id}">Remove</button>`}</div></td></tr>`;
    }).join('');
    const unopened = d.items.filter((i) => !i.views).length;
    return `${add}
      <div class="tab-tools"><span class="sub">Numbers count views inside this room only.${unopened ? ` ${unopened} document${unopened === 1 ? ' has' : 's have'} not been opened yet.` : ''}</span></div>
      <div class="table-wrap"><table class="table"><thead><tr><th>Document</th><th class="r">Views</th><th class="r">People</th><th class="r">Viewing now</th>
        <th class="r">Total time</th><th class="r">Read</th><th>Last viewed</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>`;
  }

  async function addItems() {
    const docId = Number($('#addDoc')?.value);
    if (!docId) { toast('Choose a document to add'); return; }
    try {
      await api('POST', `/api/rooms/${state.panel.roomId}/items`, { documentId: docId, folder: $('#addFolder').value });
      toast('Added to the data room'); refreshPanel();
    } catch (err) { alert(err.message); }
  }
  async function removeItem(docId) {
    if (!confirm('Remove this document from the data room? People with the room link will no longer see it.')) return;
    await api('DELETE', `/api/rooms/${state.panel.roomId}/items/${docId}`).catch((err) => alert(err.message));
    refreshPanel();
  }
  async function moveItem(docId) {
    const item = state.panelData.items.find((i) => i.id === docId);
    const folder = prompt('Folder name (leave empty for no folder)', item?.folder || '');
    if (folder === null) return;
    await api('PATCH', `/api/rooms/${state.panel.roomId}/items/${docId}`, { folder }).catch((err) => alert(err.message));
    refreshPanel();
  }
  async function editRoom(id) {
    const room = state.panelData.room;
    const name = prompt('Data room name', room.name);
    if (name === null || !name.trim()) return;
    const description = prompt('Description shown to viewers (optional)', room.description || '');
    if (description === null) return;
    await api('PATCH', `/api/rooms/${id}`, { name, description }).catch((err) => alert(err.message));
    refreshPanel(); if (state.page === 'rooms') renderRooms(false);
  }
  async function archiveRoom(id) {
    if (!confirm('Archive this data room? Every link to it stops working. Its viewing history is kept.')) return;
    await api('DELETE', `/api/rooms/${id}`).catch((err) => alert(err.message));
    refreshPanel(); if (state.page === 'rooms') renderRooms(false);
  }

  // ── render loop ──
  // ── My alerts (full page version of the bell) ──
  async function renderAlerts(first) {
    if (first) {
      main.innerHTML = `${pageHead('My alerts', 'Every time someone opens, comes back to, finishes or downloads a document you shared, asks a question, or is blocked.',
        '<button class="btn" data-read-all-page>Mark all read</button>')}<div class="card pad" id="emailSettings" style="margin-bottom:14px"></div><div class="card pad" id="chatSettings" style="margin-bottom:14px"></div><div class="card" id="alertList"></div>`;
      drawEmailSettings(); drawChatSettings();
    }
    await pollNotes();
    if (state.page !== 'alerts') return;
    $('#alertList').innerHTML = noteItems(state.notes.items);
  }

  // ── Email alerts: instant / daily summary / off ──
  async function drawEmailSettings() {
    const st = await api('GET', '/api/me/settings').catch(() => null);
    if (!st || !$('#emailSettings')) return;
    const opt = (v, label, hint) => `<label class="radio-card ${st.emailAlerts === v ? 'on' : ''}"><input type="radio" name="emailAlerts" value="${v}" ${st.emailAlerts === v ? 'checked' : ''}>
      <span><b>${label}</b><span class="small muted">${hint}</span></span></label>`;
    $('#emailSettings').innerHTML = `<h2 style="margin-bottom:4px">Email alerts</h2>
      <p class="sub" style="margin:0 0 10px">Sent to ${esc(state.me.email)}.${st.mailConfigured ? '' : ' <b>No mail server is set up yet (SMTP_URL), so emails are only written to the server log.</b>'}</p>
      <div class="radio-row">${opt('instant', 'Instant', 'An email for every alert (max 20 an hour)')}${opt('daily', 'Daily summary', 'One email each morning with the highlights')}${opt('off', 'Off', 'Only here in the app')}</div>
      <div class="row wrap" style="margin-top:10px"><button class="btn sm" data-digest-preview>Preview today's summary</button><button class="btn sm" data-digest-send>Email me the summary now</button>
      ${st.lastDigestAt ? `<span class="small muted">Last summary ${ago(st.lastDigestAt)}</span>` : ''}</div><pre class="digest" id="digestBox" hidden></pre>`;
    $('#emailSettings').querySelectorAll('input[name=emailAlerts]').forEach((r) => r.addEventListener('change', async () => {
      try { await api('PATCH', '/api/me/settings', { emailAlerts: r.value }); toast('Saved'); drawEmailSettings(); } catch (err) { alert(err.message); }
    }));
  }
  async function showDigest() {
    const d = await api('GET', '/api/me/digest');
    $('#digestBox').hidden = false;
    $('#digestBox').textContent = `Subject: ${d.subject}\n\n${d.text}`;
  }
  async function sendDigestNow() {
    try { const r = await api('POST', '/api/me/digest/send'); toast(r.dev ? 'Summary written to the server log (no mail server yet)' : `Summary sent to ${r.to}`); }
    catch (err) { alert(err.message); }
  }

  // ── Slack / Microsoft Teams alerts ──
  async function drawChatSettings() {
    const st = await api('GET', '/api/me/settings').catch(() => null);
    if (!st || !$('#chatSettings')) return;
    $('#chatSettings').innerHTML = `<h2 style="margin-bottom:4px">Slack or Microsoft Teams</h2>
      <p class="sub" style="margin:0 0 10px">${st.chatConnected ? `<span class="badge good">Connected</span> Alerts also go to your ${esc(st.chatHost || 'channel')}.` : 'Get your alerts in a Slack or Teams channel. Create an <b>incoming webhook</b> for the channel and paste its URL here.'}</p>
      <form id="chatForm" class="form-row"><label class="field" style="margin:0"><span>Incoming webhook URL</span><input name="url" placeholder="https://hooks.slack.com/services/…" autocomplete="off"></label>
        <div style="flex:0 0 auto" class="row"><button class="btn primary">${st.chatConnected ? 'Replace' : 'Connect'}</button>
        ${st.chatConnected ? '<button type="button" class="btn" id="chatTest">Send a test</button><button type="button" class="btn danger" id="chatOff">Disconnect</button>' : ''}</div></form>
      <div class="error" id="chatErr"></div>`;
    $('#chatForm').onsubmit = async (e) => {
      e.preventDefault(); $('#chatErr').textContent = '';
      try { await api('PUT', '/api/me/chat', { url: e.target.url.value }); toast('Connected'); drawChatSettings(); } catch (err) { $('#chatErr').textContent = err.message; }
    };
    $('#chatTest')?.addEventListener('click', async () => { try { await api('POST', '/api/me/chat/test'); toast('Test message sent'); } catch (err) { $('#chatErr').textContent = err.message; } });
    $('#chatOff')?.addEventListener('click', async () => { await api('PUT', '/api/me/chat', { url: '' }); toast('Disconnected'); drawChatSettings(); });
  }

  // ── Integrations (admin): webhooks, API keys, CRM widget ──
  // ── CRM sync card (HubSpot / Salesforce) ──
  const CRM_EVENT_LABEL = { 'view.opened': 'Opened', 'view.returned': 'Came back', 'view.reengaged': 'Back after a while', 'view.completed': 'Read every page',
    'document.downloaded': 'Downloaded', 'question.asked': 'Asked a question', 'viewer.forwarded': 'Looks forwarded' };
  async function drawCrm() {
    const box = $('#crmCard'); if (!box) return;
    let c;
    try { c = await api('GET', '/api/crm'); } catch (err) { box.innerHTML = `<div class="error">${esc(err.message)}</div>`; return; }
    const err = new URLSearchParams(location.hash.split('?')[1] || '').get('crm_error');
    const evs = (prov, on) => `<div class="event-grid">${c.events.map((e) => `<label class="check small"><input type="checkbox" data-crm-ev="${prov}" value="${e}" ${on.includes(e) ? 'checked' : ''}> ${CRM_EVENT_LABEL[e] || e}</label>`).join('')}</div>`;
    const stat = (x) => (x.status === 'connected' ? `<span class="badge good">Connected</span>` : `<span class="badge bad">Needs attention</span>`)
      + (x.last_sync_at ? ` <span class="small muted">last sync ${ago(x.last_sync_at)}${x.last_status && x.last_status !== 'ok' ? ` · ${esc(x.last_status)}` : ''}</span>` : '');
    box.innerHTML = `<h2 style="margin-bottom:4px">CRM sync</h2>
      <p class="sub" style="margin:0 0 12px">Document activity goes onto the contact's timeline in your CRM: who opened what, read it all, downloaded it or asked a question. People who aren't in the CRM are skipped (nothing is created there).</p>
      ${err ? `<div class="error" style="margin-bottom:10px">${esc(err)}</div>` : ''}
      <div class="grid two">
        <div class="crm-box"><h3 class="h3">HubSpot ${c.hubspot ? stat(c.hubspot) : ''}</h3>
          ${c.hubspot ? `${evs('hubspot', c.hubspot.events)}<div class="row wrap"><button class="btn sm" data-crm-save="hubspot">Save events</button><button class="btn sm danger" data-crm-off="hubspot">Disconnect</button></div>`
            : `<p class="small muted" style="margin-top:0">In HubSpot: Settings › Integrations › Private apps › create one with the scopes <code>crm.objects.contacts.read</code> and <code>crm.objects.notes.write</code>, then paste its access token.</p>
              <label class="field"><span>Private app access token</span><input type="password" id="hsToken" autocomplete="off" placeholder="pat-…"></label>
              ${evs('hubspot', c.defaults)}<button class="btn sm primary" id="hsConnect">Connect HubSpot</button>`}</div>
        <div class="crm-box"><h3 class="h3">Salesforce ${c.salesforce ? stat(c.salesforce) : ''}</h3>
          ${c.salesforce ? `<p class="small muted" style="margin-top:0">${esc(c.salesforce.instance_url || '')} · logged as completed Tasks on the Contact or Lead</p>${evs('salesforce', c.salesforce.events)}
              <div class="row wrap"><button class="btn sm" data-crm-save="salesforce">Save events</button><button class="btn sm danger" data-crm-off="salesforce">Disconnect</button></div>`
            : c.salesforceAvailable ? `<p class="small muted" style="margin-top:0">Logged as completed Tasks on the matching Contact (or Lead). You'll sign in to Salesforce to allow it.</p>${evs('salesforce', c.defaults)}<button class="btn sm primary" id="sfConnect">Connect Salesforce</button>`
            : `<p class="small muted" style="margin-top:0">Your server admin needs to create a Salesforce <b>connected app</b> (OAuth scopes <code>api</code> and <code>refresh_token</code>, callback <code>${esc(c.salesforceRedirect)}</code>) and set <code>SALESFORCE_CLIENT_ID</code> and <code>SALESFORCE_CLIENT_SECRET</code>.</p>`}</div>
      </div>
      ${c.recent.length ? `<details class="more" style="margin-top:12px"><summary>Recent deliveries <span class="small muted">${c.recent.length}</span></summary><div class="table-wrap"><table class="table"><thead><tr><th>When</th><th>CRM</th><th>Event</th><th>Person</th><th>Result</th></tr></thead><tbody>
        ${c.recent.slice(0, 30).map((r) => `<tr><td class="nowrap">${ago(r.created_at)}</td><td>${r.provider === 'hubspot' ? 'HubSpot' : 'Salesforce'}</td><td>${CRM_EVENT_LABEL[r.event] || esc(r.event)}</td><td class="small">${esc(r.email)}</td>
          <td><span class="badge ${{ delivered: 'good', skipped: '', failed: 'bad', pending: 'warn' }[r.status]}">${{ delivered: 'Logged', skipped: 'Not in CRM', failed: 'Failed', pending: 'Waiting' }[r.status]}</span>${r.error && r.status !== 'skipped' ? `<div class="small muted">${esc(r.error)}</div>` : ''}</td></tr>`).join('')}
        </tbody></table></div></details>` : ''}`;
    const picked = (prov) => [...box.querySelectorAll(`[data-crm-ev="${prov}"]:checked`)].map((x) => x.value);
    $('#hsConnect')?.addEventListener('click', async () => {
      try { await api('PUT', '/api/crm/hubspot', { token: $('#hsToken').value, events: picked('hubspot') }); toast('HubSpot connected'); drawCrm(); }
      catch (e) { alert(e.message); }
    });
    $('#sfConnect')?.addEventListener('click', async () => {
      try { const r = await api('POST', '/api/crm/salesforce/connect', { events: picked('salesforce') }); location.href = r.url; }
      catch (e) { alert(e.message); }
    });
    box.querySelectorAll('[data-crm-save]').forEach((b) => b.addEventListener('click', async () => {
      try { await api('PUT', `/api/crm/${b.dataset.crmSave}/events`, { events: picked(b.dataset.crmSave) }); toast('Saved'); }
      catch (e) { alert(e.message); }
    }));
    box.querySelectorAll('[data-crm-off]').forEach((b) => b.addEventListener('click', async () => {
      if (!confirm(`Disconnect ${b.dataset.crmOff === 'hubspot' ? 'HubSpot' : 'Salesforce'}? Nothing more is sent to it.`)) return;
      await api('DELETE', `/api/crm/${b.dataset.crmOff}`); toast('Disconnected'); drawCrm();
    }));
  }

  async function renderIntegrations(first) {
    if (!first) return;
    const d = await api('GET', '/api/integrations');
    if (state.page !== 'integrations') return;
    setTimeout(drawCrm, 0);
    const base = (state.config && state.config.shareBaseUrl) || location.origin;
    main.innerHTML = `${pageHead('Integrations', 'Connect your CRM and other tools: events pushed to them (webhooks), a REST API they can call, and a contact widget for your CRM.')}
      <div class="card pad" style="margin-bottom:14px" id="crmCard"><div class="empty small">Loading CRM sync…</div></div>
      <div class="card pad" style="margin-bottom:14px"><h2 style="margin-bottom:4px">Webhooks</h2>
        <p class="sub" style="margin:0 0 10px">We send a signed JSON event to your URL when something happens (link opened, document finished, question asked…). Works with your CRM's server, Zapier, Make or n8n.</p>
        <form id="hookForm"><div class="form-row"><label class="field" style="margin:0"><span>Endpoint URL (https)</span><input name="url" required placeholder="https://crm.yourcompany.com/hooks/documents"></label></div>
          <details class="more" style="margin-top:10px"><summary>Events <span class="small muted">all by default</span></summary>
            <div class="event-grid">${d.events.map((e) => `<label class="check small"><input type="checkbox" name="ev" value="${e}"> ${e}</label>`).join('')}</div></details>
          <div class="error" id="hookErr"></div><button class="btn primary">${icon('plus')}Add webhook</button></form>
        <div id="hookSecret"></div>
        <div class="table-wrap" style="margin-top:12px">${d.webhooks.length ? `<table class="table"><thead><tr><th>Endpoint</th><th>Events</th><th>Last delivery</th><th class="r">Waiting</th><th class="r">Failed</th><th></th></tr></thead><tbody>
          ${d.webhooks.map((w) => `<tr><td class="small" style="word-break:break-all">${esc(w.url)}</td><td class="small">${w.events.includes('*') ? 'All events' : esc(w.events.join(', '))}</td>
            <td class="small">${w.last_status ? `<span class="badge ${/^ok/.test(w.last_status) ? 'good' : 'bad'}">${esc(w.last_status)}</span><div class="muted">${ago(w.last_delivery_at)}</div>` : '<span class="muted">Never</span>'}</td>
            <td class="r num">${w.pending}</td><td class="r num">${w.failed}</td>
            <td><div class="actions"><button class="btn sm" data-hook-test="${w.id}">Send test</button><button class="btn sm" data-hook-log="${w.id}">Log</button><button class="btn sm danger" data-hook-del="${w.id}">Remove</button></div></td></tr>`).join('')}
          </tbody></table>` : '<div class="muted small">No webhooks yet.</div>'}</div>
        <div id="hookLog"></div>
      </div>

      <div class="card pad" style="margin-bottom:14px"><h2 style="margin-bottom:4px">API keys</h2>
        <p class="sub" style="margin:0 0 10px">For the REST API at <code>${esc(location.origin)}/api/v1</code> (documents, links, visits, viewers, companies, contact activity; write keys can also create share links). Send it as <code>Authorization: Bearer &lt;key&gt;</code>.</p>
        <form id="keyForm" class="form-row"><label class="field" style="margin:0"><span>Name</span><input name="name" required placeholder="e.g. CRM sync"></label>
          <label class="field" style="margin:0;flex:0 0 160px"><span>Access</span><select name="scope"><option value="read">Read only</option><option value="write">Read + create links</option></select></label>
          <div style="flex:0 0 auto"><button class="btn primary">${icon('key')}Create key</button></div></form>
        <div id="keyShown"></div>
        <div class="table-wrap" style="margin-top:12px">${d.apiKeys.length ? `<table class="table"><thead><tr><th>Name</th><th>Key</th><th>Access</th><th>Created by</th><th>Last used</th><th></th></tr></thead><tbody>
          ${d.apiKeys.map((k) => `<tr class="${k.revoked_at ? 'inactive' : ''}"><td class="title">${esc(k.name)}</td><td><code>${esc(k.prefix)}…</code></td><td>${k.scope === 'write' ? 'Read + create links' : 'Read only'}</td>
            <td>${esc(k.owner)}</td><td class="nowrap">${k.last_used_at ? ago(k.last_used_at) : 'Never'}</td>
            <td>${k.revoked_at ? '<span class="badge bad">Revoked</span>' : `<button class="btn sm danger" data-key-revoke="${k.id}">Revoke</button>`}</td></tr>`).join('')}</tbody></table>` : '<div class="muted small">No API keys yet.</div>'}</div>
      </div>

      <div class="card pad"><h2 style="margin-bottom:4px">CRM contact widget</h2>
        <p class="sub" style="margin:0 0 10px">Show a contact's document activity (engagement, documents read, questions, best time to reach) on their page in your CRM, in an iframe. Your CRM's server signs each URL with the secret below, so nobody can look up other contacts.</p>
        <label class="field"><span>Embed secret (keep it on your CRM's server)</span><span class="copybox"><input readonly value="${esc(d.embed.secret)}" id="embedSecret"><button type="button" class="btn sm" data-copy-text="#embedSecret">${icon('copy')}Copy</button><button type="button" class="btn sm danger" id="embedRotate">Rotate</button></span></label>
        <p class="small muted">Sites allowed to show it: <b>${esc(d.embed.origins || 'none yet - set EMBED_ORIGINS, e.g. https://crm.yourcompany.com')}</b></p>
        <details class="more"><summary>How your CRM builds the URL</summary><pre class="digest">exp = now + 3600 (unix seconds)
sig = HMAC_SHA256(embed_secret, org + "|" + lowercase(email) + "|" + exp)  // hex
url = ${esc(base)}/embed/contact?org=${state.me.org_id}&amp;email=&lt;email&gt;&amp;exp=&lt;exp&gt;&amp;sig=&lt;sig&gt;</pre></details>
        <form id="embedForm" class="form-row" style="margin-top:10px"><label class="field" style="margin:0"><span>Try it for a contact</span><input name="email" type="email" required placeholder="jonas.silva@northwindfoods.example"></label>
          <div style="flex:0 0 auto"><button class="btn">Preview widget</button></div></form>
        <div id="embedOut"></div>
      </div>`;

    $('#hookForm').onsubmit = async (e) => {
      e.preventDefault(); $('#hookErr').textContent = '';
      const events = [...e.target.querySelectorAll('[name=ev]:checked')].map((x) => x.value);
      try {
        const r = await api('POST', '/api/integrations/webhooks', { url: e.target.url.value, events });
        renderIntegrations(true).then(() => { $('#hookSecret').innerHTML = `<div class="scope-note" style="margin-top:12px">${icon('info')}<div>Signing secret (shown once - copy it now to check the <code>X-Unifiedtree-Signature</code> header):<br><code>${esc(r.secret)}</code></div></div>`; });
      } catch (err) { $('#hookErr').textContent = err.message; }
    };
    $('#keyForm').onsubmit = async (e) => {
      e.preventDefault();
      const r = await api('POST', '/api/integrations/api-keys', { name: e.target.name.value, scope: e.target.scope.value });
      renderIntegrations(true).then(() => { $('#keyShown').innerHTML = `<div class="scope-note" style="margin-top:12px">${icon('info')}<div>Your new key (shown once - store it safely):<br><code id="newKey">${esc(r.key)}</code> <button class="btn sm" data-copy-text="#newKey">${icon('copy')}Copy</button></div></div>`; });
    };
    $('#embedRotate').onclick = async () => {
      if (!confirm('Rotate the embed secret? Widget URLs signed with the old secret stop working until your CRM uses the new one.')) return;
      await api('POST', '/api/integrations/embed/rotate'); toast('Secret rotated'); renderIntegrations(true);
    };
    $('#embedForm').onsubmit = async (e) => {
      e.preventDefault();
      const r = await api('POST', '/api/integrations/embed/sign', { email: e.target.email.value }).catch((err) => ({ error: err.message }));
      $('#embedOut').innerHTML = r.error ? `<div class="error">${esc(r.error)}</div>` : `<p class="small muted" style="margin-top:10px">Signed for 30 days:</p><div class="copybox"><input readonly id="embedUrl" value="${esc(r.url)}"><button class="btn sm" data-copy-text="#embedUrl">${icon('copy')}Copy</button></div>
        <iframe class="embed-preview" src="${esc(r.url)}" title="Contact widget preview"></iframe>`;
    };
  }
  async function hookAction(t) {
    if (t.dataset.hookTest) {
      const r = await api('POST', `/api/integrations/webhooks/${t.dataset.hookTest}/test`).catch((err) => ({ error: err.message }));
      toast(r.status === 'delivered' ? `Delivered (HTTP ${r.response_code})` : `Not delivered: ${r.error || r.status} - will retry`);
      return renderIntegrations(true);
    }
    if (t.dataset.hookDel) { if (confirm('Remove this webhook?')) { await api('DELETE', `/api/integrations/webhooks/${t.dataset.hookDel}`); renderIntegrations(true); } return; }
    if (t.dataset.keyRevoke) { if (confirm('Revoke this API key? Anything using it stops working immediately.')) { await api('DELETE', `/api/integrations/api-keys/${t.dataset.keyRevoke}`); renderIntegrations(true); } return; }
    if (t.dataset.hookLog) {
      const rows = await api('GET', `/api/integrations/webhooks/${t.dataset.hookLog}/deliveries`);
      $('#hookLog').innerHTML = `<h3 style="margin:14px 0 6px">Recent deliveries</h3>${rows.length ? `<div class="table-wrap"><table class="table"><thead><tr><th>Event</th><th>Status</th><th class="r">Tries</th><th>Result</th><th>When</th></tr></thead><tbody>
        ${rows.map((r) => `<tr><td>${esc(r.event)}</td><td><span class="badge ${r.status === 'delivered' ? 'good' : r.status === 'failed' ? 'bad' : 'warn'}">${r.status}</span></td><td class="r num">${r.attempts}</td>
          <td class="small">${r.response_code ? `HTTP ${r.response_code}` : ''} ${esc(r.error || '')}${r.status === 'pending' ? ` · next try ${new Date(r.next_attempt_at).toLocaleTimeString()}` : ''}</td><td class="nowrap">${ago(r.created_at)}</td></tr>`).join('')}</tbody></table></div>` : '<div class="muted small">Nothing sent yet.</div>'}`;
    }
  }

  // ── Single sign-on (admin) ──
  async function renderSso(first) {
    if (!first) return;
    const c = await api('GET', '/api/org/sso');
    if (state.page !== 'sso') return;
    const proto = state.ssoProto || (c.saml.configured ? 'saml' : 'oidc');
    const on = c.configured || c.saml.configured;
    const copyRow = (id, value) => `<span class="copybox" style="margin-top:4px"><input readonly id="${id}" value="${esc(value)}"><button type="button" class="btn sm" data-copy-text="#${id}">${icon('copy')}Copy</button></span>`;
    main.innerHTML = `${pageHead('Single sign-on', 'Let people sign in with your company account, and let your identity provider add and remove people automatically.')}
      <div class="card pad" style="margin-bottom:14px">
        <div class="row wrap" style="margin-bottom:12px"><h2 class="grow" style="margin:0">Sign-in ${on ? `<span class="badge good">On · ${c.saml.configured ? 'SAML' : 'OpenID Connect'}</span>` : '<span class="badge">Off</span>'}</h2>
          <div class="seg" role="group" aria-label="Protocol"><button data-proto="oidc" class="${proto === 'oidc' ? 'on' : ''}">OpenID Connect</button><button data-proto="saml" class="${proto === 'saml' ? 'on' : ''}">SAML 2.0</button></div></div>
        ${proto === 'oidc' ? `<div class="grid two">
          <form id="ssoForm">
            <label class="field"><span>Issuer URL</span><input name="issuer" value="${esc(c.issuer)}" placeholder="https://login.microsoftonline.com/&lt;tenant-id&gt;/v2.0"></label>
            <div class="form-row"><label class="field"><span>Client ID</span><input name="clientId" value="${esc(c.clientId)}" autocomplete="off"></label>
              <label class="field"><span>Client secret</span><input name="clientSecret" type="password" autocomplete="new-password" placeholder="${c.hasSecret ? '•••••••• (saved - leave empty to keep)' : ''}"></label></div>
            <label class="field"><span>Email domains that use SSO</span><input name="domains" value="${esc(c.domains)}" placeholder="yourcompany.com"></label>
            <label class="check"><input type="checkbox" name="enforced" ${c.enforced ? 'checked' : ''}> Require SSO for these domains (passwords stop working for everyone except admins)</label>
            <div class="error" id="ssoErr"></div>
            <div class="row wrap"><button class="btn primary">Save</button>${c.configured ? '<button type="button" class="btn danger" id="ssoOff">Turn off</button>' : ''}</div>
          </form>
          <div><h3 class="h3">At your identity provider</h3>
            <ol class="small steps"><li>Register a new <b>web application</b> (OpenID Connect).</li>
              <li>Redirect URI: ${copyRow('ssoRedirect', c.redirectUri)}</li>
              <li>Scopes: <code>openid email profile</code>.</li>
              <li>Copy the issuer URL, client ID and client secret here.</li></ol>
            <p class="small muted">Microsoft <code>https://login.microsoftonline.com/&lt;tenant&gt;/v2.0</code> · Okta <code>https://&lt;domain&gt;/oauth2/default</code> · Google <code>https://accounts.google.com</code></p></div>
        </div>` : `<div class="grid two">
          <form id="samlForm">
            <label class="field"><span>Identity provider sign-in URL (SSO URL)</span><input name="entryPoint" value="${esc(c.saml.entryPoint)}" placeholder="https://login.microsoftonline.com/&lt;tenant&gt;/saml2"></label>
            <label class="field"><span>Identity provider entity ID / issuer (optional, checked when set)</span><input name="idpIssuer" value="${esc(c.saml.idpIssuer)}" placeholder="https://sts.windows.net/&lt;tenant&gt;/"></label>
            <label class="field"><span>Signing certificate (PEM or base64)${c.saml.cert ? ` · saved: <b>${esc(c.saml.cert.subject.replace(/\n/g, ', '))}</b>, valid until ${esc(new Date(c.saml.cert.validTo).toLocaleDateString())}` : ''}</span>
              <textarea name="idpCert" rows="4" placeholder="${c.saml.cert ? 'Leave empty to keep the saved certificate' : '-----BEGIN CERTIFICATE-----'}"></textarea></label>
            <label class="field"><span>Email domains that use SSO</span><input name="domains" value="${esc(c.domains)}" placeholder="yourcompany.com"></label>
            <label class="check"><input type="checkbox" name="enforced" ${c.enforced ? 'checked' : ''}> Require SSO for these domains (passwords stop working for everyone except admins)</label>
            <div class="error" id="samlErr"></div>
            <div class="row wrap"><button class="btn primary">Save</button>${c.saml.configured ? '<button type="button" class="btn danger" id="samlOff">Turn off</button>' : ''}</div>
          </form>
          <div><h3 class="h3">At your identity provider</h3>
            <ol class="small steps"><li>Create a <b>SAML 2.0</b> application.</li>
              <li>ACS / Reply URL: ${copyRow('samlAcs', c.saml.acsUrl)}</li>
              <li>Entity ID / Audience (also our metadata URL): ${copyRow('samlEntity', c.saml.entityId)}</li>
              <li>Name ID: the user's <b>email address</b>. Sign the assertion (SHA-256).</li>
              <li>Copy the sign-in URL and signing certificate here.</li></ol>
            <p class="small muted">Sign-ins must be signed by that certificate and answer a request from this app, so unsolicited or replayed logins are refused.</p></div>
        </div>`}
        <p class="small muted" style="margin:10px 0 0">Only people who exist in Users &amp; teams (added by you or by provisioning below) can sign in; roles stay as set here. Admins can always use their password, so a broken setup can't lock you out.</p>
      </div>
      <div class="card pad">
        <div class="row wrap" style="margin-bottom:6px"><h2 class="grow" style="margin:0">Automatic user provisioning (SCIM 2.0) ${c.scim.enabled ? '<span class="badge good">On</span>' : '<span class="badge">Off</span>'}</h2></div>
        <p class="small muted" style="margin-top:0">Your identity provider (Microsoft Entra ID, Okta, OneLogin, JumpCloud…) adds people here when they join, updates their name, role and team, and deactivates them when they leave. When someone is deactivated their links keep working for customers and move to their team's manager.</p>
        <div class="grid two">
          <div><label class="field"><span>Tenant / SCIM base URL</span>${copyRow('scimUrl', c.scim.url)}</label>
            <div id="scimToken"></div>
            <div class="row wrap"><button type="button" class="btn ${c.scim.enabled ? '' : 'primary'}" id="scimNew">${c.scim.enabled ? 'Create a new token (replaces the old one)' : 'Turn on and create a token'}</button>
              ${c.scim.enabled ? '<button type="button" class="btn danger" id="scimOff">Turn off</button>' : ''}</div></div>
          <div><h3 class="h3">What it maps</h3>
            <ul class="small steps"><li><code>userName</code> → email (sign-in name)</li><li><code>name</code> / <code>displayName</code> → name, <code>title</code> → job title</li>
              <li><code>roles</code> (admin, manager, sales; default sales) → role</li><li>enterprise <code>department</code> → team (created if new)</li>
              <li><code>active: false</code> or delete → deactivated</li></ul>
            <p class="small muted">People added this way have no password: they sign in with single sign-on above.</p></div>
        </div>
      </div>`;
    main.querySelectorAll('[data-proto]').forEach((b) => { b.onclick = () => { state.ssoProto = b.dataset.proto; renderSso(true); }; });
    $('#ssoForm')?.addEventListener('submit', async (e) => {
      e.preventDefault(); $('#ssoErr').textContent = '';
      const f = e.target;
      try {
        await api('PUT', '/api/org/sso', { issuer: f.issuer.value, clientId: f.clientId.value, clientSecret: f.clientSecret.value || undefined, domains: f.domains.value, enforced: f.enforced.checked });
        toast('Single sign-on saved'); renderSso(true);
      } catch (err) { $('#ssoErr').textContent = err.message; }
    });
    $('#ssoOff')?.addEventListener('click', async () => {
      if (!confirm('Turn off OpenID Connect sign-in? People will sign in with passwords again.')) return;
      await api('PUT', '/api/org/sso', { issuer: '', clientId: '' }); toast('OpenID Connect turned off'); renderSso(true);
    });
    $('#samlForm')?.addEventListener('submit', async (e) => {
      e.preventDefault(); $('#samlErr').textContent = '';
      const f = e.target;
      try {
        await api('PUT', '/api/org/saml', { entryPoint: f.entryPoint.value, idpIssuer: f.idpIssuer.value, idpCert: f.idpCert.value || undefined, domains: f.domains.value, enforced: f.enforced.checked });
        toast('SAML sign-in saved'); renderSso(true);
      } catch (err) { $('#samlErr').textContent = err.message; }
    });
    $('#samlOff')?.addEventListener('click', async () => {
      if (!confirm('Turn off SAML sign-in? People will sign in with passwords again.')) return;
      await api('PUT', '/api/org/saml', { entryPoint: '' }); toast('SAML turned off'); renderSso(true);
    });
    $('#scimNew').onclick = async () => {
      if (c.scim.enabled && !confirm('Create a new token? The identity provider stops working until you paste the new one there.')) return;
      const r = await api('POST', '/api/org/scim-token');
      c.scim.enabled = true;
      $('#scimToken').innerHTML = `<label class="field"><span>Secret token: copy it now, it is shown only once</span>${copyRow('scimTok', r.token)}</label>`;
      toast('SCIM token created');
    };
    $('#scimOff')?.addEventListener('click', async () => {
      if (!confirm('Turn off provisioning? The identity provider can no longer add or remove people.')) return;
      await api('DELETE', '/api/org/scim-token'); toast('Provisioning turned off'); renderSso(true);
    });
  }

  // ── Companies ──
  async function renderCompanies(first) {
    const title = { admin: 'All companies', manager: 'Team companies', sales: 'My companies' }[role()];
    if (first) {
      main.innerHTML = `${pageHead(title, 'Everyone from the same customer company together: who is reading, how engaged they are, and who on your side is talking to them.')}
        ${scopeNote()}<div class="card"><div class="table-wrap" id="companyTable"></div></div>`;
    }
    const list = await api('GET', '/api/companies');
    if (state.page !== 'companies') return;
    const showBy = role() !== 'sales';
    $('#companyTable').innerHTML = list.length ? `<table class="table"><thead><tr><th>Company</th><th>Engagement</th><th class="r">People</th><th class="r">Views</th>
      <th class="r">Total time</th><th class="r">Read</th><th>Most engaged</th>${showBy ? '<th>Talking to them</th>' : ''}<th>Last activity</th><th></th></tr></thead><tbody>
      ${list.map((c) => `<tr class="click" data-open="company|${esc(c.key)}">
        <td><button class="linklike title" data-company="${esc(c.key)}">${icon('building')} ${esc(c.name)}</button>${c.domain && c.domain !== c.name ? `<div class="small muted">${esc(c.domain)}</div>` : ''}
          ${c.active_now ? `<div><span class="badge good"><span class="live-dot pulse"></span>${c.active_now} viewing now</span></div>` : ''}</td>
        <td>${scoreCell(c.score)}</td><td class="r num">${fmtNum(c.people)}</td><td class="r num">${fmtNum(c.views)}</td>
        <td class="r num">${fmtDur(c.total_seconds)}</td><td class="r num">${pct(c.avg_completion)}</td>
        <td>${listOf(c.top_people)}</td>${showBy ? `<td>${listOf(c.shared_by)}${c.shared_by.length > 1 ? ' <span class="badge warn" title="More than one rep is in touch with this company">Several reps</span>' : ''}</td>` : ''}
        <td class="nowrap">${ago(c.last_seen_at)}</td>
        <td><div class="actions"><button class="btn sm" data-company="${esc(c.key)}">Open</button></div></td></tr>`).join('')}
      </tbody></table>` : `<div class="empty">${icon('building')}No company activity yet. Companies appear when people with a work email (or a link with a company name) open your documents.</div>`;
  }

  // ── Questions ──
  function questionList(list, showDocCol) {
    if (!list.length) return `<div class="empty">${icon('chat')}No questions yet. Viewers can ask from inside any document you share (unless you turn it off on the link).</div>`;
    return `<div class="qa-list">${list.map((q) => `<div class="qa ${q.answered_at ? 'done' : 'open'}">
      <div class="qa-head"><b>${esc(q.viewer_email || 'Anonymous visitor')}</b>
        ${q.email_verified ? '<span class="badge good">Verified</span>' : ''}
        <span class="small muted">${showDocCol ? `on <button class="linklike" data-doc="${q.document_id}" data-tab="questions">${esc(q.document_title || q.room_name || '')}</button>` : ''}${q.page ? ` · page ${q.page}` : ''} · ${ago(q.created_at)}${role() !== 'sales' && q.created_by_name ? ` · link by ${esc(q.created_by_name)}` : ''}</span>
        <span class="grow"></span>${q.answered_at ? '<span class="badge good">Answered</span>' : '<span class="badge warn">Waiting</span>'}</div>
      <div class="qa-q">${esc(q.body)}</div>
      ${q.answered_at ? `<div class="qa-a"><span class="small muted">${esc(q.answered_by_name || '')} · ${ago(q.answered_at)}</span><div>${esc(q.answer)}</div></div>`
        : `<div class="qa-form"><textarea id="ans-${q.id}" rows="2" placeholder="Write your answer${q.viewer_email ? ` (also emailed to ${esc(q.viewer_email)})` : ''}"></textarea>
          <button class="btn sm primary" data-answer="${q.id}">Send answer</button></div>`}
    </div>`).join('')}</div>`;
  }
  async function renderQuestions(first) {
    if (first) {
      state.qFilter = state.qFilter || 'open';
      main.innerHTML = `${pageHead('Questions', 'What viewers asked inside your documents. Answers appear for them in the document, and are emailed when we know their address.')}
        <div class="seg" style="margin-bottom:12px" role="group" aria-label="Show"><button data-qfilter="open" class="${state.qFilter === 'open' ? 'on' : ''}">Waiting</button><button data-qfilter="all" class="${state.qFilter === 'all' ? 'on' : ''}">All</button></div>
        <div id="qaBox"></div>`;
    }
    if (document.activeElement && /^ans-/.test(document.activeElement.id || '')) return; // don't wipe an answer being typed
    const list = await api('GET', `/api/questions${state.qFilter === 'open' ? '?status=open' : ''}`);
    if (state.page !== 'questions') return;
    $('#qaBox').innerHTML = questionList(list, true);
  }
  async function sendAnswer(id) {
    const box = $(`#ans-${id}`);
    const answer = box ? box.value.trim() : '';
    if (!answer) { box?.focus(); return; }
    try {
      const r = await api('POST', `/api/questions/${id}/answer`, { answer });
      toast(r.emailed ? 'Answer sent and emailed' : r.loggedOnly ? 'Answer saved (no mail server yet, so the email went to the server log)' : 'Answer saved');
      if (state.panel) refreshPanel();
      if (state.page === 'questions') { box.blur(); renderQuestions(false); }
      refreshCounts();
    } catch (err) { alert(err.message); }
  }

  // ── Branding (admin) ──
  async function renderBranding(first) {
    const b = await api('GET', '/api/org/branding');
    if (state.page !== 'branding') return;
    if (!first && $('#brandForm')) return;
    main.innerHTML = `${pageHead('Branding', 'Your name, colour and logo on the page customers see when they open a link.')}
      <div class="grid two">
        <div class="card pad"><form id="brandForm">
          <label class="field"><span>Name shown to customers</span><input name="brandName" value="${esc(b.brandName || '')}" placeholder="${esc(b.orgName)}"></label>
          <label class="field"><span>Accent colour</span><span class="row"><input type="color" name="brandColor" value="${esc(b.color || '#0e7c66')}" style="width:56px;padding:2px">
            <input name="brandColorText" value="${esc(b.color || '')}" placeholder="#0e7c66" style="max-width:140px"></span></label>
          <label class="field"><span>Logo (PNG, JPG or WebP, under 1 MB)</span><input type="file" name="logo" accept="image/png,image/jpeg,image/webp"></label>
          ${b.logo ? '<p><button type="button" class="btn sm danger" data-logo-remove>Remove logo</button></p>' : ''}
          <div class="error" id="brandErr"></div><button class="btn primary">Save branding</button>
          <p class="small muted">Your own domain: point a domain (e.g. docs.yourcompany.com) at this server and set <code>SHARE_BASE_URL</code> - share links will then use it.</p>
        </form></div>
        <div class="card pad"><h2 style="margin-bottom:10px">Preview</h2><div class="brand-preview" id="brandPreview"></div></div>
      </div>`;
    const form = $('#brandForm');
    const draw = () => {
      const color = /^#[0-9a-f]{6}$/i.test(form.brandColorText.value) ? form.brandColorText.value : form.brandColor.value;
      $('#brandPreview').innerHTML = `<div class="bp-bar" style="--bp:${esc(color)}">${b.logo ? `<img src="${esc(b.logo)}" alt="">` : `<span class="logo" style="background:${esc(color)}">${icon('sprout')}</span>`}
        <div><b>Product Brochure 2027</b><span>Shared by ${esc(state.me.name)} · ${esc(form.brandName.value || b.orgName)}</span></div></div>
        <div class="bp-body"><button type="button" class="btn primary" style="background:${esc(color)}">View document</button></div>`;
    };
    form.brandColor.addEventListener('input', () => { form.brandColorText.value = form.brandColor.value; draw(); });
    form.brandColorText.addEventListener('input', draw);
    form.brandName.addEventListener('input', draw);
    draw();
    form.onsubmit = async (e) => {
      e.preventDefault(); $('#brandErr').textContent = '';
      try {
        const color = form.brandColorText.value.trim() || form.brandColor.value;
        await api('PUT', '/api/org/branding', { brandName: form.brandName.value, brandColor: color });
        if (form.logo.files[0]) { const fd = new FormData(); fd.append('logo', form.logo.files[0]); await api('POST', '/api/org/branding/logo', fd); }
        toast('Branding saved'); renderBranding(true);
      } catch (err) { $('#brandErr').textContent = err.message; }
    };
  }

  // ── Audit log (admin) ──
  async function renderAudit(first) {
    if (!first) return;
    const users = await api('GET', '/api/users').catch(() => []);
    main.innerHTML = `${pageHead('Audit log', 'Who did what, and when: sign-ins, uploads, shares, people and settings changes, exports.',
      '<a class="btn" id="auditCsv" href="/api/audit.csv" download>Export CSV</a>')}
      <div class="card"><div class="card-head">
        <select id="auditUser" style="width:auto"><option value="">Everyone</option>${users.map((u) => `<option value="${u.id}">${esc(u.name)}</option>`).join('')}</select>
        <select id="auditAction" style="width:auto"><option value="">All actions</option>${['auth', 'document', 'link', 'room', 'user', 'team', 'question', 'branding', 'export', 'settings', 'followup']
          .map((a) => `<option value="${a}">${a[0].toUpperCase() + a.slice(1)}</option>`).join('')}</select></div>
        <div class="table-wrap" id="auditTable"></div><div style="padding:12px" id="auditMore"></div></div>`;
    $('#auditUser').onchange = () => loadAudit(false);
    $('#auditAction').onchange = () => loadAudit(false);
    loadAudit(false);
  }
  const ACTION_LABEL = {
    'auth.login': 'Signed in', 'auth.login_failed': 'Failed sign-in', 'auth.logout': 'Signed out', 'document.upload': 'Uploaded', 'document.delete': 'Deleted document',
    'document.version': 'New version', 'link.create': 'Created share link', 'link.revoke': 'Disabled link', 'room.create': 'Created data room', 'room.update': 'Renamed data room',
    'room.archive': 'Archived data room', 'room.add_documents': 'Added to data room', 'room.remove_document': 'Removed from data room', 'room.move_document': 'Moved in data room',
    'user.create': 'Added person', 'user.update': 'Changed person', 'user.deactivate': 'Deactivated person', 'user.reactivate': 'Reactivated person', 'team.create': 'Added team',
    'question.answer': 'Answered question', 'branding.update': 'Changed branding', 'branding.logo': 'Changed logo', 'branding.logo_removed': 'Removed logo',
    'export.visits_csv': 'Exported visits', 'export.audit_csv': 'Exported audit log', 'settings.email_alerts': 'Changed email alerts', 'followup.create': 'Logged follow-up',
  };
  async function loadAudit(more) {
    const q = new URLSearchParams();
    if ($('#auditUser').value) q.set('userId', $('#auditUser').value);
    if ($('#auditAction').value) q.set('action', $('#auditAction').value);
    $('#auditCsv').href = `/api/audit.csv?${q}`;
    if (more && state.auditRows?.length) q.set('before', state.auditRows.at(-1).created_at);
    q.set('limit', 100);
    const rows = await api('GET', `/api/audit?${q}`);
    state.auditRows = more ? [...state.auditRows, ...rows] : rows;
    const detail = (r) => (r.details ? Object.entries(r.details).filter(([, v]) => v != null && v !== '' && typeof v !== 'object')
      .map(([k, v]) => `${k}: ${v}`).join(' · ') : '');
    $('#auditTable').innerHTML = state.auditRows.length ? `<table class="table"><thead><tr><th>When</th><th>Who</th><th>What</th><th>Details</th><th>IP</th></tr></thead><tbody>
      ${state.auditRows.map((r) => { const o = auditTarget(r); return `<tr ${o ? `class="click" data-open="${esc(o)}"` : ''}><td class="nowrap">${fmtDate(r.created_at)}</td><td>${r.user_name ? person(r.user_name, r.user_email) : '<span class="muted">—</span>'}</td>
        <td>${r.action === 'auth.login_failed' ? '<span class="badge bad">Failed sign-in</span>' : esc(ACTION_LABEL[r.action] || r.action)}${r.target_type ? `<div class="small muted">${esc(r.target_type)} #${r.target_id ?? ''}</div>` : ''}</td>
        <td class="small">${esc(detail(r))}</td><td class="small muted">${esc(r.ip || '')}</td></tr>`; }).join('')}</tbody></table>`
      : `<div class="empty">${icon('list')}Nothing logged yet.</div>`;
    $('#auditMore').innerHTML = rows.length === 100 ? '<button class="btn sm" data-audit-more>Load older</button>' : '';
  }

  // Office preview status in the library.
  function previewBadge(d) {
    if (!d.preview_status) return '';
    const map = { pending: ['info', 'Preparing preview…'], ready: ['good', 'Preview ready'], failed: ['bad', 'Preview failed'], unavailable: ['warn', 'No preview (needs LibreOffice)'] };
    const [tone, text] = map[d.preview_status] || ['', d.preview_status];
    return `<span class="badge ${tone}" title="${esc(d.preview_error || '')}">${text}</span>`;
  }

  // Sidebar counts (open questions) come with the alerts poll.
  const refreshCounts = () => pollNotes();

  const pages = { library: renderLibrary, upload: renderUpload, insights: renderInsights, links: renderLinks, rooms: renderRooms, companies: renderCompanies,
    questions: renderQuestions, live: renderLive, alerts: renderAlerts, people: renderPeople, branding: renderBranding, audit: renderAudit,
    integrations: renderIntegrations, sso: renderSso };
  let rendered = null;
  async function render() {
    const first = rendered !== state.page;
    rendered = state.page;
    try { await pages[state.page](first); } catch (err) { if (first) main.innerHTML = `<div class="empty">${esc(err.message)}</div>`; }
  }

  async function boot() {
    state.me = await api('GET', '/api/me');
    state.config = await api('GET', '/api/config').catch(() => ({}));
    $('#workspace').textContent = WORKSPACE[role()];
    $('#meName').textContent = state.me.name;
    $('#meRole').textContent = ROLE_LABEL[role()];
    $('#meAvatar').outerHTML = avatar(state.me.name, 32);
    const allowed = (p) => pages[p] && (!['people', 'branding', 'audit', 'integrations', 'sso'].includes(p) || role() === 'admin');
    const want = location.hash.slice(1).split('?')[0];
    if (allowed(want)) state.page = want;
    // Typing or pasting a #page address while the app is open switches to that page.
    window.addEventListener('hashchange', () => { const p = location.hash.slice(1).split('?')[0]; if (allowed(p) && p !== state.page) go(p); });
    refreshCounts();
    renderNav();
    await render();
    pollNotes();
    setInterval(() => {
      pollNotes(); // keeps running in a background tab so desktop alerts still arrive
      if (document.hidden) return;
      if (!['people', 'upload', 'alerts', 'branding', 'audit', 'integrations', 'sso'].includes(state.page)) render();
      refreshDetail();
      refreshPanel();
    }, REFRESH_MS);
    let rt; window.addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(() => { if (state.page === 'insights') render(); }, 200); });
  }
  // ── Alerts (bell): opened, came back, read every page, downloaded, forwarded, blocked ──
  const NOTE_ICON = { open: 'eye', return: 'eye', reengaged: 'eye', completed: 'file', download: 'upload', forwarded: 'users', blocked: 'info', locked: 'info', busy: 'info', question: 'chat', screenshot: 'camera' };
  const NOTE_TONE = { open: 'info', return: 'info', reengaged: 'good', completed: 'good', download: 'violet', forwarded: 'warn', blocked: 'bad', locked: 'bad', busy: 'warn', question: 'info', screenshot: 'bad' };
  state.notes = { unread: 0, items: [] };
  state.lastNoteId = null;
  $('#bell').insertAdjacentHTML('afterbegin', `<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M10.27 21a2 2 0 0 0 3.46 0"/><path d="M3.26 15.33A1 1 0 0 0 4 17h16a1 1 0 0 0 .74-1.67C19.41 13.96 18 12.5 18 8A6 6 0 0 0 6 8c0 4.5-1.41 5.96-2.74 7.33"/></svg>`);
  async function pollNotes() {
    let n;
    try { n = await api('GET', '/api/notifications'); } catch { return; }
    const newest = n.items[0]?.id || 0;
    if (state.lastNoteId !== null && newest > state.lastNoteId) {
      const fresh = n.items.filter((i) => i.id > state.lastNoteId).reverse();
      for (const i of fresh.slice(-3)) {
        toast(i.title);
        try { if ('Notification' in window && Notification.permission === 'granted') new Notification(i.title, { body: i.body || '' }); } catch { /* ignore */ }
      }
    }
    state.lastNoteId = newest;
    state.notes = n;
    if (n.openQuestions !== state.openQuestions) { state.openQuestions = n.openQuestions; renderNav(); }
    $('#bellN').hidden = !n.unread;
    $('#bellN').textContent = n.unread > 99 ? '99+' : n.unread;
    if (!$('#bellMenu').hidden) drawNotes();
    if (state.navUnread !== n.unread) { state.navUnread = n.unread; renderNav(); }
    if (state.page === 'alerts' && $('#alertList')) $('#alertList').innerHTML = noteItems(n.items);
  }
  function drawNotes() {
    const n = state.notes;
    const canAsk = 'Notification' in window && Notification.permission === 'default';
    $('#bellMenu').innerHTML = `<div class="card-head"><h2 class="grow">Alerts</h2>${n.unread ? '<button class="btn sm ghost" data-read-all>Mark all read</button>' : ''}</div>
      ${canAsk ? '<div class="bell-tip"><button class="btn sm" data-desktop>Turn on desktop alerts</button></div>' : ''}
      ${noteItems(n.items)}`;
  }
  function noteItems(items) {
    return `<div class="bell-list">${items.length ? items.map((i) => `<button class="bell-item ${i.read_at ? '' : 'unread'}" data-note-doc="${i.document_id || ''}" data-note-room="${i.room_id || ''}" data-note-type="${esc(i.type)}">
        <span class="stat-ico ${NOTE_TONE[i.type] || ''}">${icon(NOTE_ICON[i.type] || 'info')}</span>
        <span class="grow"><b>${esc(i.title)}</b>${i.body ? `<span class="small muted">${esc(i.body)}</span>` : ''}<span class="small muted">${ago(i.created_at)}</span></span></button>`).join('')
      : `<div class="empty">${icon('bell')}No alerts yet. You'll see one when someone opens a link you shared.</div>`}</div>`;
  }
  // Open what an alert is about: the document (inside its room if any), or the room.
  function openNote(ds) {
    if (ds.noteDoc) openPanel({ docId: Number(ds.noteDoc), tab: noteTab(ds.noteType) });
    else openPanel({ roomId: Number(ds.noteRoom), tab: ds.noteType === 'blocked' ? 'people' : 'live' });
  }
  const noteTab = (type) => (['open', 'return'].includes(type) ? 'live' : type === 'completed' ? 'pages' : type === 'question' ? 'questions' : type === 'screenshot' ? 'visits' : 'people');
  $('#bell').onclick = (e) => {
    e.stopPropagation();
    const m = $('#bellMenu');
    m.hidden = !m.hidden;
    $('#bell').setAttribute('aria-expanded', String(!m.hidden));
    if (!m.hidden) drawNotes();
  };
  $('#bellMenu').addEventListener('click', async (e) => {
    e.stopPropagation();
    const t = e.target.closest('button');
    if (!t) return;
    if (t.hasAttribute('data-read-all')) { await api('POST', '/api/notifications/read').catch(() => {}); pollNotes(); return; }
    if (t.hasAttribute('data-desktop')) { try { await Notification.requestPermission(); } catch { /* ignore */ } drawNotes(); return; }
    if (t.dataset.noteDoc || t.dataset.noteRoom) {
      $('#bellMenu').hidden = true;
      api('POST', '/api/notifications/read').then(pollNotes).catch(() => {});
      openNote(t.dataset);
    }
  });
  document.addEventListener('click', () => { $('#bellMenu').hidden = true; $('#bell').setAttribute('aria-expanded', 'false'); });

  // ── Reminder text for a link nobody opened ──
  function nudgeText(l) {
    const first = String(l.label || '').split(/\s+/)[0] || 'there';
    return `Hi ${first}, just checking you got the ${l.room_id ? 'documents' : 'document'} I sent: “${l.document_title}”. Here's the link again: ${linkUrl(l.token)}\n\nHappy to walk you through it. ${state.me.name}`;
  }

  // ── Print / PDF report of whatever page is open (dashboard, document, person, link) ──
  function printReport() {
    $('#printHead').innerHTML = `<b>${esc(state.me.org_name)}</b> · Document activity report · printed ${esc(new Date().toLocaleString())} by ${esc(state.me.name)} · ${esc({ admin: 'all links', manager: "team's links", sales: 'own links' }[role()])}`;
    window.print();
  }

  // ── Bulk share: one tracked link per recipient ──
  function parseRecipients(text) {
    return text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).slice(0, 100).map((line) => {
      const parts = line.split(/[,\t;]/).map((x) => x.trim()).filter(Boolean);
      const email = parts.find((x) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(x)) || '';
      const rest = parts.filter((x) => x !== email);
      const name = rest[0] || (email ? email.split('@')[0].replace(/[._-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()) : '');
      const company = rest[1] || (email ? email.split('@')[1].split('.')[0].replace(/\b\w/g, (c) => c.toUpperCase()) : '');
      return { name, email, company };
    }).filter((r) => r.name);
  }
  async function openBulkShare(docId) {
    if (!state.docs.length) state.docs = await api('GET', '/api/documents');
    const root = $('#modalRoot');
    root.innerHTML = `<div class="overlay"><div class="card modal wide-ish" role="dialog" aria-modal="true" aria-labelledby="bulkTitle">
      <div class="modal-head"><div class="grow"><h2 id="bulkTitle">${icon('layers')} Share with many people</h2>
        <div class="sub">Every person gets their own tracked link, so you see exactly who opened it and for how long.</div></div><button class="btn sm ghost" data-close>Close</button></div>
      <form id="bulkForm">
        <label class="field"><span>Document</span><select name="documentId" required>${state.docs.map((d) => `<option value="${d.id}" ${d.id === docId ? 'selected' : ''}>${esc(d.title)}</option>`).join('')}</select></label>
        <label class="field"><span>Recipients — one per line: <b>name, email, company</b> (paste from Excel or your CRM)</span>
          <textarea name="list" rows="6" placeholder="Jonas Silva, jonas@northwind.com, Northwind Foods&#10;Ava Novak, ava@alder.com, Alder Works&#10;lee.park@halcyon.com"></textarea></label>
        <div class="small muted" id="bulkCount">0 recipients</div>
        <fieldset class="perm-group"><legend>Same settings for everyone</legend>
          <label class="switch-row"><span><b>Ask for name and email</b><span class="small muted">See who each viewer is</span></span><input type="checkbox" class="switch" name="requireName" checked></label>
          <label class="switch-row"><span><b>Download</b><span class="small muted">Let them save a copy</span></span><input type="checkbox" class="switch" name="allowDownload"></label>
          <label class="switch-row"><span><b>Block screenshots &amp; printing</b><span class="small muted">Blur when they switch away, alert on screenshots</span></span><input type="checkbox" class="switch" name="screenshotProtect"></label>
          <label class="switch-row"><span><b>Watermark</b><span class="small muted">Their name, email and the date on every page</span></span><input type="checkbox" class="switch" name="watermark" checked></label>
          <label class="field" style="margin:4px 0 0"><span>Links expire after</span><select name="expiresInDays"><option value="">Never</option><option value="7">7 days</option><option value="30" selected>30 days</option><option value="90">90 days</option></select></label>
        </fieldset>
        <div class="error" id="bulkErr"></div>
        <button class="btn primary" id="bulkGo">${icon('link')}Create links</button>
      </form>
      <div id="bulkDone" hidden></div></div></div>`;
    const close = () => { root.innerHTML = ''; render(); };
    root.querySelector('[data-close]').onclick = close;
    root.querySelector('.overlay').onclick = (e) => { if (e.target.classList.contains('overlay')) close(); };
    const f = $('#bulkForm');
    const count = () => { const n = parseRecipients(f.list.value).length; $('#bulkCount').textContent = `${n} recipient${n === 1 ? '' : 's'}${n >= 100 ? ' (the first 100 are used)' : ''}`; };
    f.list.addEventListener('input', count);
    f.onsubmit = async (e) => {
      e.preventDefault();
      const people = parseRecipients(f.list.value);
      if (!people.length) { $('#bulkErr').textContent = 'Add at least one person (a name or an email per line).'; return; }
      $('#bulkErr').textContent = '';
      const go = $('#bulkGo'); go.disabled = true;
      const doc = state.docs.find((d) => d.id === Number(f.documentId.value));
      const made = [];
      for (const [i, p] of people.entries()) {
        go.textContent = `Creating ${i + 1} of ${people.length}…`;
        try {
          const r = await api('POST', '/api/links', {
            documentId: Number(f.documentId.value), label: p.name, recipientEmail: p.email || null, recipientCompany: p.company || null,
            requireName: f.requireName.checked, requireEmail: f.requireName.checked, allowDownload: f.allowDownload.checked,
            screenshotProtect: f.screenshotProtect.checked, watermark: f.watermark.checked, expiresInDays: f.expiresInDays.value || null, notify: true,
          });
          made.push({ ...p, id: r.id, url: linkUrl(r.token) });
        } catch (err) { made.push({ ...p, error: err.message }); }
      }
      const ok = made.filter((m) => m.url);
      const msg = (m) => `Hi ${m.name.split(/\s+/)[0]}, here is “${doc ? doc.title : 'the document'}”: ${m.url}`;
      f.hidden = true;
      const done = $('#bulkDone'); done.hidden = false;
      done.innerHTML = `<div class="notice-ok" style="margin-bottom:10px">${icon('check')} ${ok.length} link${ok.length === 1 ? '' : 's'} created${made.length > ok.length ? `, ${made.length - ok.length} failed` : ''}. Each one tracks its own viewer.</div>
        <div class="row wrap" style="margin-bottom:10px"><button class="btn sm primary" id="bulkCopyAll">${icon('copy')}Copy all (name + link)</button>
          <button class="btn sm" id="bulkCsv">Download CSV</button></div>
        <div class="table-wrap"><table class="table"><thead><tr><th>Person</th><th>Link</th><th></th></tr></thead><tbody>
        ${made.map((m, i) => `<tr><td><b>${esc(m.name)}</b><div class="small muted">${esc([m.email, m.company].filter(Boolean).join(' · '))}</div></td>
          <td class="small">${m.url ? `<code>${esc(m.url)}</code>` : `<span class="badge bad">${esc(m.error)}</span>`}</td>
          <td><div class="actions">${m.url ? `<button class="btn sm" data-bulk-copy="${i}">${icon('copy')}Link</button><button class="btn sm" data-bulk-msg="${i}">${icon('mail')}Message</button>` : ''}</div></td></tr>`).join('')}
        </tbody></table></div>`;
      $('#bulkCopyAll').onclick = () => copy(ok.map((m) => `${m.name}\t${m.url}`).join('\n'));
      $('#bulkCsv').onclick = () => {
        const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
        const csv = ['name,email,company,link', ...ok.map((m) => [m.name, m.email, m.company, m.url].map(q).join(','))].join('\n');
        const a = document.createElement('a');
        a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
        a.download = `share-links-${(doc ? doc.title : 'document').replace(/[^a-z0-9]+/gi, '-').toLowerCase()}.csv`;
        a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      };
      done.onclick = (e) => {
        const b = e.target.closest('button'); if (!b) return;
        if (b.dataset.bulkCopy) copy(made[Number(b.dataset.bulkCopy)].url);
        if (b.dataset.bulkMsg) copy(msg(made[Number(b.dataset.bulkMsg)]));
      };
    };
  }

  // ── Search everything: Ctrl+K (or /) ──
  const search = { data: null, at: 0, sel: 0, items: [] };
  async function searchData() {
    if (search.data && Date.now() - search.at < 30_000) return search.data;
    const [docs, links, v, comps, rooms] = await Promise.all([
      api('GET', '/api/documents'), api('GET', '/api/links'), api('GET', '/api/viewers'),
      api('GET', '/api/companies').catch(() => []), api('GET', '/api/rooms').catch(() => []),
    ]);
    search.data = { docs, links, viewers: v.viewers, comps: Array.isArray(comps) ? comps : comps.companies || [], rooms };
    search.at = Date.now();
    return search.data;
  }
  function openSearch() {
    if ($('#searchBox')) return;
    $('#searchRoot').innerHTML = `<div class="overlay search-overlay"><div class="card search-box" id="searchBox" role="dialog" aria-modal="true" aria-label="Search">
      <label class="search-input">${icon('search')}<input id="searchQ" placeholder="Search documents, people, companies, links, pages…" autocomplete="off" spellcheck="false"><button type="button" class="kbd-btn" id="searchClose" aria-label="Close search"><kbd>Esc</kbd></button></label>
      <div class="search-results" id="searchResults" role="listbox"><div class="empty small">Loading…</div></div>
      <div class="search-foot small muted"><span><kbd>↑</kbd><kbd>↓</kbd> move</span><span><kbd>Enter</kbd> open</span><span><kbd>Ctrl</kbd><kbd>K</kbd> anywhere</span></div></div></div>`;
    const ov = $('#searchRoot .overlay');
    ov.onclick = (e) => { if (e.target === ov) closeSearch(); };
    $('#searchClose').onclick = closeSearch;
    const q = $('#searchQ'); q.focus();
    q.addEventListener('input', () => { search.sel = 0; drawSearch(); });
    q.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') { e.preventDefault(); search.sel = Math.min(search.sel + 1, search.items.length - 1); drawSearch(true); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); search.sel = Math.max(search.sel - 1, 0); drawSearch(true); }
      else if (e.key === 'Enter') { e.preventDefault(); pickSearch(search.sel); }
    });
    $('#searchResults').onclick = (e) => { const r = e.target.closest('[data-si]'); if (r) pickSearch(Number(r.dataset.si)); };
    searchData().then(() => drawSearch()).catch((err) => { $('#searchResults').innerHTML = `<div class="empty small">${esc(err.message)}</div>`; });
  }
  function closeSearch() { $('#searchRoot').innerHTML = ''; }
  function drawSearch(keepList) {
    const box = $('#searchResults'); if (!box || !search.data) return;
    const q = $('#searchQ').value.trim().toLowerCase();
    const has = (...xs) => !q || xs.some((x) => String(x || '').toLowerCase().includes(q));
    const d = search.data;
    const pages = navItems().filter((it) => !it.sec).map((it) => ({ kind: 'Pages', icon: it.icon, title: it.label, sub: sectionOf(it.id)?.sec || '', go: () => go(it.id), hay: [it.label] }));
    const groups = [
      ['Documents', d.docs.map((x) => ({ icon: 'file', title: x.title, sub: `${x.original_name} · ${fmtNum(x.views)} views · ${fmtNum(x.unique_viewers)} people`, go: () => openTarget('doc', x.id), hay: [x.title, x.original_name] }))],
      ['People who viewed', d.viewers.map((x) => ({ icon: 'user', title: viewerName(x), sub: `${x.company || ''}${x.company ? ' · ' : ''}${fmtNum(x.views)} visits · ${fmtDur(x.total_seconds)}${x.active_now ? ' · viewing now' : ''}`, live: x.active_now, go: () => openTarget('person', x.viewer_key), hay: [x.name, x.email, x.company] }))],
      ['Companies', d.comps.map((x) => ({ icon: 'building', title: x.name, sub: `${fmtNum(x.people)} people · ${fmtNum(x.views)} views`, go: () => openTarget('company', x.key), hay: [x.name, x.domain] }))],
      ['Share links', [...d.links].sort((a, b) => (!!a.revoked_at - !!b.revoked_at) || b.views - a.views).map((x) => ({ icon: 'link', title: x.label || 'Untitled link', sub: `${x.document_title}${x.recipient_company ? ` · ${x.recipient_company}` : ''} · ${fmtNum(x.views)} views${x.revoked_at ? ' · disabled' : ''}`, go: () => openTarget('link', x.id), hay: [x.label, x.recipient_company, x.recipient_email, x.document_title] }))],
      ['Data rooms', d.rooms.map((x) => ({ icon: 'folder', title: x.name, sub: `${fmtNum(x.documents)} documents`, go: () => openTarget('room', x.id), hay: [x.name, x.description] }))],
      ['Pages', pages],
    ].map(([g, list]) => [g, list.filter((x) => has(...x.hay)).slice(0, q ? 6 : 3)]).filter(([, list]) => list.length);
    search.items = groups.flatMap(([, list]) => list);
    if (!search.items.length) { box.innerHTML = `<div class="empty small">Nothing matches “${esc(q)}”.</div>`; return; }
    let i = 0;
    box.innerHTML = groups.map(([g, list]) => `<div class="search-group">${g}</div>${list.map((x) => {
      const n = i++;
      return `<div class="search-item ${n === search.sel ? 'on' : ''}" data-si="${n}" role="option" aria-selected="${n === search.sel}">${icon(x.icon)}<div class="grow"><div class="search-title">${esc(x.title)}${x.live ? ' <span class="live-dot pulse"></span>' : ''}</div><div class="small muted">${esc(x.sub)}</div></div><span class="small muted">↵</span></div>`;
    }).join('')}`).join('');
    if (keepList) box.querySelector('.search-item.on')?.scrollIntoView({ block: 'nearest' });
  }
  function pickSearch(n) {
    const it = search.items[n]; if (!it) return;
    closeSearch();
    if (state.panel) closePanel(true);
    if (state.detailLinkId) closeDetail(true);
    it.go();
  }
  $('#searchBtn').innerHTML = `${icon('search')}<span>Search</span><kbd>Ctrl K</kbd>`;
  $('#searchBtn').onclick = openSearch;
  document.addEventListener('keydown', (e) => {
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '');
    if ((e.ctrlKey || e.metaKey) && String(e.key).toLowerCase() === 'k') { e.preventDefault(); openSearch(); }
    else if (e.key === '/' && !typing) { e.preventDefault(); openSearch(); }
    else if (e.key === 'Escape' && $('#searchBox')) { e.stopImmediatePropagation(); closeSearch(); }
  }, true);

  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    if (state.panel) closePanel();
    else if (state.detailLinkId) closeDetail();
  });
  boot().catch(() => {}); // a 401 already redirected to /login
})();
