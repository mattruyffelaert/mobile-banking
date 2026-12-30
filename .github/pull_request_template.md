<!-- Keep it short. Delete lines that don't apply. -->
## What and why
<!-- One or two sentences. Link the issue: "Closes #12". -->

## Spec
- Requirement IDs: <!-- e.g. TXN-7, AUTH-6; "none" for tooling-only changes -->
- [ ] Behavior change: the spec in `specs/features/` changed first (or in this PR), and `specs/CHANGELOG.md` has a line
- [ ] No behavior change (tooling, docs, refactor)

## Checklist
- [ ] Tests are named by requirement ID (`it('TXN-3: ...')`)
- [ ] Anything with a counter, limit, uniqueness check or money movement has a concurrency test
- [ ] Schema change: new migration only; destructive SQL waits for a later release (expand, then contract)
- [ ] API change: `specs/api/openapi.yaml` updated
- [ ] UI change: screenshots or a short video below
- [ ] `banking-reviewer` run on the diff (money, auth or data changes)
- [ ] CI is green on this PR

## Evidence
<!-- CI runs every gate on this PR. For a bug fix, paste the failing-before test output.
Optional: the output of scripts/check-all.sh. -->
