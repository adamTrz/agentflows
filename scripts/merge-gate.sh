#!/bin/sh
# The merge gate's checks (docs/agents/merging.md: Merging, One-way doors).
# Usage:
#   scripts/merge-gate.sh route <pr>             "two-way", "one-way: <reason>" or "no Door line: back to the author"
#   scripts/merge-gate.sh held <pr>              "true" when the PR is held for Adam at a one-way door, else "false"
#   scripts/merge-gate.sh ci <sha>               "ok" when verify and verify-node24 passed on <sha>; else the reason
#   scripts/merge-gate.sh code-owner <pr> <sha>  exits 0 only when GitHub still wants a review and verify and pr-title passed on <sha>
# shellcheck disable=SC2016 # jq and GraphQL variables, not shell ones
# No -e: each command runs as it did in the shell function the docs used to define, and the exit status is the last one's.
set -u

usage='usage: scripts/merge-gate.sh route <pr> | held <pr> | ci <sha> | code-owner <pr> <sha>'

# The routing check reads the diff and the Door line in Merge Danger.
# `doors` is the paths column of the One-way doors table in docs/agents/merging.md: change both together.
route() {
  doors='^(src/model/(flow|validate|run)\.ts|src/runtime/interpreter\.ts|src/runner/(runner|host|agents)\.ts|src/server/runner-folders\.ts|src/home\.ts|\.github/workflows/|docs/adr/|sentinel\.config\.yaml$|scripts/(merge-gate|sentinel|agent-review|docs-only)\.sh$|docs/agents/merging\.md$)'
  files=$(gh pr diff "$1" --name-only) || files='(diff unreadable)'
  paths=$(printf '%s\n' "$files" | grep -E "$doors|^\(diff unreadable\)$" | paste -sd, - | sed 's/,/, /g')
  door=$(gh pr view "$1" --json body --jq .body | awk '/^## /{m = ($0 ~ /^## Merge Danger/)} m' | grep -m1 '\*\*Door:\*\*' | sed -E 's/^\*\*Door:\*\* *//; s/`//g')
  verdict=$(printf '%s' "$door" | grep -oiE '^(one|two)-way' | tr '[:upper:]' '[:lower:]')
  if [ -n "$paths" ] || [ "$verdict" = one-way ]; then
    reason=${paths:-$(printf '%s' "$door" | sed -E 's/^[Oo]ne-way[:,.]? *//')}
    echo "one-way: $reason"
  elif [ "$verdict" = two-way ]; then
    echo "two-way"
  else
    echo "no Door line: back to the author"
  fi
}

code_owner_block() {
  [ "$(gh pr view "$1" --json reviewDecision --jq .reviewDecision)" = REVIEW_REQUIRED ] || return 1
  for check in verify pr-title; do
    [ "$(gh api "repos/adamTrz/agentflows/commits/$2/check-runs" --jq "[.check_runs[] | select(.name == \"$check\" and .conclusion != \"skipped\") | .conclusion] | unique | join(\",\")")" = success ] || return 1
  done
}

case ${1:-} in
  route) route "${2:?$usage}" ;;
  held) gh pr view "${2:?$usage}" --json comments,headRefOid --jq '.headRefOid[0:7] as $h | ([.comments[] | select(.author.login == "adamTrz" and (.body | startswith("One-way door:"))) | .body] | last) as $b | $b != null and ($b | contains($h))' ;;
  ci)
    head=${2:?$usage}
    [ "$(gh api "repos/adamTrz/agentflows/commits/$head/check-runs" --jq '[.check_runs[] | select((.name == "verify" or .name == "verify-node24") and .conclusion != "skipped") | .conclusion] | unique | join(",")')" = success ] && echo ok || echo "CI not green on $(printf '%.7s' "$head")"
    ;;
  code-owner) code_owner_block "${2:?$usage}" "${3:?$usage}" ;;
  *) echo "$usage" >&2; exit 2 ;;
esac
