# Unifiedtree Documents vs. competitors

Compared against the best-known document-tracking tools: **DocSend** (Dropbox), **Papermark**, and **HubSpot Documents** (Sales Hub). Competitor features come from their public product and help pages (November 2026). Plans and pricing change often, so check a competitor's site before quoting it to customers.

✔ = has it · ◐ = partly / higher plans only · ✖ = doesn't have it · ? = not found in their public docs (may exist)

## Feature comparison

| Feature | DocSend | Papermark | HubSpot Docs | **Unifiedtree (before)** | **Unifiedtree (now)** |
|---|---|---|---|---|---|
| **Tracking** | | | | | |
| Views, unique viewers, time spent | ✔ | ✔ | ✔ | ✔ | ✔ |
| Who is viewing **right now** (live) | ? | ? | ? | ✔ | ✔ |
| Page-by-page time | ✔ | ✔ | ◐ | ✖ | **✔ added** |
| Completion / read-through % | ✔ | ✔ | ✖ | ✖ | **✔ added** |
| Drop-off (where people stop reading) | ✔ | ◐ | ✖ | ✖ | **✔ added** |
| Download tracking | ✔ | ✔ | ✖ | ✖ | **✔ added** |
| Engagement score / who to follow up | ◐ | ? | ? | ✖ | **✔ added** |
| "Forwarded" detection | ? | ? | ✖ | ✖ | **✔ added** |
| CSV export | ✔ | ✔ | ✔ | ✖ | **✔ added** |
| **Access control** | | | | | |
| Require email | ✔ | ✔ | ✔ | ✔ | ✔ |
| Passcode | ✔ | ✔ | ✖ | ✖ | **✔ added** (rate-limited) |
| Allowed list (emails / domains) | ✔ | ◐ | ✖ | ✖ | **✔ added** |
| Blocked list | ? | ◐ | ✖ | ✖ | **✔ added** |
| Expiry date / disable link | ✔ | ✔ | ◐ | ✔ | ✔ |
| Download on/off | ✔ | ✔ | ✔ | ✔ | ✔ |
| NDA / terms before viewing | ✔ | ◐ | ✖ | ✖ | **✔ added** |
| Dynamic watermark (viewer email + date) | ◐ | ◐ | ✖ | ✖ | **✔ added** |
| Email verification by one-time code | ✔ | ✔ | ✖ | ✖ | **✔ added** (on by default with an allowed list) |
| **Alerts** | | | | | |
| Alert the sharer on open | ✔ | ✔ | ✔ | ✖ | **✔ added** (in-app + desktop) |
| Alerts for return visit / finished / download / blocked | ◐ | ◐ | ✖ | ✖ | **✔ added** |
| Email alerts | ✔ | ✔ | ✔ | ✖ | **✔ added** (instant, daily summary, or off - per person) |
| **Documents** | | | | | |
| Replace file, keep the same links (versions) | ✔ | ✔ | ✖ | ✖ | **✔ added** |
| Stats per version | ✔ | ✖ | ✖ | ✖ | **✔ added** |
| Data rooms (many files, one link) | ✔ | ✔ | ✖ | ✖ | **✔ added** (folders, per-document tracking, team scoping) |
| Branding on the viewer (name, colour, logo) | ✔ | ✔ | ✖ | ✖ | **✔ added** |
| Custom domain for share links | ✔ | ✔ | ✖ | ✖ | **✔ added** (point a domain at the server + `SHARE_BASE_URL`) |
| Preview Word / PowerPoint / Excel | ✔ | ✔ | ◐ | ✖ | **✔ added** (converted to PDF with LibreOffice; page tracking works) |
| Questions inside documents (Q&A) | ✔ | ✔ | ✖ | ✖ | **✔ added** (tied to the page, on every link, answer emailed back) |
| Company view (everyone from one customer) | ✔ | ? | ◐ | ✖ | **✔ added** (+ "several reps talking to them" flag) |
| Viewer location | ? | ✔ | ✖ | ✖ | **✔ added** (from your CDN's headers, or approximate from time zone - no IP sent to third parties) |
| Screenshot protection | ? | ✔ | ✖ | ✖ | **✔ added** (deterrent: blur off-focus, no print/select, attempts reported) |
| Audit log | ◐ | ◐ | ◐ | ✖ | **✔ added** (admins; filter, CSV export) |
| Single sign-on (OpenID Connect) | ◐ | ◐ | ✔ | ✖ | **✔ added** (Entra ID, Okta, Google; optional "require SSO") |
| Webhooks / REST API / Slack & Teams | ✔ | ◐ | ✔ | ✖ | **✔ added** |
| Native Salesforce / HubSpot app | ✔ | ✖ | ✔ | ✖ | ✖ (use webhooks + API, or the CRM widget) |
| **Team & CRM** | | | | | |
| Built into the CRM (contacts, companies) | ✖ | ✖ | ✔ | ✔ | ✔ |
| Manager sees only their team's shares | ✖ | ✖ | ◐ | ✔ | ✔ |
| Per-team and per-person breakdown | ✖ | ✖ | ◐ | ✔ | ✔ |

## Where Unifiedtree is now ahead (or at least not behind)

1. **Live "viewing now"**, down to which page the reader is on and how long they have been reading. We found no live view like this in their public docs.
2. **Own / team / all visibility** built in. Sales see their own shares, managers see their team's, admins see everything. Competitors offer workspace-wide or per-user views, not this hierarchy.
3. **Who to follow up**: a ranked list of the most engaged viewers, scored on how much they read, for how long, return visits and recency.
4. **Allowed + blocked lists, NDA, passcode and watermark on every plan**. Competitors keep several of these for higher tiers.
5. **Data rooms that follow the CRM hierarchy**: a manager sees their team's rooms and who opened which document in them; room views also count in each document's own stats.
6. **Forwarded-link detection**: if the person who opens a link isn't the one it was sent to, the sharer is told right away.


## Features we did not find at any of them (added November 2026)

Checked against DocSend, Papermark and HubSpot Documents' public product and help pages. "Not found" means we could not find it in their docs, not proof it doesn't exist.

| Feature | What it does | Why it matters here |
|---|---|---|
| **Warning before you send** | While typing the recipient's email or company in the share form, you see if a colleague already shared with that company: who, what, when, and whether it was opened. It shows only that, never viewer details or time spent, so it doesn't break own/team privacy. | Several reps share the same documents. This stops a customer hearing from two people, and gets colleagues talking before the second send. Competitors only spot this *after* the fact, when a second person opens. |
| **Live page follow-along** | "Viewing now" shows the exact page each person is reading ("Page 3 of 12"), updated within ~3 seconds of them scrolling. | You can call while they're on the pricing page, or join the conversation at the right moment. |
| **Best time to reach** | For each viewer, the days and the 2-hour window they usually read in, in **their own time zone** (taken from their browser). | It tells you *when* to call, not just *who* to call. |
| **Follow-up tracking + "nobody followed up"** | Log a follow-up with one click. Managers and admins see hot leads (high engagement, quiet for a day or more) that nobody on the team has followed up. | It uses the CRM hierarchy: managers see dropped balls across their team, not just activity. |
| **"Back after N days" alert** | A separate alert when someone returns after 7+ days away, instead of a routine "came back". | That's the moment a stalled deal warms up again. |
| **Haven't seen the latest version** | After you upload a new version, the document shows who only ever read an older one, with "copy their emails" and "log follow-up". | DocSend reports *version performance*. This turns it into a to-do list of people to update. |

Tested in `test/unique.test.js`.

## Ratings (out of 5, updated 23 November 2026)

My judgment, based on the feature comparison above and the checks below. Items marked * rely on general knowledge of the competitors that I didn't re-check. Overall = average of the 11 areas.

| Area | Ours (before this round) | **Ours (now)** | DocSend | Papermark | HubSpot Docs | What changed for us |
|---|---|---|---|---|---|---|
| Tracking & analytics | 5 | **5** | 4.5 | 4 | 3 | |
| Access control & security | 4.5 | **4.5** | 5 | 4.5 | 2 | Folder-level access per data room link, enforced on the server. Screenshot blocking is still a deterrent only |
| Alerts & follow-up | 5 | **5** | 4 | 3.5 | 4 | Alerts now carry the real viewer's email (forwarded opens are attributed to whoever opened them) |
| Team & CRM fit | 4.5 | **4.5** | 3.5 | 2.5 | 5 | |
| Data rooms | 4 | **4.5** | 4.5 | 5 | 1 | Per-link folder access (editable after sending), bulk upload straight into a folder. Not yet: per-document download rules inside a room |
| Files & viewer | 4 | **4** | 4.5* | 4* | 4* | No change (Office preview needs LibreOffice; untested outside Docker) |
| Integrations | 3.5 | **4** | 4.5 | 3 | 5 | HubSpot notes and Salesforce tasks on the contact's timeline, with retries and a delivery log. Tested against simulated APIs only, not a live HubSpot/Salesforce account; no app inside the CRM's own screens |
| Admin & enterprise | 4 | **4.5** | 4.5* | 4* | 4.5* | SAML 2.0 sign-in (signed, audience-checked, replay-protected) and SCIM 2.0 provisioning, both tested end to end |
| Production readiness | 4 | **4** | 5 | 4.5 | 5 | No change: one server + SQLite, Docker image not yet run on a machine with Docker |
| Value for money | 5 | **5** | 2.5 | 4 | 3 | |
| Ease of use & UI | 4.5 | **4.5** | 4.5* | 4.5* | 4* | Link presets (company-wide or personal), drag-and-drop multi-file upload |
| **Overall** | 4.4 (4.36) | **4.5 (4.50)** | 4.3 (4.27) | 4.0 (3.95) | 3.7 (3.68) | |

**Bottom line:** 4.5 against DocSend's 4.3, Papermark's 4.0 and HubSpot Documents' 3.7. The gaps closed this round were enterprise sign-in (SAML + SCIM), data room permissions and CRM sync. What still keeps it below 5 is not features but proof and infrastructure: a Docker run on real hardware, a live HubSpot/Salesforce check, and a multi-server database.

### What would move the score now

| Step | Area it lifts | Likely gain | Who |
|---|---|---|---|
| Run `npm run docker:smoke` on a machine with Docker | Production readiness 4 → 4.5 | +0.05 | You (needs Docker installed) |
| Connect a HubSpot and a Salesforce sandbox and watch activity arrive | Integrations 4 → 4.5 | +0.05 | You (needs the accounts) |
| Per-document download / print rules inside a data room | Data rooms 4.5 → 5 | +0.05 | Can be built here |
| Postgres + Redis for several servers behind a load balancer | Production readiness 4.5 → 5 | +0.05 | A larger project; needs a Postgres server to test against |
| Office preview checked inside the Docker image | Files & viewer 4 → 4.5 | +0.05 | Comes with the Docker run |

### Done this round
- ~~Data room folder permissions + bulk upload~~ (`test/rooms-plus.test.js`)
- ~~Saved link presets~~ (`test/rooms-plus.test.js`)
- ~~SAML + SCIM~~ (`test/enterprise.test.js`)
- ~~Native HubSpot / Salesforce sync~~ (`test/crmsync.test.js`, simulated APIs)
- ~~Pre-computed totals~~, ~~load test, verified backups + restore drill, worker threads, monitoring~~ (earlier rounds)

## Added in the latest round (23 Nov 2026), checked against competitors

| Feature | DocSend | Papermark | HubSpot Docs | Here |
|---|---|---|---|---|
| Search everything (Ctrl+K): documents, viewers, companies, links, rooms, pages | ? | ? | ◐* (HubSpot-wide search) | ✔ |
| Bulk share: one tracked link per person from a pasted list, CSV + ready messages | ◐ mail-merge / campaign links for mass outreach; no per-recipient bulk tool found | ◐ duplicate a link one at a time; link presets | ? | ✔ |
| "Sent but not opened" list with a ready reminder | ? | ? | ? | ✔ |
| Printable / PDF report of any page | ◐ CSV export of visitors (Standard plan and up); no PDF report found | ? | ? | ✔ |
| Every row and card opens its detail page | ◐* | ◐* | ◐* | ✔ |
| Viewer names carried across links | ? | ? | ✔* (CRM contacts) | ✔ |

Sources checked on 23 Nov 2026: [DocSend mail merge links](https://help.dropbox.com/integrations/dropbox-docsend-mail-merge-links), [DocSend campaign links](https://help.dropbox.com/integrations/dropbox-docsend-campaign-links), [DocSend export visitor data](https://help.dropbox.com/organize/dropbox-docsend-export-visitor-data), [Papermark: duplicate a link](https://www.papermark.com/help/article/duplicate-link-properties), [Papermark changelog](https://papermark.com/changelog). "?" means not found in their public docs, not proof it's missing.

## Not built yet (suggested next steps)

| Feature | Why it isn't in yet |
|---|---|
| SCIM user provisioning, SAML | SSO is in (OpenID Connect); automatic user creation/removal from the identity provider is not. |
| Several servers behind a load balancer | Needs Postgres + Redis instead of SQLite + in-memory limits. |
| SOC 2 / security certification | An audit of your company's processes, not something code alone provides. |
| Data room folder permissions, bulk upload | Room-level access is per link today. |
| Two-way CRM sync | The Unifiedtree CRM demo keeps its data in the browser; syncing needs the CRM's own backend/API. |
| Precise IP location | Optional: a MaxMind GeoLite2 database or your CDN's geo headers (already supported). |
| E-signature | A different product category (PandaDoc / DocuSign territory). |

## How the new features work (short)

- **Page-by-page**: the viewer draws PDFs page by page with PDF.js (served from our own server, patched version 4.10.38). It counts the seconds each page is actually on screen while the tab is visible, and sends them every 10 s. The server never credits more time than really passed.
- **Completion** = pages seen ÷ total pages, per visit. **Engagement score** (0–100) = 35% read-through + 25% time + 20% return visits + 20% recency (+5 if downloaded).
- **Alerts** go to the person who created the link (it can be switched off per link). They appear in the bell, and as desktop notifications if the user allows them.
- **Versions**: uploading a new file keeps every link working. Earlier files are kept, and each visit records which version was open.
- **Passcode**: stored hashed (scrypt), never returned by the API. 10 wrong tries per link and IP in 10 minutes locks it for 10 minutes.
