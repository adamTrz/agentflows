#!/bin/sh
# Apex Sentinel, Callstack's AI pull request reviewer, as the review and merge steps read it
# (docs/agents/workflow.md: Agent review, Author agent, Orchestrator, Merging).
# Its names are set here and nowhere else: the bot login, which is also the App slug, is the
# `sentinel` line below. To move to the production App, change that line. If that App's login and
# slug differ, split the variable in two. The check name `Apex Sentinel` is the same on both.
# Usage:
#   scripts/sentinel.sh login        the bot login, for @-mentions: sentinel=$(scripts/sentinel.sh login)
#   scripts/sentinel.sh ok <sha>     "ok" only when the newest Apex Sentinel run on <sha> completed with success; else the reason
#   scripts/sentinel.sh runs <sha>   each Apex Sentinel run on <sha>: status, conclusion, title
#   scripts/sentinel.sh holds <pr>   one line per completed run on the PR's commits that held the merge: conclusion, title
# No -e: each command runs as it did in the shell function the docs used to define, and the exit status is the last one's.
set -u

sentinel=apex-sentinel-staging  # bot login (@-mention) and App slug
usage='usage: scripts/sentinel.sh login | ok <sha> | runs <sha> | holds <pr>'

case ${1:-} in
  login) echo "$sentinel" ;;
  ok)
    sha=${2:?$usage}
    r=$(gh api "repos/adamTrz/agentflows/commits/$sha/check-runs?check_name=Apex%20Sentinel&per_page=100" --jq '[.check_runs[] | select(.name == "Apex Sentinel" and .app.slug == "'"$sentinel"'")] | sort_by(.id) | last | if . then "\(.status)/\(.conclusion)" else "" end') || r='check runs unreadable'
    [ "$r" = completed/success ] && echo ok || echo "Apex Sentinel not passed on $(printf '%.7s' "$sha"): ${r:-no run}"
    ;;
  runs)
    sha=${2:?$usage}
    gh api "repos/adamTrz/agentflows/commits/$sha/check-runs?check_name=Apex%20Sentinel&per_page=100" --jq '.check_runs[] | select(.app.slug == "'"$sentinel"'") | "\(.status) \(.conclusion) \(.output.title)"'
    ;;
  holds)
    n=${2:?$usage}
    for c in $(gh pr view "$n" --json commits --jq '.commits[].oid'); do
      gh api "repos/adamTrz/agentflows/commits/$c/check-runs?check_name=Apex%20Sentinel&per_page=100" --jq '.check_runs[] | select(.app.slug == "'"$sentinel"'") | select(.status == "completed" and (.conclusion | IN("success", "neutral", "cancelled", "skipped") | not)) | "\(.conclusion) \(.output.title // "")"'
    done
    ;;
  *) echo "$usage" >&2; exit 2 ;;
esac
