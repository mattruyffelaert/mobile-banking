import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { createApp, type AppOptions } from '../src/app.js';
import { apiRateLimitConfig, parseTrustProxy, rateLimitConfig } from '../src/config.js';
import { prisma } from '../src/db.js';
import { createLogger } from '../src/logger.js';
import { registry } from '../src/metrics.js';
import { clientKey, FixedWindowLimiter, MAX_KEYS } from '../src/rate-limit.js';
import { withContractCheck } from './contract.js';
import { api as sharedApi, auth, registerUser } from './helpers.js';

type Line = Record<string, any>;
const settle = () => new Promise((r) => setTimeout(r, 20));

/** A fresh app with the default limits, a controllable clock and captured logs. */
function limitedApp(options: AppOptions = {}) {
  let now = 1_000_000;
  const raw: string[] = [];
  const logger = createLogger({ level: 'debug', destination: { write: (s: string) => void raw.push(s) } });
  const app = withContractCheck(createApp({ logger, ...options, rateLimit: { now: () => now, ...options.rateLimit } }));
  return {
    api: () => request(app),
    advance: (ms: number) => {
      now += ms;
    },
    lines: () => raw.map((s) => JSON.parse(s) as Line),
    text: () => raw.join(''),
  };
}

const login = (t: { api: () => request.Agent | ReturnType<typeof request> }, body: object = { email: 'nobody@test.dev', password: 'Passw0rd!' }) =>
  t.api().post('/auth/login').send(body);
const register = (t: ReturnType<typeof limitedApp>, i: number) =>
  t.api().post('/auth/register').send({ email: `rl-${Date.now()}-${i}-${Math.random()}@test.dev`, password: 'Passw0rd!' });

