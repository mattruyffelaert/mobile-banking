import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { jwtSecretProblem } from '../src/config.js';

const apiDir = fileURLToPath(new URL('..', import.meta.url));
const repoFile = (path: string) => readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8');
const randomSecret = () => randomBytes(32).toString('hex');

// Starts the real entry point (src/server.ts) the way the runtime image does, without apps/api/.env.
function startServer(env: Record<string, string | undefined>): Promise<{ code: number | null; output: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], {
      cwd: apiDir,
      env: { PATH: process.env.PATH, DATABASE_URL: process.env.DATABASE_URL, DOTENV_CONFIG_PATH: '/nonexistent', PORT: '0', ...env },
    });
    let output = '';
    const timer = setTimeout(() => { child.kill(); reject(new Error(`server neither started nor failed:\n${output}`)); }, 15_000);
    const onData = (chunk: Buffer) => {
      output += chunk;
      if (output.includes('listening')) child.kill('SIGTERM');
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('exit', (code) => { clearTimeout(timer); resolve({ code, output }); });
  });
}

describe('JWT secret (specs/features/001-authentication.md)', () => {
  it('AUTH-10: every JWT_SECRET committed to the repo counts as a placeholder', () => {
    const committed = [
      /^JWT_SECRET=(.*)$/m.exec(repoFile('apps/api/.env.example'))?.[1],
      /^JWT_SECRET=(.*)$/m.exec(repoFile('apps/api/.env.test'))?.[1],
      /^\s*JWT_SECRET:\s*(\S+)\s*$/m.exec(repoFile('infra/k8s/secret.example.yaml'))?.[1],
      'dev-only-change-me-in-production-0123456789', // the old docker-compose default
    ];
    for (const secret of committed) {
      expect(secret).toBeTruthy();
      expect(jwtSecretProblem(secret), secret).toMatch(/placeholder/);
    }
    expect(repoFile('infra/docker-compose.yml')).toMatch(/JWT_SECRET: \$\{JWT_SECRET:\?/);
  });

  it('AUTH-10: secrets must be at least 32 bytes', () => {
    expect(jwtSecretProblem(undefined)).toMatch(/not set/);
    expect(jwtSecretProblem('')).toMatch(/not set/);
    expect(jwtSecretProblem('k'.repeat(31))).toMatch(/shorter than 32 bytes/);
    expect(jwtSecretProblem('k'.repeat(32))).toBeNull();
    expect(jwtSecretProblem(randomSecret())).toBeNull();
  });

  it.each([
    ['is missing', undefined, /JWT_SECRET is not set/],
    ['is the .env.example placeholder', 'replace-with-32+-random-characters', /placeholder/],
    ['is the k8s example placeholder', 'change-me-to-32-plus-random-characters', /placeholder/],
    ['is shorter than 32 bytes', randomBytes(15).toString('hex'), /shorter than 32 bytes/],
  ])('AUTH-10: production refuses to start when JWT_SECRET %s', async (_label, secret, message) => {
    const { code, output } = await startServer({ NODE_ENV: 'production', JWT_SECRET: secret });
    expect(code).not.toBe(0);
    expect(output).toMatch(message);
    expect(output).toMatch(/Refusing to start with NODE_ENV=production/);
    expect(output).not.toMatch(/listening/);
    if (secret) expect(output).not.toContain(secret);
  });

  it('AUTH-10: production starts with a random 32-byte secret', async () => {
    const { output } = await startServer({ NODE_ENV: 'production', JWT_SECRET: randomSecret() });
    expect(output).toMatch(/listening/);
    expect(output).not.toMatch(/Warning|Refusing/);
  });

  it('AUTH-11: production refuses to start with CORS_ORIGIN=*', async () => {
    const { code, output } = await startServer({ NODE_ENV: 'production', JWT_SECRET: randomSecret(), CORS_ORIGIN: '*' });
    expect(code).not.toBe(0);
    expect(output).toMatch(/CORS_ORIGIN .*\* is refused/);
    expect(output).not.toMatch(/listening/);
  });

  it('AUTH-11: the Docker dev stack allows its web app origin', () => {
    expect(repoFile('infra/docker-compose.dev.yml')).toMatch(/CORS_ORIGIN: \$\{CORS_ORIGIN:-http:\/\/localhost:\$\{WEB_PORT:-8081\}\}/);
    expect(repoFile('infra/k8s/api.yaml')).not.toMatch(/name: CORS_ORIGIN/);
  });

  it('AUTH-10: outside production a placeholder only warns, without printing it', async () => {
    const secret = 'replace-with-32+-random-characters';
    const { output } = await startServer({ NODE_ENV: 'development', JWT_SECRET: secret });
    expect(output).toMatch(/Warning: JWT_SECRET is a placeholder/);
    expect(output).toMatch(/listening/);
    expect(output).not.toContain(secret);
  });
});
