import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { config } from './config.js';
import { prisma } from './db.js';
import { errorHandler, errors } from './errors.js';
import { authRouter } from './auth/routes.js';
import { meRouter } from './me/routes.js';
import { accountsRouter } from './accounts/routes.js';

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.use(helmet());
  app.use(cors({ origin: config.corsOrigin, exposedHeaders: ['Idempotent-Replayed'] }));
  app.use(express.json({ limit: '10kb' }));

  app.get('/health', async (_req, res) => {
    await prisma.$queryRaw`SELECT 1`;
    res.json({ status: 'ok' });
  });

  app.use('/auth', authRouter);
  app.use('/me', meRouter);
  app.use('/accounts', accountsRouter);

  app.use(() => {
    throw errors.notFound('Route');
  });
  app.use(errorHandler);
  return app;
}
