import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { Prisma } from '@prisma/client';
import { createApp } from '../src/app.js';
import { prisma } from '../src/db.js';
import { lifecycle } from '../src/lifecycle.js';
import { createLogger, redact, REDACTED, requestContext } from '../src/logger.js';
import { withContractCheck } from './contract.js';
import { auth, registerUser, testAppOptions } from './helpers.js';

type Line = Record<string, any>;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** An app whose JSON log lines are captured in memory. */
function capture(level = 'debug') {
  const raw: string[] = [];
  const logger = createLogger({ level, destination: { write: (s: string) => void raw.push(s) } });
  const app = withContractCheck(createApp({ ...testAppOptions, logger }));
  const lines = () => raw.map((s) => JSON.parse(s) as Line);
  return { app, raw, lines, api: () => request(app), text: () => raw.join('') };
}

// 'finish' can fire a tick after the client has the response.
const settle = () => new Promise((r) => setTimeout(r, 20));
const completed = (lines: Line[]) => lines.filter((l) => l.msg === 'request completed');

afterEach(() => {
  vi.restoreAllMocks();
  lifecycle.shuttingDown = false;
  lifecycle.crashed = false;
});

describe('Observability (specs/features/004-observability.md)', () => {
  describe('Request IDs', () => {
    it('OBS-1: generates a UUID v4 X-Request-Id when the request has none', async () => {
      const { api } = capture();
      const res = await api().get('/livez');
      expect(res.headers['x-request-id']).toMatch(UUID);
      const notFound = await api().get('/nope');
      expect(notFound.headers['x-request-id']).toMatch(UUID);
    });

    it('OBS-1: reuses a well-formed incoming X-Request-Id', async () => {
      const { api, lines } = capture();
      const res = await api().get('/livez').set('X-Request-Id', 'client-req_1.2');
      expect(res.headers['x-request-id']).toBe('client-req_1.2');
      await settle();
      expect(completed(lines())[0]!.reqId).toBe('client-req_1.2');
    });

    it.each([
      ['bad id!', 'illegal characters'],
      ['a'.repeat(65), 'too long'],
      ['{"x":1}', 'JSON'],
    ])('OBS-1: replaces malformed X-Request-Id %j (%s) and never logs it', async (bad) => {
      const { api, text } = capture();
      const res = await api().get('/livez').set('X-Request-Id', bad);
      expect(res.headers['x-request-id']).toMatch(UUID);
      await settle();
      expect(text()).not.toContain(bad);
    });

    it('OBS-2: CORS exposes X-Request-Id and Retry-After and keeps Idempotent-Replayed', async () => {
      const { api } = capture();
      const res = await api().get('/livez').set('Origin', 'http://localhost:8081');
      const exposed = String(res.headers['access-control-expose-headers']).split(',').map((s) => s.trim());
      expect(exposed).toEqual(expect.arrayContaining(['Idempotent-Replayed', 'X-Request-Id', 'Retry-After']));
    });
  });

  describe('Structured logs', () => {
    it('OBS-3: logs one JSON object per line with time, string level, service and msg', async () => {
      const { api, raw } = capture();
      await api().get('/nope');
      await settle();
      expect(raw.length).toBeGreaterThan(0);
      for (const s of raw) {
        expect(s.endsWith('\n')).toBe(true);
        expect(s.trimEnd()).not.toContain('\n');
        const line = JSON.parse(s);
        expect(new Date(line.time).toISOString()).toBe(line.time);
        expect(['debug', 'info', 'warn', 'error', 'fatal']).toContain(line.level);
        expect(line.service).toBe('mobilebank-api');
        expect(line.msg).toBeTypeOf('string');
      }
    });

    it('OBS-3: respects the level threshold', async () => {
      const { api, lines } = capture('warn');
      await api().get('/livez');
      await api().get('/nope');
      await settle();
      expect(lines().map((l) => l.level)).toEqual(['warn']);
    });

    it('OBS-3: app code never writes to the console', async () => {
      const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) => vi.spyOn(console, m));
      const { api } = capture();
      const u = await registerUser();
      await api().post('/auth/login').send({ email: u.email, password: 'wrong-Passw0rd' });
      await api().get('/accounts').set(auth(u.token));
      await api().get('/nope');
      vi.spyOn(prisma.account, 'findMany').mockRejectedValueOnce(new Error('boom'));
      await api().get('/accounts').set(auth(u.token));
      for (const spy of spies) expect(spy).not.toHaveBeenCalled();
    });

    it('OBS-4: one `request completed` line per request with method, route, status, durationMs', async () => {
      const { api, lines } = capture();
      const res = await api().post('/auth/register').send({ email: 'obs4@test.dev', password: 'Passw0rd!' });
      await settle();
      const done = completed(lines());
      expect(done).toHaveLength(1);
      expect(done[0]).toMatchObject({ level: 'info', method: 'POST', route: '/auth/register', status: 201, reqId: res.headers['x-request-id'] });
      expect(done[0]!.durationMs).toBeTypeOf('number');
      expect(done[0]).not.toHaveProperty('userId');
    });

    it('OBS-4: adds userId for authenticated requests and uses warn for 4xx, error for 5xx', async () => {
      const u = await registerUser();
      const { api, lines } = capture();
      await api().get('/accounts').set(auth(u.token));
      await api().get('/accounts');
      vi.spyOn(prisma.account, 'findMany').mockRejectedValueOnce(new Error('boom'));
      await api().get('/accounts').set(auth(u.token));
      await settle();
      const [ok, unauth, failed] = completed(lines());
      expect(ok).toMatchObject({ level: 'info', status: 200, userId: u.user.id });
      expect(unauth).toMatchObject({ level: 'warn', status: 401 });
      expect(failed).toMatchObject({ level: 'error', status: 500, userId: u.user.id });
    });

    it('OBS-4: a request the client abandons is logged once with aborted: true and status 499', async () => {
      const u = await registerUser();
      const { app, lines } = capture();
      vi.spyOn(prisma.account, 'findMany').mockImplementationOnce(
        () => new Promise((resolve) => setTimeout(() => resolve([]), 300)) as never,
      );
      const server = app.listen(0);
      try {
        const { port } = server.address() as AddressInfo;
        await new Promise<void>((resolve) => {
          const req = http.get({ port, path: '/accounts', headers: auth(u.token) });
          req.on('error', () => resolve());
          setTimeout(() => {
            req.destroy();
            resolve();
          }, 50);
        });
        await new Promise((r) => setTimeout(r, 400));
      } finally {
        server.close();
      }
      const done = completed(lines());
      expect(done).toHaveLength(1);
      expect(done[0]).toMatchObject({ route: '/accounts', status: 499, aborted: true });
    });

    it('OBS-5: route is the template with its mount path, never the raw URL', async () => {
      const u = await registerUser();
      const { api, lines, text } = capture();
      await api().post(`/accounts/${u.accountId}/withdraw`).set(auth(u.token)).send({ amountCents: 1 });
      await api().get('/accounts?secretQuery=1').set(auth(u.token));
      await settle();
      expect(completed(lines()).map((l) => l.route)).toEqual(['/accounts/:id/withdraw', '/accounts']);
      expect(text()).not.toContain(u.accountId);
      expect(text()).not.toContain('secretQuery');
    });

    it('OBS-5: the route template keeps the registered spelling whatever case the client uses', async () => {
      const { api, lines } = capture();
      await api().post('/AUTH/LOGIN').send({ email: 'nobody@test.dev', password: 'Passw0rd!' });
      await api().get('/Accounts/');
      await settle();
      expect(completed(lines()).map((l) => [l.route, l.status])).toEqual([
        ['/auth/login', 401],
        ['unmatched', 401],
      ]);
    });
    it('OBS-5: requests that match no route are logged as unmatched', async () => {
      const u = await registerUser();
      const { api, lines, text } = capture();
      await api().get('/no/such/path?token=abc');
      await api().post('/auth/login').set('Content-Type', 'application/json').send('{"email":');
      await api().get(`/accounts/${u.accountId}/transactions`);
      await settle();
      const done = completed(lines());
      expect(done.map((l) => [l.route, l.status])).toEqual([
        ['unmatched', 404],
        ['unmatched', 400],
        ['unmatched', 401],
      ]);
      expect(text()).not.toContain('/no/such/path');
    });

    it('OBS-6: health checks log at debug when OK and warn when not ready', async () => {
      const { api, lines } = capture();
      await api().get('/livez');
      await api().get('/readyz');
      await api().get('/health');
      vi.spyOn(prisma, '$queryRaw').mockRejectedValue(new Error('db down'));
      await api().get('/readyz');
      await api().get('/health');
      await settle();
      expect(completed(lines()).map((l) => [l.route, l.level])).toEqual([
        ['/livez', 'debug'],
        ['/readyz', 'debug'],
        ['/health', 'debug'],
        ['/readyz', 'warn'],
        ['/health', 'warn'],
      ]);
    });

    it('OBS-7: every line logged while handling a request carries its reqId', async () => {
      const u = await registerUser();
      const { api, lines } = capture();
      vi.spyOn(prisma.account, 'findMany').mockRejectedValueOnce(new Error('boom'));
      const res = await api().get('/accounts').set(auth(u.token)).set('X-Request-Id', 'trace-me');
      await settle();
      const all = lines();
      expect(all.length).toBeGreaterThanOrEqual(2);
      expect(all.every((l) => l.reqId === 'trace-me')).toBe(true);
      expect(res.headers['x-request-id']).toBe('trace-me');
    });

    it('OBS-8: a 500 is logged once at error with an allowlisted err and stack; the response stays generic', async () => {
      const u = await registerUser();
      const { api, lines, text } = capture();
      const boom = Object.assign(new TypeError('boom at line'), {
        code: 'E_BOOM',
        body: 'SECRET-BODY-VALUE',
        meta: { target: 'SECRET-META-VALUE' },
      });
      vi.spyOn(prisma.account, 'findMany').mockRejectedValueOnce(boom);
      const res = await api().get('/accounts').set(auth(u.token));
      await settle();
      expect(res.status).toBe(500);
      expect(res.body).toEqual({ error: { code: 'INTERNAL', message: 'Something went wrong' } });
      const errors = lines().filter((l) => l.msg === 'unhandled error');
      expect(errors).toHaveLength(1);
      expect(errors[0]).toMatchObject({ level: 'error', method: 'GET', route: '/accounts', status: 500, reqId: res.headers['x-request-id'] });
      expect(Object.keys(errors[0]!.err).sort()).toEqual(['code', 'message', 'stack', 'type']);
      expect(errors[0]!.err).toMatchObject({ type: 'TypeError', message: 'boom at line', code: 'E_BOOM' });
      expect(errors[0]!.err.stack).toContain('observability.test.ts');
      expect(text()).not.toContain('SECRET-BODY-VALUE');
      expect(text()).not.toContain('SECRET-META-VALUE');
    });

    it('OBS-9: Prisma errors log only the first message line and the stack frames', async () => {
      const u = await registerUser();
      const { api, lines, text } = capture();
      const clientVersion = Prisma.prismaVersion.client;
      const validation = new Prisma.PrismaClientValidationError(
        '\nInvalid `prisma.user.create()` invocation:\n\n{ data: { email: "leak@test.dev", passwordHash: "$2a$10$LEAKEDHASH" } }\n',
        { clientVersion },
      );
      const known = new Prisma.PrismaClientKnownRequestError('Unique constraint failed\nwith args "leak2@test.dev"', {
        code: 'P2002',
        clientVersion,
        meta: { target: ['email'], value: 'leak3@test.dev' },
      });
      vi.spyOn(prisma.account, 'findMany').mockRejectedValueOnce(validation).mockRejectedValueOnce(known);
      await api().get('/accounts').set(auth(u.token));
      await api().get('/accounts').set(auth(u.token));
      await settle();
      const [v, k] = lines().filter((l) => l.msg === 'unhandled error').map((l) => l.err);
      expect(v).toMatchObject({ type: 'PrismaClientValidationError', message: 'Invalid `prisma.user.create()` invocation:' });
      expect(k).toMatchObject({ type: 'PrismaClientKnownRequestError', message: 'Unique constraint failed', code: 'P2002' });
      for (const err of [v, k]) {
        expect(err.stack.split('\n').every((frame: string) => /^\s*at /.test(frame))).toBe(true);
      }
      for (const leak of ['leak@test.dev', 'LEAKEDHASH', 'leak2@test.dev', 'leak3@test.dev']) expect(text()).not.toContain(leak);
    });

    it('OBS-9: Prisma error events are logged through the request logger with only their first line', async () => {
      const raw: string[] = [];
      const log = createLogger({ level: 'info', destination: { write: (s: string) => void raw.push(s) } });
      await requestContext.run({ reqId: 'prisma-evt', logger: log }, async () => {
        await prisma.$queryRawUnsafe('SELECT * FROM "NoSuchTable" WHERE email = $1', 'leak-evt@test.dev').catch(() => {});
      });
      const events = raw.map((s) => JSON.parse(s) as Line).filter((l) => l.prismaTarget);
      expect(events.length).toBeGreaterThan(0);
      for (const e of events) {
        expect(e).toMatchObject({ level: 'error', reqId: 'prisma-evt' });
        expect(e.msg).not.toContain('\n');
      }
      expect(raw.join('')).not.toContain('leak-evt@test.dev');
    });
    it('OBS-10: passwords, hashes, tokens, secrets and bodies never reach the logs', async () => {
      const { api, text } = capture();
      const secrets = ['Regist3r-Secret', 'N3w-Secret-pw', 'L0gin-Fail-Secret', 'Bo0m-Secret-pw'];
      const reg = await api().post('/auth/register').send({ email: 'obs10@test.dev', password: secrets[0] });
      const login = await api().post('/auth/login').send({ email: 'obs10@test.dev', password: secrets[0] });
      await api().get('/me').set(auth(login.body.token));
      const changed = await api()
        .patch('/me/password')
        .set(auth(login.body.token))
        .send({ currentPassword: secrets[0], newPassword: secrets[1] });
      await api().post('/auth/login').send({ email: 'obs10@test.dev', password: secrets[2] });
      vi.spyOn(prisma.user, 'findUnique').mockRejectedValueOnce(new Error('db exploded'));
      const failed = await api().post('/auth/login').send({ email: 'obs10@test.dev', password: secrets[3] });
      expect(failed.status).toBe(500);
      await settle();
      const user = await prisma.user.findUniqueOrThrow({ where: { email: 'obs10@test.dev' } });
      const forbidden = [
        ...secrets,
        reg.body.token,
        login.body.token,
        changed.body.token,
        user.passwordHash,
        process.env.JWT_SECRET!,
        process.env.DATABASE_URL!,
        'Bearer',
      ];
      const logs = text();
      expect(logs.length).toBeGreaterThan(0);
      for (const value of forbidden) expect(logs).not.toContain(value);
    });

    it('OBS-10: sensitive keys are redacted at any depth', () => {
      const raw: string[] = [];
      const log = createLogger({ level: 'info', destination: { write: (s: string) => void raw.push(s) } });
      log.info({ a: { b: [{ Password: 'p1', token: 't1', nested: { passwordHash: 'h1', authorization: 'Bearer x' } }] }, cookie: 'c1' }, 'x');
      expect(raw.join('')).not.toMatch(/p1|t1|h1|Bearer x|c1/);
      expect(redact({ deep: { newPassword: 'x', currentPassword: 'y', keep: 1 } })).toEqual({
        deep: { newPassword: REDACTED, currentPassword: REDACTED, keep: 1 },
      });
    });
  });

  describe('Health checks', () => {
    it('OBS-12: /livez returns 200 without touching the database, even when it is down or shutting down', async () => {
      const { api } = capture();
      const query = vi.spyOn(prisma, '$queryRaw').mockRejectedValue(new Error('db down'));
      expect((await api().get('/livez')).body).toEqual({ status: 'ok' });
      lifecycle.shuttingDown = true;
      const res = await api().get('/livez');
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ status: 'ok' });
      expect(query).not.toHaveBeenCalled();
    });

    it('OBS-13: /readyz returns 200 when the database answers', async () => {
      const res = await capture().api().get('/readyz');
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ status: 'ready' });
    });

    it('OBS-13: /readyz returns 503 NOT_READY when the database fails', async () => {
      vi.spyOn(prisma, '$queryRaw').mockRejectedValue(new Error('db down'));
      const res = await capture().api().get('/readyz');
      expect(res.status).toBe(503);
      expect(res.body).toEqual({ error: { code: 'NOT_READY', message: 'Database is unreachable' } });
    });

    it('OBS-13: /readyz returns 503 within about 2 seconds when the database hangs', async () => {
      vi.spyOn(prisma, '$queryRaw').mockReturnValue(new Promise(() => {}) as never);
      const started = Date.now();
      const res = await capture().api().get('/readyz');
      const took = Date.now() - started;
      expect(res.status).toBe(503);
      expect(took).toBeGreaterThanOrEqual(1900);
      expect(took).toBeLessThan(3000);
    });

    it('OBS-13: /readyz returns 503 once shutdown has started', async () => {
      lifecycle.shuttingDown = true;
      const res = await capture().api().get('/readyz');
      expect(res.status).toBe(503);
      expect(res.body.error).toEqual({ code: 'NOT_READY', message: 'Shutting down' });
    });

    it('OBS-14: /health is an alias of /readyz (status ready, 503 instead of 500 on failure)', async () => {
      const { api } = capture();
      const ok = await api().get('/health');
      expect(ok.status).toBe(200);
      expect(ok.body).toEqual({ status: 'ready' });
      vi.spyOn(prisma, '$queryRaw').mockRejectedValue(new Error('db down'));
      const down = await api().get('/health');
      expect(down.status).toBe(503);
      expect(down.body.error.code).toBe('NOT_READY');
    });

    it('OBS-15: k8s probes use /livez and /readyz with the specified timings', () => {
      const yaml = readFileSync(join(__dirname, '../../../infra/k8s/api.yaml'), 'utf8');
      const probe = (name: string) => {
        const block = new RegExp(`${name}:\\n((?:\\s{12,}.*\\n)+)`).exec(yaml)?.[1] ?? '';
        const num = (key: string) => Number(new RegExp(`${key}:\\s*(\\d+)`).exec(block)?.[1]);
        return {
          path: /path:\s*(\S+?)[,\s]/.exec(block)?.[1],
          period: num('periodSeconds'),
          timeout: num('timeoutSeconds'),
          failures: num('failureThreshold'),
        };
      };
      expect(probe('livenessProbe')).toEqual({ path: '/livez', period: 10, timeout: 2, failures: 3 });
      expect(probe('readinessProbe')).toEqual({ path: '/readyz', period: 5, timeout: 3, failures: 2 });
      expect(yaml).toMatch(/terminationGracePeriodSeconds:\s*30\b/);
    });
  });
});
