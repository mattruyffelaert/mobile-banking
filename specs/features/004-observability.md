# Observability and safe shutdown

| Field | Value |
|---|---|
| ID prefix | `OBS` |
| Status | Implemented |
| Owner | Droid (TASK-6) for mattruyffelaert |
| Tiers touched | api / infra / mobile |

## Problem
When the API fails today, nobody can see it. Errors are logged as one plain line with
only `err.message`: no stack, route or request ID (issue #10). `/health` checks the
database, and Kubernetes uses it for both liveness and readiness, so a short database
outage restarts every API pod at once (issue #7). There are no metrics, so there is
nothing to alert on, and users find problems before we do. `/auth` has a per-account
lockout but no per-client limit, and shutdown has no drain delay or time limit, so
requests can fail during rollouts.

This spec makes failures visible in Grafana: structured logs with a request ID,
separate liveness and readiness checks, Prometheus metrics, and a dashboard and alert
rules kept as code. It also adds an `/auth` rate limit and a bounded shutdown. It adds
NFR-6 to NFR-10 to `specs/PRODUCT.md`.

**Banking rules.** No money handling, balance logic or data model changes. A forced
exit (OBS-35, OBS-36, OBS-37) can cut off a deposit or withdrawal in flight. That is safe
because each balance change is one Postgres transaction (AGENTS.md): it is either
committed or rolled back, never partly applied. A client retrying with the same
`Idempotency-Key` gets the TXN-7 replay if it was committed, or performs it once if it
was not. The mobile app already reuses the key on retry.

## User stories
- As the operator, I want every failed request to leave one log line with a stack
  trace and a request ID, so I can go from a user's report to the line of code.
- As the operator, I want an alert in Grafana when the error rate or latency rises or
  the API can't reach its database, so I hear about it before customers do.
- As the operator, I want a database outage to take pods out of traffic, not restart
  them, so the API recovers as soon as the database is back.
- As a customer, I want my login to keep working during deploys, and attackers who try
  many accounts from one address to be slowed down.

## Requirements

### Request IDs
- **OBS-1** Every response from the API port (not the metrics port, OBS-16) carries an `X-Request-Id` header. If the request sent an
  `X-Request-Id` of 1–64 characters from `[A-Za-z0-9._-]`, the API reuses it. Otherwise
  (missing or malformed) it generates a new UUID v4 and never echoes or logs the
  malformed value.
- **OBS-2** CORS adds `X-Request-Id` and `Retry-After` to the exposed headers, keeping
  `Idempotent-Replayed`.

### Structured logs
- **OBS-3** The API logs to stdout, one JSON object per line, with at least `time`
  (ISO 8601), `level` (string: `debug`, `info`, `warn`, `error`, `fatal`),
  `service: "mobilebank-api"` and `msg`. The threshold is `LOG_LEVEL` (default `info`).
  App code does not call `console.*`; Prisma's `warn` and `error` events go through
  the same logger. The logger's output stream is injectable, so tests can capture it.
- **OBS-4** Each request produces exactly one `request completed` line with `reqId`,
  `method`, `route`, `status`, `durationMs`, and `userId` when authenticated. Level is
  `info` below 400, `warn` for 4xx, `error` for 5xx. If the client disconnects first,
  the line has `aborted: true` and `status: 499`.
- **OBS-5** `route` (in logs and metrics) is the Express route template including its
  mount path (for example `/accounts/:id/withdraw`) when a route matched, the auth route
  (`/auth/login`, `/auth/register`) for a 429 from the rate limiter (OBS-30), and
  `unmatched` otherwise (unknown paths, and requests rejected before a route matched,
  such as malformed JSON). It is never the raw URL, so IDs and query strings are never
  logged.
- **OBS-6** Health requests (`/livez`, `/readyz`, `/health`) are logged at `debug` when
  they return 200 and at `warn` when they return 503.
- **OBS-7** Every log line written while handling a request carries that request's
  `reqId`.
- **OBS-8** An error that becomes `500 INTERNAL` is logged once at `error` with
  `reqId`, `method`, `route`, `status` and an `err` object built from an allowlist:
  `type` (class name), `message`, `stack`, and `code` if present. No other property of
  the error is logged. The response body stays
  `{ "error": { "code": "INTERNAL", "message": "Something went wrong" } }`.
- **OBS-9** For Prisma client errors, `err.message` is only the first non-empty line of
  the message and `err.stack` holds only the stack frames (`at ...` lines), because
  Prisma messages can echo query arguments such as emails and password hashes. This
  applies to every logged Prisma error, including Prisma log events (OBS-3) and `fatal`
  lines (OBS-37).
- **OBS-10** No log line ever contains a request or response body, the `Authorization`
  or `Cookie` header, a password, a password hash, a JWT, or the values of `JWT_SECRET`
  or `DATABASE_URL`. Keys named `password`, `currentPassword`, `newPassword`,
  `passwordHash`, `token`, `authorization` or `cookie` are replaced with `[Redacted]` at
  any depth of a logged object. Test: register, log in, change password and force a 500
  on an auth route with known secrets; none appear in the captured logs.
- **OBS-11** Security events are logged at `warn` without email or IP: `account locked`
  with `userId` when an account becomes locked (AUTH-6, SET-4), and `rate limited` with
  `route` when a request gets 429 (OBS-30).

### Health checks
- **OBS-12** `GET /livez` returns `200 { "status": "ok" }` without touching the
  database, including while the database is down and during the shutdown drain
  (OBS-34). No auth.
- **OBS-13** `GET /readyz` returns `200 { "status": "ready" }` when `SELECT 1` succeeds
  within 2 seconds and shutdown has not started. Otherwise it returns
  `503 { "error": { "code": "NOT_READY", "message": ... } }` (NFR-4). No auth.
- **OBS-14** `GET /health` remains as a deprecated alias of `/readyz`, so the Docker
  `HEALTHCHECK` keeps working. Its 200 body changes from `{ "status": "ok" }` to
  `{ "status": "ready" }`, and a database failure gives 503 instead of 500.
- **OBS-15** `infra/k8s/api.yaml` sets the `livenessProbe` to `/livez` (period 10s,
  timeout 2s, failure threshold 3), the `readinessProbe` to `/readyz` (period 5s,
  timeout 3s, failure threshold 2), and `terminationGracePeriodSeconds: 30`.

### Metrics
- **OBS-16** Prometheus metrics are served at `GET /metrics` (text format) by a separate
  metrics app on `METRICS_PORT` (default `9464`), never on the public API port:
  `GET /metrics` on port 4000 returns `404 NOT_FOUND`. This keeps business counters off
  the public Service. Default Node.js process metrics are included.
- **OBS-17** RED metrics for every request except `/livez`, `/readyz`, `/health` and
  `/metrics`: counter `http_requests_total` and histogram
  `http_request_duration_seconds`, labelled `method`, `route`, `status_code`. Buckets
  (seconds): 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10. 0.5 is a bucket
  edge so the OBS-25 threshold is exact. Aborted requests are counted with
  `status_code="499"`.
- **OBS-18** Label values are bounded: `route` follows OBS-5; `method` is one of `GET`,
  `POST`, `PUT`, `PATCH`, `DELETE`, `HEAD`, `OPTIONS`, else `OTHER`; `status_code` is
  the numeric status. No label ever holds an ID, email, query string or raw path.
- **OBS-19** `bank_withdrawals_rejected_total{reason="insufficient_funds"}` counts each
  `422 INSUFFICIENT_FUNDS` from a withdrawal (TXN-3).
- **OBS-20** `bank_idempotent_replays_total{type="deposit|withdrawal"}` counts each
  request answered as a replay (`Idempotent-Replayed: true`, TXN-7).
- **OBS-21** `bank_idempotency_conflicts_total` counts each `409 IDEMPOTENCY_CONFLICT`.
- **OBS-22** `bank_logins_total{result="success|invalid_credentials|locked"}` counts each
  `POST /auth/login` that ends in 200, 401 or 423. The attempt that triggers a lockout
  returns 423, so it counts as `locked`. Validation errors and rate-limited requests are
  not counted.
- **OBS-23** `bank_account_lockouts_total` counts each time an account becomes locked
  (the AUTH-6 transition, from `/auth/login` or a wrong `currentPassword` under SET-4),
  not each request rejected while already locked.
- **OBS-24** Gauge `bank_api_ready` is 1 when the OBS-13 readiness check passes and 0
  otherwise. It is evaluated on each scrape, so Prometheus sees a database outage even
  where no Kubernetes probe runs (Docker Compose).

### Alerts, dashboard and local stack (Grafana, as code)
Alert rules are provisioned from files in `infra/grafana/provisioning/alerting/` and
evaluated every minute against Prometheus. Each has a `severity` label and a summary
that names the dashboard. Thresholds live only in those files.
- **OBS-25** `ApiHighErrorRate` (`critical`) fires when more than 2% of requests over
  the last 5 minutes returned 5xx and there were at least 20 requests in that window,
  so a single 500 at near-zero traffic doesn't page. No data (no traffic) is OK, not
  firing.
- **OBS-26** `ApiHighLatency` (`warning`) fires when p95 of
  `http_request_duration_seconds` over the last 10 minutes, across all routes, is above
  0.5 s. No data is OK.
- **OBS-27** `ApiNotReady` (`critical`) fires when any API instance has
  `bank_api_ready == 0` or can't be scraped (`up == 0`) for 1 minute. No data counts as
  firing.
- **OBS-28** A Grafana dashboard `MobileBank API` is provisioned from
  `infra/grafana/dashboards/mobilebank-api.json`. Panels: request rate by route, 5xx
  ratio, p50 and p95 latency by route, readiness, the OBS-19 to OBS-23 counters, and
  recent `error` logs from Loki with `reqId` visible.
- **OBS-29** `infra/docker-compose.yml` adds Prometheus (scrapes `api:9464` every 15s),
  Loki, Grafana Alloy (ships the `api` container's stdout to Loki with `service` and
  `level` labels; dev only, Docker socket mounted read-only) and Grafana. Grafana is
  published on port 3000 (`GRAFANA_PORT` can move the host port) with data sources, the dashboard and alert rules provisioned
  on start, and the admin password from `GRAFANA_ADMIN_PASSWORD` (dev default, like
  `POSTGRES_PASSWORD`). Port 9464, Prometheus and Loki are not published on the host.
  Image versions are pinned. Checked by a test that reads the file, plus a manual
  `docker compose up` with screenshots on the PR.

### /auth rate limit
- **OBS-30** Per client IP, `POST /auth/login` allows 10 requests per fixed 60-second
  window and `POST /auth/register` allows 5 per fixed 15-minute window. Every request
  counts, whatever its outcome. The limiter runs before body parsing. Over the limit
  the API returns `429` with `{ "error": { "code": "RATE_LIMITED", "message": "Too many
  attempts. Try again in N seconds." } }` (NFR-4) and `Retry-After: N` (whole seconds
  until the window resets, at least 1).
- **OBS-31** A rate-limited request doesn't read the database, run bcrypt or count
  toward the AUTH-6 lockout. Counter
  `bank_rate_limited_total{route="/auth/login|/auth/register"}` counts rejections.
- **OBS-32** Limits and windows default to the OBS-30 values and can be set by
  environment variable and by `createApp()` options. Limiter state belongs to each
  `createApp()` instance, and its clock is injectable. The shared test app
  (`apps/api/test/helpers.ts`) raises the limits so AUTH, SET and TXN tests are
  unaffected; OBS-30 to OBS-32 tests use their own instance. Counts are kept in memory
  and expire at the end of their window; with N replicas the effective limit is up to
  N times higher.
- **OBS-33** Client IP is `req.ip`. `TRUST_PROXY` sets Express `trust proxy` and accepts
  only a hop count or a comma-separated list of addresses or CIDRs. `true` and any
  other value (such as `yes` or `loopback`) fail startup; `true` is refused because it
  would let clients choose their IP with `X-Forwarded-For`. Default: off. `infra/k8s/api.yaml` leaves it off (there is no ingress) with a comment
  to set it to `1` when an ingress is added.

### Shutdown
- **OBS-34** On `SIGTERM` or `SIGINT`: log `shutdown started`; `/readyz` and `/health`
  return 503 at once; all other routes keep serving for the drain delay
  `SHUTDOWN_DRAIN_MS` (default 10000 when `NODE_ENV=production`, else 0), so load
  balancers stop sending traffic.
- **OBS-35** After the drain: stop accepting connections, close idle keep-alive
  connections, send `Connection: close` on remaining responses, and wait for in-flight
  requests. Then close the metrics server, disconnect Prisma and exit 0. All of this
  must finish within `SHUTDOWN_TIMEOUT_MS` (default 15000). If it doesn't, log at
  `error` with the number of open requests and exit 1.
- **OBS-36** Shutdown is bounded: startup fails if `SHUTDOWN_DRAIN_MS` plus
  `SHUTDOWN_TIMEOUT_MS` is above 28000 (the 30 s grace period in OBS-15 minus margin),
  as does a non-numeric value for either, and a second signal during shutdown exits 1
  at once. Docker Compose sets `stop_grace_period: 30s`.
- **OBS-37** An `uncaughtException` or `unhandledRejection` is logged at `fatal` with its
  stack trace. The API then skips the drain: every new request except `/livez` gets
  `503 NOT_READY`, in-flight requests get up to 5 seconds, and the process exits 1.

Tests drive shutdown through a module with injectable signals, timers, `exit` and
logger; `server.ts` only wires it up.

### Mobile app
- **OBS-38** When an API call fails with an HTTP error response, the mobile app shows the
  response's `X-Request-Id` under the error message as `Reference: <id>`, as selectable
  text so the user can copy it for support. This applies everywhere the app shows an API
  error inline: Sign in, Register, Accounts, Move money and Settings. The reference is
  shown only when the header is well formed (the OBS-1 pattern); otherwise, and for
  network errors (no response) and the app's own form checks, only the message is shown.
  Successful responses show nothing. Added 2026-12-30 as the approved follow-up (PR 4).
  Tests: `apps/mobile/__tests__`.

## API changes
`specs/api/openapi.yaml`:
- Add `GET /livez` (200) and `GET /readyz` (200, 503 `NOT_READY`). Mark `GET /health`
  deprecated as an alias of `/readyz`.
- Add `GET /metrics` with a path-level server on port 9464 (text/plain).
- Add the optional `X-Request-Id` request header to every path and the `X-Request-Id`
  response header to every response.
- Add `429` with `Retry-After` to `POST /auth/login` and `POST /auth/register`.
- Add `RATE_LIMITED` and `NOT_READY` to the error code enum.
- The OBS-37 `503 NOT_READY` after a crash can come from any route, and the OBS-8
  `500 INTERNAL` from any API route, so both are listed on every operation (the API tests
  check every response against `openapi.yaml`).

## Data changes
None. No migration.

## UI changes
The mobile app already shows the API's `error.message`, so a 429 appears as an inline
error on the Login and Register screens. OBS-38 adds a `Reference: <id>` line under API
errors on every screen. Known gap: a 502 or 503 from a proxy when no API pod is ready
has no NFR-4 body, and the app shows "Request failed" (with a reference only if the
proxy passed the API's `X-Request-Id` through).

## Out of scope
- Tracing (Tempo) and crash reporting from the mobile app (Grafana Faro): a later step.
- Sending alert notifications anywhere (Slack, email, PagerDuty). Alerts show in
  Grafana's alert list only; a contact point comes with Step 3 of the guide.
- Hosting Grafana outside Docker Compose (Grafana Cloud) and running Prometheus in the
  k8s cluster. The same dashboard and rule files can be loaded there later.
- A shared rate-limit store across replicas (Redis or Postgres).
- Oversized or malformed bodies returning 500 instead of 4xx (issue #9). Until that is
  fixed, those client errors count toward `ApiHighErrorRate`.

## Implementation plan (four PRs, in order)
1. Request IDs, logs, health split, k8s probes: OBS-1 to OBS-10 and OBS-12 to OBS-15.
   Closes #7 and #10.
2. `/metrics`, the Compose observability stack, dashboard and alert rules: OBS-16 to
   OBS-29, plus OBS-11's `account locked` line (it shares the lockout hook with OBS-23).
3. `/auth` rate limit and bounded shutdown: OBS-30 to OBS-37, plus OBS-11's
   `rate limited` line. Marks this spec Implemented and adds the CHANGELOG line.
4. Follow-up: show the request ID on the mobile app's error states (OBS-38).

New dependencies: `pino` and `prom-client` only. Environment variables for OBS-32:
`RATE_LIMIT_LOGIN_MAX`, `RATE_LIMIT_LOGIN_WINDOW_MS`, `RATE_LIMIT_REGISTER_MAX` and
`RATE_LIMIT_REGISTER_WINDOW_MS` (whole numbers; anything else fails startup). After a
crash (OBS-37) the listener is not closed: until the in-flight requests finish (at most
5 s), new requests get the `503` body rather than a refused connection. The rate limiter
counts IPv6 clients per /64 and IPv4-mapped addresses as IPv4, and tracks at most
100000 clients per route (the oldest window is forgotten first). `TRUST_PROXY` hop counts
are limited to 0 to 10 and CIDR prefixes to /8 or narrower. Request IDs, the rate limiter and
shutdown are small in-repo modules. OBS-15 and OBS-25 to OBS-29 are checked by tests
that read the infra files; OBS-25 and OBS-27 are also shown firing in Grafana with
screenshots on PR 2.

## Decisions (approved 2026-12-30)
1. **Rate limits (OBS-30):** 10 logins per IP per minute and 5 registrations per IP per
   15 minutes, as proposed.
2. **Request ID in the app:** yes, as a follow-up PR after PRs 1 to 3.
3. **Alert noise at low traffic (OBS-25):** the error-rate alert needs at least 20
   requests in the 5-minute window before it can fire.

## Acceptance checklist
- [x] OpenAPI updated
- [x] Migration added (if data changes): none needed
- [x] Tests reference every requirement ID
- [x] Mobile screens handle error states (429 uses the existing error message)
