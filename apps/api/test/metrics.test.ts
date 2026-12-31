import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { parse } from 'yaml';
import { createApp } from '../src/app.js';
import { prisma } from '../src/db.js';
import { createLogger } from '../src/logger.js';
import { createMetricsApp, DURATION_BUCKETS, registry } from '../src/metrics.js';
import { withContractCheck } from './contract.js';
import { auth, registerUser, testAppOptions } from './helpers.js';

const app = withContractCheck(createApp(testAppOptions));
const api = () => request(app);
const metricsApi = () => request(createMetricsApp());
const infra = (path: string) => readFileSync(join(__dirname, '../../../infra', path), 'utf8');
const settle = () => new Promise((r) => setTimeout(r, 20));

/** Current value of a counter/gauge series, 0 if it doesn't exist yet. */
async function value(name: string, labels: Record<string, string> = {}): Promise<number> {
  const metric = registry.getSingleMetric(name);
  if (!metric) throw new Error(`no metric ${name}`);
  const { values } = await metric.get();
  const match = values.find((v) => Object.entries(labels).every(([k, l]) => String(v.labels[k]) === l));
  return match?.value ?? 0;
}

async function delta(name: string, labels: Record<string, string>, run: () => Promise<unknown>) {
  const before = await value(name, labels);
  await run();
  await settle();
  return (await value(name, labels)) - before;
}

