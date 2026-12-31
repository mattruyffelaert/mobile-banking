import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { config, type TrustProxy } from './config.js';
import { errorHandler, errors } from './errors.js';
import { healthRouter } from './health.js';
import { mount, requestLogging } from './http-context.js';
import { lifecycle } from './lifecycle.js';
import { logger as defaultLogger, type Logger } from './logger.js';
import { recordRequest } from './metrics.js';
import { authRateLimit, type RateLimitOptions } from './rate-limit.js';
import { authRouter } from './auth/routes.js';
import { createMeRouter } from './me/routes.js';
import { createAccountsRouter } from './accounts/routes.js';

export interface AppOptions {
  logger?: Logger;
  /** OBS-32, RL-4: overrides the RATE_LIMIT_* settings; each app has its own limiter state. */
  rateLimit?: RateLimitOptions;
  /** OBS-33: overrides TRUST_PROXY. */
  trustProxy?: TrustProxy;
}

export function createApp(options: AppOptions = {}) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', options.trustProxy ?? config.trustProxy);
  // First, so every response (including helmet/CORS/body-parser errors) gets a request ID.
  app.use(requestLogging(options.logger ?? defaultLogger, recordRequest));
  app.use(helmet());
  // OBS-2
  app.use(cors({ origin: config.corsOrigin, exposedHeaders: ['Idempotent-Replayed', 'X-Request-Id', 'Retry-After'] }));
  // OBS-37: after a crash only liveness keeps answering normally. After CORS so
  // browsers can read the 503.
  app.use((req, _res, next) => {
    if (lifecycle.crashed && req.path.toLowerCase().replace(/\/+$/, '') !== '/livez') {
      throw errors.notReady('The server hit an internal error and is restarting');
    }
    next();
  });
  authRateLimit(app, options.rateLimit); // OBS-30: before body parsing
  app.use(express.json({ limit: '10kb' }));

  app.use(healthRouter);
  mount(app, '/auth', authRouter);
  mount(app, '/me', createMeRouter(options.rateLimit));
  mount(app, '/accounts', createAccountsRouter(options.rateLimit));

  app.use(() => {
    throw errors.notFound('Route');
  });
  app.use(errorHandler);
  return app;
}
