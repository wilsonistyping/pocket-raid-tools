import type { Context, Next } from 'hono';
import { getConnInfo } from '@hono/node-server/conninfo';

/**
 * Per-IP rate limiting for the open (no-login) deployment. The budgets are set so no human
 * browsing pattern comes near them — the target is scrapers/bots, which would otherwise drain
 * the shared WCL quota (3,600 pts/hr) and hammer Wowhead through us. In-memory on purpose:
 * one Railway instance, and a restart forgiving all counters is fine.
 */

interface RateLimitOptions {
  /** Cost units allowed per IP per window. */
  limit: number;
  /** Window length; default one minute. */
  windowMs?: number;
  /** Per-request cost (default 1) — lets expensive variants spend more of the budget. */
  cost?: (c: Context) => number;
}

/**
 * The client IP. On Railway the edge proxy appends the real client address as the LAST entry
 * of x-forwarded-for (earlier entries are client-supplied and spoofable — never trust them).
 * Locally there is no proxy header, so fall back to the socket address.
 */
function clientIp(c: Context): string {
  const xff = c.req.header('x-forwarded-for');
  if (xff) {
    const parts = xff.split(',');
    return parts[parts.length - 1]!.trim() || 'unknown';
  }
  try {
    return getConnInfo(c).remote.address ?? 'unknown';
  } catch {
    return 'unknown';
  }
}

/** Fixed-window counter per IP. Each call creates an independent bucket map, so a middleware
 *  instance mounted on several paths shares one budget across them. */
export function rateLimit(opts: RateLimitOptions) {
  const windowMs = opts.windowMs ?? 60_000;
  const buckets = new Map<string, { used: number; windowStart: number }>();

  // Sweep expired buckets so the map doesn't grow with every IP ever seen.
  setInterval(
    () => {
      const cutoff = Date.now() - windowMs;
      for (const [ip, b] of buckets) if (b.windowStart < cutoff) buckets.delete(ip);
    },
    10 * windowMs,
  ).unref();

  return async (c: Context, next: Next) => {
    const ip = clientIp(c);
    const now = Date.now();
    let bucket = buckets.get(ip);
    if (!bucket || now - bucket.windowStart >= windowMs) {
      bucket = { used: 0, windowStart: now };
      buckets.set(ip, bucket);
    }
    bucket.used += opts.cost?.(c) ?? 1;
    if (bucket.used > opts.limit) {
      const retryAfterSec = Math.max(1, Math.ceil((bucket.windowStart + windowMs - now) / 1000));
      return c.json(
        { error: 'Too many requests from this connection. Wait a moment and try again.' },
        429,
        { 'Retry-After': String(retryAfterSec) },
      );
    }
    await next();
  };
}
