import { describe, expect, it, vi } from 'vitest';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { api, auth, registerUser } from './helpers.js';
import { prisma } from '../src/db.js';
import { config } from '../src/config.js';

describe('Authentication (specs/features/001-authentication.md)', () => {
  it('AUTH-1: register creates a user and one checking account with balance 0', async () => {
    const res = await api().post('/auth/register').send({ email: 'a@test.dev', password: 'Passw0rd!' });
    expect(res.status).toBe(201);
    expect(res.body.token).toBeTypeOf('string');
    const accounts = await api().get('/accounts').set(auth(res.body.token));
    expect(accounts.body.accounts).toHaveLength(1);
    expect(accounts.body.accounts[0]).toMatchObject({ type: 'CHECKING', balanceCents: 0 });
  });

  it('AUTH-2: email is stored lowercase and duplicates are rejected case-insensitively', async () => {
    const res = await api().post('/auth/register').send({ email: 'Mixed@Test.DEV', password: 'Passw0rd!' });
    expect(res.body.user.email).toBe('mixed@test.dev');
    const dup = await api().post('/auth/register').send({ email: 'MIXED@test.dev', password: 'Passw0rd!' });
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe('EMAIL_TAKEN');
  });

  it.each([
    ['short1', 'too short'],
    ['abcdefghij', 'no digit'],
    ['1234567890', 'no letter'],
    ['a1'.repeat(65), 'too long'],
  ])('AUTH-3: rejects password %s (%s)', async (password) => {
    const res = await api().post('/auth/register').send({ email: 'p@test.dev', password });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('AUTH-4: login returns a JWT valid for 60 minutes', async () => {
    const u = await registerUser();
    const res = await api().post('/auth/login').send({ email: u.email, password: u.password });
    expect(res.status).toBe(200);
    const decoded = jwt.decode(res.body.token) as { iat: number; exp: number };
    expect(decoded.exp - decoded.iat).toBe(3600);
    expect(res.body.user.email).toBe(u.email);
  });

  it('AUTH-5: wrong password and unknown email give the same 401', async () => {
    const u = await registerUser();
    const wrong = await api().post('/auth/login').send({ email: u.email, password: 'Wrong1234' });
    const unknown = await api().post('/auth/login').send({ email: 'nobody@test.dev', password: 'Wrong1234' });
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(wrong.body).toEqual(unknown.body);
  });

  it('AUTH-6: 5 failed logins lock the account for 15 minutes, even with the right password', async () => {
    const u = await registerUser();
    for (let i = 0; i < 4; i++) {
      const r = await api().post('/auth/login').send({ email: u.email, password: 'Wrong1234' });
      expect(r.status).toBe(401);
    }
    const fifth = await api().post('/auth/login').send({ email: u.email, password: 'Wrong1234' });
    expect(fifth.status).toBe(423);
    const correct = await api().post('/auth/login').send({ email: u.email, password: u.password });
    expect(correct.status).toBe(423);
    expect(correct.body.error.code).toBe('ACCOUNT_LOCKED');

    const user = await prisma.user.findUniqueOrThrow({ where: { email: u.email } });
    const minutes = (user.lockedUntil!.getTime() - Date.now()) / 60_000;
    expect(minutes).toBeGreaterThan(14);
    expect(minutes).toBeLessThanOrEqual(15);
  });

  it('AUTH-6: a successful login resets the failure counter', async () => {
    const u = await registerUser();
    for (let i = 0; i < 4; i++) await api().post('/auth/login').send({ email: u.email, password: 'Wrong1234' });
    expect((await api().post('/auth/login').send({ email: u.email, password: u.password })).status).toBe(200);
    for (let i = 0; i < 4; i++) {
      expect((await api().post('/auth/login').send({ email: u.email, password: 'Wrong1234' })).status).toBe(401);
    }
  });

  it('AUTH-6: a burst of 20 concurrent wrong logins checks at most 5 passwords and locks the account', async () => {
    const u = await registerUser();
    const { passwordHash } = await prisma.user.findUniqueOrThrow({ where: { email: u.email } });
    const spy = vi.spyOn(bcrypt, 'compare');
    try {
      const res = await Promise.all(
        Array.from({ length: 20 }, (_, i) => api().post('/auth/login').send({ email: u.email, password: `Wrong${i}x` })),
      );
      expect(spy.mock.calls.filter((c) => c[1] === passwordHash).length).toBeLessThanOrEqual(5);
      expect(res.every((r) => r.status === 401 || r.status === 423)).toBe(true);
    } finally {
      spy.mockRestore();
    }
    const correct = await api().post('/auth/login').send({ email: u.email, password: u.password });
    expect(correct.status).toBe(423);
    expect(correct.body.error.code).toBe('ACCOUNT_LOCKED');
  });

  it('AUTH-6: the right password is refused while 5 wrong attempts are still being checked', async () => {
    const u = await registerUser();
    const { passwordHash } = await prisma.user.findUniqueOrThrow({ where: { email: u.email } });
    // Hold every check against this user's hash open until released, so the race is deterministic.
    const realCompare = bcrypt.compare.bind(bcrypt);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let checks = 0;
    const spy = vi.spyOn(bcrypt, 'compare').mockImplementation((async (pw: string, hash: string) => {
      if (hash === passwordHash) {
        checks++;
        await gate;
      }
      return realCompare(pw, hash);
    }) as typeof bcrypt.compare);
    try {
      const wrong = Array.from({ length: 10 }, (_, i) =>
        api().post('/auth/login').send({ email: u.email, password: `Wrong${i}x` }).then((r) => r),
      );
      await vi.waitFor(() => expect(checks).toBe(5), { timeout: 5000 });
      const correct = api().post('/auth/login').send({ email: u.email, password: u.password }).then((r) => r);
      // Without the fix the correct password is checked too and would wait on the gate.
      await new Promise((r) => setTimeout(r, 300));
      release();
      const [correctRes, wrongRes] = await Promise.all([correct, Promise.all(wrong)]);

      expect(checks).toBe(5);
      expect(correctRes.status).toBe(423);
      expect(correctRes.body.error.code).toBe('ACCOUNT_LOCKED');
      // The 5 checked attempts fail with 401; the lock is stored by the first request refused a slot.
      expect(wrongRes.filter((r) => r.status === 401)).toHaveLength(5);
      expect(wrongRes.filter((r) => r.status === 423)).toHaveLength(5);
    } finally {
      release();
      spy.mockRestore();
    }
    const user = await prisma.user.findUniqueOrThrow({ where: { email: u.email } });
    expect(user.lockedUntil!.getTime()).toBeGreaterThan(Date.now() + 14 * 60_000);
  });

  it('AUTH-6: used-up attempts with no stored lock become a normal 15-minute lock', async () => {
    const u = await registerUser();
    // As if the request holding the 5th attempt died before recording its result.
    await prisma.user.update({ where: { email: u.email }, data: { failedLogins: 5, lockedUntil: null } });
    const refused = await api().post('/auth/login').send({ email: u.email, password: u.password });
    expect(refused.status).toBe(423);
    const locked = await prisma.user.findUniqueOrThrow({ where: { email: u.email } });
    const minutes = (locked.lockedUntil!.getTime() - Date.now()) / 60_000;
    expect(minutes).toBeGreaterThan(14);
    expect(minutes).toBeLessThanOrEqual(15);
    await prisma.user.update({ where: { email: u.email }, data: { lockedUntil: new Date(Date.now() - 1000) } });
    expect((await api().post('/auth/login').send({ email: u.email, password: u.password })).status).toBe(200);
  });

  it('AUTH-6: lock expires after the lock window', async () => {
    const u = await registerUser();
    await prisma.user.update({ where: { email: u.email }, data: { lockedUntil: new Date(Date.now() - 1000) } });
    expect((await api().post('/auth/login').send({ email: u.email, password: u.password })).status).toBe(200);
  });

  it.each([
    ['missing header', undefined],
    ['wrong scheme', 'Token abc'],
    ['garbage token', 'Bearer not-a-jwt'],
    ['wrong signature', `Bearer ${jwt.sign({ sub: 'x', ver: 0 }, 'other-secret')}`],
  ])('AUTH-7: protected route rejects %s', async (_label, header) => {
    const req = api().get('/me');
    if (header) req.set('Authorization', header);
    const res = await req;
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHORIZED');
  });

  // Each case also signs a well-formed token for the same user, so only the named defect causes the 401.
  const now = () => Math.floor(Date.now() / 1000);
  it.each([
    ['a token without exp', (sub: string) => jwt.sign({ sub, ver: 0 }, config.jwtSecret)],
    ['a token without iat or exp', (sub: string) => jwt.sign({ sub, ver: 0 }, config.jwtSecret, { noTimestamp: true })],
    ['a token without iat', (sub: string) => jwt.sign({ sub, ver: 0, exp: now() + 600 }, config.jwtSecret, { noTimestamp: true })],
    ['a token valid for more than 60 minutes', (sub: string) => jwt.sign({ sub, ver: 0 }, config.jwtSecret, { expiresIn: '7d' })],
    ['an expired token', (sub: string) => jwt.sign({ sub, ver: 0, iat: now() - 7200, exp: now() - 3600 }, config.jwtSecret)],
    ['an HS512 token signed with the real secret', (sub: string) => jwt.sign({ sub, ver: 0 }, config.jwtSecret, { algorithm: 'HS512', expiresIn: 600 })],
  ])('AUTH-7: protected route rejects %s', async (_label, makeToken) => {
    const u = await registerUser();
    const good = jwt.sign({ sub: u.user.id, ver: 0 }, config.jwtSecret, { expiresIn: config.jwtTtlSeconds });
    expect((await api().get('/me').set(auth(good))).status).toBe(200);

    const res = await api().get('/me').set(auth(makeToken(u.user.id)));
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHORIZED');
  });

  it('AUTH-4: login issues an HS256 token with iat and exp 60 minutes apart', async () => {
    const u = await registerUser();
    const res = await api().post('/auth/login').send({ email: u.email, password: u.password });
    const decoded = jwt.decode(res.body.token, { complete: true })!;
    const payload = decoded.payload as jwt.JwtPayload;
    expect(decoded.header.alg).toBe('HS256');
    expect(payload.iat).toBeTypeOf('number');
    expect(payload.exp! - payload.iat!).toBe(60 * 60);
  });
  it('AUTH-8: tokens issued before a password change are rejected', async () => {
    const u = await registerUser();
    const change = await api()
      .patch('/me/password')
      .set(auth(u.token))
      .send({ currentPassword: u.password, newPassword: 'NewPassw0rd' });
    expect(change.status).toBe(200);
    expect((await api().get('/me').set(auth(u.token))).status).toBe(401);
  });

  it('AUTH-9: /me returns the profile without the password hash', async () => {
    const u = await registerUser();
    const res = await api().get('/me').set(auth(u.token));
    expect(res.status).toBe(200);
    expect(res.body.user.email).toBe(u.email);
    expect(JSON.stringify(res.body)).not.toMatch(/passwordHash|\$2[aby]\$/);
  });
});
