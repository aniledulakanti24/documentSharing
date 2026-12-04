// In-memory sliding-window rate limits. Good for a single server process; with several
// servers behind a load balancer, move these counters to a shared store (e.g. Redis).

function createLimiter() {
  const hits = new Map(); // key -> array of timestamps (ms)

  function prune(key, windowMs, now) {
    const list = (hits.get(key) || []).filter((t) => t > now - windowMs);
    if (list.length) hits.set(key, list); else hits.delete(key);
    return list;
  }

  return {
    // How many hits this key had inside the window.
    count(key, windowMs) {
      return prune(key, windowMs, Date.now()).length;
    },
    // Record a hit.
    add(key, windowMs) {
      const now = Date.now();
      const list = prune(key, windowMs, now);
      list.push(now);
      hits.set(key, list);
      if (hits.size > 50_000) for (const k of [...hits.keys()].slice(0, 10_000)) hits.delete(k); // bound memory
      return list.length;
    },
    // Record a hit and say whether it is still within `limit`.
    take(key, limit, windowMs) {
      return this.add(key, windowMs) <= limit;
    },
    reset(key) { hits.delete(key); },
    // Milliseconds until the oldest hit in the window expires.
    retryAfter(key, windowMs) {
      const list = hits.get(key) || [];
      return list.length ? Math.max(0, list[0] + windowMs - Date.now()) : 0;
    },
  };
}

module.exports = { createLimiter };
