// Company view: everyone from the same customer company, how engaged each person is, and which
// reps are talking to them. A viewer's company is their email domain (work email only), or else
// the company name on the share link. Built on analytics, so it follows own / team / all.
const { domainOf } = require('./insights');

const companyKeyOf = (v) => {
  const d = domainOf(v.email);
  if (d) return d;
  const name = String(v.company || '').trim().toLowerCase();
  return name ? `name:${name}` : null;
};

function createCompanies({ analytics, insights }) {
  function group(user) {
    const viewers = insights.attachFollowUps(user, analytics.viewers(user));
    const map = new Map();
    for (const v of viewers) {
      const key = companyKeyOf(v);
      if (!key) continue;
      if (!map.has(key)) map.set(key, { key, names: new Map(), people: [] });
      const c = map.get(key);
      c.people.push(v);
      if (v.company) c.names.set(v.company, (c.names.get(v.company) || 0) + 1);
    }
    return [...map.values()].map((c) => {
      const p = c.people;
      const name = [...c.names].sort((a, b) => b[1] - a[1])[0]?.[0] || (c.key.startsWith('name:') ? c.key.slice(5) : c.key);
      const completions = p.map((x) => x.completion).filter((x) => x != null);
      return {
        key: c.key, name, domain: c.key.startsWith('name:') ? null : c.key,
        people: p.length,
        views: p.reduce((a, x) => a + x.views, 0),
        total_seconds: p.reduce((a, x) => a + (x.total_seconds || 0), 0),
        active_now: p.filter((x) => x.active_now).length,
        first_seen_at: Math.min(...p.map((x) => x.first_seen_at)),
        last_seen_at: Math.max(...p.map((x) => x.last_seen_at)),
        avg_completion: completions.length ? completions.reduce((a, x) => a + x, 0) / completions.length : null,
        top_score: Math.max(...p.map((x) => x.score)),
        // Company engagement: the best-engaged person counts most, breadth adds a little.
        score: Math.min(100, Math.round(Math.max(...p.map((x) => x.score)) + Math.min(15, (p.length - 1) * 5))),
        documents: [...new Set(p.flatMap((x) => x.documents))],
        shared_by: [...new Set(p.flatMap((x) => x.shared_by))],
        followed_up: p.some((x) => x.follow_up && x.follow_up.after_last_view),
        top_people: [...p].sort((a, b) => b.score - a.score).slice(0, 3).map((x) => x.email || 'Anonymous visitor'),
      };
    }).sort((a, b) => b.active_now - a.active_now || b.last_seen_at - a.last_seen_at);
  }

  // One company in the same shape as the document/room detail panel.
  function detail(user, key) {
    const viewers = insights.attachFollowUps(user, analytics.viewers(user)).filter((v) => companyKeyOf(v) === key);
    if (!viewers.length) return null;
    const keys = new Set(viewers.map((v) => v.viewer_key));
    const visits = analytics.visits(user, { limit: 2000 }).filter((v) => keys.has(v.viewer_email || `anon:${v.visitor_id}`));
    const linkIds = new Set(visits.map((v) => v.link_id));
    const domain = key.startsWith('name:') ? null : key;
    const nameKey = key.startsWith('name:') ? key.slice(5) : null;
    const links = analytics.links(user).filter((l) => linkIds.has(l.id)
      || (nameKey && String(l.recipient_company || '').trim().toLowerCase() === nameKey)
      || (domain && String(l.recipient_email || '').toLowerCase().endsWith(`@${domain}`)));
    const company = group(user).find((c) => c.key === key);
    const completions = visits.map((v) => (v.page_count ? Math.min(1, v.pages_viewed / v.page_count) : null)).filter((x) => x != null);
    const summary = {
      links: links.length, views: visits.length, unique_viewers: viewers.length,
      active_now: viewers.filter((v) => v.active_now).length,
      total_seconds: visits.reduce((a, v) => a + (v.active_seconds || 0), 0),
      last_viewed_at: Math.max(...visits.map((v) => v.last_seen_at), 0) || null,
      downloads: visits.filter((v) => v.downloaded_at).length,
      avg_completion: completions.length ? completions.reduce((a, x) => a + x, 0) / completions.length : null,
    };
    summary.avg_seconds = summary.views ? Math.round(summary.total_seconds / summary.views) : 0;
    return { company, summary, viewers, visits, links };
  }

  return { group, detail };
}

module.exports = { createCompanies, companyKeyOf };
