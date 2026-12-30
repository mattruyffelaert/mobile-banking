---
name: implement-spec
description: Implement an Approved MobileBank spec end to end (data, API, mobile) with tests named after requirement IDs, then mark it Implemented. Use when the user approves a spec or asks to build a feature that already has a spec in specs/features/.
---

# Implement an approved spec

## Preconditions
- The spec's Status is `Approved` (or the user just approved it in chat; then set it and
  fill in the `Approved` row with their name and the date).
- The spec has no open questions, or each remaining one says why it can wait.
- Postgres is running (`pg_isready`). If not: `sudo service postgresql start`.

## Steps

1. Read the spec, `AGENTS.md`, and the related existing code. Make a todo list with one
   item per requirement ID.
2. **Data tier** (if the spec has Data changes): edit `apps/api/prisma/schema.prisma`, then
   `cd apps/api && npx prisma migrate dev --name <slug>`. Add SQL CHECK constraints for
   money invariants by editing the new, not-yet-committed migration. Never edit committed
   migrations (a hook blocks it).
3. **API tier**: add Zod schemas in `src/schemas.ts`, business logic in a `service.ts`,
   routes in `routes.ts`. Reuse `errors.*` so responses match NFR-4. Put
   `// <ID>` comments next to the code that satisfies each requirement.
4. **Tests**: add `apps/api/test/<feature>.test.ts`. Every requirement ID gets at least one
   test whose name starts with the ID, for example `it('XFER-3: rejects overdraft')`.
   Every counter, limit, uniqueness check and balance change needs a concurrency test
   (like TXN-6): fire the requests at once and assert the invariant still holds.
5. **Mobile tier** (if the spec has UI changes): add screens under `apps/mobile/src/app/`,
   API calls in `src/lib/api.ts`. Follow `apps/mobile/AGENTS.md` (Expo Router, agent-cli).
6. **Contract**: make `specs/api/openapi.yaml` match what you built.
7. **Checks**: after step 8, run `scripts/check-all.sh`. Every check must pass. It runs the
   same gates as CI: the API and mobile checks, spec coverage (only passing tests count) and
   the migration rules. CI reruns them on the PR, and the work is done when CI is green there;
   adding the `check-all.sh` output to the PR description is optional.
8. Set the spec Status to `Implemented` and add a line to `specs/CHANGELOG.md`.
9. Run the `banking-reviewer` droid on the diff and fix confirmed findings.
10. For UI changes, open the web preview and exercise the new flow before reporting done.
11. Report: requirements implemented, tests added, check results, anything deferred.
