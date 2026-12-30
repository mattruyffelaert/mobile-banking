#!/usr/bin/env bash
# PostToolUse hook (Edit|Create): after a spec or test file changes, check that every
# requirement in an Implemented spec is covered by a test. Exit 2 feeds gaps back to Droid.
input="$(cat)"
file="$(printf '%s' "$input" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{process.stdout.write(JSON.parse(s).tool_input?.file_path??"")}catch{}})')"
case "$file" in
  */specs/features/*.md|*/apps/api/test/*.ts|*/apps/mobile/__tests__/*.ts|*/apps/mobile/__tests__/*.tsx) ;;
  *) exit 0 ;;
esac
repo="$(git -C "$(dirname "$file")" rev-parse --show-toplevel 2>/dev/null)" || exit 0
out="$(node "$repo/scripts/check-spec-coverage.mjs" 2>&1)" && exit 0
echo "$out" >&2
exit 2
