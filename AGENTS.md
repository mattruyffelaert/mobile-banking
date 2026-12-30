# AGENTS.md — MobileBank

Instructions for Droid (and humans) working in this repo.

## Golden rule: spec first
Every behavior change starts as a change to a file in `specs/`. Code, tests, and the
OpenAPI contract must match the spec. If code and spec disagree, the spec wins (or the
spec gets fixed in the same PR, with a note explaining why).

Workflow for any change:
1. Add or edit a spec in `specs/features/` (copy `specs/TEMPLATE.md`). Give each
   requirement an ID such as `TXN-7`.
2. Update `specs/api/openapi.yaml` if the API surface changes.
3. Implement in `apps/api` (and `apps/mobile` if user-facing).
4. Add tests that name the requirement IDs they cover, e.g. `it('TXN-3: rejects overdraft')`.
5. Run the checks below. All must pass.
6. Mark the spec status `Implemented` and add a line to `specs/CHANGELOG.md`.

## Layout
- `apps/mobile` — presentation tier (Expo React Native, TypeScript)
- `apps/api` — application tier (Node, Express, TypeScript, Zod, Prisma)
- `apps/api/prisma` — data tier schema + versioned migrations (PostgreSQL)
- `specs/` — product + feature specs, OpenAPI contract
- `infra/` — docker-compose, Kubernetes manifests
- `scripts/` — dev and Factory Environment setup scripts
- `.factory/` — custom droids, skills, hooks for this project

## Commands
- Start Postgres (Droid Computer): `sudo service postgresql start`
- API install: `cd apps/api && npm ci`
- Migrate: `cd apps/api && npx prisma migrate deploy`
- New migration: `cd apps/api && npx prisma migrate dev --name <change>`
- API tests: `cd apps/api && npm test`
- API typecheck: `cd apps/api && npm run typecheck`
- API dev server: `cd apps/api && npm run dev` (port 4000)
- Mobile typecheck: `cd apps/mobile && npx tsc --noEmit`
- Mobile tests: `cd apps/mobile && npm test` (Jest with `jest-expo`; tests live in `apps/mobile/__tests__/*.test.ts(x)`)
- Mobile web build: `cd apps/mobile && npx expo export --platform web`
- Mobile web preview: `cd apps/mobile && npx expo start --web`

## Non-negotiable rules (banking domain)
- Money is integer cents (`Int`). Never use floats for money.
- Balance changes happen only inside a DB transaction that also writes a `Transaction` row.
- Withdrawals use a conditional update (`balance >= amount`), never read-then-write.
- Never log passwords, tokens, or full request bodies on auth routes.
- Passwords are hashed with bcrypt (cost >= 10). JWT secret comes from `JWT_SECRET`.
- Every schema change is a new Prisma migration. Never edit an applied migration.
