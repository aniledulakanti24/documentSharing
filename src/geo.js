// Viewer location, without sending anyone's IP address to a third-party service:
//   1. Country/city headers added by your CDN or load balancer (Cloudflare, Vercel, CloudFront,
//      Google App Engine, or a generic X-Country-Code) - only trusted when TRUST_PROXY is set.
//   2. Otherwise the viewer's browser time zone (e.g. Europe/Berlin -> "Berlin area"), shown as approximate.

const regionName = (() => {
  try { const dn = new Intl.DisplayNames(['en'], { type: 'region' }); return (cc) => { try { return dn.of(cc); } catch { return cc; } }; }
  catch { return (cc) => cc; }
})();
const clean = (s) => { const v = String(s || '').trim(); return v && v.length <= 80 && !/^(xx|t1|unknown)$/i.test(v) ? decodeURIComponentSafe(v) : null; };
function decodeURIComponentSafe(s) { try { return decodeURIComponent(s); } catch { return s; } }

function locate(req, tz, trustProxy) {
  if (trustProxy) {
    const h = (n) => clean(req.get(n));
    const cc = h('cf-ipcountry') || h('x-vercel-ip-country') || h('cloudfront-viewer-country') || h('x-appengine-country') || h('x-country-code');
    const city = h('cf-ipcity') || h('x-vercel-ip-city') || h('cloudfront-viewer-city') || h('x-appengine-city') || h('x-city');
    const region = h('cf-region') || h('x-vercel-ip-country-region') || h('cloudfront-viewer-country-region-name') || h('x-appengine-region');
    if (cc && /^[A-Za-z]{2}$/.test(cc)) {
      return { country: regionName(cc.toUpperCase()), region, city, source: 'proxy' };
    }
  }
  if (tz && /^[A-Za-z]+\/[A-Za-z_\-/]+$/.test(tz)) {
    const parts = tz.split('/');
    return { country: null, region: parts[0], city: parts[parts.length - 1].replace(/_/g, ' '), source: 'timezone' };
  }
  return { country: null, region: null, city: null, source: null };
}

module.exports = { locate };
