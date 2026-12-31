import 'dotenv/config';

const isProd = process.env.NODE_ENV === 'production';

function required(name: string, devDefault: string): string {
  const value = process.env[name];
  if (value) return value;
  if (isProd) throw new Error(`Missing required env var ${name}`);
  return devDefault;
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
};
