#!/usr/bin/env bash
# Prepares a fresh checkout or git worktree so scripts/check-all.sh can run:
# installs (or links) node_modules for both apps, creates apps/api/.env, generates the
# Prisma client, and starts Postgres.
#   scripts/setup-worktree.sh                          # npm ci in each app
#   scripts/setup-worktree.sh --link-from ../mobile-banking
# --link-from symlinks node_modules from another checkout when its lockfile (and, for the
# API, its Prisma schema, because the generated client lives in node_modules) is identical,
# which saves a few minutes per worktree. Otherwise it falls back to npm ci.
set -euo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
from=""
if [ "${1:-}" = "--link-from" ]; then
  from="$(cd "${2:?--link-from needs a path}" && pwd)"
fi

same() { cmp -s "$1" "$2"; }

for app in api mobile; do
  dir="$root/apps/$app"
  if [ -e "$dir/node_modules" ]; then
    echo "apps/$app: node_modules already present"
    continue
  fi
  src="$from/apps/$app"
  if [ -n "$from" ] && [ -d "$src/node_modules" ] && same "$dir/package-lock.json" "$src/package-lock.json" &&
    { [ "$app" != api ] || same "$dir/prisma/schema.prisma" "$src/prisma/schema.prisma"; }; then
    ln -s "$src/node_modules" "$dir/node_modules"
    echo "apps/$app: linked node_modules from $src"
  else
    echo "apps/$app: npm ci"
    (cd "$dir" && npm ci --no-audit --no-fund)
    [ "$app" = api ] && (cd "$dir" && npx prisma generate >/dev/null)
  fi
done

[ -f "$root/apps/api/.env" ] || { cp "$root/apps/api/.env.example" "$root/apps/api/.env"; echo "apps/api: created .env from .env.example"; }
"$root/.factory/hooks/ensure-db.sh"
echo "Ready. Run scripts/check-all.sh"
