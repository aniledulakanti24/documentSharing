// The heavy, read-only reports behind the dashboard and list pages. Defined once and used two ways:
//   - inline on the main thread (tests, small installs), and
//   - in background worker threads (readPool.js), each with its own read-only database connection,
//     so a big report never delays link opens and viewer pings on the main thread.
// Every function takes plain data (the signed-in user, filters) and returns plain data.
const { createAnalytics, scope, visibleCreatorParams } = require('./analytics');
const { createInsights } = require('./insights');
const { createCompanies } = require('./companies');

function createReports({ analytics, insights, companies }) {
  const follow = (user, list) => insights.attachFollowUps(user, list);
  return {
    dashboard: (user) => {
      // The last 14 days of viewers feed both 'who to follow up' and 'nobody followed up': compute once.
      const recent = follow(user, analytics.viewers(user, { since: Date.now() - 14 * 86400_000 }));
      return {
        summary: analytics.summary(user),
        timeline: analytics.timeline(user, 14),
        trends: analytics.trends(user),
        live: analytics.liveViewers(user),
        hot: [...recent].sort((a, b) => b.score - a.score).slice(0, 6),
        needsFollowUp: insights.needsFollowUp(user, recent),
        byEmployee: user.role !== 'sales' ? analytics.byEmployee(user) : undefined,
        byTeam: user.role === 'admin' ? analytics.byTeam(user) : undefined,
      };
    },
    documents: (user) => analytics.documents(user),
    documentActivity: (user) => analytics.documentActivity(user),
    links: (user, f) => analytics.links(user, f),
    viewers: (user, f) => ({ summary: analytics.summaryFor(user, f), viewers: follow(user, analytics.viewers(user, f)), visits: analytics.visits(user, f) }),
    hotViewers: (user) => follow(user, analytics.hotViewers(user)),
    documentDetail: (user, id) => {
      const d = analytics.documentDetail(user, id);
      if (!d) return null;
      follow(user, d.viewers);
      d.outdated = insights.outdatedReaders(user, d.document);
      return d;
    },
    companies: (user) => companies.group(user),
    company: (user, key) => companies.detail(user, key),
  };
}

// Builds the whole stack on a database connection (used by each worker thread).
function reportsFor(db) {
  const analytics = createAnalytics(db);
  const insights = createInsights(db, analytics, { scope, visibleCreatorParams });
  const companies = createCompanies({ analytics, insights });
  return createReports({ analytics, insights, companies });
}

module.exports = { createReports, reportsFor };
