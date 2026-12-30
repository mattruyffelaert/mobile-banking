#!/usr/bin/env bash
# PreToolUse hook (Edit|Create): block edits to migrations that are already committed.
# Applied migrations are immutable history; schema changes need a new migration.
input="$(cat)"
file="$(printf '%s' "$input" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{process.stdout.write(JSON.parse(s).tool_input?.file_path??"")}catch{}})')"
case "$file" in
  */apps/api/prisma/migrations/*/migration.sql) ;;
  *) exit 0 ;;
esac
repo="$(git -C "$(dirname "$file")" rev-parse --show-toplevel 2>/dev/null)" || exit 0
rel="${file#"$repo"/}"
if git -C "$repo" ls-files --error-unmatch "$rel" >/dev/null 2>&1; then
  echo "Blocked: $rel is a committed migration and must not be edited. Change apps/api/prisma/schema.prisma and run: cd apps/api && npx prisma migrate dev --name <change>" >&2
  exit 2
fi
exit 0
