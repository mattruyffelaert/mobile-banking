import { EventEmitter } from 'node:events';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { parse } from 'yaml';
import { Prisma } from '@prisma/client';
import { createApp } from '../src/app.js';
import { MAX_SHUTDOWN_MS, shutdownConfig } from '../src/config.js';
import { prisma } from '../src/db.js';
import { lifecycle } from '../src/lifecycle.js';
import { createLogger } from '../src/logger.js';
import { createMetricsApp } from '../src/metrics.js';
import { CRASH_GRACE_MS, manageShutdown, type ShutdownOptions } from '../src/shutdown.js';
import { withContractCheck } from './contract.js';
import { auth, registerUser, testAppOptions } from './helpers.js';

type Line = Record<string, any>;
type Reply = { status: number; headers: http.IncomingHttpHeaders; body: any };

const cleanups: (() => void)[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const c of cleanups.splice(0)) c();
  lifecycle.shuttingDown = false;
  lifecycle.crashed = false;
});

const listen = (server: http.Server) =>
  new Promise<number>((resolve) => server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port)));

/** An API server and metrics server under manageShutdown, with injected signals and exit. */
async function harness(options: Partial<ShutdownOptions> = {}) {
  const raw: string[] = [];
  const logger = createLogger({ level: 'debug', destination: { write: (s: string) => void raw.push(s) } });
  const server = http.createServer(withContractCheck(createApp({ ...testAppOptions, logger })));
  const metricsServer = http.createServer(createMetricsApp());
  const [port] = await Promise.all([listen(server), listen(metricsServer)]);
  const events = new EventEmitter();
  let resolveExit!: (code: number) => void;
  const exited = new Promise<number>((r) => (resolveExit = r));
  const exit = vi.fn((code: number) => resolveExit(code));
  const disconnect = vi.fn(async () => {});
  const agent = new http.Agent({ keepAlive: true });
  cleanups.push(() => {
    agent.destroy();
    for (const s of [server, metricsServer]) {
      s.closeAllConnections();
      s.close();
    }
  });
  manageShutdown({ server, metricsServer, disconnect, logger, drainMs: 0, timeoutMs: 2_000, exit, events, ...options });

  const get = (path: string, opts: { token?: string; keepAlive?: boolean } = {}) =>
    new Promise<Reply>((resolve, reject) => {
      const req = http.get(
        { host: '127.0.0.1', port, path, agent: opts.keepAlive ? agent : false, headers: opts.token ? auth(opts.token) : {} },
        (res) => {
          let data = '';
          res.setEncoding('utf8');
          res.on('data', (c) => (data += c));
          res.on('end', () => resolve({ status: res.statusCode!, headers: res.headers, body: data ? JSON.parse(data) : undefined }));
        },
      );
      req.on('error', reject);
    });
  const lines = () => raw.map((s) => JSON.parse(s) as Line);
  return { server, metricsServer, events, exit, exited, disconnect, agent, get, lines, text: () => raw.join('') };
}

