import { Router, type Request, type Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import type { TransactionType } from '@prisma/client';
import { config } from '../config.js';
import { prisma } from '../db.js';
import { requireAuth } from '../auth/middleware.js';
import { routerRateLimit, type RateLimitOptions } from '../rate-limit.js';
import { idempotencyKey, moneyBody } from '../schemas.js';
import { getOwnedAccount, moveMoney, publicAccount } from './service.js';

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

/** Built per app so each createApp() has its own limiter state (RL-4). */
export function createAccountsRouter(options: RateLimitOptions = {}, defaults = config.apiRateLimit) {
  const accountsRouter = Router();
  // RL-1, RL-3: before requireAuth, so an over-limit request never verifies a token or reads data.
  accountsRouter.use(rateLimit(routerRateLimit('/accounts', { ...defaults.accounts, ...options.accounts }, options.now)));
  accountsRouter.use(requireAuth);

  // TXN-1
  accountsRouter.get('/', async (req, res) => {
    const accounts = await prisma.account.findMany({ where: { userId: req.user!.id }, orderBy: { createdAt: 'asc' } });
    res.json({ accounts: accounts.map(publicAccount) });
  });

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

  return accountsRouter;
}
