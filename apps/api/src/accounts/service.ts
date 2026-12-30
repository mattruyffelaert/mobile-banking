import { Prisma, type Transaction, type TransactionType } from '@prisma/client';
import { prisma } from '../db.js';
import { AppError, errors } from '../errors.js';

export function publicAccount(a: { id: string; number: string; type: string; balanceCents: number }) {
  return { id: a.id, number: a.number, maskedNumber: `••••${a.number.slice(-4)}`, type: a.type, balanceCents: a.balanceCents };
}

export async function getOwnedAccount(userId: string, accountId: string) {
  // TXN-5: other users' accounts look like they don't exist.
  const account = await prisma.account.findFirst({ where: { id: accountId, userId } });
  if (!account) throw errors.notFound('Account');
  return account;
}

interface MoveMoneyInput {
  userId: string;
  accountId: string;
  type: TransactionType;
  amountCents: number;
  description?: string;
  idempotencyKey?: string;
}

async function findReplay(accountId: string, idempotencyKey?: string) {
  if (!idempotencyKey) return null;
  return prisma.transaction.findUnique({
    where: { accountId_idempotencyKey: { accountId, idempotencyKey } },
  });
}

/** TXN-2, TXN-3, TXN-6, TXN-7 */
export async function moveMoney(input: MoveMoneyInput): Promise<{ transaction: Transaction; replayed: boolean }> {
  await getOwnedAccount(input.userId, input.accountId);

  const existing = await findReplay(input.accountId, input.idempotencyKey);
  if (existing) return replayOrConflict(existing, input);

  try {
    const transaction = await prisma.$transaction(async (tx) => {
      // Single conditional UPDATE: Postgres row-locks and re-checks the WHERE, so
      // concurrent withdrawals can't both pass the balance check (TXN-6).
      const updated =
        input.type === 'DEPOSIT'
          ? await tx.account.updateMany({
              where: { id: input.accountId },
              data: { balanceCents: { increment: input.amountCents } },
            })
          : await tx.account.updateMany({
              where: { id: input.accountId, balanceCents: { gte: input.amountCents } },
              data: { balanceCents: { decrement: input.amountCents } },
            });
      if (updated.count === 0) throw errors.insufficientFunds();

      const account = await tx.account.findUniqueOrThrow({ where: { id: input.accountId } });
      return tx.transaction.create({
        data: {
          accountId: input.accountId,
          type: input.type,
          amountCents: input.amountCents,
          balanceAfterCents: account.balanceCents,
          description: input.description,
          idempotencyKey: input.idempotencyKey,
        },
      });
    });
    return { transaction, replayed: false };
  } catch (e) {
    // Two requests with the same key raced; the loser returns the winner's result.
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
      const winner = await findReplay(input.accountId, input.idempotencyKey);
      if (winner) return replayOrConflict(winner, input);
    }
    throw e;
  }
}

function replayOrConflict(existing: Transaction, input: MoveMoneyInput) {
  if (existing.type !== input.type || existing.amountCents !== input.amountCents) {
    throw new AppError(409, 'IDEMPOTENCY_CONFLICT', 'Idempotency-Key was already used for a different request');
  }
  return { transaction: existing, replayed: true };
}
