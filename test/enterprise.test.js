// SAML single sign-on and SCIM user provisioning.
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const zlib = require('node:zlib');
const crypto = require('node:crypto');
const { SignedXml } = require('xml-crypto');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');

const KEY = fs.readFileSync(path.join(__dirname, 'fixtures', 'saml-idp-test.key'), 'utf8');
const CERT = fs.readFileSync(path.join(__dirname, 'fixtures', 'saml-idp-test.crt'), 'utf8');
let server, base;
const api = async (method, url, { token, body, cookie, scim } = {}) => {
  const headers = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (cookie) headers.cookie = cookie;
  if (body) headers['content-type'] = scim ? 'application/scim+json' : 'application/json';
  const r = await fetch(base + url, { method, headers, body: body && JSON.stringify(body), redirect: 'manual' });
  const text = await r.text();
  let json; try { json = JSON.parse(text); } catch { json = text; }
  return { status: r.status, json, headers: r.headers };
};
const PW = 'test-pass-123';
test.before(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'docs-ent-'));
  const app = createApp({ db: openDb(':memory:'), uploadDir: path.join(dir, 'uploads') });
  await new Promise((ok) => { server = app.listen(0, ok); });
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => { server.closeAllConnections(); server.close(); });

function samlResponse({ requestId, email, entityId, acs, key = KEY, tamperTo }) {
  const now = new Date(), later = new Date(Date.now() + 5 * 60_000), before = new Date(Date.now() - 60_000);
  const xml = `<samlp:Response xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="_r${crypto.randomUUID()}" Version="2.0" IssueInstant="${now.toISOString()}" Destination="${acs}" InResponseTo="${requestId}">`
    + '<saml:Issuer>https://idp.test</saml:Issuer><samlp:Status><samlp:StatusCode Value="urn:oasis:names:tc:SAML:2.0:status:Success"/></samlp:Status>'
    + `<saml:Assertion ID="_a${crypto.randomUUID()}" Version="2.0" IssueInstant="${now.toISOString()}"><saml:Issuer>https://idp.test</saml:Issuer>`
    + `<saml:Subject><saml:NameID Format="urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress">${email}</saml:NameID>`
    + `<saml:SubjectConfirmation Method="urn:oasis:names:tc:SAML:2.0:cm:bearer"><saml:SubjectConfirmationData InResponseTo="${requestId}" NotOnOrAfter="${later.toISOString()}" Recipient="${acs}"/></saml:SubjectConfirmation></saml:Subject>`
    + `<saml:Conditions NotBefore="${before.toISOString()}" NotOnOrAfter="${later.toISOString()}"><saml:AudienceRestriction><saml:Audience>${entityId}</saml:Audience></saml:AudienceRestriction></saml:Conditions>`
    + `<saml:AuthnStatement AuthnInstant="${now.toISOString()}" SessionIndex="_s1"><saml:AuthnContext><saml:AuthnContextClassRef>urn:oasis:names:tc:SAML:2.0:ac:classes:PasswordProtectedTransport</saml:AuthnContextClassRef></saml:AuthnContext></saml:AuthnStatement>`
    + '</saml:Assertion></samlp:Response>';
  const sig = new SignedXml({ privateKey: key, publicCert: CERT, signatureAlgorithm: 'http://www.w3.org/2001/04/xmldsig-more#rsa-sha256', canonicalizationAlgorithm: 'http://www.w3.org/2001/10/xml-exc-c14n#' });
  sig.addReference({ xpath: "//*[local-name(.)='Assertion']", transforms: ['http://www.w3.org/2000/09/xmldsig#enveloped-signature', 'http://www.w3.org/2001/10/xml-exc-c14n#'], digestAlgorithm: 'http://www.w3.org/2001/04/xmlenc#sha256' });
  sig.computeSignature(xml, { location: { reference: "//*[local-name(.)='Assertion']/*[local-name(.)='Issuer']", action: 'after' } });
  let signed = sig.getSignedXml();
  if (tamperTo) signed = signed.replace(`>${email}</saml:NameID>`, `>${tamperTo}</saml:NameID>`);
  return Buffer.from(signed).toString('base64');
}
async function startSaml(mail) {
  const url = new URL((await api('POST', '/api/auth/sso/start', { body: { email: mail } })).json.url);
  const request = zlib.inflateRawSync(Buffer.from(url.searchParams.get('SAMLRequest'), 'base64')).toString();
  return { url, requestId: /ID="([^"]+)"/.exec(request)[1], relay: url.searchParams.get('RelayState'), request };
}
const postAcs = (SAMLResponse, RelayState) => fetch(`${base}/api/auth/saml/acs`, {
  method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ SAMLResponse, RelayState }),
});

