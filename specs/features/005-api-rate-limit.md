# API rate limit (authenticated routes)

| Field | Value |
|---|---|
| ID prefix | `RL` |
| Status | Implemented |
| Owner | Matt Ruyffelaert |
| Approved | Matt Ruyffelaert, 2026-12-31 |
| Tiers touched | api |

## Problem
Every request to `/accounts` and `/me` verifies a token and loads the user from Postgres
before anything else. Deposits and withdrawals also run a database transaction, and
`PATCH /me/email` and `PATCH /me/password` run bcrypt. None of these routes is rate limited
(only `/auth/login` and `/auth/register` are, OBS-30), and anyone can register for a token.
One client can therefore flood the database and CPU (CodeQL `js/missing-rate-limiting`,
CWE-307, CWE-400, CWE-770). This spec adds per-client-IP limits to these routers that behave
like the OBS-30 limiter.

## User stories
- As the bank, I want one client's flood of requests to be turned away cheaply so that
  other customers keep a working app.
- As a customer, I want a clear message and a time to retry if I am ever limited.

## Requirements
- **RL-1** Per client IP (the OBS-33 key: IPv6 per /64, IPv4-mapped addresses as IPv4), all
  requests under `/accounts` share one budget of 120 requests per fixed 60-second window.
  Every request counts, whatever its route or outcome (401s included). Over the limit the
  API returns `429` with `{ "error": { "code": "RATE_LIMITED", "message": "Too many
  requests. Try again in N seconds." } }` (NFR-4) and `Retry-After: N` (whole seconds until
  the window resets, at least 1). The budget is separate from the OBS-30 `/auth` limits.
- **RL-2** Per client IP, all requests under `/me` share their own budget of 60 requests per
  fixed 60-second window, separate from `/accounts` and `/auth`, counted and answered as in
  RL-1.
- **RL-3** The limiters run before authentication: a limited request is answered without
  verifying its token, reading the database, running bcrypt or moving money. It logs one
  `rate limited` line at `warn` with the route (`/accounts` or `/me`) and the request ID and
  no IP (OBS-11), and logs its `request completed` line under that route. Counter
  `bank_rate_limited_total{route="/accounts"|"/me"}` counts rejections. Nothing is written
  to the console.
- **RL-4** Limits and windows default to the RL-1 and RL-2 values and can be set with
  `RATE_LIMIT_ACCOUNTS_MAX`, `RATE_LIMIT_ACCOUNTS_WINDOW_MS`, `RATE_LIMIT_ME_MAX` and
  `RATE_LIMIT_ME_WINDOW_MS` (whole numbers: limits 1 to 1000000, windows 1000 ms to one day;
  anything else fails startup) and by `createApp({ rateLimit })` options. As in OBS-32,
  limiter state belongs to each `createApp()` instance, its clock is injectable, counts are
  kept in memory for at most 100000 clients per limiter, and the shared test app
  (`apps/api/test/helpers.ts`) lifts the limits. With N replicas the effective limit is up
  to N times higher.
- **RL-5** Responses carry no `RateLimit-*` or `X-RateLimit-*` headers; `Retry-After` on a
  429 is the only rate-limit header.

## API changes
`specs/api/openapi.yaml`: add `429` (`RateLimited`, with `Retry-After`) to every `/accounts`
and `/me` operation.

## Data changes
None. No migration.

## UI changes
None. The mobile app already shows the API's `error.message` and the `Reference: <id>`
line (OBS-38) for a 429 on any screen.

## Limits and abuse cases
- **Input limits:** not applicable; the limiter reads only the client IP. Configuration is
  bounded as RL-4 says.
- **Concurrency:** the per-IP counter. Concurrent requests from one IP never get more than
  the limit through (RL-1 and RL-2 concurrency tests). Counting is synchronous in one
  process, so there is no race between reading and incrementing.
- **Retries and idempotency:** a limited money request never reaches TXN-7, so a client may
  retry it after `Retry-After` with the same `Idempotency-Key`.
- **Sessions and expiry:** a limited request does not touch the token or session; the
  token stays valid.
- **Information leaks:** the 429 is the same whether or not the token or account is valid,
  because the limiter runs before authentication.
- **Client storage:** not applicable.

## Out of scope
- A shared rate-limit store across replicas (Redis or Postgres), as for OBS-32.
- Per-user (rather than per-IP) limits.

## Open questions
- None.

## Decisions
- 2026-12-31, Matt Ruyffelaert: one change covers `/accounts` and `/me` (RL-2 added);
  `/accounts` allows 120 and `/me` 60 requests per IP per minute.
- 2026-12-31, Matt Ruyffelaert: use `express-rate-limit` as the middleware (the package
  CodeQL recognises), counting in the existing `FixedWindowLimiter` so behaviour matches
  OBS-30 to OBS-32.

## Acceptance checklist
- [x] OpenAPI updated
- [x] Migration added (if data changes): none needed
- [x] Tests reference every requirement ID
- [x] A concurrency test for every counter, limit, uniqueness check and balance change
- [x] Mobile screens handle error states (existing 429 handling, OBS-38)
- [x] No open questions left without a reason and an issue
