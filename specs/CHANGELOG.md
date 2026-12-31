# Spec changelog

Newest first. One line per spec change that reached `main`.

- 2026-12-31 — AUTH-11 (new): CORS allows only the origins in `CORS_ORIGIN` instead of `*`; unset means no CORS in production and `http://localhost:8081` elsewhere, and `*` or `null` stop startup (code scanning alert #1, CWE-942). The Docker dev stack sets it for its web app.
- 2026-12-31 — OBS-29: the Grafana host port defaults to 3000 and can be moved with `GRAFANA_PORT` (local dev tooling; no behavior change).
- 2026-12-30 — OBS-38: the mobile app shows the request ID (`Reference: <id>`) under API errors.
- 2026-12-30 — OBS: observability and safe shutdown implemented (request IDs, JSON logs, /livez and /readyz, Prometheus metrics, Grafana dashboard and alerts, /auth rate limit, bounded shutdown).
- 2026-12-30 — AUTH-10 (new): production refuses to start with a missing, short or placeholder `JWT_SECRET` (issue #5). AUTH-4 and AUTH-7 now say tokens are HS256 with `iat` and `exp` and at most 60 minutes long, and that anything else is invalid. NFR-3 matches. Auth spec gains Limits and abuse cases.
- 2026-12-30 — openapi.yaml matches the API (issue #11): 401 on every protected route, 400 on login and email change, the `Idempotent-Replayed` header, `error.details`, input limits, and strict response schemas. API tests now check every response against it.
- 2026-12-30 — Open questions from the v1 audit recorded in the AUTH, SET and TXN specs (no requirement changed). Template gains Limits and abuse cases, Open questions, Decisions and an Approved row.
- 2026-12-30 — v1.0: AUTH, SET, TXN specs implemented.
