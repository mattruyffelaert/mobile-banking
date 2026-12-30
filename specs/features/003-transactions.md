# Deposits and withdrawals

| Field | Value |
|---|---|
| ID prefix | `TXN` |
| Status | Implemented |
| Tiers touched | mobile / api / data |

## Problem
Customers need to see their balance and move money in and out of their account.

## Requirements
- **TXN-1** `GET /accounts` returns the user's accounts with `balanceCents`.
- **TXN-2** `POST /accounts/:id/deposit` with `{ amountCents, description? }` adds money and records a `DEPOSIT` transaction.
- **TXN-3** `POST /accounts/:id/withdraw` subtracts money and records a `WITHDRAWAL`. If the balance is too low, return `422 INSUFFICIENT_FUNDS` and change nothing.
- **TXN-4** `amountCents` is an integer from 1 to 1,000,000 (= $10,000.00). Otherwise `400 VALIDATION_ERROR`.
- **TXN-5** A user can only act on their own accounts. Someone else's account returns `404 NOT_FOUND`.
- **TXN-6** Concurrent withdrawals can never make the balance negative (NFR-2).
- **TXN-7** Clients may send an `Idempotency-Key` header. Repeating a request with the same key returns the original result and does not move money twice.
- **TXN-8** `GET /accounts/:id/transactions` returns the newest 50 transactions, each with `balanceAfterCents`.

## API changes
`GET /accounts`, `POST /accounts/:id/deposit`, `POST /accounts/:id/withdraw`, `GET /accounts/:id/transactions`.

## Data changes
`Account(id, userId, number, type, balanceCents, createdAt)`,
`Transaction(id, accountId, type, amountCents, balanceAfterCents, description, idempotencyKey unique per account, createdAt)`.

## UI changes
Home screen: balance card, Deposit and Withdraw buttons, recent transactions list
with pull-to-refresh. A Move Money screen with an amount keypad-style input that
validates before sending.

## Out of scope
Transfers, scheduled payments, real payment rails (this is a ledger simulation).
