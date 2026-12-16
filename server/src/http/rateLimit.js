/**
 * Fixed-window rate limiter (AGENT.md §13). In memory, one process, keyed by
 * whatever the caller decides: hospital id plus IP for logins, registration
 * number for pings.
 *
 * The clock is injectable so the tests do not wait five real minutes. Entries
 * are pruned opportunistically so a long demo cannot grow the map forever.
 */

const PRUNE_AT = 5_000;

export function createRateLimiter({
  limit,
  windowMs,
  key = (req) => req.ip,
  clock = Date.now,
} = {}) {
  if (!Number.isInteger(limit) || limit < 1) {
    throw new Error("createRateLimiter needs a positive integer limit");
  }
  if (!Number.isFinite(windowMs) || windowMs <= 0) {
    throw new Error("createRateLimiter needs a positive windowMs");
  }

  const hits = new Map();

  function prune(now) {
    if (hits.size < PRUNE_AT) return;
    for (const [entryKey, entry] of hits) {
      if (now >= entry.resetAt) hits.delete(entryKey);
    }
  }

  return function rateLimit(req, res, next) {
    const now = clock();
    prune(now);

    const entryKey = String(key(req));
    let entry = hits.get(entryKey);
    if (!entry || now >= entry.resetAt) {
      entry = { count: 0, resetAt: now + windowMs };
      hits.set(entryKey, entry);
    }
    entry.count += 1;

    if (entry.count > limit) {
      const retryAfter = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
      res.set("Retry-After", String(retryAfter));
      res.status(429).json({ error: "RATE_LIMITED", retryAfter });
      return;
    }
    next();
  };
}
