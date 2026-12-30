import 'dotenv/config';

const isProd = process.env.NODE_ENV === 'production';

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

export const config = {
  port: Number(process.env.PORT ?? 4000),
  jwtSecret: jwtSecret(),
  jwtTtlSeconds: 60 * 60, // AUTH-4
  bcryptRounds: Math.max(10, Number(process.env.BCRYPT_ROUNDS ?? 10)),
  maxFailedLogins: 5, // AUTH-6
  lockMinutes: 15, // AUTH-6
  maxAmountCents: 1_000_000, // TXN-4
  corsOrigin: process.env.CORS_ORIGIN ?? '*',
};
