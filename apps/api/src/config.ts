import 'dotenv/config';
import { isIP } from 'node:net';

const isProd = process.env.NODE_ENV === 'production';
type Env = Record<string, string | undefined>;

export const MIN_JWT_SECRET_BYTES = 32;

// Secrets that appear in this repository (examples, old compose and k8s defaults, the test
// env). Anyone who has read the repo can sign tokens with them, so production refuses them.
const PUBLISHED_SECRETS = new Set([
  'replace-with-32+-random-characters',
  'dev-only-change-me-in-production-0123456789',
  'change-me-to-32-plus-random-characters',
  'test-secret-0123456789-0123456789',
]);
const PLACEHOLDER_PATTERN = /change-?me|replace-with|placeholder/i;

const DEV_JWT_SECRET = 'dev-only-change-me-in-production-0123456789';
const SECRET_HINT = 'Generate one with `openssl rand -hex 32` (scripts/setup-worktree.sh writes one to apps/api/.env).';

/** Why `secret` must not sign tokens in production (AUTH-10), or null if it is acceptable. Never includes the secret. */
export function jwtSecretProblem(secret: string | undefined): string | null {
  if (!secret) return 'JWT_SECRET is not set';
  if (PUBLISHED_SECRETS.has(secret) || PLACEHOLDER_PATTERN.test(secret)) {
    return 'JWT_SECRET is a placeholder value published in this repository';
  }
  if (Buffer.byteLength(secret, 'utf8') < MIN_JWT_SECRET_BYTES) {
    return `JWT_SECRET is shorter than ${MIN_JWT_SECRET_BYTES} bytes`;
  }
  return null;
}

function jwtSecret(): string {
  const secret = process.env.JWT_SECRET;
  const problem = jwtSecretProblem(secret);
  if (!problem) return secret!;
  if (isProd) throw new Error(`${problem}. Refusing to start with NODE_ENV=production (AUTH-10). ${SECRET_HINT}`);
  if (process.env.NODE_ENV !== 'test') console.warn(`Warning: ${problem}. Acceptable for local development only. ${SECRET_HINT}`);
  return secret || DEV_JWT_SECRET;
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

/** AUTH-11: the browser origins allowed to call the API; `false` sends no CORS headers. */
export type CorsOrigin = false | string[];

/** AUTH-11: the Expo web dev server (`npx expo start --web`, scripts/dev.ps1). */
export const DEV_CORS_ORIGINS = ['http://localhost:8081'];

function isOrigin(entry: string): boolean {
  let url: URL;
  try {
    url = new URL(entry);
  } catch {
    return false;
  }
  // Browsers send the serialized origin, so anything else (a path, a trailing slash, a default
  // port, upper case) would never match a request.
  return (url.protocol === 'http:' || url.protocol === 'https:') && url.origin === entry;
}

/**
 * AUTH-11: a comma-separated list of exact origins. Unset means no CORS in production and the
 * Expo web dev server elsewhere. `*` and `null` are refused: they would let any website call
 * the API from a visitor's browser and read the answers.
 */
export function parseCorsOrigin(raw: string | undefined, env: Env = process.env): CorsOrigin {
  const value = raw?.trim() ?? '';
  if (value === '') return env.NODE_ENV === 'production' ? false : [...DEV_CORS_ORIGINS];
  const entries = value.split(',').map((s) => s.trim());
  for (const entry of entries) {
    if (isOrigin(entry)) continue;
    const wildcard = entry === '*' || entry.toLowerCase() === 'null';
    throw new Error(
      `CORS_ORIGIN must be a comma-separated list of origins written as browsers send them, such as https://app.example.com (scheme and host, a port only when it is not the default, no path or trailing slash), got "${entry}"` +
        (wildcard ? `. ${entry} is refused: it lets any website call the API` : ''),
    );
  }
  return [...new Set(entries)];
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
  jwtSecret: jwtSecret(),
  jwtTtlSeconds: 60 * 60, // AUTH-4
  bcryptRounds: Math.max(10, Number(process.env.BCRYPT_ROUNDS ?? 10)),
  maxFailedLogins: 5, // AUTH-6
  lockMinutes: 15, // AUTH-6
  maxAmountCents: 1_000_000, // TXN-4
  corsOrigin: parseCorsOrigin(process.env.CORS_ORIGIN),
  readinessTimeoutMs: 2_000, // OBS-13
  rateLimit: rateLimitConfig(),
  trustProxy: parseTrustProxy(process.env.TRUST_PROXY),
  shutdown: shutdownConfig(),
};
