#!/usr/bin/env bash
# Recreates the throwaway fixture repo used by implement-chain test runs, from the playground template.
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
dir="${1:-$root/.sandbox/sample-repo}"
ticket="$root/test/fixtures/playground-seed/issues/1-slugify.md"
rm -rf "$dir" && mkdir -p "$dir"
cp -R "$root/test/fixtures/playground/." "$dir/"
{ printf '# TICKET-1: %s\n' "$(head -n 1 "$ticket" | sed 's/^# //')"; tail -n +2 "$ticket"; } > "$dir/TICKET.md"
cd "$dir" && git init -q
git add -A
git -c user.name=fixture -c user.email=fixture@example.invalid commit -qm "fixture baseline"
echo "$dir"
