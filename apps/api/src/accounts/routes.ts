import { Router, type Request, type Response } from 'express';
import type { TransactionType } from '@prisma/client';
import { prisma } from '../db.js';
import { requireAuth } from '../auth/middleware.js';
import { idempotencyKey, moneyBody } from '../schemas.js';
import { getOwnedAccount, moveMoney, publicAccount } from './service.js';

export const accountsRouter = Router();
accountsRouter.use(requireAuth);

// TXN-1
accountsRouter.get('/', async (req, res) => {
  const accounts = await prisma.account.findMany({ where: { userId: req.user!.id }, orderBy: { createdAt: 'asc' } });
  res.json({ accounts: accounts.map(publicAccount) });
});

function moneyHandler(type: TransactionType) {
  return async (req: Request<{ id: string }>, res: Response) => {
    const body = moneyBody.parse(req.body);
    const key = idempotencyKey.parse(req.header('Idempotency-Key') ?? undefined);
    const { transaction, replayed } = await moveMoney({
      userId: req.user!.id,
      accountId: req.params.id,
      type,
      amountCents: body.amountCents,
      description: body.description,
      idempotencyKey: key,
    });
    const account = await prisma.account.findUniqueOrThrow({ where: { id: req.params.id } });
    if (replayed) res.setHeader('Idempotent-Replayed', 'true');
    res.status(replayed ? 200 : 201).json({ account: publicAccount(account), transaction });
  };
}

accountsRouter.post('/:id/deposit', moneyHandler('DEPOSIT')); // TXN-2
accountsRouter.post('/:id/withdraw', moneyHandler('WITHDRAWAL')); // TXN-3

// TXN-8
accountsRouter.get('/:id/transactions', async (req, res) => {
  await getOwnedAccount(req.user!.id, req.params.id);
  const transactions = await prisma.transaction.findMany({
    where: { accountId: req.params.id },
    orderBy: { createdAt: 'desc' },
    take: 50,
  });
  res.json({ transactions });
});
