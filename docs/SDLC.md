# Spec-driven SDLC with Factory

This repo is set up so you change the product by changing **specs**, and Droid does
most of the coding. You review specs and results, not every line.

```
 ┌──────────┐   ┌──────────┐   ┌───────────┐   ┌──────────┐   ┌──────────┐   ┌──────────┐
 │ 1. Idea  │──►│ 2. Spec  │──►│ 3. Approve│──►│ 4. Build │──►│ 5. Verify│──►│ 6. Ship  │
 │ (chat)   │   │ (Draft)  │   │  (human)  │   │ (Droid)  │   │ (gates)  │   │ (PR, CD) │
 └──────────┘   └──────────┘   └───────────┘   └──────────┘   └──────────┘   └──────────┘
       ▲                                                                           │
       └──────────────── 7. Operate: incidents, QA, wiki, scheduled automations ◄──┘
```

## The source of truth

| Artifact | Role |
|---|---|
| `specs/PRODUCT.md` | Vision, architecture, non-functional requirements |
| `specs/features/NNN-*.md` | One file per feature. Numbered requirement IDs (`TXN-3`) |
| `specs/api/openapi.yaml` | The contract between the mobile and API tiers |
| `specs/CHANGELOG.md` | One line per spec that reached `main` |
| `AGENTS.md` | Always-on rules Droid follows in this repo (commands, banking rules) |

Traceability runs one way: **spec ID → code comment → test name**. `scripts/check-spec-coverage.mjs`
fails CI if any requirement in an `Implemented` spec has no test that names it, in either
`apps/api/test` or `apps/mobile/__tests__`.

## Phase by phase, with the Factory feature that does the work

### 1–2. Idea → Spec
- **Spec mode** (`Shift+Tab` in the CLI or the mode picker in the app). Droid researches the
  repo read-only and proposes a plan you approve before any file changes.
- **`write-spec` skill** (`.factory/skills/write-spec`). Say *"Write a spec for transfers
  between users"*. Droid creates `specs/features/004-transfers.md` with IDs, updates the
  OpenAPI file, and lists open questions.
- **`spec-reviewer` droid** (`.factory/droids/spec-reviewer.md`). A read-only subagent that
  checks testability, gaps, and banking risks: *"Run spec-reviewer on specs/features/004-transfers.md"*.

### 3. Approve (human gate)
- You read a ~1 page spec instead of a large diff. Edit it directly or ask Droid to revise.
- Approval = set `Status: Approved` (or say "approved"). Commit the spec on its own PR
  if your team wants spec review separate from code review.

### 4. Build
- **`implement-spec` skill**. *"Implement specs/features/004-transfers.md"*. Droid does
  migration → API → tests (named by ID) → mobile screens → OpenAPI, runs every check, and
  marks the spec `Implemented`.
- **Missions** (Mission mode) for large, multi-feature specs. Droid plans milestones, runs
  workers in parallel (optionally each on its own cloud computer from an Environment), and
  validates between milestones.
- **Hooks** (`.factory/hooks.json`) enforce rules automatically, regardless of the prompt:
  - `SessionStart` → `ensure-db.sh` starts Postgres so tests can run.
  - `PreToolUse` → `guard-migrations.sh` blocks edits to committed migrations.
  - `PostToolUse` → `spec-coverage.sh` re-runs the coverage gate when a spec or test changes
    and feeds gaps back to Droid.

### 5. Verify
- **`scripts/check-all.sh`** runs the same gates as CI, locally, and prints a summary: API
  typecheck, tests and build, mobile typecheck, lint, tests and web build, spec coverage, and
  migration rules. Run it before pushing (or opt in to the pre-push hook) so CI holds no surprises.
  - Spec coverage: skipped, todo and expected-to-fail (`it.failing`, `test.fails`) tests don't
    cover a requirement. CI reads the test files; `check-all.sh` also reads the test results, so
    there only tests that passed count.
  - `scripts/check-migrations.mjs` fails if a committed migration changed, if `schema.prisma`
    has changes with no migration, or if a new migration is destructive (drop, rename, type
    change, NOT NULL) without a `-- destructive-ok: <reason>` line.
  - Each checkout gets its own test database, so parallel worktrees and Droids don't collide.
    `scripts/setup-worktree.sh` prepares a new worktree.
- **`banking-reviewer` droid** reviews the diff against the spec and money-safety rules.
- **`/review`** for a general local code review, **`/security-review`** for STRIDE/OWASP.
- **Browser verification**: Droid opens the Expo web preview and clicks through the flow.

### 6. Ship
- Droid commits, pushes, and opens the PR (with screenshots/video of UI changes).
- **GitHub Actions** (`.github/workflows/ci.yml`) runs every gate with a real Postgres on every
  PR and every push to `main`. A PR is done when CI is green; the `check-all.sh` output in the
  PR is optional.
