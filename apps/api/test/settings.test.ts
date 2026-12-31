import { describe, expect, it, vi } from 'vitest';
import bcrypt from 'bcryptjs';
import { api, auth, registerUser } from './helpers.js';
import { prisma } from '../src/db.js';

describe('Login settings (specs/features/002-login-settings.md)', () => {
  it('SET-1: change email with the current password; new email works for login', async () => {
    const u = await registerUser();
    const res = await api().patch('/me/email').set(auth(u.token)).send({ newEmail: 'New@Test.dev', currentPassword: u.password });
    expect(res.status).toBe(200);
    expect(res.body.user.email).toBe('new@test.dev');
    expect((await api().post('/auth/login').send({ email: 'new@test.dev', password: u.password })).status).toBe(200);
    expect((await api().post('/auth/login').send({ email: u.email, password: u.password })).status).toBe(401);
  });

  it('SET-2: cannot take an email that is already registered', async () => {
    const a = await registerUser();
    const b = await registerUser();
    const res = await api().patch('/me/email').set(auth(b.token)).send({ newEmail: a.email.toUpperCase(), currentPassword: b.password });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('EMAIL_TAKEN');
  });

  it('SET-3: change password; old password stops working', async () => {
    const u = await registerUser();
    const res = await api().patch('/me/password').set(auth(u.token)).send({ currentPassword: u.password, newPassword: 'Br4ndNewPw' });
    expect(res.status).toBe(200);
    expect((await api().post('/auth/login').send({ email: u.email, password: u.password })).status).toBe(401);
    expect((await api().post('/auth/login').send({ email: u.email, password: 'Br4ndNewPw' })).status).toBe(200);
  });

  it('SET-3: new password must meet AUTH-3 and differ from the current one', async () => {
    const u = await registerUser();
    const weak = await api().patch('/me/password').set(auth(u.token)).send({ currentPassword: u.password, newPassword: 'weak' });
    expect(weak.status).toBe(400);
    const same = await api().patch('/me/password').set(auth(u.token)).send({ currentPassword: u.password, newPassword: u.password });
    expect(same.status).toBe(400);
    expect(same.body.error.message).toMatch(/differ/);
  });

  it('SET-4: wrong current password returns 401 and counts toward lockout', async () => {
    const u = await registerUser();
    for (let i = 0; i < 4; i++) {
      const r = await api().patch('/me/email').set(auth(u.token)).send({ newEmail: 'x@test.dev', currentPassword: 'Wrong1234' });
      expect(r.status).toBe(401);
      expect(r.body.error.code).toBe('INVALID_CREDENTIALS');
    }
    const fifth = await api().patch('/me/password').set(auth(u.token)).send({ currentPassword: 'Wrong1234', newPassword: 'Another1pw' });
    expect(fifth.status).toBe(423);
  });

  it('SET-4: concurrent wrong current passwords check at most 5 passwords, then lock', async () => {
    const u = await registerUser();
    const { passwordHash } = await prisma.user.findUniqueOrThrow({ where: { email: u.email } });
    const spy = vi.spyOn(bcrypt, 'compare');
    try {
      await Promise.all(
        Array.from({ length: 15 }, (_, i) =>
          api().patch('/me/password').set(auth(u.token)).send({ currentPassword: `Wrong${i}x`, newPassword: 'Another1Pass' }),
        ),
      );
      expect(spy.mock.calls.filter((c) => c[1] === passwordHash).length).toBeLessThanOrEqual(5);
    } finally {
      spy.mockRestore();
    }
    const right = await api().patch('/me/email').set(auth(u.token)).send({ newEmail: 'later@test.dev', currentPassword: u.password });
    expect(right.status).toBe(423);
  });

  it('SET-5: password change returns a fresh token that works', async () => {
    const u = await registerUser();
    const res = await api().patch('/me/password').set(auth(u.token)).send({ currentPassword: u.password, newPassword: 'Fresh1Token' });
    expect(res.body.token).toBeTypeOf('string');
    expect((await api().get('/me').set(auth(res.body.token))).status).toBe(200);
  });

  it('SET-6: update display name without a password; length 1-50', async () => {
    const u = await registerUser();
    const ok = await api().patch('/me/profile').set(auth(u.token)).send({ displayName: '  Ada Lovelace ' });
    expect(ok.status).toBe(200);
    expect(ok.body.user.displayName).toBe('Ada Lovelace');
    expect((await api().patch('/me/profile').set(auth(u.token)).send({ displayName: '' })).status).toBe(400);
    expect((await api().patch('/me/profile').set(auth(u.token)).send({ displayName: 'x'.repeat(51) })).status).toBe(400);
  });
});