const ruleFile = () => parse(infra('grafana/provisioning/alerting/mobilebank-api-rules.yml'));
const rule = (title: string) => {
  const group = ruleFile().groups[0];
  const r = group.rules.find((x: { title: string }) => x.title === title);
  if (!r) throw new Error(`rule ${title} missing`);
  const query = r.data.find((d: { refId: string }) => d.refId === 'A').model.expr as string;
  const threshold = r.data.find((d: { model: { type?: string } }) => d.model.type === 'threshold').model.conditions[0].evaluator;
  return { ...r, group, query: query.replace(/\s+/g, ' '), threshold };
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Metrics (specs/features/004-observability.md)', () => {
  it('OBS-16: /metrics is served by the metrics app in Prometheus format, with process metrics', async () => {
    const res = await metricsApi().get('/metrics');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/^text\/plain/);
    expect(res.text).toContain('# TYPE http_requests_total counter');
    expect(res.text).toContain('process_cpu_user_seconds_total');
    expect(res.text).toContain('nodejs_eventloop_lag_seconds');
  });

  it('OBS-16: /metrics is not served on the public API port', async () => {
    const res = await api().get('/metrics');
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('NOT_FOUND');
  });

  it('OBS-17: counts requests and observes their duration per method, route and status', async () => {
    const u = await registerUser();
    const labels = { method: 'GET', route: '/accounts', status_code: '200' };
    expect(await delta('http_requests_total', labels, () => api().get('/accounts').set(auth(u.token)))).toBe(1);
    const text = (await metricsApi().get('/metrics')).text;
    expect(text).toMatch(/http_request_duration_seconds_count\{method="GET",route="\/accounts",status_code="200"\} [1-9]/);
  });

  it('OBS-17: histogram buckets are exactly the specified ones', async () => {
    expect(DURATION_BUCKETS).toEqual([0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10]);
    await api().get('/nope');
    const text = (await metricsApi().get('/metrics')).text;
    const les = [...text.matchAll(/http_request_duration_seconds_bucket\{le="([^"]+)",method="GET",route="unmatched",status_code="404"\}/g)].map((m) => m[1]);
    expect(les).toEqual(['0.005', '0.01', '0.025', '0.05', '0.1', '0.25', '0.5', '1', '2.5', '5', '10', '+Inf']);
  });

  it('OBS-17: health checks are not counted', async () => {
    vi.spyOn(prisma, '$queryRaw').mockRejectedValueOnce(new Error('db down'));
    await api().get('/readyz');
    await api().get('/livez');
    await api().get('/health');
    await settle();
    const text = (await metricsApi().get('/metrics')).text;
    expect(text).not.toMatch(/route="\/(livez|readyz|health)"/);
  });

  it('OBS-17: an abandoned request is counted with status_code 499', async () => {
    const u = await registerUser();
    vi.spyOn(prisma.account, 'findMany').mockImplementationOnce(
      () => new Promise((resolve) => setTimeout(() => resolve([]), 300)) as never,
    );
    const labels = { method: 'GET', route: '/accounts', status_code: '499' };
    const before = await value('http_requests_total', labels);
    const server = app.listen(0);
    try {
      const { port } = server.address() as AddressInfo;
      const req = http.get({ port, path: '/accounts', headers: auth(u.token) });
      req.on('error', () => {});
      await new Promise((r) => setTimeout(r, 50));
      req.destroy();
      await new Promise((r) => setTimeout(r, 400));
    } finally {
      server.close();
    }
    expect((await value('http_requests_total', labels)) - before).toBe(1);
  });

  it('OBS-18: label values are bounded (route templates, known methods, numeric status)', async () => {
    const u = await registerUser();
    await api().post(`/accounts/${u.accountId}/withdraw`).set(auth(u.token)).send({ amountCents: 1 });
    await api().post('/AUTH/LOGIN').send({ email: 'x@test.dev', password: 'Passw0rd!' });
    await api().get('/no/such/path?email=leak@test.dev');
    await new Promise<void>((resolve, reject) => {
      const server = app.listen(0, () => {
        const { port } = server.address() as AddressInfo;
        http
          .request({ port, method: 'PROPFIND', path: '/livez' }, (res) => {
            res.resume();
            res.on('end', () => server.close(() => resolve()));
          })
          .on('error', reject)
          .end();
      });
    });
    await settle();
    const text = (await metricsApi().get('/metrics')).text;
    const lines = text.split('\n').filter((l) => l.startsWith('http_requests_total{'));
    const routes = new Set(lines.map((l) => /route="([^"]*)"/.exec(l)![1]));
    const methods = new Set(lines.map((l) => /method="([^"]*)"/.exec(l)![1]));
    expect([...routes].every((r) => r === 'unmatched' || /^\/(auth|me|accounts)(\/[a-z:]+)*$/.test(r!))).toBe(true);
    expect(routes).toContain('/accounts/:id/withdraw');
    expect(routes).toContain('/auth/login');
    expect([...methods].every((m) => ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS', 'OTHER'].includes(m!))).toBe(true);
    expect(methods).toContain('OTHER');
    expect(lines.every((l) => /status_code="\d{3}"/.test(l))).toBe(true);
    expect(text).not.toContain(u.accountId);
    expect(text).not.toContain('leak@test.dev');
  });

  it('OBS-19: counts withdrawals rejected for insufficient funds', async () => {
    const u = await registerUser();
    const labels = { reason: 'insufficient_funds' };
    const d = await delta('bank_withdrawals_rejected_total', labels, async () => {
      const res = await api().post(`/accounts/${u.accountId}/withdraw`).set(auth(u.token)).send({ amountCents: 500 });
      expect(res.status).toBe(422);
      await api().post(`/accounts/${u.accountId}/deposit`).set(auth(u.token)).send({ amountCents: 0 });
    });
    expect(d).toBe(1);
  });

  it('OBS-20: counts idempotent replays by type', async () => {
    const u = await registerUser();
    const send = (kind: string, key: string) =>
      api().post(`/accounts/${u.accountId}/${kind}`).set(auth(u.token)).set('Idempotency-Key', key).send({ amountCents: 100 });
    const deposits = await delta('bank_idempotent_replays_total', { type: 'deposit' }, async () => {
      await send('deposit', 'dep-1');
      expect((await send('deposit', 'dep-1')).status).toBe(200);
    });
    const withdrawals = await delta('bank_idempotent_replays_total', { type: 'withdrawal' }, async () => {
      await send('withdraw', 'wd-1');
      expect((await send('withdraw', 'wd-1')).status).toBe(200);
      expect((await send('withdraw', 'wd-1')).status).toBe(200);
    });
    expect([deposits, withdrawals]).toEqual([1, 2]);
  });

  it('OBS-21: counts idempotency conflicts', async () => {
    const u = await registerUser();
    const d = await delta('bank_idempotency_conflicts_total', {}, async () => {
      await api().post(`/accounts/${u.accountId}/deposit`).set(auth(u.token)).set('Idempotency-Key', 'k').send({ amountCents: 100 });
      const res = await api().post(`/accounts/${u.accountId}/deposit`).set(auth(u.token)).set('Idempotency-Key', 'k').send({ amountCents: 200 });
      expect(res.status).toBe(409);
    });
    expect(d).toBe(1);
  });

  it('OBS-22: counts logins by result; the attempt that locks counts as locked; validation errors are not counted', async () => {
    const u = await registerUser();
    const results = ['success', 'invalid_credentials', 'locked'];
    const before = await Promise.all(results.map((result) => value('bank_logins_total', { result })));
    await api().post('/auth/login').send({ email: u.email, password: u.password });
    await api().post('/auth/login').send({ email: 'not-an-email', password: 'x' });
    for (let i = 0; i < 5; i++) await api().post('/auth/login').send({ email: u.email, password: `Wrong${i}pass` });
    await api().post('/auth/login').send({ email: u.email, password: u.password });
    await settle();
    const after = await Promise.all(results.map((result) => value('bank_logins_total', { result })));
    expect(after.map((v, i) => v - before[i]!)).toEqual([1, 4, 2]);
  });

  it('OBS-23: counts the lockout transition once, from login or a wrong current password', async () => {
    const a = await registerUser();
    const fromLogin = await delta('bank_account_lockouts_total', {}, async () => {
      for (let i = 0; i < 5; i++) await api().post('/auth/login').send({ email: a.email, password: `Wrong${i}pass` });
      for (let i = 0; i < 3; i++) expect((await api().post('/auth/login').send({ email: a.email, password: a.password })).status).toBe(423);
    });
    const b = await registerUser();
    const fromSettings = await delta('bank_account_lockouts_total', {}, async () => {
      for (let i = 0; i < 5; i++) {
        await api().patch('/me/password').set(auth(b.token)).send({ currentPassword: `Wrong${i}pass`, newPassword: 'NewPassw0rd' });
      }
    });
    expect([fromLogin, fromSettings]).toEqual([1, 1]);
  });

  it('OBS-11: an account becoming locked is logged at warn with userId and without email', async () => {
    const u = await registerUser();
    const raw: string[] = [];
    const logged = withContractCheck(createApp({ ...testAppOptions, logger: createLogger({ level: 'info', destination: { write: (s: string) => void raw.push(s) } }) }));
    for (let i = 0; i < 5; i++) await request(logged).post('/auth/login').send({ email: u.email, password: `Wrong${i}pass` });
    await settle();
    const events = raw.map((s) => JSON.parse(s)).filter((l) => l.msg === 'account locked');
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ level: 'warn', userId: u.user.id });
    expect(raw.join('')).not.toContain(u.email);
  });

  it('OBS-24: bank_api_ready is 1 when the database answers and 0 when it does not', async () => {
    expect((await metricsApi().get('/metrics')).text).toMatch(/^bank_api_ready 1$/m);
    vi.spyOn(prisma, '$queryRaw').mockRejectedValue(new Error('db down'));
    expect((await metricsApi().get('/metrics')).text).toMatch(/^bank_api_ready 0$/m);
  });
});