async function counter(name: string, labels: Record<string, string>) {
  const { values } = await registry.getSingleMetric(name)!.get();
  return values.find((v) => Object.entries(labels).every(([k, l]) => String(v.labels[k]) === l))?.value ?? 0;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('/auth rate limit (specs/features/004-observability.md)', () => {
  it('OBS-30: the 11th login from one IP within 60 s gets 429 RATE_LIMITED with Retry-After', async () => {
    const t = limitedApp();
    for (let i = 0; i < 10; i++) expect((await login(t)).status).toBe(401);
    const res = await login(t);
    expect(res.status).toBe(429);
    expect(res.headers['retry-after']).toBe('60');
    expect(res.body).toEqual({ error: { code: 'RATE_LIMITED', message: 'Too many attempts. Try again in 60 seconds.' } });
    expect(res.headers['x-request-id']).toBeTruthy();
  });

  it('OBS-30: every outcome counts, Retry-After counts down, and the window resets after 60 s', async () => {
    const u = await registerUser();
    const t = limitedApp();
    await login(t, { email: u.email, password: u.password }); // 200
    await login(t, { email: 'not-an-email', password: 'x' }); // 400
    for (let i = 0; i < 8; i++) await login(t); // 401
    t.advance(30_000);
    expect((await login(t)).headers['retry-after']).toBe('30');
    t.advance(29_500);
    expect((await login(t)).headers['retry-after']).toBe('1');
    t.advance(500);
    expect((await login(t, { email: u.email, password: u.password })).status).toBe(200);
  });

  it('OBS-30: the 6th registration from one IP within 15 minutes gets 429 with Retry-After 900', async () => {
    const t = limitedApp();
    for (let i = 0; i < 5; i++) expect((await register(t, i)).status).toBe(201);
    const res = await register(t, 5);
    expect(res.status).toBe(429);
    expect(res.headers['retry-after']).toBe('900');
    expect(res.body.error.code).toBe('RATE_LIMITED');
    t.advance(15 * 60_000);
    expect((await register(t, 6)).status).toBe(201);
  });

  it('OBS-30: login and register have separate counters, and other routes are not limited', async () => {
    const t = limitedApp();
    for (let i = 0; i < 11; i++) await login(t);
    expect((await register(t, 0)).status).toBe(201);
    expect((await t.api().get('/livez')).status).toBe(200);
    expect((await t.api().get('/me')).status).toBe(401);
  });

  it('OBS-30: the limiter runs before body parsing (malformed and oversized bodies still get 429)', async () => {
    const t = limitedApp();
    for (let i = 0; i < 10; i++) await login(t);
    const malformed = await t.api().post('/auth/login').set('Content-Type', 'application/json').send('{"email":');
    expect(malformed.status).toBe(429);
    const huge = await t.api().post('/auth/login').set('Content-Type', 'application/json').send(JSON.stringify({ pad: 'x'.repeat(50_000) }));
    expect(huge.status).toBe(429);
  });

  it('OBS-30: a 429 is logged under the auth route; an allowed request with bad JSON stays unmatched', async () => {
    const t = limitedApp();
    await t.api().post('/auth/login').set('Content-Type', 'application/json').send('{"email":');
    for (let i = 0; i < 10; i++) await login(t);
    await settle();
    const done = t.lines().filter((l) => l.msg === 'request completed');
    expect([done[0]!.route, done[0]!.status]).toEqual(['unmatched', 400]);
    expect([done.at(-1)!.route, done.at(-1)!.status, done.at(-1)!.level]).toEqual(['/auth/login', 429, 'warn']);
  });

  it('OBS-11: a 429 logs `rate limited` at warn with the route and reqId, without IP or email', async () => {
    const t = limitedApp();
    for (let i = 0; i < 10; i++) await login(t, { email: 'rl-secret@test.dev', password: 'Passw0rd!' });
    const res = await login(t, { email: 'rl-secret@test.dev', password: 'Passw0rd!' });
    await settle();
    const events = t.lines().filter((l) => l.msg === 'rate limited');
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ level: 'warn', route: '/auth/login', reqId: res.headers['x-request-id'] });
    expect(JSON.stringify(events[0])).not.toMatch(/127\.0\.0\.1|::1|rl-secret/);
    expect(t.text()).not.toContain('rl-secret@test.dev');
  });

  it('OBS-31: a limited request reads no data, runs no bcrypt and does not count toward the AUTH-6 lockout', async () => {
    const u = await registerUser();
    const t = limitedApp();
    for (let i = 0; i < 10; i++) await login(t);
    const findUnique = vi.spyOn(prisma.user, 'findUnique');
    const create = vi.spyOn(prisma.user, 'create');
    const update = vi.spyOn(prisma.user, 'update');
    const started = Date.now();
    for (let i = 0; i < 6; i++) expect((await login(t, { email: u.email, password: 'Wrong1234' })).status).toBe(429);
    expect((await register(t, 0)).status).toBe(201); // register has its own counter
    for (let i = 0; i < 4; i++) await register(t, i + 1);
    create.mockClear();
    expect((await register(t, 9)).status).toBe(429);
    expect(findUnique).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
    expect(Date.now() - started).toBeLessThan(2_000);
    vi.restoreAllMocks();
    const row = await prisma.user.findUniqueOrThrow({ where: { email: u.email } });
    expect(row.failedLogins).toBe(0);
    expect(row.lockedUntil).toBeNull();
  });

  it('OBS-31: bank_rate_limited_total counts rejections per route, and bank_logins_total ignores them', async () => {
    const t = limitedApp();
    const before = {
      login: await counter('bank_rate_limited_total', { route: '/auth/login' }),
      register: await counter('bank_rate_limited_total', { route: '/auth/register' }),
      invalid: await counter('bank_logins_total', { result: 'invalid_credentials' }),
    };
    for (let i = 0; i < 13; i++) await login(t);
    for (let i = 0; i < 6; i++) await register(t, i);
    await settle();
    expect((await counter('bank_rate_limited_total', { route: '/auth/login' })) - before.login).toBe(3);
    expect((await counter('bank_rate_limited_total', { route: '/auth/register' })) - before.register).toBe(1);
    expect((await counter('bank_logins_total', { result: 'invalid_credentials' })) - before.invalid).toBe(10);
  });

  it('OBS-32: defaults are 10 per 60 s and 5 per 15 min, overridable by environment variable', () => {
    expect(rateLimitConfig({})).toEqual({ login: { limit: 10, windowMs: 60_000 }, register: { limit: 5, windowMs: 900_000 } });
    expect(
      rateLimitConfig({ RATE_LIMIT_LOGIN_MAX: '3', RATE_LIMIT_LOGIN_WINDOW_MS: '5000', RATE_LIMIT_REGISTER_MAX: '2', RATE_LIMIT_REGISTER_WINDOW_MS: '7000' }),
    ).toEqual({ login: { limit: 3, windowMs: 5_000 }, register: { limit: 2, windowMs: 7_000 } });
    for (const bad of ['ten', '1.5', '-1', '0']) expect(() => rateLimitConfig({ RATE_LIMIT_LOGIN_MAX: bad })).toThrow(/RATE_LIMIT_LOGIN_MAX/);
  });

  it('OBS-32: createApp() options set the limits, and each app instance has its own state', async () => {
    const a = limitedApp({ rateLimit: { login: { limit: 2, windowMs: 10_000 } } });
    const b = limitedApp({ rateLimit: { login: { limit: 2, windowMs: 10_000 } } });
    await login(a);
    await login(a);
    const third = await login(a);
    expect(third.status).toBe(429);
    expect(third.headers['retry-after']).toBe('10');
    expect((await login(b)).status).toBe(401);
  });

  it('OBS-32: the shared test app lifts the limits so other suites are unaffected', async () => {
    for (let i = 0; i < 15; i++) expect((await sharedApi().post('/auth/login').send({ email: 'nobody@test.dev', password: 'Passw0rd!' })).status).toBe(401);
  });

  it('OBS-32: expired windows are dropped, so memory does not grow with old clients', () => {
    let now = 0;
    const limiter = new FixedWindowLimiter({ limit: 1, windowMs: 1_000 }, () => now);
    for (let i = 0; i < 100; i++) limiter.hit(`10.0.0.${i}`);
    expect(limiter.size).toBe(100);
    now = 1_000;
    limiter.hit('10.0.1.1');
    expect(limiter.size).toBe(1);
  });

  it('OBS-33: TRUST_PROXY accepts a hop count or address/CIDR list, and refuses true or anything else', () => {
    expect(parseTrustProxy(undefined)).toBe(false);
    expect(parseTrustProxy('')).toBe(false);
    expect(parseTrustProxy('1')).toBe(1);
    expect(parseTrustProxy('10.0.0.0/8, 192.168.1.10,fd00::/8')).toEqual(['10.0.0.0/8', '192.168.1.10', 'fd00::/8']);
    expect(() => parseTrustProxy('true')).toThrow(/true is refused/);
    for (const bad of ['TRUE', 'yes', 'loopback', '10.0.0.0/33', '1.2.3', '10.0.0.1,', 'false', '1.5']) {
      expect(() => parseTrustProxy(bad), bad).toThrow(/TRUST_PROXY/);
    }
  });

  it('OBS-30: IPv6 clients are limited per /64 and IPv4-mapped addresses count as IPv4', async () => {
    expect(clientKey('::ffff:203.0.113.9')).toBe('203.0.113.9');
    expect(clientKey('203.0.113.9')).toBe('203.0.113.9');
    expect(clientKey('2001:db8:1:2:aaaa::1')).toBe('2001:db8:1:2::/64');
    expect(clientKey('2001:0db8:0001:0002:bbbb:cccc:dddd:eeee')).toBe('2001:db8:1:2::/64');
    expect(clientKey('2001:db8:1:3::1')).toBe('2001:db8:1:3::/64');
    expect(clientKey('::1')).toBe('0:0:0:0::/64');
    const t = limitedApp({ trustProxy: 1 });
    for (let i = 0; i < 10; i++) await login(t).set('X-Forwarded-For', `2001:db8:1:2::${i + 1}`);
    expect((await login(t).set('X-Forwarded-For', '2001:db8:1:2:ffff::99')).status).toBe(429);
    expect((await login(t).set('X-Forwarded-For', '2001:db8:1:3::1')).status).toBe(401);
  });

  it('OBS-32: memory is bounded; under a flood of clients the oldest window is forgotten', () => {
    let now = 0;
    const limiter = new FixedWindowLimiter({ limit: 1, windowMs: 60_000 }, () => now, 3);
    for (const ip of ['a', 'b', 'c', 'd']) {
      limiter.hit(ip);
      now += 10;
    }
    expect(limiter.size).toBe(3);
    expect(limiter.hit('d')).toMatchObject({ allowed: false });
    expect(limiter.hit('a')).toEqual({ allowed: true });
    expect(MAX_KEYS).toBe(100_000);
  });

  it('OBS-32: out-of-range limits and windows fail startup', () => {
    expect(() => rateLimitConfig({ RATE_LIMIT_LOGIN_WINDOW_MS: '9'.repeat(400) })).toThrow(/RATE_LIMIT_LOGIN_WINDOW_MS/);
    expect(() => rateLimitConfig({ RATE_LIMIT_REGISTER_WINDOW_MS: String(24 * 3_600_000 + 1) })).toThrow(/RATE_LIMIT_REGISTER_WINDOW_MS/);
    expect(() => rateLimitConfig({ RATE_LIMIT_LOGIN_WINDOW_MS: '999' })).toThrow(/RATE_LIMIT_LOGIN_WINDOW_MS/);
    expect(() => rateLimitConfig({ RATE_LIMIT_REGISTER_MAX: '1000001' })).toThrow(/RATE_LIMIT_REGISTER_MAX/);
  });

  it('OBS-33: hop counts above 10 and very wide CIDRs are refused like true', () => {
    expect(parseTrustProxy('0')).toBe(0);
    expect(parseTrustProxy('10')).toBe(10);
    for (const bad of ['11', '1000', '9'.repeat(400), '0.0.0.0/0', '::/0', '0.0.0.0/1,128.0.0.0/1', '10.0.0.0/7']) {
      expect(() => parseTrustProxy(bad), bad).toThrow(/TRUST_PROXY/);
    }
  });
  it('OBS-33: by default X-Forwarded-For is ignored, so clients cannot switch buckets', async () => {
    const t = limitedApp();
    for (let i = 0; i < 10; i++) await login(t).set('X-Forwarded-For', `203.0.113.${i}`);
    expect((await login(t).set('X-Forwarded-For', '198.51.100.1')).status).toBe(429);
  });

  it('OBS-33: with trust proxy set to 1 hop, the client IP from the proxy picks the bucket', async () => {
    const t = limitedApp({ trustProxy: 1 });
    for (let i = 0; i < 10; i++) await login(t).set('X-Forwarded-For', '203.0.113.7');
    expect((await login(t).set('X-Forwarded-For', '203.0.113.7')).status).toBe(429);
    expect((await login(t).set('X-Forwarded-For', '203.0.113.8')).status).toBe(401);
  });

  it('OBS-33: the k8s manifest leaves TRUST_PROXY off and says to set it to 1 with an ingress', () => {
    const yaml = readFileSync(join(__dirname, '../../../infra/k8s/api.yaml'), 'utf8');
    expect(yaml).not.toMatch(/name:\s*TRUST_PROXY/);
    expect(yaml).toMatch(/#.*TRUST_PROXY[\s\S]*set it to "1"/);
  });
});