test('SAML: signed answers to our own requests sign people in; everything else is refused', async () => {
  const admin = (await api('POST', '/api/auth/register-org', { body: { orgName: 'Acme', name: 'Priya', email: 'priya@acme.test', password: PW } })).json.token;
  await api('POST', '/api/users', { token: admin, body: { name: 'Alice', email: 'alice@acme.test', role: 'sales', password: PW } });
  assert.equal((await api('PUT', '/api/org/saml', { token: admin, body: { entryPoint: 'https://idp.test/sso', idpCert: 'not a cert', domains: 'acme.test' } })).status, 400);
  const pem = CERT.replace(/-----[^-]+-----|\s/g, ''); // providers often show just the base64 body
  assert.equal((await api('PUT', '/api/org/saml', { token: admin, body: { entryPoint: 'https://idp.test/sso', idpCert: pem, idpIssuer: 'https://idp.test', domains: 'acme.test' } })).status, 200);
  const info = (await api('GET', '/api/org/sso', { token: admin })).json.saml;
  assert.equal(info.configured, true);
  assert.match(info.cert.subject, /Test IdP/);
  assert.equal((await api('GET', '/api/auth/sso/check?email=alice@acme.test')).json.sso, true);
  const meta = await api('GET', new URL(info.metadataUrl).pathname);
  assert.match(meta.json, /EntityDescriptor[\s\S]*AssertionConsumerService/);

  // A proper sign-in.
  const s = await startSaml('alice@acme.test');
  assert.equal(s.url.origin + s.url.pathname, 'https://idp.test/sso');
  assert.match(s.request, new RegExp(`<saml:Issuer[^>]*>${info.entityId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}<`));
  const good = samlResponse({ requestId: s.requestId, email: 'alice@acme.test', entityId: info.entityId, acs: info.acsUrl });
  const r = await postAcs(good, s.relay);
  assert.equal(r.status, 302);
  assert.equal(r.headers.get('location'), '/app');
  const cookie = r.headers.get('set-cookie').split(';')[0];
  assert.equal((await api('GET', '/api/me', { cookie })).json.email, 'alice@acme.test');

  // Replaying the same answer is refused (each request can be answered once).
  const replay = await postAcs(good, s.relay);
  assert.match(replay.headers.get('location'), /^\/login\?sso_error=/);
  // Changing the email after signing breaks the signature.
  const s2 = await startSaml('alice@acme.test');
  const tampered = await postAcs(samlResponse({ requestId: s2.requestId, email: 'alice@acme.test', entityId: info.entityId, acs: info.acsUrl, tamperTo: 'priya@acme.test' }), s2.relay);
  assert.match(tampered.headers.get('location'), /^\/login\?sso_error=/);
  // Signed with another key.
  const other = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' });
  const s3 = await startSaml('alice@acme.test');
  const forged = await postAcs(samlResponse({ requestId: s3.requestId, email: 'alice@acme.test', entityId: info.entityId, acs: info.acsUrl, key: other }), s3.relay);
  assert.match(forged.headers.get('location'), /^\/login\?sso_error=/);
  // An answer to a request we never sent (unsolicited).
  const unsolicited = await postAcs(samlResponse({ requestId: '_made_up', email: 'alice@acme.test', entityId: info.entityId, acs: info.acsUrl }), s3.relay);
  assert.match(unsolicited.headers.get('location'), /^\/login\?sso_error=/);
  // A properly signed answer for someone who has no account here.
  const s4 = await startSaml('alice@acme.test');
  const stranger = await postAcs(samlResponse({ requestId: s4.requestId, email: 'mallory@acme.test', entityId: info.entityId, acs: info.acsUrl }), s4.relay);
  assert.match(decodeURIComponent(stranger.headers.get('location')), /doesn't have an account/);

  // Turning SAML off keeps nobody locked out of the password page.
  assert.equal((await api('PUT', '/api/org/saml', { token: admin, body: { entryPoint: '' } })).status, 200);
  assert.equal((await api('GET', '/api/auth/sso/check?email=alice@acme.test')).json.sso, false);
});

test('SCIM: the identity provider creates, finds, updates and deactivates people', async () => {
  const admin = (await api('POST', '/api/auth/register-org', { body: { orgName: 'Beta', name: 'Ben', email: 'ben@beta.test', password: PW } })).json.token;
  const other = (await api('POST', '/api/auth/register-org', { body: { orgName: 'Gamma', name: 'Gil', email: 'gil@gamma.test', password: PW } })).json.token;
  assert.equal((await api('GET', '/scim/v2/Users')).status, 401);
  assert.equal((await api('GET', '/scim/v2/Users', { token: 'scim_wrong' })).status, 401);
  const tok = (await api('POST', '/api/org/scim-token', { token: admin })).json.token;
  const tok2 = (await api('POST', '/api/org/scim-token', { token: other })).json.token;
  assert.equal((await api('GET', '/api/org/sso', { token: admin })).json.scim.enabled, true);
  const scim = (method, url, body, t = tok) => api(method, `/scim/v2${url}`, { token: t, body, scim: true });
  assert.equal((await scim('GET', '/ServiceProviderConfig')).json.patch.supported, true);

  // Create a manager in "East" (team created), then a sales person in East.
  const ENT = 'urn:ietf:params:scim:schemas:extension:enterprise:2.0:User';
  const mgr = await scim('POST', '/Users', { schemas: ['urn:ietf:params:scim:schemas:core:2.0:User'], userName: 'Maya@beta.test', name: { givenName: 'Maya', familyName: 'Lind' }, roles: [{ value: 'manager', primary: true }], [ENT]: { department: 'East' }, active: true, externalId: 'idp-1' });
  assert.equal(mgr.status, 201);
  assert.deepEqual([mgr.json.userName, mgr.json.displayName, mgr.json.roles[0].value, mgr.json[ENT].department], ['maya@beta.test', 'Maya Lind', 'manager', 'East']);
  const rep = (await scim('POST', '/Users', { userName: 'sam@beta.test', displayName: 'Sam Ray', [ENT]: { department: 'east' } })).json;
  assert.equal(rep.roles[0].value, 'sales');
  assert.equal((await scim('POST', '/Users', { userName: 'sam@beta.test' })).status, 409);
  assert.equal((await scim('POST', '/Users', { userName: 'not-an-email' })).status, 400);
  // The admin makes Maya the team's manager in the app (teams are managed here).
  const team = (await api('GET', '/api/teams', { token: admin })).json.find((t) => t.name === 'East');
  assert.equal(team.members, 2);

  // Find, the way Entra and Okta check before creating.
  assert.equal((await scim('GET', '/Users?filter=userName eq "SAM@beta.test"')).json.totalResults, 1);
  assert.equal((await scim('GET', '/Users?filter=externalId eq "idp-1"')).json.Resources[0].userName, 'maya@beta.test');
  assert.equal((await scim('GET', '/Users?filter=displayName co "x"')).status, 400);
  assert.equal((await scim('GET', '/Users?startIndex=1&count=2')).json.Resources.length, 2);
  // Another company's token sees none of them.
  assert.equal((await scim('GET', '/Users?filter=userName eq "sam@beta.test"', null, tok2)).json.totalResults, 0);
  assert.equal((await scim('GET', `/Users/${rep.id}`, null, tok2)).status, 404);

  // SCIM-created people have no password: they sign in with SSO only.
  assert.equal((await api('POST', '/api/auth/login', { body: { email: 'sam@beta.test', password: '!scim' } })).status, 401);

  // Updates: Okta-style PATCH with a path, Entra-style PATCH with a value object, and PUT.
  const p1 = await scim('PATCH', `/Users/${rep.id}`, { schemas: ['urn:ietf:params:scim:api:messages:2.0:PatchOp'], Operations: [{ op: 'replace', path: 'name.givenName', value: 'Samuel' }] });
  assert.equal(p1.json.displayName, 'Samuel Ray');
  const p2 = await scim('PATCH', `/Users/${rep.id}`, { Operations: [{ op: 'Replace', value: { title: 'Account Executive' } }] });
  assert.equal(p2.json.title, 'Account Executive');

  // Deactivate Sam the way Entra does it ("False" sent as text), then bring him back with PUT.
  const usersBefore = (await api('GET', '/api/users', { token: admin })).json;
  assert.ok(usersBefore.find((u) => u.email === 'sam@beta.test').active);
  const off = await scim('PATCH', `/Users/${rep.id}`, { Operations: [{ op: 'Replace', path: 'active', value: 'False' }] });
  assert.equal(off.json.active, false);
  assert.equal((await api('GET', '/api/users', { token: admin })).json.find((u) => u.email === 'sam@beta.test').active, 0);
  const on = await scim('PUT', `/Users/${rep.id}`, { userName: 'sam@beta.test', displayName: 'Samuel Ray', active: true });
  assert.equal(on.json.active, true);
  assert.equal((await scim('DELETE', `/Users/${rep.id}`)).status, 204);
  assert.equal((await scim('GET', `/Users/${rep.id}`)).json.active, false);

  // The last admin can't be removed by the identity provider.
  const adminId = (await scim('GET', '/Users?filter=userName eq "ben@beta.test"')).json.Resources[0].id;
  assert.equal((await scim('DELETE', `/Users/${adminId}`)).status, 400);
  // Revoking the token cuts the identity provider off.
  await api('DELETE', '/api/org/scim-token', { token: admin });
  assert.equal((await scim('GET', '/Users')).status, 401);
});

test('SCIM deactivation hands links to the team manager', async () => {
  const admin = (await api('POST', '/api/auth/register-org', { body: { orgName: 'Delta', name: 'Dee', email: 'dee@delta.test', password: PW } })).json.token;
  const teamId = (await api('POST', '/api/teams', { token: admin, body: { name: 'North' } })).json.id;
  await api('POST', '/api/users', { token: admin, body: { name: 'Nora', email: 'nora@delta.test', role: 'manager', teamId, password: PW } });
  await api('POST', '/api/users', { token: admin, body: { name: 'Nick', email: 'nick@delta.test', role: 'sales', teamId, password: PW } });
  const nick = (await api('POST', '/api/auth/login', { body: { email: 'nick@delta.test', password: PW } })).json.token;
  const form = new FormData();
  form.append('title', 'Deck'); form.append('file', new Blob(['%PDF-1.4 x'], { type: 'application/pdf' }), 'd.pdf');
  const docId = (await fetch(`${base}/api/documents`, { method: 'POST', headers: { authorization: `Bearer ${admin}` }, body: form }).then((r) => r.json())).id;
  const link = (await api('POST', '/api/links', { token: nick, body: { documentId: docId, label: 'Customer' } })).json;
  const tok = (await api('POST', '/api/org/scim-token', { token: admin })).json.token;
  const id = (await api('GET', '/scim/v2/Users?filter=userName eq "nick@delta.test"', { token: tok })).json.Resources[0].id;
  assert.equal((await api('DELETE', `/scim/v2/Users/${id}`, { token: tok })).status, 204);
  const l = (await api('GET', `/api/links/${link.id}`, { token: admin })).json.link;
  assert.equal(l.created_by_name, 'Nora');                       // handed over
  assert.equal(l.revoked_at, null);                               // still working for the customer
  assert.equal((await api('GET', `/api/public/links/${link.token}`)).status, 200);
  assert.equal((await api('GET', '/api/me', { token: nick })).status, 401); // signed out everywhere
});
