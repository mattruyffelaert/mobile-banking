# <Feature name>

| Field | Value |
|---|---|
| ID prefix | `XXX` |
| Status | Draft / Approved / Implemented |
| Owner | <name> |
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

## Out of scope
What this spec deliberately does not cover.

## Acceptance checklist
- [ ] OpenAPI updated
- [ ] Migration added (if data changes)
- [ ] Tests reference every requirement ID
- [ ] Mobile screens handle error states
