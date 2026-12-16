#!/bin/sh
# Queries for a PR's review rounds and threads (docs/agents/workflow.md: Agent review, Orchestrator, Merging).
# Usage:
#   scripts/agent-review.sh threads <pr>        the review threads as JSON: each thread's id, isResolved, path, line,
#                                                and each comment's databaseId, author and body
#   scripts/agent-review.sh open-threads <pr>   one line per thread that is unresolved or has no reply; nothing when all are answered
#   scripts/agent-review.sh reviewed <pr>       every reviewed SHA: CI review rounds first, then local reviews
#   scripts/agent-review.sh last-comment <pr>   the workflow's (github-actions[bot]) last comment, on one line
#   scripts/agent-review.sh failures <pr>       how many "Agent review round <N> failed" comments came since the last round's summary
# shellcheck disable=SC2016 # jq and GraphQL variables, not shell ones
# No -e: each command runs as it did in the shell function the docs used to define, and the exit status is the last one's.
set -u

usage='usage: scripts/agent-review.sh threads | open-threads | reviewed | last-comment | failures <pr>'
n=${2:?$usage}

threads() {
  gh api graphql -F owner=adamTrz -F name=agentflows -F pr="$n" -f query='
    query($owner: String!, $name: String!, $pr: Int!) {
      repository(owner: $owner, name: $name) { pullRequest(number: $pr) {
        reviewThreads(first: 100) { nodes {
          id isResolved path line
          comments(first: 50) { nodes { databaseId author { login } body } }
        } }
      } }
    }' --jq "$1"
}

case $1 in
  threads) threads '.data.repository.pullRequest.reviewThreads.nodes' ;;
  open-threads) threads '.data.repository.pullRequest.reviewThreads.nodes[] | select((.isResolved | not) or (.comments.nodes | length) < 2) | "\(.path):\(.line) \(.comments.nodes[0].body[0:80])"' ;;
  reviewed)
    gh api "repos/adamTrz/agentflows/issues/$n/comments" --paginate --jq '.[] | select(.user.login == "github-actions[bot]") | .body | capture("^<!-- agent-review round=[0-9]+ sha=(?<sha>[0-9a-f]{40})").sha'
    gh api "repos/adamTrz/agentflows/pulls/$n/reviews" --paginate --jq '.[] | select((.body // "") | startswith("Local review of ")) | .commit_id'
    ;;
  last-comment) gh api "repos/adamTrz/agentflows/issues/$n/comments" --paginate --jq '.[] | select(.user.login == "github-actions[bot]") | .body | gsub("\n"; " ")' | tail -n 1 ;;
  failures) gh api "repos/adamTrz/agentflows/issues/$n/comments" --paginate --jq '.[] | select(.user.login == "github-actions[bot]") | .body // "" | if startswith("<!-- agent-review round=") then "round" elif test("^Agent review round \\S+ failed") then "failed" else empty end' | awk '$0 == "round" { n = 0 } $0 == "failed" { n++ } END { print n + 0 }' ;;
  *) echo "$usage" >&2; exit 2 ;;
esac
