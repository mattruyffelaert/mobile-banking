# MobileBank — Product Spec

| Field | Value |
|---|---|
| Status | Approved |
| Version | 1.0 |

## Vision
A simple mobile banking app. A customer can sign up, sign in, manage their login
settings, and move money in and out of a checking account. Built to grow: each new
capability is added as a feature spec in `specs/features/`.

## Architecture (3 tiers)
```
┌───────────────────────┐   HTTPS/JSON    ┌────────────────────────┐   SQL    ┌──────────────┐
│ Presentation tier     │ ──────────────► │ Application tier       │ ───────► │ Data tier    │
│ apps/mobile (Expo RN) │  Bearer JWT     │ apps/api (Express, TS) │  Prisma  │ PostgreSQL   │
└───────────────────────┘                 └────────────────────────┘          └──────────────┘
```
- The mobile app holds no business logic beyond input formatting. All rules live in the API.
- The API is stateless (JWT auth), so it scales horizontally.
- PostgreSQL is the single source of truth for balances.

## Features (v1)
| Spec | Prefix | Status |
|---|---|---|
| [Authentication](features/001-authentication.md) | `AUTH` | Implemented |
| [Login settings](features/002-login-settings.md) | `SET` | Implemented |
| [Deposits and withdrawals](features/003-transactions.md) | `TXN` | Implemented |
| [Observability and safe shutdown](features/004-observability.md) | `OBS` | Implemented |

## Non-functional requirements
- **NFR-1** Money is stored as integer cents.
- **NFR-2** Balance can never go negative, even under concurrent withdrawals.
- **NFR-3** Passwords are bcrypt-hashed; tokens always carry an expiry and last at most 60 minutes.
  They are signed with a secret of at least 32 random bytes that is never committed (AUTH-10).
- **NFR-4** Every API error returns `{ "error": { "code", "message" } }`.
- **NFR-5** The database survives API restarts and redeploys (persistent volume or managed DB).
- **NFR-6** Every API request gets a request ID, returned in `X-Request-Id` and present on every JSON log line for that request. Server errors are logged with a stack trace. Logs never contain passwords, tokens or request bodies (OBS-1 to OBS-11). The mobile app shows the request ID under API errors so support can find the log lines (OBS-38).
- **NFR-7** Liveness never depends on the database; readiness does. A database outage takes API pods out of traffic but does not restart them (OBS-12 to OBS-15).
- **NFR-8** The API exposes request rate, errors and latency per route plus banking counters to Prometheus, and Grafana alerts when the 5xx rate is above 2% over 5 minutes (with at least 20 requests), p95 latency is above 500 ms over 10 minutes, or the API is not ready for 1 minute (OBS-16 to OBS-29).
- **NFR-9** `/auth/login`, `/auth/register`, `/accounts` and `/me` are rate limited per client IP, with `429 RATE_LIMITED` and `Retry-After` (OBS-30 to OBS-33, RL-1 to RL-5).
- **NFR-10** The API drains and shuts down within 30 seconds of `SIGTERM`, and after a crash it answers new requests with 503 and exits (OBS-34 to OBS-37).

## Future ideas (not yet specced)
Transfers between users, transaction search, statements, push notifications, 2FA.