describe('/accounts rate limit (specs/features/005-api-rate-limit.md)', () => {
  const accounts = (t: ReturnType<typeof limitedApp>, token = 'not-a-token') => t.api().get('/accounts').set(auth(token));

  it('RL-1: the 121st /accounts request from one IP within 60 s gets 429 RATE_LIMITED with Retry-After', async () => {
    const t = limitedApp();
    const id = '00000000-0000-4000-8000-000000000000';
    // Every /accounts route and every outcome share one budget.
    for (let i = 0; i < 40; i++) expect((await accounts(t)).status).toBe(401);
    for (let i = 0; i < 40; i++) expect((await t.api().post(`/accounts/${id}/deposit`).send({ amountCents: 1 })).status).toBe(401);
    for (let i = 0; i < 40; i++) expect((await t.api().get(`/accounts/${id}/transactions`)).status).toBe(401);
    const res = await t.api().post(`/accounts/${id}/withdraw`).send({ amountCents: 1 });
    expect(res.status).toBe(429);
    expect(res.headers['retry-after']).toBe('60');
    expect(res.body).toEqual({ error: { code: 'RATE_LIMITED', message: 'Too many requests. Try again in 60 seconds.' } });
    expect(res.headers['x-request-id']).toBeTruthy();
  });

  it('RL-1: Retry-After counts down, the window resets after 60 s, and other IPs have their own budget', async () => {
    const t = limitedApp({ trustProxy: 1 });
    for (let i = 0; i < 120; i++) await accounts(t).set('X-Forwarded-For', '203.0.113.7');
    t.advance(45_000);
    expect((await accounts(t).set('X-Forwarded-For', '203.0.113.7')).headers['retry-after']).toBe('15');
    expect((await accounts(t).set('X-Forwarded-For', '203.0.113.8')).status).toBe(401);
    t.advance(15_000);
    expect((await accounts(t).set('X-Forwarded-For', '203.0.113.7')).status).toBe(401);
  });

  it('RL-1: concurrent requests from one IP never exceed the limit', async () => {
    const t = limitedApp();
    const statuses = (await Promise.all(Array.from({ length: 130 }, () => accounts(t)))).map((r) => r.status);
    expect(statuses.filter((s) => s === 401)).toHaveLength(120);
    expect(statuses.filter((s) => s === 429)).toHaveLength(10);
  });

  it('RL-1: the /accounts budget is separate from the /auth limits', async () => {
    const t = limitedApp({ rateLimit: { accounts: { limit: 2 } } });
    for (let i = 0; i < 3; i++) await accounts(t);
    expect((await accounts(t)).status).toBe(429);
    expect((await login(t)).status).toBe(401);
    expect((await register(t, 0)).status).toBe(201);
  });

  it('RL-3: a limited request is answered before authentication, reads no data and moves no money', async () => {
    const u = await registerUser();
    const t = limitedApp({ rateLimit: { accounts: { limit: 2 } } });
    const deposit = () => t.api().post(`/accounts/${u.accountId}/deposit`).set(auth(u.token)).send({ amountCents: 500 });
    expect((await deposit()).status).toBe(201);
    expect((await deposit()).status).toBe(201);
    const findUnique = vi.spyOn(prisma.user, 'findUnique');
    const transaction = vi.spyOn(prisma, '$transaction');
    expect((await deposit()).status).toBe(429);
    expect((await accounts(t, u.token)).status).toBe(429);
    expect((await accounts(t)).status).toBe(429); // an invalid token is not even checked
    expect(findUnique).not.toHaveBeenCalled();
    expect(transaction).not.toHaveBeenCalled();
    vi.restoreAllMocks();
    const account = await prisma.account.findUniqueOrThrow({ where: { id: u.accountId } });
    expect(account.balanceCents).toBe(1_000);
  });

  it('RL-3: a 429 logs `rate limited` at warn under /accounts without the IP, and nothing goes to the console', async () => {
    const t = limitedApp({ rateLimit: { accounts: { limit: 1 } } });
    const consoleCalls = [vi.spyOn(console, 'error'), vi.spyOn(console, 'warn'), vi.spyOn(console, 'log')];
    await accounts(t);
    const res = await accounts(t);
    await settle();
    const events = t.lines().filter((l) => l.msg === 'rate limited');
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ level: 'warn', route: '/accounts', reqId: res.headers['x-request-id'] });
    expect(JSON.stringify(events[0])).not.toMatch(/127\.0\.0\.1|::1/);
    const done = t.lines().filter((l) => l.msg === 'request completed');
    expect([done.at(-1)!.route, done.at(-1)!.status]).toEqual(['/accounts', 429]);
    for (const spy of consoleCalls) expect(spy).not.toHaveBeenCalled();
  });

  it('RL-3: bank_rate_limited_total counts /accounts rejections', async () => {
    const t = limitedApp({ rateLimit: { accounts: { limit: 2 } } });
    const before = await counter('bank_rate_limited_total', { route: '/accounts' });
    for (let i = 0; i < 5; i++) await accounts(t);
    await settle();
    expect((await counter('bank_rate_limited_total', { route: '/accounts' })) - before).toBe(3);
  });

  it('RL-4: defaults are 120 per 60 s for /accounts and 60 per 60 s for /me, overridable by environment variable, and bad values fail startup', () => {
    expect(apiRateLimitConfig({})).toEqual({ accounts: { limit: 120, windowMs: 60_000 }, me: { limit: 60, windowMs: 60_000 } });
    expect(apiRateLimitConfig({ RATE_LIMIT_ACCOUNTS_MAX: '30', RATE_LIMIT_ACCOUNTS_WINDOW_MS: '10000' }).accounts).toEqual({
      limit: 30,
      windowMs: 10_000,
    });
    for (const bad of ['ten', '1.5', '-1', '0', '1000001']) {
      expect(() => apiRateLimitConfig({ RATE_LIMIT_ACCOUNTS_MAX: bad }), bad).toThrow(/RATE_LIMIT_ACCOUNTS_MAX/);
    }
    for (const bad of ['999', String(24 * 3_600_000 + 1), 'soon']) {
      expect(() => apiRateLimitConfig({ RATE_LIMIT_ACCOUNTS_WINDOW_MS: bad }), bad).toThrow(/RATE_LIMIT_ACCOUNTS_WINDOW_MS/);
    }
  });

  it('RL-4: createApp() options set the limit and window, and each app instance has its own state', async () => {
    const a = limitedApp({ rateLimit: { accounts: { limit: 2, windowMs: 10_000 } } });
    const b = limitedApp({ rateLimit: { accounts: { limit: 2, windowMs: 10_000 } } });
    await accounts(a);
    await accounts(a);
    const third = await accounts(a);
    expect(third.status).toBe(429);
    expect(third.headers['retry-after']).toBe('10');
    expect((await accounts(b)).status).toBe(401);
  });

  it('RL-4: the shared test app lifts the /accounts limit so other suites are unaffected', async () => {
    for (let i = 0; i < 130; i++) expect((await sharedApi().get('/accounts')).status).toBe(401);
  });

  it('RL-5: allowed and limited responses carry no RateLimit-* or X-RateLimit-* headers', async () => {
    const u = await registerUser();
    const t = limitedApp({ rateLimit: { accounts: { limit: 1 } } });
    const ok = await accounts(t, u.token);
    const limited = await accounts(t, u.token);
    expect([ok.status, limited.status]).toEqual([200, 429]);
    for (const res of [ok, limited]) expect(Object.keys(res.headers).filter((h) => /ratelimit/i.test(h))).toEqual([]);
  });
});

