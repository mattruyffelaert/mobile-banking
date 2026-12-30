import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { config } from './config.js';
import { errorHandler, errors } from './errors.js';
import { healthRouter } from './health.js';
import { requestLogging } from './http-context.js';
import { logger as defaultLogger, type Logger } from './logger.js';
import { authRouter } from './auth/routes.js';
import { meRouter } from './me/routes.js';
import { accountsRouter } from './accounts/routes.js';

export interface AppOptions {
  logger?: Logger;
}

export function createApp(options: AppOptions = {}) {
  const app = express();
  app.disable('x-powered-by');
  // First, so every response (including helmet/CORS/body-parser errors) gets a request ID.
  app.use(requestLogging(options.logger ?? defaultLogger));
  app.use(helmet());
  // OBS-2
  app.use(cors({ origin: config.corsOrigin, exposedHeaders: ['Idempotent-Replayed', 'X-Request-Id', 'Retry-After'] }));
  app.use(express.json({ limit: '10kb' }));

  app.use(healthRouter);
  app.use('/auth', authRouter);
  app.use('/me', meRouter);
  app.use('/accounts', accountsRouter);

  app.use(() => {
    throw errors.notFound('Route');
  });
  app.use(errorHandler);
  return app;
}
