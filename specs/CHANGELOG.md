# Spec changelog

Newest first. One line per spec change that reached `main`.

- 2026-12-30 — OBS: observability and safe shutdown implemented (request IDs, JSON logs, /livez and /readyz, Prometheus metrics, Grafana dashboard and alerts, /auth rate limit, bounded shutdown).
- 2026-12-30 — openapi.yaml matches the API (issue #11): 401 on every protected route, 400 on login and email change, the `Idempotent-Replayed` header, `error.details`, input limits, and strict response schemas. API tests now check every response against it.
- 2026-12-30 — Open questions from the v1 audit recorded in the AUTH, SET and TXN specs (no requirement changed). Template gains Limits and abuse cases, Open questions, Decisions and an Approved row.
- 2026-12-30 — v1.0: AUTH, SET, TXN specs implemented.
