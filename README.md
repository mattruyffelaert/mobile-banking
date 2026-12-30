# MobileBank

Lab app for understanding SLDCs.

A 3-tier mobile banking app built spec-first with Factory Droid.

| Tier | Tech | Path |
|---|---|---|
| Presentation | Expo (React Native) + Expo Router, TypeScript | `apps/mobile` |
| Application | Node 22+, Express 5, Zod, JWT, bcrypt | `apps/api` |
| Data | PostgreSQL 16 via Prisma migrations | `apps/api/prisma` |

Features (v1): register, log in (with lockout), change name / email / password,
view balance and history, deposit, withdraw (atomic, idempotent, no overdrafts).

- **Specs:** [`specs/`](specs/PRODUCT.md) are the source of truth.
- **How to change the app:** [`docs/SDLC.md`](docs/SDLC.md).
- **Rules for Droid:** [`AGENTS.md`](AGENTS.md).

## Run it

On this Droid Computer (Postgres is installed natively and starts via a hook):

```bash
sudo service postgresql start          # if not already running
cd apps/api && npm run dev             # API on :4000
cd apps/mobile && npx expo start --web # app on :8081 (or scan the QR code with Expo Go)
```

Demo login: `demo@mobilebank.dev` / `Demo1234`.

On a phone with Expo Go, set `EXPO_PUBLIC_API_URL` in `apps/mobile/.env` to
`http://<your-computer-LAN-IP>:4000`.

Fresh machine or Factory Environment: `scripts/setup-env.sh`.

Operations ([OBS spec](specs/features/004-observability.md)): the API logs JSON lines to
stdout (`LOG_LEVEL`, default `info`), each with the request's `X-Request-Id`.
`GET /livez` is liveness (never touches the database); `GET /readyz` is readiness
(database reachable). `/health` is a deprecated alias of `/readyz`.
With Docker: `docker compose -f infra/docker-compose.yml up --build`.
Kubernetes: see `infra/k8s/` (`kubectl apply -k infra/k8s`).

## Checks

```bash
scripts/setup-worktree.sh   # once per clone or worktree: dependencies, .env, Postgres
scripts/check-all.sh        # every merge gate, with a summary to paste into the PR
```

`check-all.sh` runs the API typecheck, tests (real Postgres, one database per checkout) and
build, the mobile typecheck, lint, tests and web build, spec coverage (only passing tests count) and the
migration rules (`scripts/check-migrations.mjs`).
