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
With Docker: `docker compose -f infra/docker-compose.yml up --build`.
Kubernetes: see `infra/k8s/` (`kubectl apply -k infra/k8s`).

## Checks

```bash
cd apps/api && npm run typecheck && npm test      # 41 tests, real Postgres
cd apps/mobile && npx @expo/agent-cli typecheck && npx @expo/agent-cli lint
cd apps/mobile && npm test && npx expo export --platform web   # unit tests, web build
node scripts/check-spec-coverage.mjs              # every requirement has a test (API or mobile)
```
