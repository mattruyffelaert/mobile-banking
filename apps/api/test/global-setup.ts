import { execSync } from 'node:child_process';
import { PrismaClient } from '@prisma/client';
import { baseTestDatabaseUrl, testDatabaseUrl } from './database-url.js';

async function ensureDatabase(url: string) {
  const name = new URL(url).pathname.slice(1);
  if (!/^[A-Za-z0-9_]+$/.test(name)) throw new Error(`Unexpected test database name: ${name}`);
  const admin = new PrismaClient({ datasourceUrl: baseTestDatabaseUrl() });
  try {
    const rows = await admin.$queryRaw<unknown[]>`SELECT 1 FROM pg_database WHERE datname = ${name}`;
    if (rows.length === 0) {
      try {
        await admin.$executeRawUnsafe(`CREATE DATABASE "${name}"`);
      } catch (e) {
        // Another run in the same checkout created it first.
        if (!String(e).includes('already exists')) throw e;
      }
    }
  } finally {
    await admin.$disconnect();
  }
}

export default async function setup() {
  const url = testDatabaseUrl();
  if (url !== baseTestDatabaseUrl()) await ensureDatabase(url);
  execSync('npx prisma migrate deploy', { env: { ...process.env, DATABASE_URL: url }, stdio: 'ignore' });
}
