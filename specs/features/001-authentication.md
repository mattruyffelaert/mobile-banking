# Authentication

| Field | Value |
|---|---|
| ID prefix | `AUTH` |
| Status | Implemented |
| Tiers touched | mobile / api / data |

## Problem
Customers need a secure way to create an account and sign in from their phone.

## User stories
- As a new customer, I want to register with email and password so I get a bank account.
- As a customer, I want to log in and stay logged in until my session expires.

## Requirements
- **AUTH-1** `POST /auth/register` creates a user and one checking account with balance 0.
- **AUTH-2** Email is unique, case-insensitive, and stored lowercase. Duplicate returns `409 EMAIL_TAKEN`.
- **AUTH-3** Password is 8–128 characters with at least one letter and one digit. Otherwise `400 VALIDATION_ERROR`.
- **AUTH-4** `POST /auth/login` returns `{ token, user }` on valid credentials. The token is a JWT signed
  with HS256 that carries `iat` and `exp`, valid for 60 minutes.
- **AUTH-5** Invalid credentials return `401 INVALID_CREDENTIALS` without revealing whether the email exists.
- **AUTH-6** After 5 consecutive failed logins, the account is locked for 15 minutes (`423 ACCOUNT_LOCKED`). A successful login resets the counter.
- **AUTH-7** Protected routes require `Authorization: Bearer <token>`; missing or invalid tokens return `401 UNAUTHORIZED`.
  A token is invalid when its signature does not check out, it is not HS256, it has expired, it has
  no `exp` or `iat`, or its `exp` is more than 60 minutes after its `iat`.
- **AUTH-8** Tokens issued before the user's last password change are rejected.
- **AUTH-9** `GET /me` returns the current user's profile (never the password hash).
- **AUTH-10** With `NODE_ENV=production`, the API refuses to start unless `JWT_SECRET` is set, is at
  least 32 bytes long, and is not a placeholder value published in this repository. The error
  says what is wrong and how to generate a secret, and never prints the secret. Outside production
  the API starts with a warning instead, so tests and local development keep working; the setup
  scripts give each checkout a random local secret.
- **AUTH-11** Browsers may call the API only from the origins listed in `CORS_ORIGIN`, a
  comma-separated list of exact origins such as `https://app.example.com` (scheme, host, and a
  port only when it is not the default). A request from a listed origin gets that origin back in
  `Access-Control-Allow-Origin` (with `Vary: Origin`); any other origin gets no
  `Access-Control-Allow-Origin`. When `CORS_ORIGIN` is unset, the API sends no CORS headers with
  `NODE_ENV=production` and allows only the Expo web dev server (`http://localhost:8081`)
  elsewhere. The API refuses to start when `CORS_ORIGIN` holds `*`, `null`, a path, or anything
  else that is not an origin, and the error says what is wrong. Native apps send no `Origin`
  header, so CORS does not affect them.

## API changes
`POST /auth/register`, `POST /auth/login`, `GET /me`.

## Data changes
`User(id, email, passwordHash, displayName, failedLogins, lockedUntil, tokenVersion, passwordChangedAt, createdAt)`.
AUTH-8 is enforced with `tokenVersion`: it is embedded in each JWT and bumped on password change.

## UI changes
Login screen and Register screen, with inline errors and a loading state. Token is kept
in secure storage (SecureStore on device, memory on web).

## Limits and abuse cases
- **Input limits:** bodies up to 10 KB; email up to 254 characters; password 8–128 characters
  (bcrypt reads only the first 72 bytes: issue #4); display name 1–50 characters.
- **Concurrency:** the failed-login counter (AUTH-6) must hold when attempts arrive at once
  (issue #2). Email uniqueness (AUTH-2) is a unique index, so concurrent registrations get one
  `201` and the rest `409 EMAIL_TAKEN`.
- **Retries and idempotency:** retrying a registration that went through returns
  `409 EMAIL_TAKEN`. A retried failed login counts as another failure toward the lockout.
- **Sessions and expiry:** tokens last 60 minutes and are not refreshed; the app signs in again.
  A password change ends every older token (AUTH-8). Only the server's `JWT_SECRET` can mint
  tokens, so it must be secret and random (AUTH-10); changing it signs every user out. Whether
  a lock ends existing sessions is an open question below.
- **Information leaks:** AUTH-5 hides whether an email exists; `423 ACCOUNT_LOCKED` reveals it
  (open question below). Startup errors about `JWT_SECRET` never print the value.
- **Cross-origin access:** until AUTH-11 the API answered every website with
  `Access-Control-Allow-Origin: *`. Tokens travel in the `Authorization` header, not cookies, so
  another site could not use a signed-in session, but it could script `/auth/login` and
  `/auth/register` from its visitors' browsers and read the answers. AUTH-11 limits browsers to
  the listed origins.
- **Client storage:** the token is kept in SecureStore on device and in memory on web
  (the web app uses localStorage today: issue #6).

## Out of scope
Password reset by email, 2FA, social login.

## Open questions
Raised in the v1 audit (2026-12-30). Waiting on the owner's decision; the code keeps today's behavior until then.
- **Does a lock end existing sessions (AUTH-6)?** Today a locked account's tokens keep working,
  including for withdrawals. The lock only stops new sign-ins.
- **AUTH-5 vs AUTH-6: which wins?** AUTH-5 says failed sign-ins must not reveal whether the email
  exists, but the `423 ACCOUNT_LOCKED` from AUTH-6 does, and it answers in about 4 ms without
  checking the password. Options: keep 423 (lockout is visible), or return 401 while locked
  (lockout is invisible, and users don't learn why they can't sign in).

## Decisions
- None yet.
