import { isIP } from 'node:net';
import type { Router } from 'express';
import { config } from './config.js';
import { errors } from './errors.js';
import { logger } from './logger.js';

export interface RateLimitRule {
  limit: number;
  windowMs: number;
}

export interface RateLimitOptions {
  login?: Partial<RateLimitRule>;
  register?: Partial<RateLimitRule>;
  /** Injectable clock (ms since epoch) for tests. */
  now?: () => number;
}

/** Upper bound on tracked clients per limiter (OBS-32 keeps counts in memory). */
export const MAX_KEYS = 100_000;

type Hit = { allowed: true } | { allowed: false; retryAfterSeconds: number };

/** OBS-30, OBS-32: fixed windows per key, kept in memory and dropped once they expire. */
export class FixedWindowLimiter {
  // Insertion order is expiry order: every key is (re)inserted when its window starts.
  private readonly windows = new Map<string, { count: number; resetAt: number }>();

  constructor(
    private readonly rule: RateLimitRule,
    private readonly now: () => number = Date.now,
    private readonly maxKeys = MAX_KEYS,
  ) {}

  hit(key: string): Hit {
    const t = this.now();
    for (const [k, w] of this.windows) {
      if (w.resetAt > t) break;
      this.windows.delete(k);
    }
    let w = this.windows.get(key);
    if (!w) {
      // Bounded memory: under a flood of distinct clients the oldest window is forgotten.
      if (this.windows.size >= this.maxKeys) this.windows.delete(this.windows.keys().next().value!);
      w = { count: 0, resetAt: t + this.rule.windowMs };
      this.windows.set(key, w);
    }
    w.count++;
    if (w.count <= this.rule.limit) return { allowed: true };
    return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((w.resetAt - t) / 1000)) };
  }

  get size() {
    return this.windows.size;
  }
}

/**
 * The limiter key for a client address. IPv4-mapped IPv6 is folded to IPv4, and other
 * IPv6 addresses to their /64, since one client usually holds a whole /64.
 */
export function clientKey(ip: string | undefined): string {
  if (!ip) return 'unknown';
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (mapped) return mapped[1]!;
  if (isIP(ip) !== 6) return ip;
  const [head = '', tail = ''] = ip.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const groups = ip.includes('::') ? [...left, ...Array(8 - left.length - right.length).fill('0'), ...right] : left;
  return `${groups.slice(0, 4).map((g) => parseInt(g, 16).toString(16)).join(':')}::/64`;
}

/**
 * OBS-30 to OBS-32. Must be registered before the JSON body parser: a limited request is
 * answered without reading its body, the database, bcrypt or the AUTH-6 counter.
 */
export function authRateLimit(app: Router, options: RateLimitOptions = {}, defaults = config.rateLimit) {
  const rules = {
    '/auth/login': { ...defaults.login, ...options.login },
    '/auth/register': { ...defaults.register, ...options.register },
  };
  for (const [route, rule] of Object.entries(rules)) {
    const limiter = new FixedWindowLimiter(rule, options.now);
    app.post(route, (req, res, next) => {
      const result = limiter.hit(clientKey(req.ip));
      if (result.allowed) {
        // OBS-5: matching this layer set the route; a later failure such as malformed JSON
        // happens before the auth router matches, so it must still log as `unmatched`.
        res.locals.route = undefined;
        next();
        return;
      }
      res.locals.route = route;
      res.setHeader('Retry-After', String(result.retryAfterSeconds));
      // OBS-11: no IP or email in the security line.
      (res.locals.log ?? logger).warn({ route }, 'rate limited');
      throw errors.rateLimited(result.retryAfterSeconds);
    });
  }
}
