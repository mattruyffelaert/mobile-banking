#!/usr/bin/env node
// Migration gate (AGENTS.md: "Every schema change is a new Prisma migration. Never edit an
// applied migration."). Three checks:
//   1. Migrations that exist on the base branch are unchanged (not edited, renamed or deleted).
//   2. New migrations contain no destructive SQL unless the file says why, with a line
//      `-- destructive-ok: <reason>`. Old API pods keep running against the new schema
//      during a rollout, so removals belong in a later release (expand, then contract).
//   3. schema.prisma matches what the migrations build (needs Postgres for a shadow database).
// Usage: node scripts/check-migrations.mjs [--base <git ref>] [--skip-drift]
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const apiDir = join(root, 'apps/api');
const migrationsRel = 'apps/api/prisma/migrations';
const args = process.argv.slice(2);
const argValue = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);

const git = (...a) => execFileSync('git', ['-C', root, ...a], { encoding: 'utf8' }).trim();
const failures = [];
const ok = (msg) => console.log(`✓ ${msg}`);
const fail = (msg) => {
  failures.push(msg);
  console.log(`✗ ${msg}`);
};

// 1. Committed migrations are immutable.
const base =
  argValue('--base') ??
  process.env.MIGRATIONS_BASE ??
  ['origin/main', 'main'].find((ref) => {
    try {
      git('rev-parse', '--verify', '--quiet', ref);
      return true;
    } catch {
      return false;
    }
  });
let added = [];
if (!base) {
  console.log('- No base branch found (origin/main or main); skipping the immutability check');
} else {
  const mergeBase = git('merge-base', base, 'HEAD');
  // Compare the merge base with the working tree, so uncommitted edits are caught too.
  const changes = git('diff', '--name-status', '--find-renames', mergeBase, '--', migrationsRel)
    .split('\n')
    .filter(Boolean)
    .map((line) => line.split('\t'));
  const untracked = git('ls-files', '--others', '--exclude-standard', '--', migrationsRel).split('\n').filter(Boolean);
  const changed = changes.filter(([status, path]) => status !== 'A' && path.endsWith('/migration.sql'));
  if (changed.length) {
    for (const [status, ...paths] of changed) fail(`${paths.join(' -> ')} existed on ${base} and was ${{ M: 'edited', D: 'deleted' }[status] ?? 'renamed'}`);
  } else {
    ok(`migrations on ${base} are unchanged`);
  }
  added = [...changes.filter(([s]) => s === 'A').map(([, p]) => p), ...untracked].filter((p) => p.endsWith('/migration.sql'));
}

// 2. New migrations are additive.
const DESTRUCTIVE = [
  [/\bDROP\s+(TABLE|COLUMN|SCHEMA|TYPE|CONSTRAINT)\b/i, 'drops a $1'],
  [/\bALTER\s+TABLE\b[^;]*\bDROP\b(?!\s+(DEFAULT|NOT\s+NULL|COLUMN|CONSTRAINT))/i, 'drops something from a table'],
  [/\bALTER\s+COLUMN\b[^;]*\b(TYPE|SET\s+DATA\s+TYPE)\b/i, 'changes a column type'],
  [/\bALTER\s+COLUMN\b[^;]*\bSET\s+NOT\s+NULL\b/i, 'makes a column NOT NULL'],
  [/\bRENAME\b/i, 'renames a table or column'],
  [/\b(TRUNCATE|DELETE\s+FROM)\b/i, 'deletes rows'],
];
for (const rel of added) {
  const sql = readFileSync(join(root, rel), 'utf8');
  const stripped = sql.replace(/--.*$/gm, '');
  const hits = DESTRUCTIVE.filter(([re]) => re.test(stripped)).map(([re, why]) => why.replace('$1', re.exec(stripped)[1]?.toLowerCase() ?? ''));
  if (!hits.length) ok(`${rel} is additive`);
  else if (/--\s*destructive-ok:\s*\S/.test(sql)) ok(`${rel} ${hits.join(', ')} (allowed: destructive-ok comment)`);
  else fail(`${rel} ${hits.join(', ')}. Split it into an additive release first, or add "-- destructive-ok: <reason>"`);
}
if (base && !added.length) ok('no new migrations');

// 3. schema.prisma matches the migrations.
if (args.includes('--skip-drift')) {
  console.log('- Drift check skipped (--skip-drift)');
} else {
  const shadowUrl = process.env.SHADOW_DATABASE_URL ?? (await shadowDatabase());
  try {
    execFileSync(
      'npx',
      ['prisma', 'migrate', 'diff', '--from-migrations', 'prisma/migrations', '--to-schema-datamodel', 'prisma/schema.prisma', '--shadow-database-url', shadowUrl, '--exit-code'],
      { cwd: apiDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
    );
    ok('schema.prisma matches the migrations');
  } catch (e) {
    if (e.status === 2) {
      fail(`schema.prisma differs from the migrations. Create one: cd apps/api && npx prisma migrate dev --name <change>\n${e.stdout}`);
    } else {
      fail(`could not compare schema.prisma with the migrations:\n${e.stderr || e.message}`);
    }
  }
}

/** A scratch database for Prisma's shadow, next to this checkout's test database. */
async function shadowDatabase() {
  const envFile = join(apiDir, '.env.test');
  const baseUrl = process.env.TEST_DATABASE_URL ?? (existsSync(envFile) && /^DATABASE_URL=(.*)$/m.exec(readFileSync(envFile, 'utf8'))?.[1].trim());
  if (!baseUrl) throw new Error('Set SHADOW_DATABASE_URL, or DATABASE_URL in apps/api/.env.test');
  const url = new URL(baseUrl);
  const name = `${url.pathname.slice(1)}_shadow_${createHash('sha256').update(apiDir).digest('hex').slice(0, 8)}`;
  const { PrismaClient } = createRequire(join(apiDir, 'package.json'))('@prisma/client');
  const admin = new PrismaClient({ datasourceUrl: baseUrl });
  try {
    const rows = await admin.$queryRawUnsafe('SELECT 1 FROM pg_database WHERE datname = $1', name);
    if (!rows.length) await admin.$executeRawUnsafe(`CREATE DATABASE "${name}"`);
  } finally {
    await admin.$disconnect();
  }
  url.pathname = `/${name}`;
  return url.toString();
}

if (failures.length) {
  console.error(`\nMigration check failed (${failures.length}).`);
  process.exit(1);
}
console.log('\nMigration check OK.');
