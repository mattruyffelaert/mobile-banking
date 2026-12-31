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
(database reachable). `/health` is a deprecated alias of `/readyz`. Prometheus metrics
are served on a separate port, `http://localhost:9464/metrics` (`METRICS_PORT`), never on
the API port.
With Docker: `node scripts/ensure-local-env.mjs` once (it writes a random `JWT_SECRET` to the
gitignored `infra/.env`), then `docker compose -f infra/docker-compose.yml up --build` starts the API,
Postgres, Prometheus, Loki, Alloy (ships the API's logs to Loki) and Grafana. Open
Grafana at http://localhost:3000 (user `admin`, password `GRAFANA_ADMIN_PASSWORD`,
default `mobilebank_dev`); the **MobileBank > MobileBank API** dashboard and the
`ApiHighErrorRate`, `ApiHighLatency` and `ApiNotReady` alert rules are provisioned from
`infra/grafana/`. Change them there, not in the UI. No notification channel is set up,
so alerts show in Grafana only.
`POST /auth/login` and `POST /auth/register` are rate limited per client IP (10 per
minute and 5 per 15 minutes), as are `/accounts` (120 per minute) and `/me` (60 per
minute), with `429 RATE_LIMITED` and `Retry-After` (`RATE_LIMIT_*` variables). Behind a
proxy or ingress, set `TRUST_PROXY` to the hop count (for example `1`). On `SIGTERM` the
API fails `/readyz`, drains for `SHUTDOWN_DRAIN_MS`, then finishes in-flight requests
within `SHUTDOWN_TIMEOUT_MS`. See `apps/api/.env.example`.
Kubernetes: see `infra/k8s/` (`kubectl apply -k infra/k8s`).

### With Docker only (Windows, macOS or Linux)

Needs Docker Desktop (Linux containers) and Git; no Node or Postgres on the computer. One command
builds and starts Postgres with the demo user, the API, the Expo web app and, when the compose file
has it, Grafana, then waits until everything answers and prints the URLs:

```powershell
scripts\dev.cmd up        # Windows (PowerShell or cmd)
pwsh scripts/dev.ps1 up   # macOS or Linux with PowerShell 7
```

`down` stops everything and keeps the database, `reset` deletes the database and starts again,
and `logs [service]` follows the logs. The app is at http://localhost:8081, the API at
http://localhost:4000.

The first run creates `infra/.env` (not committed) with a random `JWT_SECRET`. If a port is
taken (often 5432 by a local PostgreSQL), the script says which one; set `DB_PORT`, `API_PORT`,
`WEB_PORT` or `GRAFANA_PORT` in `infra/.env` to move it (see `infra/.env.example`). Without
PowerShell, the same stack is
`docker compose -f infra/docker-compose.yml -f infra/docker-compose.dev.yml up --build`, after
`node scripts/ensure-local-env.mjs` (or after adding a `JWT_SECRET` of 32 or more random
characters to `infra/.env` by hand).

## Checks

```bash
scripts/setup-worktree.sh   # once per clone or worktree: dependencies, .env, Postgres
scripts/check-all.sh        # the CI gates, run locally, with a summary
```

CI (`.github/workflows/ci.yml`) runs on every PR and every push to `main`; a PR is ready when
CI is green. `check-all.sh` runs the same gates locally: the API typecheck, tests (real Postgres, one database per checkout) and
build, the mobile typecheck, lint, tests and web build, spec coverage (only passing tests count) and the
migration rules (`scripts/check-migrations.mjs`).