- **Images.** Once every gate passes, the `images` job builds the API's two Dockerfile targets
  (`apps/api/Dockerfile`):
  - `runtime` → `ghcr.io/mattruyffelaert/mobilebank-api`
  - `migrator` → `ghcr.io/mattruyffelaert/mobilebank-api-migrator` (runs `prisma migrate deploy`)

  On a PR the images are only built, so a broken Dockerfile fails CI. On a push to `main` they
  are also pushed to GitHub Container Registry, tagged with the full commit SHA and `latest`,
  using the workflow's `GITHUB_TOKEN`. Builds use the buildx GitHub Actions cache. GHCR creates
  the packages as private, so a cluster needs them made public or an `imagePullSecret`.
- **Required checks are not configured yet.** The owner turns them on in a ruleset or branch
  protection for `main`. Until then GitHub doesn't block merging a red PR, and Factory's PR
  auto-fix, which wakes the PR's agent only when a required check fails, stays quiet. Check
  `gh pr checks <n>` before merging.
- **Automated Code Review** (`/install-code-review`) reviews every PR on GitHub/GitLab.
- **`/fix-pull-request`** resolves failing checks, conflicts, and review comments.
- Deploy: `infra/docker-compose.yml` locally, `infra/k8s/` (kustomize) for a cluster. The
  manifests use the published images (`latest` by default; pin a commit with
  `kustomize edit set image`). CI doesn't deploy yet: there is no cluster. The rollout order
  is: run the migration Job (`infra/k8s/migrate-job.yaml`), wait for it, then roll the
  Deployment.

### 7. Operate and learn
- **Automations**: scheduled or event-driven Droid runs (nightly dependency audit, weekly
  "find specs whose code drifted", react to a GitHub label like `needs-spec`).
- **Automated QA** (`/install-qa`) generates end-to-end QA flows for the app.
- **Incident response** (`incident` skill) for alerts.
- **Wiki** (`/wiki`, `/install-wiki`) keeps generated docs current on every push.
- **droid exec** runs any of the above headlessly in CI.

## Where Droid runs, and what happens to the database

| Compute | Persistence | Use it for |
|---|---|---|
| **Droid Computer** (this machine) | Files and services persist across sessions | Your long-lived dev box; the native Postgres here keeps its data |
| **Environment** (snapshot) | Each session starts fresh from the snapshot | Parallel Droids, Missions, automations. `scripts/setup-env.sh` is the setup script; data is throwaway |
| **Remote Control** | Whatever your machine has | Your laptop or VM, e.g. with `docker compose` |
| **Your cluster / managed DB** | Real persistence (PVC or managed Postgres) | Staging and production. Droid connects via a `DATABASE_URL` runtime secret |

Rule of thumb: Droid never owns production data. Persistence is a property of your
infrastructure; Droid writes and reviews the manifests and migrations that shape it.

## Worked example: add "transfers between users"

Paste these into Droid one at a time:

1. `Write a spec for transferring money to another MobileBank user by email. Max $2,000 per transfer.`
2. `Run spec-reviewer on the new spec and apply the fixes.`
3. Read `specs/features/004-*.md`. Edit anything you disagree with. Then: `Approved. Implement it.`
4. `Run banking-reviewer on the diff, then open a PR with a walkthrough video.`

What you should see at the end: a new migration, `XFER-*` tests passing, a Transfer screen
in the app, `004-*.md` marked Implemented, a CHANGELOG line, and a green CI run.

## Making changes to an existing feature

Same loop, smaller: edit the existing spec (add `TXN-9`, or change the wording of `TXN-4`),
then *"Implement the spec changes in 003-transactions.md"*. Changing a limit like TXN-4's
$10,000 max is a one-line spec edit; Droid updates `config.ts`, the mobile validator,
the OpenAPI max, and the boundary tests together.

## Fixing a bug

A bug is code that contradicts a spec, or a gap the spec never covered. The loop:

1. **Issue.** Open it with the Bug form: requirement IDs, what happens, what the spec says,
   how to reproduce. Triage adds a severity label (below).
2. **Spec first when the spec is wrong or silent.** If the right behavior isn't written down,
   that is a spec question (Spec change form, or the spec's **Open questions** section). Fix the
   wording, with the owner's decision recorded under **Decisions**, before or in the same PR as
   the code. If code and spec disagree, the spec wins unless the PR fixes the spec too.
3. **Regression test first.** Add a test named by requirement ID that fails on the current code
   (`it('TXN-7: same-key retries racing to drain the balance all replay')`). Put the failing
   output in the PR. Races get a concurrency test that runs in a loop (for example 50 times)
   before the PR opens.
4. **Fix, check, review.** `scripts/check-all.sh` passes locally; run `banking-reviewer` on
   money, auth or data changes.
5. **PR.** Title says what changes; the body has `Closes #<issue>` and the failing-before output.
   The fix is done when CI is green on the PR.

### Severity

| Label | Meaning | Expectation |
|---|---|---|
| `sev:high` | Money, balances or authentication can be wrong or bypassed | Fixed before anything else merges |
| `sev:medium` | Security hardening, data exposure, or a spec mismatch users would notice | Planned into the next batch of work |
| `sev:low` | Edge cases, error shapes, docs and contract gaps | Fixed when the area is next touched |
