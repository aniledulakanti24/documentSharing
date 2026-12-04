// Single sign-on with OpenID Connect (authorization code flow + PKCE).
// Works with Microsoft Entra ID, Okta, Google Workspace, Auth0, Keycloak, OneLogin...
//
// Setup (admin › Single sign-on):
//   Issuer URL      e.g. https://login.microsoftonline.com/<tenant-id>/v2.0
//                        https://<your-okta-domain>/oauth2/default
//                        https://accounts.google.com
//   Client ID / secret from the app you register at the identity provider
//   Redirect URI to register there:  <PUBLIC_URL>/api/auth/sso/callback
//
// Only people who already exist (and are active) in the workspace can sign in this way; the
// identity provider proves the email address, this app still decides the role and team.
const crypto = require('node:crypto');

const b64url = (buf) => Buffer.from(buf).toString('base64url');
const STATE_TTL = 10 * 60_000;

function createSso({ db, fetchImpl = fetch }) {
  const discoveryCache = new Map(); // issuer -> { at, doc }
  const jwksCache = new Map();      // jwks_uri -> remote JWKS
  let jose;
  const loadJose = async () => (jose ||= await import('jose'));

  async function discover(issuer) {
    const hit = discoveryCache.get(issuer);
    if (hit && Date.now() - hit.at < 3600_000) return hit.doc;
    const r = await fetchImpl(`${issuer.replace(/\/$/, '')}/.well-known/openid-configuration`);
    if (!r.ok) throw new Error(`Could not read the identity provider's settings (HTTP ${r.status})`);
    const doc = await r.json();
    if (!doc.authorization_endpoint || !doc.token_endpoint || !doc.jwks_uri) throw new Error('The identity provider settings are incomplete');
    discoveryCache.set(issuer, { at: Date.now(), doc });
    return doc;
  }

  const config = (orgId) => db.prepare('SELECT id, sso_issuer, sso_client_id, sso_client_secret, sso_domains, sso_enforced, saml_entry_point, saml_idp_cert FROM organizations WHERE id = ?').get(orgId);
  const domainsOf = (o) => String(o.sso_domains || '').split(/[\s,;]+/).map((d) => d.trim().toLowerCase().replace(/^@/, '')).filter(Boolean);
  const oidcConfigured = (o) => !!(o && o.sso_issuer && o.sso_client_id && o.sso_client_secret);
  const configured = (o) => oidcConfigured(o) || !!(o && o.saml_entry_point && o.saml_idp_cert); // OIDC or SAML

  // Which organization signs this email in with SSO? (by the user's own org + its SSO domains)
  function orgForEmail(email) {
    const mail = String(email || '').trim().toLowerCase();
    const domain = mail.split('@')[1];
    if (!domain) return null;
    const u = db.prepare('SELECT org_id FROM users WHERE email = ? AND active = 1').get(mail);
    if (!u) return null;
    const o = config(u.org_id);
    return configured(o) && domainsOf(o).includes(domain) ? o : null;
  }

  // Must this user sign in with SSO (password sign-in refused)? Admins keep a password as a break-glass.
  function passwordBlocked(user) {
    if (!user || user.role === 'admin') return false;
    const o = config(user.org_id);
    return !!(o && o.sso_enforced && configured(o) && domainsOf(o).includes(String(user.email).split('@')[1]));
  }

  async function start(org, redirectUri, loginHint) {
    const d = await discover(org.sso_issuer);
    const state = b64url(crypto.randomBytes(24));
    const nonce = b64url(crypto.randomBytes(24));
    const verifier = b64url(crypto.randomBytes(48));
    const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());
    db.prepare('DELETE FROM sso_states WHERE created_at < ?').run(Date.now() - STATE_TTL);
    db.prepare('INSERT INTO sso_states (state, org_id, nonce, code_verifier, created_at) VALUES (?,?,?,?,?)').run(state, org.id, nonce, verifier, Date.now());
    const u = new URL(d.authorization_endpoint);
    u.search = new URLSearchParams({
      response_type: 'code', client_id: org.sso_client_id, redirect_uri: redirectUri, scope: 'openid email profile',
      state, nonce, code_challenge: challenge, code_challenge_method: 'S256', ...(loginHint ? { login_hint: loginHint } : {}),
    }).toString();
    return u.toString();
  }

  // Returns the active user to sign in, or throws with a message safe to show.
  async function finish({ code, state }, redirectUri) {
    const st = db.prepare('SELECT * FROM sso_states WHERE state = ?').get(String(state || ''));
    if (st) db.prepare('DELETE FROM sso_states WHERE state = ?').run(st.state); // single use
    if (!st || Date.now() - st.created_at > STATE_TTL) throw new Error('This sign-in link expired. Start again.');
    const org = config(st.org_id);
    if (!configured(org)) throw new Error('Single sign-on is not set up any more');
    const d = await discover(org.sso_issuer);
    const tr = await fetchImpl(d.token_endpoint, {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: new URLSearchParams({ grant_type: 'authorization_code', code: String(code || ''), redirect_uri: redirectUri,
        client_id: org.sso_client_id, client_secret: org.sso_client_secret, code_verifier: st.code_verifier }),
    });
    const tok = await tr.json().catch(() => ({}));
    if (!tr.ok || !tok.id_token) throw new Error(`The identity provider refused the sign-in${tok.error ? ` (${tok.error})` : ''}`);

    const { jwtVerify, createRemoteJWKSet } = await loadJose();
    if (!jwksCache.has(d.jwks_uri)) jwksCache.set(d.jwks_uri, createRemoteJWKSet(new URL(d.jwks_uri)));
    const { payload } = await jwtVerify(tok.id_token, jwksCache.get(d.jwks_uri), {
      issuer: d.issuer || org.sso_issuer, audience: org.sso_client_id, clockTolerance: 60,
    }).catch((err) => { throw new Error(`The sign-in token could not be verified (${err.code || err.message})`); });
    if (payload.nonce !== st.nonce) throw new Error('The sign-in token does not match this request');

    const email = String(payload.email || payload.preferred_username || payload.upn || '').toLowerCase();
    if (!email.includes('@')) throw new Error('The identity provider did not share an email address');
    if (payload.email_verified === false) throw new Error('Your email address is not verified at the identity provider');
    if (!domainsOf(org).includes(email.split('@')[1])) throw new Error(`${email} is not in a domain set up for single sign-on`);
    const user = db.prepare('SELECT * FROM users WHERE email = ? AND org_id = ?').get(email, org.id);
    if (!user) throw new Error(`${email} doesn't have an account here yet. Ask your admin to add you.`);
    if (!user.active) throw new Error('Your account has been deactivated');
    return user;
  }

  return { config, configured, oidcConfigured, domainsOf, orgForEmail, passwordBlocked, start, finish, discover };
}

module.exports = { createSso };
