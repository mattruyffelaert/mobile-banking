# Login settings

| Field | Value |
|---|---|
| ID prefix | `SET` |
| Status | Implemented |
| Tiers touched | mobile / api / data |

## Problem
Customers need to update how they sign in without calling support.

## Requirements
- **SET-1** `PATCH /me/email` changes the login email. Requires `currentPassword`.
- **SET-2** The new email must pass AUTH-2 rules (unique, lowercase).
- **SET-3** `PATCH /me/password` changes the password. Requires `currentPassword`; `newPassword` must pass AUTH-3 and differ from the current one.
- **SET-4** A wrong `currentPassword` returns `401 INVALID_CREDENTIALS` and counts toward the AUTH-6 lockout.
- **SET-5** Changing the password updates `passwordChangedAt`, which invalidates older tokens (AUTH-8). The response includes a fresh token so the current device stays signed in.
- **SET-6** `PATCH /me/profile` updates `displayName` (1–50 characters). No password needed.

## API changes
`PATCH /me/email`, `PATCH /me/password`, `PATCH /me/profile`.

## UI changes
Settings screen with three sections: Profile, Email, Password. Each has its own Save
button, success message, and error message. Logout button at the bottom.

## Out of scope
Biometric unlock, session list / remote logout.

## Open questions
Raised in the v1 audit (2026-12-30). Waiting on the owner's decision.
- **SET-5 names the wrong field.** It says `passwordChangedAt` invalidates older tokens, but the
  code (correctly, per the AUTH data changes) uses `tokenVersion`; `passwordChangedAt` is written
  and never read. Proposed: reword SET-5 to "increments `tokenVersion`", and keep
  `passwordChangedAt` as an audit field.

## Decisions
- None yet.
