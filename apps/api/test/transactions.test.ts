import { describe, expect, it } from 'vitest';
import { api, auth, registerUser } from './helpers.js';
import { prisma } from '../src/db.js';

const deposit = (token: string, id: string, body: object, key?: string) => {
  const r = api().post(`/accounts/${id}/deposit`).set(auth(token));
  if (key) r.set('Idempotency-Key', key);
  return r.send(body);
};
const withdraw = (token: string, id: string, body: object, key?: string) => {
  const r = api().post(`/accounts/${id}/withdraw`).set(auth(token));
  if (key) r.set('Idempotency-Key', key);
  return r.send(body);
};

describe('Deposits and withdrawals (specs/features/003-transactions.md)', () => {
  it('TXN-1: lists the user\'s accounts with balanceCents', async () => {
    const u = await registerUser();
    const res = await api().get('/accounts').set(auth(u.token));
    expect(res.status).toBe(200);
    expect(res.body.accounts[0]).toMatchObject({ id: u.accountId, balanceCents: 0 });
    expect(res.body.accounts[0].maskedNumber).toMatch(/^••••\d{4}$/);
  });

  it('TXN-2: deposit adds money and records a DEPOSIT', async () => {
    const u = await registerUser();
    const res = await deposit(u.token, u.accountId, { amountCents: 12_345, description: 'Paycheck' });
    expect(res.status).toBe(201);
    expect(res.body.account.balanceCents).toBe(12_345);
    expect(res.body.transaction).toMatchObject({ type: 'DEPOSIT', amountCents: 12_345, balanceAfterCents: 12_345, description: 'Paycheck' });
  });

  it('TXN-3: withdraw subtracts money and records a WITHDRAWAL', async () => {
    const u = await registerUser();
    await deposit(u.token, u.accountId, { amountCents: 10_000 });
    const res = await withdraw(u.token, u.accountId, { amountCents: 2_500 });
    expect(res.status).toBe(201);
    expect(res.body.account.balanceCents).toBe(7_500);
    expect(res.body.transaction).toMatchObject({ type: 'WITHDRAWAL', amountCents: 2_500, balanceAfterCents: 7_500 });
  });

  it('TXN-3: overdraft returns 422 INSUFFICIENT_FUNDS and changes nothing', async () => {
    const u = await registerUser();
    await deposit(u.token, u.accountId, { amountCents: 1_000 });
    const res = await withdraw(u.token, u.accountId, { amountCents: 1_001 });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('INSUFFICIENT_FUNDS');
    const acct = await prisma.account.findUniqueOrThrow({ where: { id: u.accountId } });
    expect(acct.balanceCents).toBe(1_000);
    expect(await prisma.transaction.count({ where: { accountId: u.accountId } })).toBe(1);
  });

  it.each([[0], [-5], [1.5], [1_000_001], ['100'], [null]])('TXN-4: rejects amountCents=%s', async (amountCents) => {
    const u = await registerUser();
    const res = await deposit(u.token, u.accountId, { amountCents });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('TXN-4: accepts the boundaries 1 and 1,000,000', async () => {
    const u = await registerUser();
    expect((await deposit(u.token, u.accountId, { amountCents: 1 })).status).toBe(201);
    expect((await deposit(u.token, u.accountId, { amountCents: 1_000_000 })).status).toBe(201);
  });

  it('TXN-5: cannot touch another user\'s account', async () => {
    const owner = await registerUser();
    const intruder = await registerUser();
    await deposit(owner.token, owner.accountId, { amountCents: 5_000 });
    for (const res of [
      await deposit(intruder.token, owner.accountId, { amountCents: 100 }),
      await withdraw(intruder.token, owner.accountId, { amountCents: 100 }),
      await api().get(`/accounts/${owner.accountId}/transactions`).set(auth(intruder.token)),
    ]) {
      expect(res.status).toBe(404);
    }
    const acct = await prisma.account.findUniqueOrThrow({ where: { id: owner.accountId } });
    expect(acct.balanceCents).toBe(5_000);
  });

  it('TXN-6: 20 concurrent $10 withdrawals from $50 succeed exactly 5 times', async () => {
    const u = await registerUser();
    await deposit(u.token, u.accountId, { amountCents: 5_000 });
    const results = await Promise.all(Array.from({ length: 20 }, () => withdraw(u.token, u.accountId, { amountCents: 1_000 })));
    expect(results.filter((r) => r.status === 201)).toHaveLength(5);
    expect(results.filter((r) => r.status === 422)).toHaveLength(15);
    const acct = await prisma.account.findUniqueOrThrow({ where: { id: u.accountId } });
    expect(acct.balanceCents).toBe(0);
  });

  it('TXN-7: repeating a request with the same Idempotency-Key moves money once', async () => {
    const u = await registerUser();
    const first = await deposit(u.token, u.accountId, { amountCents: 700 }, 'key-1');
    const again = await deposit(u.token, u.accountId, { amountCents: 700 }, 'key-1');
    expect(first.status).toBe(201);
    expect(again.status).toBe(200);
    expect(again.headers['idempotent-replayed']).toBe('true');
    expect(again.body.transaction.id).toBe(first.body.transaction.id);
    expect(again.body.account.balanceCents).toBe(700);
  });

  it('TXN-7: concurrent requests with the same key still move money once', async () => {
    const u = await registerUser();
    const results = await Promise.all(Array.from({ length: 5 }, () => deposit(u.token, u.accountId, { amountCents: 300 }, 'race')));
    expect(new Set(results.map((r) => r.body.transaction.id)).size).toBe(1);
    const acct = await prisma.account.findUniqueOrThrow({ where: { id: u.accountId } });
    expect(acct.balanceCents).toBe(300);
  });

  it('TXN-7: same-key withdrawals racing to drain the balance all return the original result', async () => {
    const u = await registerUser();
    await deposit(u.token, u.accountId, { amountCents: 1_000 });
    const results = await Promise.all(
      Array.from({ length: 10 }, () => withdraw(u.token, u.accountId, { amountCents: 1_000 }, 'drain')),
    );
    expect(results.map((r) => r.status).sort()).toEqual([200, 200, 200, 200, 200, 200, 200, 200, 200, 201]);
    expect(new Set(results.map((r) => r.body.transaction.id)).size).toBe(1);
    expect(results.filter((r) => r.headers['idempotent-replayed'] === 'true')).toHaveLength(9);
    const acct = await prisma.account.findUniqueOrThrow({ where: { id: u.accountId } });
    expect(acct.balanceCents).toBe(0);
    expect(await prisma.transaction.count({ where: { accountId: u.accountId, type: 'WITHDRAWAL' } })).toBe(1);
  });

  it('TXN-7: a same-key request racing a different request with that key gets 409, not 422', async () => {
    const u = await registerUser();
    await deposit(u.token, u.accountId, { amountCents: 1_000 });
    const [a, b] = await Promise.all([
      withdraw(u.token, u.accountId, { amountCents: 1_000 }, 'mixed'),
      withdraw(u.token, u.accountId, { amountCents: 600 }, 'mixed'),
    ]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    const acct = await prisma.account.findUniqueOrThrow({ where: { id: u.accountId } });
    expect([0, 400]).toContain(acct.balanceCents);
  });

  it('TXN-7: reusing a key for a different request is a 409', async () => {
    const u = await registerUser();
    await deposit(u.token, u.accountId, { amountCents: 700 }, 'key-2');
    const res = await deposit(u.token, u.accountId, { amountCents: 800 }, 'key-2');
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('IDEMPOTENCY_CONFLICT');
  });

  it('TXN-8: transactions are newest first, capped at 50, with balanceAfterCents', async () => {
    const u = await registerUser();
    for (let i = 1; i <= 55; i++) await deposit(u.token, u.accountId, { amountCents: i });
    const res = await api().get(`/accounts/${u.accountId}/transactions`).set(auth(u.token));
    expect(res.status).toBe(200);
    expect(res.body.transactions).toHaveLength(50);
    expect(res.body.transactions[0].amountCents).toBe(55);
    expect(res.body.transactions[0].balanceAfterCents).toBe((55 * 56) / 2);
  });
});