/** /accounts answers after `ms`, or never. */
function slowAccounts(ms: number | 'never') {
  return vi
    .spyOn(prisma.account, 'findMany')
    .mockImplementation(() => new Promise((r) => (ms === 'never' ? undefined : setTimeout(() => r([]), ms))) as never);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('Shutdown (specs/features/004-observability.md)', () => {
  it.each(['SIGTERM', 'SIGINT'] as const)('OBS-34: on %s, readiness fails at once while other routes keep serving for the drain', async (signal) => {
    const u = await registerUser();
    const h = await harness({ drainMs: 400 });
    h.events.emit(signal);
    expect(h.lines().find((l) => l.msg === 'shutdown started')).toMatchObject({ level: 'info', signal, drainMs: 400 });
    const readyz = await h.get('/readyz');
    expect([readyz.status, readyz.body.error]).toEqual([503, { code: 'NOT_READY', message: 'Shutting down' }]);
    expect((await h.get('/health')).status).toBe(503);
    expect((await h.get('/livez')).status).toBe(200);
    expect((await h.get('/accounts', { token: u.token })).status).toBe(200);
    expect(h.exit).not.toHaveBeenCalled();
    expect(await h.exited).toBe(0);
  });

  it('OBS-34: the drain defaults to 10 s in production and 0 elsewhere', () => {
    expect(shutdownConfig({ NODE_ENV: 'production' })).toEqual({ drainMs: 10_000, timeoutMs: 15_000 });
    expect(shutdownConfig({})).toEqual({ drainMs: 0, timeoutMs: 15_000 });
    expect(shutdownConfig({ SHUTDOWN_DRAIN_MS: '2000', SHUTDOWN_TIMEOUT_MS: '5000' })).toEqual({ drainMs: 2_000, timeoutMs: 5_000 });
  });

  it('OBS-35: after the drain it stops accepting, finishes in-flight requests with Connection: close, then closes metrics and Prisma and exits 0', async () => {
    const u = await registerUser();
    const h = await harness();
    slowAccounts(300);
    const inFlight = h.get('/accounts', { token: u.token, keepAlive: true });
    await sleep(50);
    h.events.emit('SIGTERM');
    await sleep(50);
    await expect(h.get('/livez')).rejects.toThrow(/ECONNREFUSED/);
    expect(h.disconnect).not.toHaveBeenCalled();
    const res = await inFlight;
    expect(res.status).toBe(200);
    expect(res.headers.connection).toBe('close');
    expect(await h.exited).toBe(0);
    expect(h.metricsServer.listening).toBe(false);
    expect(h.disconnect).toHaveBeenCalledOnce();
    expect(h.lines().at(-1)).toMatchObject({ level: 'info', msg: 'shutdown complete' });
  });

  it('OBS-35: idle keep-alive connections are closed instead of holding shutdown open', async () => {
    const h = await harness();
    expect((await h.get('/livez', { keepAlive: true })).headers.connection).toBe('keep-alive');
    const started = Date.now();
    h.events.emit('SIGTERM');
    expect(await h.exited).toBe(0);
    expect(Date.now() - started).toBeLessThan(1_000);
  });

  it('OBS-35: if requests are still open at SHUTDOWN_TIMEOUT_MS, it logs the count at error and exits 1', async () => {
    const u = await registerUser();
    const h = await harness({ timeoutMs: 300 });
    slowAccounts('never');
    void h.get('/accounts', { token: u.token, keepAlive: true }).catch(() => {});
    await sleep(50);
    const started = Date.now();
    h.events.emit('SIGTERM');
    expect(await h.exited).toBe(1);
    expect(Date.now() - started).toBeGreaterThanOrEqual(280);
    expect(h.lines().find((l) => l.msg === 'shutdown timed out')).toMatchObject({ level: 'error', openRequests: 1 });
    expect(h.disconnect).not.toHaveBeenCalled();
  });

  it('OBS-37: the crash 503 keeps CORS headers so browsers can read it', async () => {
    lifecycle.crashed = true;
    const app = withContractCheck(createApp(testAppOptions));
    const res = await request(app).get('/accounts').set('Origin', 'http://localhost:8081');
    expect(res.status).toBe(503);
    expect(res.headers['access-control-allow-origin']).toBe('http://localhost:8081'); // AUTH-11
    expect(res.body.error.code).toBe('NOT_READY');
  });

  it('OBS-35: a Prometheus scrape in progress does not hold shutdown open', async () => {
    const h = await harness();
    vi.spyOn(prisma, '$queryRaw').mockImplementation(() => new Promise((r) => setTimeout(() => r([]), 3_000)) as never);
    const metricsPort = (h.metricsServer.address() as AddressInfo).port;
    const scrape = new Promise((resolve) => {
      const req = http.get({ host: '127.0.0.1', port: metricsPort, path: '/metrics', agent: h.agent }, resolve);
      req.on('error', resolve);
    });
    await sleep(50);
    const started = Date.now();
    h.events.emit('SIGTERM');
    expect(await h.exited).toBe(0);
    expect(Date.now() - started).toBeLessThan(1_000);
    await scrape;
  });
  it('OBS-36: startup fails when drain plus timeout exceeds 28 s or a value is not a whole number', () => {
    expect(MAX_SHUTDOWN_MS).toBe(28_000);
    expect(shutdownConfig({ SHUTDOWN_DRAIN_MS: '13000', SHUTDOWN_TIMEOUT_MS: '15000' })).toEqual({ drainMs: 13_000, timeoutMs: 15_000 });
    expect(() => shutdownConfig({ SHUTDOWN_DRAIN_MS: '13001', SHUTDOWN_TIMEOUT_MS: '15000' })).toThrow(/at most 28000/);
    expect(() => shutdownConfig({ NODE_ENV: 'production', SHUTDOWN_TIMEOUT_MS: '20000' })).toThrow(/at most 28000/);
    for (const bad of ['10s', 'abc', '1e3', '-5', '2.5']) {
      expect(() => shutdownConfig({ SHUTDOWN_DRAIN_MS: bad }), bad).toThrow(/SHUTDOWN_DRAIN_MS/);
      expect(() => shutdownConfig({ SHUTDOWN_TIMEOUT_MS: bad }), bad).toThrow(/SHUTDOWN_TIMEOUT_MS/);
    }
  });

  it('OBS-36: a second signal during shutdown exits 1 at once', async () => {
    const h = await harness({ drainMs: 5_000 });
    h.events.emit('SIGTERM');
    const started = Date.now();
    h.events.emit('SIGINT');
    expect(await h.exited).toBe(1);
    expect(Date.now() - started).toBeLessThan(100);
    expect(h.lines().find((l) => l.msg === 'second signal during shutdown, exiting now')).toMatchObject({ level: 'error', signal: 'SIGINT' });
  });

  it('OBS-36: docker compose gives the API a 30 s stop grace period', () => {
    const compose = parse(readFileSync(join(__dirname, '../../../infra/docker-compose.yml'), 'utf8'));
    expect(compose.services.api.stop_grace_period).toBe('30s');
  });

  it('OBS-37: an uncaught exception logs fatal with the stack, answers new requests 503 except /livez, lets in-flight requests finish and exits 1', async () => {
    const u = await registerUser();
    const h = await harness({ drainMs: 5_000 });
    slowAccounts(300);
    const inFlight = h.get('/accounts', { token: u.token, keepAlive: true });
    await sleep(50);
    const started = Date.now();
    h.events.emit('uncaughtException', new TypeError('kaboom'));
    const fatal = h.lines().find((l) => l.level === 'fatal');
    expect(fatal).toMatchObject({ msg: 'uncaught exception', err: { type: 'TypeError', message: 'kaboom' } });
    expect(fatal!.err.stack).toContain('shutdown.test.ts');
    const fresh = await h.get('/accounts', { token: u.token });
    expect([fresh.status, fresh.body.error.code]).toEqual([503, 'NOT_READY']);
    expect((await h.get('/me')).status).toBe(503);
    expect((await h.get('/readyz')).status).toBe(503);
    expect((await h.get('/livez')).status).toBe(200);
    expect((await inFlight).status).toBe(200);
    expect(await h.exited).toBe(1);
    expect(Date.now() - started).toBeLessThan(CRASH_GRACE_MS);
  });

  it('OBS-37: in-flight requests get at most the crash grace period (5 s by default), then the process exits 1', async () => {
    expect(CRASH_GRACE_MS).toBe(5_000);
    const u = await registerUser();
    const h = await harness({ crashGraceMs: 250 });
    slowAccounts('never');
    void h.get('/accounts', { token: u.token, keepAlive: true }).catch(() => {});
    await sleep(50);
    const started = Date.now();
    h.events.emit('unhandledRejection', new Error('lost promise'));
    expect(await h.exited).toBe(1);
    expect(Date.now() - started).toBeGreaterThanOrEqual(230);
    expect(h.lines().find((l) => l.msg === 'exiting after crash')).toMatchObject({ level: 'error', openRequests: 1 });
    expect(h.disconnect).not.toHaveBeenCalled();
  });

  it('OBS-37: a crash during the drain skips the rest of it, and fatal Prisma errors keep only their first line', async () => {
    const h = await harness({ drainMs: 10_000 });
    h.events.emit('SIGTERM');
    const prismaErr = new Prisma.PrismaClientKnownRequestError('Query failed\n  where: { email: "crash-leak@test.dev" }', {
      code: 'P2010',
      clientVersion: Prisma.prismaVersion.client,
    });
    const started = Date.now();
    h.events.emit('unhandledRejection', prismaErr);
    expect(await h.exited).toBe(1);
    expect(Date.now() - started).toBeLessThan(500);
    expect(h.lines().find((l) => l.level === 'fatal')).toMatchObject({
      msg: 'unhandled rejection',
      err: { type: 'PrismaClientKnownRequestError', message: 'Query failed', code: 'P2010' },
    });
    expect(h.text()).not.toContain('crash-leak@test.dev');
  });
});
