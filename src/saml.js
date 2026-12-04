// Single sign-on with SAML 2.0 (for identity providers set up that way: Microsoft Entra ID,
// Okta, OneLogin, ADFS, Google Workspace, JumpCloud, PingOne...). Uses @node-saml/node-saml.
//
// Setup (admin › Single sign-on › SAML):
//   At the identity provider, create a SAML app with:
//     ACS / Reply URL:       <PUBLIC_URL>/api/auth/saml/acs
//     Entity ID / Audience:  <PUBLIC_URL>/api/auth/saml/metadata/<company id>   (also the metadata URL)
//     Name ID:               the user's email address
//   Here, paste the identity provider's sign-in URL and its signing certificate.
//
// Security: assertions must be signed by that certificate, addressed to us (audience), current
// (2 min clock skew), and answer a sign-in request we sent in the last 10 minutes (no
// unsolicited or replayed logins). As with OIDC, only people who already exist and are active in
// the company can sign in; their role and team are decided here (or by SCIM).
const crypto = require('node:crypto');
const { SAML } = require('@node-saml/node-saml');

const EMAIL_CLAIMS = ['email', 'mail', 'emailAddress', 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress',
  'urn:oid:0.9.2342.19200300.100.1.3', 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/upn'];

// Accepts a PEM certificate, or just its base64 body as many identity providers show it.
function cleanCert(text) {
  const body = String(text || '').replace(/-----(BEGIN|END) CERTIFICATE-----/g, '').replace(/\s+/g, '');
  if (!body || !/^[A-Za-z0-9+/=]+$/.test(body)) return null;
  const pem = `-----BEGIN CERTIFICATE-----\n${body.match(/.{1,64}/g).join('\n')}\n-----END CERTIFICATE-----\n`;
  try { new crypto.X509Certificate(pem); return pem; } catch { return null; }
}

function createSaml({ db }) {
  const instances = new Map(); // org id -> { key, saml }
  const config = (orgId) => db.prepare('SELECT id, saml_entry_point, saml_idp_cert, saml_idp_issuer, sso_domains, sso_enforced FROM organizations WHERE id = ?').get(orgId);
  const configured = (o) => !!(o && o.saml_entry_point && o.saml_idp_cert);
  const entityId = (base, orgId) => `${base}/api/auth/saml/metadata/${orgId}`;
  const acsUrl = (base) => `${base}/api/auth/saml/acs`;

  function instance(o, base) {
    const key = JSON.stringify([o.saml_entry_point, o.saml_idp_cert, o.saml_idp_issuer, base]);
    const hit = instances.get(o.id);
    if (hit && hit.key === key) return hit.saml;
    const saml = new SAML({
      entryPoint: o.saml_entry_point,
      idpCert: o.saml_idp_cert,
      idpIssuer: o.saml_idp_issuer || undefined,
      issuer: entityId(base, o.id),
      audience: entityId(base, o.id),
      callbackUrl: acsUrl(base),
      identifierFormat: 'urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress',
      wantAssertionsSigned: true,
      wantAuthnResponseSigned: false, // most providers sign the assertion; Okta/OneLogin may sign both, which is fine
      signatureAlgorithm: 'sha256',
      validateInResponseTo: 'always', // only answers to our own requests
      requestIdExpirationPeriodMs: 10 * 60_000,
      acceptedClockSkewMs: 120_000,
      disableRequestedAuthnContext: true,
    });
    instances.set(o.id, { key, saml });
    return saml;
  }

  // Returns the identity provider URL to send the browser to. RelayState carries the company id.
  async function start(o, base, loginHint) {
    const saml = instance(o, base);
    const relay = `${o.id}.${crypto.randomBytes(12).toString('base64url')}`;
    return saml.getAuthorizeUrlAsync(relay, undefined, loginHint ? { additionalParams: { login_hint: loginHint } } : {});
  }

  // Checks the identity provider's answer; returns the active user it signs in.
  async function finish({ SAMLResponse, RelayState }, base) {
    const orgId = Number(String(RelayState || '').split('.')[0]);
    const o = orgId ? config(orgId) : null;
    if (!configured(o)) throw new Error('This sign-in link has expired. Start again from the sign-in page.');
    let profile;
    try { ({ profile } = await instance(o, base).validatePostResponseAsync({ SAMLResponse })); }
    catch (err) { throw new Error(`The identity provider's answer was not accepted (${String(err.message).slice(0, 120)})`); }
    if (!profile) throw new Error('The identity provider did not sign anyone in');
    const claim = EMAIL_CLAIMS.map((k) => profile[k] || profile.attributes?.[k]).find(Boolean);
    const email = String(Array.isArray(claim) ? claim[0] : claim || profile.nameID || '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('The identity provider did not send an email address');
    const domains = String(o.sso_domains || '').split(/[\s,;]+/).map((d) => d.trim().toLowerCase().replace(/^@/, '')).filter(Boolean);
    if (!domains.includes(email.split('@')[1])) throw new Error(`${email} is not in a domain set up for single sign-on`);
    const user = db.prepare('SELECT * FROM users WHERE email = ? AND org_id = ? AND active = 1').get(email, o.id);
    if (!user) throw new Error(`${email} doesn't have an account here yet. Ask your admin to add you.`);
    return user;
  }

  function metadata(orgId, base) {
    const o = config(orgId);
    if (!configured(o)) return null;
    return instance(o, base).generateServiceProviderMetadata(null, null);
  }

  return { config, configured, start, finish, metadata, entityId, acsUrl, cleanCert };
}

module.exports = { createSaml, cleanCert };
