#!/usr/bin/env bash
# Factory Environment setup script (Settings -> Environments -> setup script).
# Also safe to run on a fresh Droid Computer or dev box. Idempotent.
#
# Environments are snapshots: a running Postgres is NOT carried into new sessions,
# so the SessionStart hook (.factory/hooks/ensure-db.sh) starts it each session.
# Data written in an Environment session is throwaway; use a Droid Computer or an
# external DATABASE_URL (runtime secret) when data must persist.
set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

if ! command -v psql >/dev/null 2>&1 || [ ! -d /usr/lib/postgresql ]; then
  sudo DEBIAN_FRONTEND=noninteractive apt-get update -qq
  sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq postgresql postgresql-contrib
fi

"$REPO_DIR/.factory/hooks/ensure-db.sh" >/dev/null

sudo -u postgres psql -v ON_ERROR_STOP=1 -q <<'SQL'
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'bank') THEN
    CREATE ROLE bank LOGIN PASSWORD 'bank_dev_pw' CREATEDB;
  END IF;
END $$;
SQL
for db in mobilebank mobilebank_test; do
  sudo -u postgres psql -tAc "SELECT 1 FROM pg_database WHERE datname='$db'" | grep -q 1 \
    || sudo -u postgres createdb -O bank "$db"
done

node "$REPO_DIR/scripts/ensure-local-env.mjs"

cd "$REPO_DIR/apps/api"
npm ci
npx prisma generate
npx prisma migrate deploy
npm run seed

cd "$REPO_DIR/apps/mobile"
npm ci

echo "Setup complete. API: cd apps/api && npm run dev | Mobile: cd apps/mobile && npx expo start --web"