describe('Alerts, dashboard and local stack as code (specs/features/004-observability.md)', () => {
  it('OBS-25: ApiHighErrorRate fires above 2% 5xx over 5m, needs 20 requests, no data is OK', () => {
    const r = rule('ApiHighErrorRate');
    expect(r.group.interval).toBe('1m');
    expect(r.query).toContain('status_code=~"5.."}[5m]');
    expect(r.query).toMatch(/sum\(increase\(http_requests_total\{job="mobilebank-api"\}\[5m\]\)\) >= 20/);
    expect(r.threshold).toEqual({ type: 'gt', params: [0.02] });
    expect(r.for).toBe('0s');
    expect(r.noDataState).toBe('OK');
    expect(r.labels.severity).toBe('critical');
    expect(r.annotations.summary).toContain('MobileBank API dashboard');
  });

  it('OBS-26: ApiHighLatency fires when p95 over 10m is above 0.5s, no data is OK', () => {
    const r = rule('ApiHighLatency');
    expect(r.query).toMatch(/histogram_quantile\(0\.95, sum by \(le\) \(rate\(http_request_duration_seconds_bucket\{job="mobilebank-api"\}\[10m\]\)\)\)/);
    expect(r.threshold).toEqual({ type: 'gt', params: [0.5] });
    expect(r.noDataState).toBe('OK');
    expect(r.labels.severity).toBe('warning');
    expect(r.annotations.summary).toContain('MobileBank API dashboard');
  });

  it('OBS-27: ApiNotReady fires per instance when not ready or not scrapable for 1m; no data fires', () => {
    const r = rule('ApiNotReady');
    expect(r.query).toBe('bank_api_ready{job="mobilebank-api"} or on(instance) up{job="mobilebank-api"}');
    expect(r.threshold).toEqual({ type: 'lt', params: [1] });
    expect(r.for).toBe('1m');
    expect(r.noDataState).toBe('Alerting');
    expect(r.execErrState).toBe('Alerting');
    expect(r.labels.severity).toBe('critical');
  });

  it('OBS-28: the MobileBank API dashboard has the specified panels', () => {
    const dash = JSON.parse(infra('grafana/dashboards/mobilebank-api.json'));
    expect(dash).toMatchObject({ uid: 'mobilebank-api', title: 'MobileBank API' });
    const exprs = dash.panels.flatMap((p: { targets?: { expr: string }[] }) => (p.targets ?? []).map((t) => t.expr)).join('\n');
    for (const needle of [
      'sum by (route) (rate(http_requests_total',
      'status_code=~"5.."',
      'histogram_quantile(0.95, sum by (le, route)',
      'histogram_quantile(0.5, sum by (le, route)',
      'bank_api_ready',
      'bank_withdrawals_rejected_total',
      'bank_idempotent_replays_total',
      'bank_idempotency_conflicts_total',
      'bank_account_lockouts_total',
      'bank_logins_total',
    ]) {
      expect(exprs).toContain(needle);
    }
    const logs = dash.panels.find((p: { type: string }) => p.type === 'logs');
    expect(logs.datasource.uid).toBe('loki');
    expect(logs.targets[0].expr).toContain('level=~"error|fatal"');
    expect(logs.targets[0].expr).toContain('{{.reqId}}');
  });

  it('OBS-29: compose adds pinned Prometheus, Loki, Alloy and Grafana; only Grafana is published', () => {
    const compose = parse(infra('docker-compose.yml'));
    const s = compose.services;
    for (const name of ['prometheus', 'loki', 'alloy', 'grafana']) {
      expect(s[name].image).toMatch(/:v?\d+\.\d+\.\d+$/);
    }
    // Host ports default to 3000 and 4000; infra/.env can move them if they are taken locally.
    expect(s.grafana.ports).toEqual(['${GRAFANA_PORT:-3000}:3000']);
    for (const name of ['prometheus', 'loki', 'alloy']) expect(s[name].ports).toBeUndefined();
    expect(s.api.ports).toEqual(['${API_PORT:-4000}:4000']);
    expect(s.grafana.environment.GF_SECURITY_ADMIN_PASSWORD).toMatch(/^\$\{GRAFANA_ADMIN_PASSWORD:-.+\}$/);
    expect(s.alloy.volumes).toContain('/var/run/docker.sock:/var/run/docker.sock:ro');
    expect(s.grafana.volumes).toEqual(
      expect.arrayContaining(['./grafana/provisioning:/etc/grafana/provisioning:ro', './grafana/dashboards:/var/lib/grafana/dashboards:ro']),
    );

    const prom = parse(infra('prometheus/prometheus.yml'));
    const job = prom.scrape_configs.find((j: { job_name: string }) => j.job_name === 'mobilebank-api');
    expect(job.scrape_interval).toBe('15s');
    expect(job.static_configs[0].targets).toEqual(['api:9464']);

    const alloy = infra('alloy/config.alloy');
    expect(alloy).toMatch(/regex\s*=\s*"api"\s*\n\s*action\s*=\s*"keep"/);
    expect(alloy).toContain('service = "mobilebank-api"');
    expect(alloy).toContain('level = "level"');

    const ds = parse(infra('grafana/provisioning/datasources/datasources.yml'));
    expect(ds.datasources.map((d: { uid: string; url: string }) => [d.uid, d.url])).toEqual([
      ['prometheus', 'http://prometheus:9090'],
      ['loki', 'http://loki:3100'],
    ]);
  });
});
