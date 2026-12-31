import { Router, type RequestHandler } from 'express';
import { config } from './config.js';
import { prisma } from './db.js';
import { errors } from './errors.js';
import { lifecycle } from './lifecycle.js';

export type Readiness = { ready: true } | { ready: false; reason: string };

/** OBS-13: ready when not shutting down and `SELECT 1` answers within the timeout. */
export async function checkReadiness(timeoutMs = config.readinessTimeoutMs): Promise<Readiness> {
  if (lifecycle.shuttingDown) return { ready: false, reason: 'Shutting down' };
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      prisma.$queryRaw`SELECT 1`,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('timeout')), timeoutMs);
      }),
    ]);
    return { ready: true };
  } catch {
    return { ready: false, reason: 'Database is unreachable' };
  } finally {
    clearTimeout(timer);
  }
}

export const healthRouter = Router();

// OBS-12: liveness never touches the database, so a database outage doesn't restart pods (#7).
healthRouter.get('/livez', (_req, res) => {
  res.json({ status: 'ok' });
});

// OBS-13, OBS-14 (/health is a deprecated alias kept for the Docker HEALTHCHECK).
// Registered per path (not as an array) so each logs and counts under its own route.
const readyz: RequestHandler = async (_req, res) => {
  const readiness = await checkReadiness();
  if (!readiness.ready) throw errors.notReady(readiness.reason);
  res.json({ status: 'ready' });
};
healthRouter.get('/readyz', readyz);
healthRouter.get('/health', readyz);
