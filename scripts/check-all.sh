#!/usr/bin/env bash
# Runs every merge gate on this checkout and prints a summary you can paste into a PR.
# GitHub Actions does not run on this repository's plan, so this script is the gate:
# run it before opening or updating a PR, and paste its output as the evidence.
#   scripts/check-all.sh
# Needs Postgres (see .factory/hooks/ensure-db.sh) and installed dependencies
# (scripts/setup-worktree.sh).
set -u
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
out="$(mktemp -d "${TMPDIR:-/tmp}/check-all.XXXXXX")"
summary=()
failed=0

# step <name> <dir relative to root> <command...>
step() {
  local name="$1" dir="$2"; shift 2
  local log="$out/$(printf '%s' "$name" | tr -c 'A-Za-z0-9' '_').log"
  local start=$SECONDS status result
  printf '%-22s ' "$name"
  (cd "$root/$dir" && "$@") >"$log" 2>&1
  status=$?
  if [ "$status" -eq 0 ]; then result=PASS; else result=FAIL; failed=1; fi
  local detail
  detail="$(grep -E '^\s*Tests |^Tests:|Spec coverage (OK|failed)|Migration check (OK|failed)' "$log" | tail -1 | sed -E 's/^\s+//')"
  printf '%s (%ss)%s\n' "$result" "$((SECONDS - start))" "${detail:+  $detail}"
  summary+=("$result|$name|$log")
}

skip() { printf '%-22s SKIP  %s\n' "$1" "$2"; }

echo "MobileBank checks: $(git -C "$root" rev-parse --abbrev-ref HEAD) @ $(git -C "$root" rev-parse --short HEAD)$( [ -n "$(git -C "$root" status --porcelain --untracked-files=no)" ] && echo ' (uncommitted changes)')"
echo "Node $(node --version), $(date -u '+%Y-%m-%d %H:%M UTC')"
echo

step "api typecheck" apps/api npm run typecheck
step "api tests" apps/api npx vitest run --reporter=default --reporter=json --outputFile="$out/api-results.json"
step "api build" apps/api npm run build
step "mobile typecheck" apps/mobile npx @expo/agent-cli typecheck
step "mobile lint" apps/mobile npx @expo/agent-cli lint
if [ -n "$(cd "$root/apps/mobile" && node -p "require('./package.json').scripts?.test ?? ''")" ]; then
  step "mobile tests" apps/mobile npm test -- --ci --json --outputFile="$out/mobile-results.json"
else
  skip "mobile tests" "(no test script in apps/mobile/package.json)"
fi
step "mobile web build" apps/mobile npx expo export --platform web --output-dir "$out/web-dist"

results=()
for f in "$out/api-results.json" "$out/mobile-results.json"; do
  [ -f "$f" ] && results+=(--results "$f")
done
step "spec coverage" . node scripts/check-spec-coverage.mjs "${results[@]}"
step "migrations" . node scripts/check-migrations.mjs

echo
for entry in "${summary[@]}"; do
  IFS='|' read -r result name log <<<"$entry"
  if [ "$result" = FAIL ]; then
    echo "----- $name (last 40 lines of $log)"
    tail -n 40 "$log"
  fi
done
if [ "$failed" -eq 0 ]; then
  echo "All checks passed."
  rm -rf "$out"
else
  echo "Some checks failed. Full logs: $out"
fi
exit "$failed"
