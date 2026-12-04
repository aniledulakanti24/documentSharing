# Unifiedtree CRM: Documents module

A document sharing and view-tracking module built to slot into [Unifiedtree CRM](https://aniledulakanti24.github.io/unifiedtree-CRM/). It uses the same roles, teams, sidebar, colours and page layout as the CRM.

**Live demo:** https://aniledulakanti24.github.io/documentSharing/ (pick Admin, Manager or Sales). It runs entirely in the browser on recorded sample data, so every page, card and drill-down works, but nothing is saved, and real share links, live tracking and emails need the server (`npm run demo`). The demo is rebuilt by `npm run build:demo` and published by `.github/workflows/pages.yml` on every push to `master`.

The company uploads documents to a shared library. Anyone can create **share links** (one per customer contact) and send them out. Each link records:

- **Views**: how many times the link was opened
- **People**: unique viewers (by email if one was asked for, otherwise by an anonymous browser ID)
- **Viewing now**: people with the document open on screen right now (pinged within the last 30 s)
- **Time spent**: the total and average time the document was actually visible on screen
- **Page by page**: time on each page, how far people read (read-through %), and where they stop
- **Engagement score** and a **Who to follow up** list; downloads; links that look **forwarded**

When sharing, you choose what the customer must do and may do:

- **Ask for name and email** (on by default): the customer types both before the document opens, and your dashboard, alerts and CSV show them by name.
- **Download** (off by default): when off, the file only streams for viewing and download requests are refused by the server.
- **Block screenshots & printing**: blurs the page when they switch away, blocks print, and alerts you about screenshot keys. A browser can't fully stop a phone camera or OS-level capture tools, so pair it with a watermark for sensitive files.

These switches can be changed later from the link's details (applies from their next open).

Each link can also have a **passcode**, an **allowed list** and **blocked list** of emails or domains, an **NDA** the viewer must accept, a **watermark** with the viewer's email, and an expiry date. Sharers get **alerts** (in-app bell plus optional desktop notifications) when someone opens, comes back, reads every page, downloads, or is blocked. Uploading a **new version** keeps every link working. Visits can be **exported to CSV**.

**Data rooms** put several library documents (in folders) behind one link. The viewer gets a room page and opens each document from it. Every document opened is tracked on its own (time, pages, read-through), and you see which documents in the room got attention. Rooms follow the same own / team / all rule as links; archiving a room disables its links.

**Features we did not find at DocSend, Papermark or HubSpot:** a warning before you share with a company a colleague already contacted; a live view of the exact page each person is reading; the best time to reach each viewer, in their time zone; follow-up tracking with a "hot leads nobody followed up" list for managers; a "back after N days" alert; and a list of people who haven't seen the latest version.

**Also included:** email alerts (instant, a daily summary, or off - each person chooses in *My alerts*); a **Companies** view that groups everyone from the same customer and flags when several reps are talking to them; **questions inside documents** (viewers ask about the page they're on, you answer in *Questions*, they see the answer in the document and by email); **Office file preview** (Word, PowerPoint, Excel converted to PDF with LibreOffice, so page tracking and watermarks work); an admin **audit log**; **branding** (name, colour, logo) on the viewer; viewer **location**; and **screenshot protection** on links that need it.

How this compares to DocSend, Papermark and HubSpot: [docs/competitor-comparison.md](docs/competitor-comparison.md).

## Working faster

- **Search everything:** press **Ctrl + K** (or **/**) anywhere to jump to a document, a viewer, a company, a share link, a data room or a page.
- **Share with many people:** in a document's **More** menu (or the Share window), paste one person per line (name, email, company). Everyone gets their own tracked link; copy them all, download a CSV, or copy a ready message per person.
- **Sent but not opened:** the dashboard lists links nobody has opened for 2+ days, with a **Copy reminder** button.
- **Print / PDF report:** the dashboard and every detail page have a print button that produces a clean, light report.
- **Upload many files at once:** drop up to 25 files on *Upload documents* (or use **Upload files** on a data room) and optionally put them straight into a data room folder.
- **Link presets:** save share settings (download, screenshots, watermark, expiry, NDA, allowed list…) as a preset and pick it next time. Admins can share presets with the whole company. Passcodes are never stored in a preset.
- **Data room folder access:** when sharing a data room, untick folders this person shouldn't see. You can change it later on the link's page; hidden documents can't be opened even by guessing their address, and an open viewer loses a folder the moment you hide it.
- **Click anything:** every table row and card opens its detail page: a viewer's own history, a teammate's or team's shares, a document, data room, company or link.

## Who sees what (same model as the CRM's own/team/all scopes)

| | Sales Person (own) | Manager (team) | Admin (all) |
|---|---|---|---|
| Document library | all company documents | all company documents | all company documents |
| Share links, viewers, time | only links **they** created | their own + **their team's** links | **every** link |
| Breakdown | — | "My team" by person | by team and by person |
| Users & teams | — | — | ✔ |

Example from the demo data: Rohan (Enterprise East), Sara (Enterprise East) and Aisha (Growth West) all share the **same** Product Brochure with different customers.

- Rohan sees only his own customers. Sara sees only hers.
- Daniel, who manages Enterprise East, sees Rohan's and Sara's links, but not Aisha's.
- Mei, who manages Growth West, sees Aisha's links, but not Rohan's or Sara's.
- Priya, the admin, sees everything, split by team and by person.

The server enforces this in every query (`src/analytics.js → scope()`), not just in the UI. A request for a link outside your scope returns 404, and no data crosses companies.

## Run it

Requires Node.js 22.13+ (it uses the built-in `node:sqlite`; no database server needed).

```bash
npm install
npm run seed     # demo workspace with the CRM's people and teams (wipes ./data)
npm run demo     # http://localhost:4000, with the CRM-style "pick a role" sign-in
npm start        # same, without demo sign-in (email + password only)
npm test         # end-to-end test of the own/team/all scoping
```

Demo sign-in, like the CRM demo, has no password check. Only use it with sample data. The demo accounts also have a password, which is in `scripts/seed.js`.

## Flow

1. **Document library** → upload (PDF previews best; images, video, audio and text also preview inline).
   The library shows cards with a first-page thumbnail, views / people / reading time / links, read-through and a 14-day views sparkline (numbers follow your own / team / all scope). Search, filter by type, sort (most viewed, best read-through, last viewed…) and switch between cards and a list; the browser remembers your choice. Dashboard stat cards show the change against the previous 7 days and a 14-day trend.
2. **Share** → recipient name, company, optional email. Options: ask the viewer for their email first, allow download, set an expiry date.
3. The customer opens `/v/<token>`. A view session starts, and the page pings the server every 10 s while it's visible.
4. **Insights / Share links / Viewing now** refresh every 5 s. **Details** on a link shows each viewer and every visit, with time on page and device.
5. **Disable** stops a link right away. Sales can disable their own links, managers their team's, and admins any link.

## Structure

```
src/db.js          SQLite schema (+ in-place migrations): organizations, teams, users, documents, document_versions,
                   share_links, view_sessions, view_pages (per-page seconds), notifications
src/auth.js        password hashing (scrypt), sessions, role middleware
src/analytics.js   all dashboard queries, every one scoped own/team/all
src/app.js         REST API + public viewer endpoints (+ optional demo sign-in)
public/app.html    CRM-style shell: sidebar, topbar, pages (static/app.js, static/app.css)
public/login.html  CRM-style sign-in with role cards
public/viewer.html customer-facing viewer + heartbeat tracker
scripts/seed.js    demo data mirroring the CRM sample workspace
test/              node:test end-to-end tests (scoping + competitive features)
docs/              competitor comparison
```

### Connecting to the CRM

The CRM demo currently keeps its data in the browser (localStorage). Tracking views from customers' devices needs a server, so this module runs as a small service next to the CRM:

- **Navigation:** add the sidebar items to the CRM: "Document insights / Document library / Share links / Viewing now". Label them My/Team/All by role, as here.
- **Users:** the module needs each user's `id`, `role` (`admin`/`manager`/`sales`), `teamId`, and which teams they manage. These match the CRM's `users` and `teams` (`teams[].managerId`). To use the CRM's login instead of this one, replace `requireAuth` in `src/auth.js` so it sets `req.user = { id, org_id, role, name, email, org_name }`.
- **API (signed in):** `GET /api/dashboard` · `GET/POST /api/documents` · `DELETE /api/documents/:id` · `GET/POST /api/links` · `GET /api/links/:id` · `POST /api/links/:id/revoke` · `GET/POST /api/users` (admin) · `GET/POST /api/teams`

### Tracking accuracy notes

- The file is served only to an open view session, so a view can't be skipped by fetching the file directly.
- The server never credits more seconds than really passed between pings (each ping is capped at 30 s).
- If a viewer closes the tab, the browser sends a final ping. If that ping is lost, they drop out of "viewing now" after 30 s anyway.
- Uploaded HTML/SVG/XML is served as plain text so it can't run scripts on your domain.

## Configuration (environment variables)

| Variable | What it does |
|---|---|
| `PORT` | Port to listen on (default 4000). |
| `DATA_DIR` | Where the database and uploaded files live (default `./data`). |
| `SMTP_URL` | Mail server for viewer email codes, e.g. `smtps://user:pass@smtp.example.com:465`. **Without it, codes are only printed in the server console** (fine for development, not for real customers). |
| `MAIL_FROM` | Sender shown on code emails, e.g. `Unifiedtree Documents <no-reply@yourcompany.com>`. |
| `COOKIE_SECURE=1` | Always send the sign-in cookie over HTTPS only. **Turn this on in production.** (Without it, the cookie is still HTTPS-only whenever the request came over HTTPS.) |
| `PUBLIC_URL` | Address of the dashboard, used for links inside alert and summary emails (e.g. `https://docs.yourcompany.com`). |
| `SHARE_BASE_URL` | Your own domain for share links (point it at this server), e.g. `https://docs.yourcompany.com`. |
| `DIGEST_HOUR` | Hour (server time, 0-23) after which daily summary emails go out. Default 8. |
| `SOFFICE_PATH` | Path to LibreOffice's `soffice` if it isn't found automatically. LibreOffice is needed to preview Word, PowerPoint and Excel files. |
| `TRUST_PROXY` | Set **only** when running behind a reverse proxy or load balancer, e.g. `1` (one hop). Otherwise leave it unset, or visitors could fake their IP address and get around the rate limits. |
| `DEMO_LOGIN=1` / `--demo` | Pick-a-role sign-in for the demo. In demo mode without `SMTP_URL`, the viewer also shows the email code on screen. Never use it with real data. |

### Protection against abuse

- **Reading time** counts only while the person is active: some mouse, keyboard, scroll or touch in the last 2 minutes, or a video playing. A tab left open doesn't count, and the person drops out of "Viewing now" until they move again.
- **Link passcodes**: 10 wrong tries per visitor address in 10 minutes, and 50 per link per hour from all addresses together. After that the link locks for everyone and the sharer gets an alert.
- **Staff sign-in**: 5 wrong passwords per account in 15 minutes (then even the right password waits), and 30 per address.
- **Email codes**: a 6-digit code emailed to the viewer, valid 10 minutes, 5 tries. They're on by default whenever a link has an allowed list. A verified browser skips the code for 30 days.
- **Public opens**: 20 per link per address in 10 minutes, and 300 per link per hour. Alerts are de-duplicated (one of each kind per viewer per 30 minutes) and capped at 10 per link per hour, followed by one "unusually many opens" alert.

- **File links** inside the viewer only work while that visit is open; they stop as soon as the visit ends, or 5 minutes after its last sign of life. Copying the file URL out of the page doesn't give lasting, untracked access.
- **Page counts** of PDFs are counted on the server when a file is uploaded (and again at startup), never taken from a viewer's browser.
- **People who leave**: an admin can deactivate them in *Users & teams*. Their sign-ins end at once, and their links and data rooms can be handed to a colleague (who then gets the alerts) or disabled.

These limits are kept in memory. If you run several server instances, move them to a shared store such as Redis (see `src/limits.js`).

## Integrations (admin › Integrations)

- **Webhooks**: signed JSON events pushed to your CRM's server, Zapier, Make or n8n: `view.opened`, `view.returned`, `view.reengaged`, `view.completed`, `document.downloaded`, `viewer.forwarded`, `viewer.blocked`, `link.locked`, `question.asked`, `question.answered`, `screenshot.attempt`, `link.created`, `link.revoked`. To verify a request, check `X-Unifiedtree-Signature: t=<unix>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>`. Failed deliveries are retried for about 9 hours, and every attempt is in the delivery log. Only public `https://` addresses are allowed.
- **Slack / Microsoft Teams**: each person can paste an incoming-webhook URL in *My alerts* to get their alerts in a channel.
- **REST API** at `/api/v1` with API keys (`Authorization: Bearer utk_…`). Keys are read-only, or "read + create links". Endpoints: `GET /documents`, `/links`, `/visits?since=`, `/viewers`, `/companies`, `/contacts/{email}/activity`, and `POST /links`. Results are paged with `?limit=&offset=`. Rate limit: 600 requests per 10 minutes per key. Each key sees what its owner can see.
- **CRM sync (HubSpot, Salesforce)**: document activity is written onto the contact's timeline: a **note** on the HubSpot contact, or a completed **Task** on the Salesforce Contact (or Lead). The person is the viewer's email (a forwarded open is logged on whoever opened it), or the email the link was sent to for anonymous opens. People who aren't in the CRM are skipped; nothing is created there. Pick which events to send (opened, came back, read every page, downloaded, asked a question, looks forwarded). Deliveries are queued and retried; the last 100 are listed with their result. A revoked token stops the sync and shows "Needs attention".
  - HubSpot: paste a private app token with the scopes `crm.objects.contacts.read` and `crm.objects.notes.write`.
  - Salesforce: create a connected app (OAuth scopes `api refresh_token`, callback `<PUBLIC_URL>/api/crm/salesforce/callback`), set `SALESFORCE_CLIENT_ID` / `SALESFORCE_CLIENT_SECRET` (and `SALESFORCE_LOGIN_URL=https://test.salesforce.com` for a sandbox), then click **Connect Salesforce**. Expired access is renewed automatically.
  - Tested against simulated HubSpot and Salesforce APIs (`test/crmsync.test.js`); not yet run against a live HubSpot or Salesforce account.
- **CRM contact widget**: `/embed/contact?org=&email=&exp=&sig=` shows a contact's document activity in an iframe on their CRM page. Your CRM's server signs the URL as `sig = HMAC-SHA256(embed_secret, "<org>|<email>|<exp>")`, so other contacts can't be looked up. Set `EMBED_ORIGINS` to the CRM's address so it is allowed to frame the widget.

## Single sign-on (admin › Single sign-on)

Two ways, same rules (email domains, "require SSO", admins keep a password):
- **OpenID Connect** (authorization code flow with PKCE and a nonce; the ID token is checked against the provider's published keys). Works with Microsoft Entra ID, Okta, Google Workspace, Auth0, Keycloak and others. Register the redirect URI `<PUBLIC_URL>/api/auth/sso/callback` at your provider.
- **SAML 2.0** (Entra ID, Okta, OneLogin, ADFS, Google Workspace, JumpCloud, PingOne…), using `@node-saml/node-saml`. ACS URL `<PUBLIC_URL>/api/auth/saml/acs`, entity ID and metadata `<PUBLIC_URL>/api/auth/saml/metadata/<company id>`, Name ID = email. Paste the provider's sign-in URL and signing certificate. Assertions must be signed by that certificate, addressed to this app, current, and answer a sign-in request this app sent (unsolicited or replayed responses are refused). `test/enterprise.test.js` signs real SAML responses and checks that tampered, wrongly signed, replayed and unsolicited ones are refused.

**Automatic user provisioning (SCIM 2.0)**: turn it on in *Single sign-on*, then give your identity provider the base URL `<PUBLIC_URL>/scim/v2` and the token (shown once, stored hashed). It creates people (`userName` = email, `roles` = admin/manager/sales, enterprise `department` = team), updates them, and deactivates them when they leave; their links keep working for customers and move to their team's manager. Supports `GET/POST /Users`, `GET/PUT/PATCH/DELETE /Users/{id}`, `filter=userName eq "…"` (and `externalId`, `emails`), paging, and `ServiceProviderConfig`. People created this way have no password and sign in with SSO.
- Only people already added in *Users & teams* can sign in, and the role stays as set here.
- "Require SSO" turns off passwords for those domains, **except for admins**, so a broken setup can't lock you out.

## Running in production

```bash
cp .env.example .env      # fill in PUBLIC_URL, SMTP_URL, COOKIE_SECURE=1, TRUST_PROXY, EMBED_ORIGINS
docker compose up -d      # includes LibreOffice for Word / PowerPoint / Excel previews
```

- **Health checks**: `GET /healthz` (the process is up) and `GET /readyz` (the database and storage are OK). The Docker image uses `/readyz` for its health check.
- **Monitoring**: `GET /metrics` (Prometheus format): requests and errors per route, time spent, requests over 1 s, viewers right now, report workers (busy / queued), database size, memory. Set `METRICS_TOKEN` and send `Authorization: Bearer <token>`; without a token it only answers the server itself.
- **Backups**: once a day the database is copied (`VACUUM INTO`) and new uploaded files are copied to `BACKUP_DIR`, keeping the newest 14 database copies. Each backup is then **opened on its own and checked** (SQLite integrity check, main tables readable, every document's file present); the result is logged, and a failed check is logged as an error. Put `BACKUP_DIR` on a different disk or a mounted cloud folder.
  - `npm run backup`: back up now (and verify).
  - `npm run backup:check`: check the newest backup without changing anything.
  - `npm run restore -- latest --yes` (server stopped): put the newest backup back. The current database is kept as `documents.db.before-restore-<time>`, so a restore can be undone. `test/restore.test.js` runs this whole drill: back up a running app, restore to an empty server, sign in, check files byte for byte, and catch missing files and corrupted backups.
- **Reports off the main thread**: dashboards and lists run on worker threads (`READ_WORKERS`, default CPU cores - 1, max 6), each with its own read-only connection. Link opens and viewer pings stay on the main thread and stay fast while big reports run. Identical requests arriving together are computed once and shared for 2 seconds; any change by staff starts fresh, so people always see their own changes straight away.
- **Database**: WAL mode, waits up to 5 s for a lock instead of failing, indexes for every hot lookup.
- **Running totals**: all-time numbers (views, reading time, downloads, read-through, distinct viewers) are kept per link and document in `link_stats` and `link_viewers`, so dashboards don't recount every visit. Database triggers update them on every insert, update and delete of a visit, so they stay exact whatever changes the data (the app, a script, a hand edit). They are built automatically on first start. `test/totals.test.js` compares every report, for every role and filter, against a full recount through inserts, reading, downloads, deletes and link hand-overs.
  - `npm run totals:check`: recount every visit and compare with the totals (changes nothing).
  - `npm run totals:rebuild`: recompute them (safe while running; only needed after editing the database by hand).
  - "Last 14 days" charts and trends read only the recent visits of each link (one index), and "viewing now" reads only active visits.
- **Logs**: every response carries an `X-Request-Id`. Set `LOG_REQUESTS=1` for one JSON line per request (query strings are never logged, because viewer URLs carry keys). Errors are logged as JSON with their request id.
- **Crashes and shutdown**: on `SIGTERM` the app stops taking requests, finishes the running ones, checkpoints and closes the database. An unexpected crash is logged and the process exits, so Docker (`restart: unless-stopped`) starts a fresh one. Keep-alive timeouts are set above typical load balancer idle timeouts (no random 502s).
- **Housekeeping**: expired sign-ins, codes and SSO handshakes, and webhook logs older than 30 days, are removed hourly.
- **Docker check**: `npm run docker:smoke` builds the image and tests it end to end: healthy start, non-root user, LibreOffice present, sign-up → upload → share → customer opens → counted, backup and check inside the container, restart with data intact, clean stop. `.github/workflows/ci.yml` runs the tests, a dependency audit and this Docker check on every push.

### Load test (`npm run loadtest`)

Runs the real server in its own process on a throw-away folder, adds 20 reps, 200 links and 50,000 past visits, then for 30 s has 300 people reading at once (pinging every 10 s) while every rep keeps the dashboard open. Measured on a 12-core Windows laptop, with the load generator on the same machine, November 2026:

| Request | p50 | p95 | Errors |
|---|---|---|---|
| Customer opens a link | 14 ms | 27 ms | 0 |
| Viewer ping (every 10 s per reader) | 19 ms | 22 ms | 0 |
| Rep's dashboard | 63 ms | 362 ms | 0 |
| Rep's documents / links lists | 22 ms | 115 ms | 0 |
| Admin's whole-company dashboard (50,000 visits) | 0.62 s | 1.0 s | 0 |
| Admin's "people who viewed" list (all 3,000 viewers) | 1.4 s | 2.4 s | 0 |

With no other load, dashboards take about 25 ms for a sales rep, 134 ms for a manager and 454 ms for an admin over 50,000 visits (before the running totals: 91 ms, 541 ms and 2.6 s).

- **Scale**: one server (SQLite database, in-memory rate limits). Comfortable for a company's sales team: hundreds of people reading at once and tens of thousands of past visits, with every dashboard under a second. The slowest page is the admin's all-time "people who viewed" list (about 1.4 s at 3,000 viewers under load), which still recounts visits. For several servers behind a load balancer, the next step is Postgres plus Redis.
