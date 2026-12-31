import express from 'express';
import client from 'prom-client';
import { dataEvents } from './db.js';
import { checkReadiness } from './health.js';
import type { CompletedRequest } from './http-context.js';

/** OBS-16: one registry, served only by the metrics app on METRICS_PORT. */
export const registry = new client.Registry();
client.collectDefaultMetrics({ register: registry });

const registers = [registry];
const METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']);
// OBS-17: health checks are probes, not traffic; a 503 from /readyz must not count as a 5xx.
const UNINSTRUMENTED = new Set(['/livez', '/readyz', '/health']);
// 0.5 is a bucket edge so the 500 ms p95 alert (OBS-26) is exact.
export const DURATION_BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10];

const httpRequests = new client.Counter({
  name: 'http_requests_total',
  help: 'HTTP requests by method, route template and status code',
  labelNames: ['method', 'route', 'status_code'] as const,
  registers,
});
const httpDuration = new client.Histogram({
  name: 'http_request_duration_seconds',
  help: 'HTTP request duration in seconds by method, route template and status code',
  labelNames: ['method', 'route', 'status_code'] as const,
  buckets: DURATION_BUCKETS,
  registers,
});
const withdrawalsRejected = new client.Counter({
  name: 'bank_withdrawals_rejected_total',
  help: 'Withdrawals rejected, by reason (OBS-19)',
  labelNames: ['reason'] as const,
  registers,
});
const idempotentReplays = new client.Counter({
  name: 'bank_idempotent_replays_total',
  help: 'Money requests answered as an idempotent replay (OBS-20)',
  labelNames: ['type'] as const,
  registers,
});
const idempotencyConflicts = new client.Counter({
  name: 'bank_idempotency_conflicts_total',
  help: 'Idempotency-Key reused for a different request (OBS-21)',
  registers,
});
const logins = new client.Counter({
  name: 'bank_logins_total',
  help: 'POST /auth/login outcomes (OBS-22)',
  labelNames: ['result'] as const,
  registers,
});
const lockouts = new client.Counter({
  name: 'bank_account_lockouts_total',
  help: 'Times an account became locked (OBS-23)',
  registers,
});
const rateLimited = new client.Counter({
  name: 'bank_rate_limited_total',
  help: 'Requests rejected by the rate limiters, by route (OBS-31, RL-3)',
  labelNames: ['route'] as const,
  registers,
});
new client.Gauge({
  name: 'bank_api_ready',
  help: '1 when the readiness check passes, else 0; evaluated on each scrape (OBS-24)',
  registers,
  async collect() {
    this.set((await checkReadiness()).ready ? 1 : 0);
  },
});

// Start every known series at 0 so rates and dashboards work before the first event.
withdrawalsRejected.labels('insufficient_funds').inc(0);
for (const type of ['deposit', 'withdrawal']) idempotentReplays.labels(type).inc(0);
for (const result of ['success', 'invalid_credentials', 'locked']) logins.labels(result).inc(0);
for (const route of ['/auth/login', '/auth/register', '/accounts', '/me']) rateLimited.labels(route).inc(0);

dataEvents.on('accountLocked', () => lockouts.inc());

/** OBS-17 to OBS-22, OBS-31, RL-3: everything is derived from the finished response, so routes stay unchanged. */
export function recordRequest(r: CompletedRequest) {
  if (UNINSTRUMENTED.has(r.route)) return;
  const labels = { method: METHODS.has(r.method) ? r.method : 'OTHER', route: r.route, status_code: String(r.status) };
  httpRequests.inc(labels);
  httpDuration.observe(labels, r.seconds);
  if (r.aborted) return;

  const isWithdraw = r.route === '/accounts/:id/withdraw';
  if (isWithdraw && r.errorCode === 'INSUFFICIENT_FUNDS') withdrawalsRejected.inc({ reason: 'insufficient_funds' });
  if (r.replayed && (isWithdraw || r.route === '/accounts/:id/deposit')) {
    idempotentReplays.inc({ type: isWithdraw ? 'withdrawal' : 'deposit' });
  }
  if (r.errorCode === 'IDEMPOTENCY_CONFLICT') idempotencyConflicts.inc();
  if (r.errorCode === 'RATE_LIMITED') rateLimited.inc({ route: r.route });
  if (r.route === '/auth/login') {
    if (r.status === 200) logins.inc({ result: 'success' });
    else if (r.errorCode === 'INVALID_CREDENTIALS') logins.inc({ result: 'invalid_credentials' });
    else if (r.errorCode === 'ACCOUNT_LOCKED') logins.inc({ result: 'locked' });
  }
}

export function createMetricsApp() {
  const app = express();
  app.disable('x-powered-by');
  app.get('/metrics', async (_req, res) => {
    res.set('Content-Type', registry.contentType);
    res.send(await registry.metrics());
  });
  app.use((_req, res) => {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Route not found' } });
  });
  return app;
}
