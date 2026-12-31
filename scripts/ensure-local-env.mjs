#!/usr/bin/env node
// Gives this checkout random local secrets (AUTH-10), so nothing runs with a value from the repo:
// - apps/api/.env: created from .env.example; JWT_SECRET replaced if it is empty, shorter
//   than 32 bytes, or a placeholder.
// - infra/.env: JWT_SECRET for `docker compose -f infra/docker-compose.yml`, which has no default.
// Existing good values are left alone. Run by scripts/setup-env.sh and scripts/setup-worktree.sh.
import { randomBytes } from 'node:crypto';
import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const example = join(root, 'apps/api/.env.example');
const committed = ['apps/api/.env.example', 'apps/api/.env.test']
  .filter((file) => existsSync(join(root, file)))
  .map((file) => /^JWT_SECRET=(.*)$/m.exec(readFileSync(join(root, file), 'utf8'))?.[1].trim());

const weak = (value) =>
  !value || Buffer.byteLength(value) < 32 || committed.includes(value) || /change-?me|replace-with|placeholder/i.test(value);

function ensureSecret(file, createFrom) {
  const name = relative(root, file);
  if (!existsSync(file)) {
    if (createFrom) copyFileSync(createFrom, file);
    else writeFileSync(file, '');
    console.log(`${name}: created`);
  }
  const text = readFileSync(file, 'utf8');
  const line = /^JWT_SECRET=(.*)$/m.exec(text);
  const current = line?.[1].trim().replace(/^(['"])(.*)\1$/, '$2');
  if (line && !weak(current)) return;
  const fresh = `JWT_SECRET=${randomBytes(32).toString('hex')}`;
  const next = line ? text.replace(line[0], fresh) : `${text}${text && !text.endsWith('\n') ? '\n' : ''}${fresh}\n`;
  writeFileSync(file, next);
  console.log(`${name}: ${line ? 'replaced a placeholder or short JWT_SECRET with' : 'added'} a random local secret`);
}

ensureSecret(join(root, 'apps/api/.env'), example);
ensureSecret(join(root, 'infra/.env'));
