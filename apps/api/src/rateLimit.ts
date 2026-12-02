import type { Request, Response, NextFunction } from "express";

type Bucket = { count: number; resetAt: number };

export function createRateLimiter(opts: {
  windowMs: number;
  max: number;
  message: string;
  keyFn?: (req: Request) => string;
  skip?: (req: Request) => boolean;
}) {
  const buckets = new Map<string, Bucket>();

  const sweep = setInterval(() => {
    const now = Date.now();
    for (const [key, bucket] of buckets) {
      if (bucket.resetAt <= now) buckets.delete(key);
    }
  }, Math.min(opts.windowMs, 60_000));
  sweep.unref?.();

  return function rateLimit(req: Request, res: Response, next: NextFunction) {
    if (opts.skip?.(req)) return next();
    const now = Date.now();
    const key = opts.keyFn ? opts.keyFn(req) : req.ip || req.socket.remoteAddress || "unknown";
    const cur = buckets.get(key);
    if (!cur || cur.resetAt <= now) {
      buckets.set(key, { count: 1, resetAt: now + opts.windowMs });
      return next();
    }
    cur.count += 1;
    if (cur.count > opts.max) {
      const retrySeconds = Math.max(1, Math.ceil((cur.resetAt - now) / 1000));
      res.setHeader("Retry-After", String(retrySeconds));
      return res.status(429).json({ error: opts.message });
    }
    next();
  };
}