describe('/me rate limit (specs/features/005-api-rate-limit.md)', () => {
  const me = (t: ReturnType<typeof limitedApp>, token = 'not-a-token') => t.api().get('/me').set(auth(token));

  it('RL-2: the 61st /me request from one IP within 60 s gets 429 RATE_LIMITED with Retry-After', async () => {
    const t = limitedApp();
    for (let i = 0; i < 20; i++) expect((await me(t)).status).toBe(401);
    for (let i = 0; i < 20; i++) expect((await t.api().patch('/me/profile').send({ displayName: 'x' })).status).toBe(401);
    for (let i = 0; i < 20; i++) expect((await t.api().patch('/me/password').send({ currentPassword: 'x', newPassword: 'Passw0rd!2' })).status).toBe(401);
    const res = await t.api().patch('/me/email').send({ newEmail: 'a@test.dev', currentPassword: 'x' });
    expect(res.status).toBe(429);
    expect(res.headers['retry-after']).toBe('60');
    expect(res.body).toEqual({ error: { code: 'RATE_LIMITED', message: 'Too many requests. Try again in 60 seconds.' } });
    t.advance(60_000);
    expect((await me(t)).status).toBe(401);
  });

  it('RL-2: the /me budget is separate from /accounts and /auth', async () => {
    const t = limitedApp({ rateLimit: { me: { limit: 2 } } });
    for (let i = 0; i < 2; i++) await me(t);
    expect((await me(t)).status).toBe(429);
    expect((await t.api().get('/accounts')).status).toBe(401);
    expect((await login(t)).status).toBe(401);
  });

  it('RL-2: concurrent requests from one IP never exceed the limit', async () => {
    const t = limitedApp();
    const statuses = (await Promise.all(Array.from({ length: 70 }, () => me(t)))).map((r) => r.status);
    expect(statuses.filter((s) => s === 401)).toHaveLength(60);
    expect(statuses.filter((s) => s === 429)).toHaveLength(10);
  });

  it('RL-3: a limited /me request reads no data, runs no password check and changes nothing', async () => {
    const u = await registerUser();
    const t = limitedApp({ rateLimit: { me: { limit: 1 } } });
    expect((await me(t, u.token)).status).toBe(200);
    const findUnique = vi.spyOn(prisma.user, 'findUnique');
    const update = vi.spyOn(prisma.user, 'update');
    const res = await t.api().patch('/me/password').set(auth(u.token)).send({ currentPassword: 'Wrong1234', newPassword: 'Passw0rd!2' });
    expect(res.status).toBe(429);
    expect((await t.api().patch('/me/profile').set(auth(u.token)).send({ displayName: 'Limited' })).status).toBe(429);
    expect(findUnique).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
    vi.restoreAllMocks();
    const row = await prisma.user.findUniqueOrThrow({ where: { id: u.user.id } });
    expect(row.failedLogins).toBe(0);
    expect(row.displayName).not.toBe('Limited');
  });

  it('RL-3: a /me 429 logs `rate limited` under /me and bank_rate_limited_total counts it', async () => {
    const t = limitedApp({ rateLimit: { me: { limit: 1 } } });
    const before = await counter('bank_rate_limited_total', { route: '/me' });
    await me(t);
    const res = await me(t);
    await settle();
    const events = t.lines().filter((l) => l.msg === 'rate limited');
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ level: 'warn', route: '/me', reqId: res.headers['x-request-id'] });
    expect((await counter('bank_rate_limited_total', { route: '/me' })) - before).toBe(1);
  });

  it('RL-4: createApp() options and RATE_LIMIT_ME_* set the /me limit, and the shared test app lifts it', async () => {
    expect(apiRateLimitConfig({ RATE_LIMIT_ME_MAX: '5', RATE_LIMIT_ME_WINDOW_MS: '2000' }).me).toEqual({ limit: 5, windowMs: 2_000 });
    for (const bad of ['0', 'x', '1000001']) expect(() => apiRateLimitConfig({ RATE_LIMIT_ME_MAX: bad }), bad).toThrow(/RATE_LIMIT_ME_MAX/);
    expect(() => apiRateLimitConfig({ RATE_LIMIT_ME_WINDOW_MS: '999' })).toThrow(/RATE_LIMIT_ME_WINDOW_MS/);
    const a = limitedApp({ rateLimit: { me: { limit: 1, windowMs: 5_000 } } });
    await me(a);
    expect((await me(a)).headers['retry-after']).toBe('5');
    expect((await me(limitedApp({ rateLimit: { me: { limit: 1 } } }))).status).toBe(401);
    for (let i = 0; i < 70; i++) expect((await sharedApi().get('/me')).status).toBe(401);
  });

  it('RL-5: /me responses carry no RateLimit-* or X-RateLimit-* headers', async () => {
    const u = await registerUser();
    const t = limitedApp({ rateLimit: { me: { limit: 1 } } });
    const ok = await me(t, u.token);
    const limited = await me(t, u.token);
    expect([ok.status, limited.status]).toEqual([200, 429]);
    for (const res of [ok, limited]) expect(Object.keys(res.headers).filter((h) => /ratelimit/i.test(h))).toEqual([]);
  });
});
