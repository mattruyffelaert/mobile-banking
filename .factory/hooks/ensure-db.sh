#!/usr/bin/env bash
# SessionStart hook: make sure the local Postgres is running so tests and the API work.
# stdout from a SessionStart hook is added to Droid's context.
set -u
if ! command -v pg_isready >/dev/null 2>&1; then
  echo "MobileBank: PostgreSQL is not installed here. Run scripts/setup-env.sh, or set DATABASE_URL to an external database."
  exit 0
fi
if ! pg_isready -q -h localhost 2>/dev/null; then
  sudo -n service postgresql start >/dev/null 2>&1 || true
  for _ in 1 2 3 4 5 6 7 8 9 10; do pg_isready -q -h localhost && break; sleep 0.5; done
fi
if pg_isready -q -h localhost; then
  echo "MobileBank: PostgreSQL is running on localhost:5432. Follow the spec-first workflow in AGENTS.md."
else
  echo "MobileBank: PostgreSQL failed to start. Try: sudo service postgresql start"
fi
exit 0
