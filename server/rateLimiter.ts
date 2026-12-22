import type express from 'express';

interface Bucket {
  timestamps: number[];
}

const buckets = new Map<string, Bucket>();

// Periodic cleanup to keep memory bounded
const cleanupTimer = setInterval(() => {
  const cutoff = Date.now() - 15 * 60_000;
  for (const [key, bucket] of buckets.entries()) {
    bucket.timestamps = bucket.timestamps.filter((t) => t > cutoff);
    if (bucket.timestamps.length === 0) {
      buckets.delete(key);
    }
  }
}, 5 * 60_000);
cleanupTimer.unref?.();

export function createRateLimiter(options: {
  name: string;
  windowMs: number;
  maxRequests: number;
  keyFn?: (req: express.Request) => string;
}): express.RequestHandler {
  return (req, res, next) => {
    const now = Date.now();
    const clientKey = options.keyFn
      ? options.keyFn(req)
      : `${req.ip || req.socket.remoteAddress || 'unknown'}`;
    const bucketKey = `${options.name}:${clientKey}`;

    const entry = buckets.get(bucketKey) || { timestamps: [] };
    entry.timestamps = entry.timestamps.filter((ts) => now - ts < options.windowMs);

    if (entry.timestamps.length >= options.maxRequests) {
      const retryAfterSec = Math.max(1, Math.ceil((options.windowMs - (now - entry.timestamps[0])) / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      res.status(429).json({
        error: 'Too many requests. Please wait a moment and try again.',
        retryAfterSeconds: retryAfterSec,
      });
      return;
    }

    entry.timestamps.push(now);
    buckets.set(bucketKey, entry);
    next();
  };
}
