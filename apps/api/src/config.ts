import 'dotenv/config';
import { isIP } from 'node:net';

const isProd = process.env.NODE_ENV === 'production';
type Env = Record<string, string | undefined>;

function required(name: string, devDefault: string): string {
  const value = process.env[name];
  if (value) return value;
  if (isProd) throw new Error(`Missing required env var ${name}`);
  return devDefault;
}

/** A whole number from the environment; anything else fails startup. */
export function intFromEnv(env: Env, name: string, fallback: number, min = 0, max = Number.MAX_SAFE_INTEGER): number {
  const raw = env[name]?.trim();
  if (raw === undefined || raw === '') return fallback;
  if (!/^\d+$/.test(raw)) throw new Error(`${name} must be a whole number, got "${raw}"`);
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be between ${min} and ${max}, got ${raw}`);
  }
  return value;
}

/** OBS-36: drain plus timeout must fit in the 30 s grace period (OBS-15) with margin. */
export const MAX_SHUTDOWN_MS = 28_000;

export function shutdownConfig(env: Env = process.env) {
  const drainMs = intFromEnv(env, 'SHUTDOWN_DRAIN_MS', env.NODE_ENV === 'production' ? 10_000 : 0); // OBS-34
  const timeoutMs = intFromEnv(env, 'SHUTDOWN_TIMEOUT_MS', 15_000, 1); // OBS-35
  if (drainMs + timeoutMs > MAX_SHUTDOWN_MS) {
    throw new Error(`SHUTDOWN_DRAIN_MS + SHUTDOWN_TIMEOUT_MS must be at most ${MAX_SHUTDOWN_MS}, got ${drainMs + timeoutMs}`);
  }
  return { drainMs, timeoutMs };
}

const DAY_MS = 24 * 60 * 60_000;

/** OBS-30, OBS-32 */
export function rateLimitConfig(env: Env = process.env) {
  return {
    login: {
      limit: intFromEnv(env, 'RATE_LIMIT_LOGIN_MAX', 10, 1, 1_000_000),
      windowMs: intFromEnv(env, 'RATE_LIMIT_LOGIN_WINDOW_MS', 60_000, 1_000, DAY_MS),
    },
    register: {
      limit: intFromEnv(env, 'RATE_LIMIT_REGISTER_MAX', 5, 1, 1_000_000),
      windowMs: intFromEnv(env, 'RATE_LIMIT_REGISTER_WINDOW_MS', 15 * 60_000, 1_000, DAY_MS),
    },
  };
}

export type TrustProxy = false | number | string[];

/** More hops than this would trust client-written X-Forwarded-For entries, like `true`. */
export const MAX_PROXY_HOPS = 10;

// A wider range than this (such as 0.0.0.0/1) would trust nearly any address.
const MIN_PREFIX = { 4: 8, 6: 8 } as const;

function isAddressOrCidr(entry: string): boolean {
  const [address, prefix, extra] = entry.split('/');
  const version = isIP(address ?? '') as 0 | 4 | 6;
  if (!version || extra !== undefined) return false;
  if (prefix === undefined) return true;
  if (!/^\d+$/.test(prefix)) return false;
  const bits = Number(prefix);
  return bits >= MIN_PREFIX[version] && bits <= (version === 4 ? 32 : 128);
}

/**
 * OBS-33: a hop count or a list of proxy addresses/CIDRs. `true` is refused because it
 * would let any client pick its own IP (and rate-limit bucket) with X-Forwarded-For.
 */
export function parseTrustProxy(raw: string | undefined): TrustProxy {
  const value = raw?.trim() ?? '';
  if (value === '') return false;
  if (/^\d{1,2}$/.test(value) && Number(value) <= MAX_PROXY_HOPS) return Number(value);
  const entries = value.split(',').map((s) => s.trim());
  if (entries.every((e) => e !== '' && isAddressOrCidr(e))) return entries;
  throw new Error(
    `TRUST_PROXY must be a hop count from 0 to ${MAX_PROXY_HOPS} (for example 1) or a comma-separated list of proxy addresses or CIDRs (prefix /8 or narrower), got "${value}"` +
      (value.toLowerCase() === 'true' ? '. true is refused: it lets clients choose their IP with X-Forwarded-For' : ''),
  );
}

export const config = {
  port: Number(process.env.PORT ?? 4000),
  metricsPort: Number(process.env.METRICS_PORT ?? 9464), // OBS-16
  jwtSecret: required('JWT_SECRET', 'dev-only-change-me-in-production-0123456789'),
  jwtTtlSeconds: 60 * 60, // AUTH-4
  bcryptRounds: Math.max(10, Number(process.env.BCRYPT_ROUNDS ?? 10)),
  maxFailedLogins: 5, // AUTH-6
  lockMinutes: 15, // AUTH-6
  maxAmountCents: 1_000_000, // TXN-4
  corsOrigin: process.env.CORS_ORIGIN ?? '*',
  readinessTimeoutMs: 2_000, // OBS-13
  rateLimit: rateLimitConfig(),
  trustProxy: parseTrustProxy(process.env.TRUST_PROXY),
  shutdown: shutdownConfig(),
};
