#!/usr/bin/env bash
# Recreates the throwaway fixture repo used by implement-chain test runs, from the playground template's tracked files.
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
dir="${1:-$root/.sandbox/sample-repo}"
template="$root/test/fixtures/playground"
ticket="$root/test/fixtures/playground-seed/issues/1-slugify.md"
rm -rf "$dir" && mkdir -p "$dir"
case "$(cd "$dir" && pwd -P)/" in
  "$(cd "$root" && pwd -P)/"*)
    echo "note: $dir is inside this checkout, so Claude Code loads this repo's AGENTS.md there too; for live agent runs, pass a folder outside it" >&2 ;;
esac
git -C "$template" ls-files -z | tar -C "$template" --null -T - -cf - | tar -C "$dir" -xf -
{ printf '# TICKET-1: %s\n' "$(head -n 1 "$ticket" | sed 's/^# //')"; tail -n +2 "$ticket"; } > "$dir/TICKET.md"
cd "$dir" && git init -q
git add -A
git -c user.name=fixture -c user.email=fixture@example.invalid commit -qm "fixture baseline"
echo "$dir"
