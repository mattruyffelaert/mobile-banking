# AGENTS.md — MobileBank

Instructions for Droid (and humans) working in this repo.

## Golden rule: spec first
Every behavior change starts as a change to a file in `specs/`. Code, tests, and the
OpenAPI contract must match the spec. If code and spec disagree, the spec wins (or the
spec gets fixed in the same PR, with a note explaining why).

Workflow for any change:
1. Add or edit a spec in `specs/features/` (copy `specs/TEMPLATE.md`). Give each
   requirement an ID such as `TXN-7`.
2. Update `specs/api/openapi.yaml` if the API surface changes. The API tests check every
   response against it (`apps/api/test/contract.ts`), so an undocumented status, field or
   header fails the test that produced it.
3. Implement in `apps/api` (and `apps/mobile` if user-facing).
4. Add tests that name the requirement IDs they cover, e.g. `it('TXN-3: rejects overdraft')`.
5. Run `scripts/check-all.sh` before pushing. It runs the same gates as CI, locally. CI
   (`.github/workflows/ci.yml`) runs on every PR and every push to `main`, and a change is done
   when CI is green on its PR. Pasting the `check-all.sh` output into the PR is optional.
   PR auto-fix wakes a PR's agent only when a *required* check fails, and `main` has no
   required checks yet, so a red CI run wakes no one: check `gh pr checks <n>` yourself.
6. Mark the spec status `Implemented` and add a line to `specs/CHANGELOG.md`.

## Layout
- `apps/mobile` — presentation tier (Expo React Native, TypeScript)
- `apps/api` — application tier (Node, Express, TypeScript, Zod, Prisma)
- `apps/api/prisma` — data tier schema + versioned migrations (PostgreSQL)
- `specs/` — product + feature specs, OpenAPI contract
- `infra/` — docker-compose, Kubernetes manifests, Grafana dashboard and alert rules
  (`infra/grafana/`, provisioned as code; edit the files, not the Grafana UI)
- `scripts/` — dev and Factory Environment setup scripts
- `.factory/` — custom droids, skills, hooks for this project

## Commands
- Start Postgres (Droid Computer): `sudo service postgresql start`
- Set up a fresh clone or worktree: `scripts/setup-worktree.sh` (or `--link-from <other checkout>` to reuse its node_modules)
- All CI gates, locally: `scripts/check-all.sh` (opt in to running it on every push: `git config core.hooksPath .githooks`)
- API install: `cd apps/api && npm ci`
- Migrate: `cd apps/api && npx prisma migrate deploy`
- New migration: `cd apps/api && npx prisma migrate dev --name <change>`
- API tests: `cd apps/api && npm test` (each checkout gets its own test database, so worktrees can test in parallel)
- API typecheck: `cd apps/api && npm run typecheck`
- API dev server: `cd apps/api && npm run dev` (port 4000)
- Mobile typecheck and lint: `cd apps/mobile && npx @expo/agent-cli typecheck && npx @expo/agent-cli lint`
- Mobile tests: `cd apps/mobile && npm test` (Jest with `jest-expo`; tests live in `apps/mobile/__tests__/*.test.ts(x)`)
- Mobile web build: `cd apps/mobile && npx expo export --platform web`
- Spec coverage: `node scripts/check-spec-coverage.mjs` (skipped and expected-to-fail tests don't count)
- Migration rules: `node scripts/check-migrations.mjs`
- Mobile web preview: `cd apps/mobile && npx expo start --web`

## Non-negotiable rules (banking domain)
- Money is integer cents (`Int`). Never use floats for money.
- Balance changes happen only inside a DB transaction that also writes a `Transaction` row.
- Withdrawals use a conditional update (`balance >= amount`), never read-then-write.
- Never log passwords, tokens, or full request bodies on auth routes.
- Log through `apps/api/src/logger.ts` (JSON, request ID attached), never `console.*`.
  Errors go in the `err` field so they are reduced to type, message, stack and code.
- Passwords are hashed with bcrypt (cost >= 10). JWT secret comes from `JWT_SECRET`:
  at least 32 random bytes, never committed. Production refuses placeholders and short secrets (AUTH-10).
- Every schema change is a new Prisma migration. Never edit an applied migration.
- Migrations are expand, then contract: during a rollout old API pods run against the new
  schema, so a release only adds (tables, nullable columns, indexes). Drops, renames, type
  changes and new NOT NULL constraints wait for a later release, after no code uses the old shape.
- Anything with a counter, limit, uniqueness check or balance change gets a concurrency test.
