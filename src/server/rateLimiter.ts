interface Bucket { count: number; resetAt: number; }

const MAX_BUCKETS = 20_000;
const buckets = new Map<string, Bucket>();

function pruneBuckets(now: number): void {
  if (buckets.size < MAX_BUCKETS) return;
  for (const [k, v] of buckets) {
    if (now > v.resetAt) buckets.delete(k);
  }
  while (buckets.size >= MAX_BUCKETS) {
    const firstKey = buckets.keys().next().value;
    if (firstKey === undefined) break;
    buckets.delete(firstKey);
  }
}

export function resetRateLimiterForTests(): void {
  buckets.clear();
}

export interface RateLimitOptions {
  windowMs: number;
  max: number;
  keyFn?: (req: any) => string;
}

export function rateLimit(opts: RateLimitOptions) {
  const { windowMs, max, keyFn } = opts;
  return (req: any, res: any, next: any) => {
    const key = keyFn ? keyFn(req) : (req.ip || req.socket?.remoteAddress || 'unknown');
    const now = Date.now();
    let b = buckets.get(key);
    if (!b || now > b.resetAt) {
      pruneBuckets(now);
      b = { count: 0, resetAt: now + windowMs };
      buckets.set(key, b);
    }
    b.count += 1;
    if (b.count > max) {
      const retryAfterMs = Math.max(0, b.resetAt - now);
      res.setHeader('Retry-After', String(Math.ceil(retryAfterMs / 1000)));
      res.status(429).json({ error: 'Too many requests', retryAfterMs });
      return;
    }
    res.setHeader('X-RateLimit-Limit', String(max));
    res.setHeader('X-RateLimit-Remaining', String(Math.max(0, max - b.count)));
    next();
  };
}

// cleanup stale buckets periodically
setInterval(() => {
  const now = Date.now();
  for (const [k, v] of buckets) {
    if (now > v.resetAt + 60000) buckets.delete(k);
  }
}, 60000).unref?.();
