import { isIP } from 'node:net';
import type { Request, Response, Router } from 'express';
import type { Options as ExpressRateLimitOptions, IncrementResponse, Store } from 'express-rate-limit';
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
  /** RL-1 */
  accounts?: Partial<RateLimitRule>;
  /** RL-2 */
  me?: Partial<RateLimitRule>;
  /** Injectable clock (ms since epoch) for tests. */
  now?: () => number;
}

/** Upper bound on tracked clients per limiter (OBS-32 keeps counts in memory). */
export const MAX_KEYS = 100_000;

type Hit = { allowed: true } | { allowed: false; retryAfterSeconds: number };

const secondsUntil = (resetAt: number, t: number) => Math.max(1, Math.ceil((resetAt - t) / 1000));

/** OBS-30, OBS-32: fixed windows per key, kept in memory and dropped once they expire. */
export class FixedWindowLimiter {
  // Insertion order is expiry order: every key is (re)inserted when its window starts.
  private readonly windows = new Map<string, { count: number; resetAt: number }>();

  constructor(
    private readonly rule: RateLimitRule,
    readonly now: () => number = Date.now,
    private readonly maxKeys = MAX_KEYS,
  ) {}

  /** Counts one request for `key` and returns its window after counting. */
  increment(key: string, t = this.now()): { count: number; resetAt: number } {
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
    return { count: w.count, resetAt: w.resetAt };
  }

  decrement(key: string) {
    const w = this.windows.get(key);
    if (w && w.count > 0) w.count--;
  }

  reset(key: string) {
    this.windows.delete(key);
  }

  hit(key: string): Hit {
    const t = this.now();
    const w = this.increment(key, t);
    if (w.count <= this.rule.limit) return { allowed: true };
    return { allowed: false, retryAfterSeconds: secondsUntil(w.resetAt, t) };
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

/** OBS-11, OBS-30, RL-1: answers an over-limit request with 429, Retry-After and one `rate limited` line. */
function reject(res: Response, route: string, retryAfterSeconds: number, noun: 'attempts' | 'requests'): never {
  res.locals.route = route;
  res.setHeader('Retry-After', String(retryAfterSeconds));
  // OBS-11: no IP or email in the security line.
  (res.locals.log ?? logger).warn({ route }, 'rate limited');
  throw errors.rateLimited(retryAfterSeconds, noun);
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
      reject(res, route, result.retryAfterSeconds, 'attempts');
    });
  }
}

/** RL-4: an express-rate-limit store that counts in a FixedWindowLimiter (bounded, injectable clock). */
class FixedWindowStore implements Store {
  readonly localKeys = true;

  constructor(private readonly limiter: FixedWindowLimiter) {}

  increment(key: string): IncrementResponse {
    const w = this.limiter.increment(key);
    return { totalHits: w.count, resetTime: new Date(w.resetAt) };
  }

  decrement(key: string) {
    this.limiter.decrement(key);
  }

  resetKey(key: string) {
    this.limiter.reset(key);
  }
}

// express-rate-limit reports misconfiguration through this; route it to the JSON logger (never console).
const libraryLogger = {
  warn: (err: unknown, msg = 'express-rate-limit warning') => logger.warn({ err }, msg),
  error: (err: unknown, msg = 'express-rate-limit error') => logger.error({ err }, msg),
};

/**
 * RL-1, RL-3 to RL-5: options for `rateLimit()` on an authenticated router. Register the
 * limiter before `requireAuth`, so an over-limit request never verifies a token or reads data.
 */
export function routerRateLimit(route: string, rule: RateLimitRule, now: () => number = Date.now): Partial<ExpressRateLimitOptions> {
  const limiter = new FixedWindowLimiter(rule, now);
  return {
    limit: rule.limit,
    windowMs: rule.windowMs,
    store: new FixedWindowStore(limiter),
    keyGenerator: (req: Request) => clientKey(req.ip),
    // RL-5: the contract lists Retry-After only; reject() sets it.
    standardHeaders: false,
    legacyHeaders: false,
    handler: (req: Request, res: Response) => {
      const resetTime = (req as Request & { rateLimit?: { resetTime?: Date } }).rateLimit?.resetTime;
      const t = limiter.now();
      reject(res, route, secondsUntil(resetTime?.getTime() ?? t + rule.windowMs, t), 'requests');
    },
    // clientKey() already folds IPv6 to its /64, which this check cannot see.
    validate: { keyGeneratorIpFallback: false },
    logger: libraryLogger,
  };
}
