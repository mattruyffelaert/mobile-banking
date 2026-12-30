# <Feature name>

| Field | Value |
|---|---|
| ID prefix | `XXX` |
| Status | Draft / Approved / Implemented |
| Owner | <name> |
| Approved | <name>, <date> (empty until approved) |
| Tiers touched | mobile / api / data |

## Problem
What user problem does this solve? One paragraph.

## User stories
- As a <user>, I want <goal> so that <reason>.

## Requirements
Each requirement is testable and has an ID. Tests reference these IDs.

- **XXX-1** <The system shall ...>
- **XXX-2** ...

## API changes
Endpoints added or changed. Update `specs/api/openapi.yaml` to match.

## Data changes
New tables, columns, or constraints. Each one needs a Prisma migration.

## UI changes
Screens and states (loading, empty, error, success).

## Limits and abuse cases
Answer each line, even if the answer is "not applicable". Most bugs found after v1 were here.
- **Input limits:** maximum length or size of every string and body (bcrypt reads only the
  first 72 bytes of a password), and the numeric range of every number (Postgres `Int` tops
  out at 2,147,483,647).
- **Concurrency:** every counter, limit, uniqueness check and balance change, and what happens
  when two requests hit it at the same moment. Each one gets a concurrency test.
- **Retries and idempotency:** what a client retry does, including after a timeout or a
  failed first attempt.
- **Sessions and expiry:** what happens to existing tokens and to the app when a session
  expires, the password changes or the account locks.
- **Information leaks:** whether responses, timing or status codes reveal that an account,
  email or resource exists.
- **Client storage:** what the app keeps on the device and where (web vs native).

## Out of scope
What this spec deliberately does not cover.

## Open questions
Questions the spec doesn't answer yet. A spec can't be `Approved` while any is open: answer
it (and move it to Decisions), or say why it can wait and which issue tracks it.
- None.

## Decisions
Answers to earlier questions, newest first: date, who decided, the decision, and the
requirement IDs it changed.
- None yet.

## Acceptance checklist
- [ ] OpenAPI updated
- [ ] Migration added (if data changes), additive only (expand, then contract)
- [ ] Tests reference every requirement ID
- [ ] A concurrency test for every counter, limit, uniqueness check and balance change
- [ ] Mobile screens handle error states
- [ ] No open questions left without a reason and an issue
