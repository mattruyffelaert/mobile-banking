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

## Non-functional requirements
- **NFR-1** Money is stored as integer cents.
- **NFR-2** Balance can never go negative, even under concurrent withdrawals.
- **NFR-3** Passwords are bcrypt-hashed; tokens always carry an expiry and last at most 60 minutes.
  They are signed with a secret of at least 32 random bytes that is never committed (AUTH-10).
- **NFR-4** Every API error returns `{ "error": { "code", "message" } }`.
- **NFR-5** The database survives API restarts and redeploys (persistent volume or managed DB).

## Future ideas (not yet specced)
Transfers between users, transaction search, statements, push notifications, 2FA.
