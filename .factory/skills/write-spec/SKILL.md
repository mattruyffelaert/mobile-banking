---
name: write-spec
description: Turn a feature request for MobileBank into a numbered, testable spec in specs/features/ (status Draft), plus the matching OpenAPI draft. Use when the user describes a new feature or a behavior change and no approved spec exists yet. Does not write application code.
---

# Write a feature spec

Goal: a spec a reviewer can approve and a developer (human or Droid) can implement
without asking questions. No application code in this step.

## Steps

1. Read `specs/PRODUCT.md`, `specs/TEMPLATE.md`, the existing specs in `specs/features/`,
   and `specs/api/openapi.yaml` so the new spec fits what exists.
2. Pick the next file number and a new ID prefix (3-5 capital letters, unused).
   If the change modifies an existing feature, edit that spec instead and add new IDs
   after the last one. Never renumber or reuse an ID.
3. Copy the template to `specs/features/NNN-<slug>.md`. Set Status to `Draft`.
4. Write requirements as single, testable sentences with an ID each (`XFER-1`).
   Cover: happy path, validation limits, authorization (whose data), error codes and
   HTTP statuses, concurrency/idempotency for anything that moves money, and UI states.
   Fill in the template's **Limits and abuse cases** section line by line; turn each answer
   that constrains behavior into a requirement.
5. Apply the banking rules in `AGENTS.md` (integer cents, atomic balance changes, no
   negative balances). If the request conflicts with them, say so in the spec's
   Problem section and ask the user.
6. Add the new or changed endpoints to `specs/api/openapi.yaml`.
7. List anything ambiguous under **Open questions** and ask the user. Record each answer
   under **Decisions** (date, who, what changed) and remove the question.
8. Optionally delegate a review: run the `spec-reviewer` droid on the new spec and fold
   in its findings.
9. Stop. Tell the user the spec is ready for review and that changing Status to
   `Approved` (or saying "approved") starts implementation with the `implement-spec` skill.
   When they approve, fill in the `Approved` row with their name and the date.
