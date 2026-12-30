import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { config as loadEnv } from 'dotenv';

const apiDir = resolve(import.meta.dirname, '..');

/** DATABASE_URL from `.env.test`; its database must exist and is where per-checkout databases are created from. */
export function baseTestDatabaseUrl(): string {
  const url = process.env.TEST_DATABASE_URL ?? loadEnv({ path: resolve(apiDir, '.env.test') }).parsed?.DATABASE_URL;
  if (!url) throw new Error('Set DATABASE_URL in apps/api/.env.test (or TEST_DATABASE_URL)');
  return url;
}

/**
 * Each checkout (clone or git worktree) gets its own test database, named after a hash of
 * its path, because the suite truncates every table between tests: two checkouts sharing
 * one database break each other's tests. Set TEST_DATABASE_URL to use one database as is.
 */
export function testDatabaseUrl(): string {
  if (process.env.TEST_DATABASE_URL) return process.env.TEST_DATABASE_URL;
  const url = new URL(baseTestDatabaseUrl());
  const base = url.pathname.slice(1);
  const suffix = createHash('sha256').update(apiDir).digest('hex').slice(0, 8);
  url.pathname = `/${base}_${suffix}`;
  return url.toString();
}
