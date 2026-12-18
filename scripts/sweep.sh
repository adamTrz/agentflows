#!/bin/sh
# The orchestrator's sweep (docs/agents/orchestrator.md).
# Usage:
#   scripts/sweep.sh prs      one line per idle open PR: number, idle since, what it waits on, labels, title.
#                             A PR is idle when nothing has updated it for more than 1 h, unless it is the release-please
#                             PR, a draft, held for Adam at a one-way door (merge-gate.sh held), or labelled
#                             agent-reviewing (a Sentinel-fallback CI round is running). It waits on the first that holds:
#                               open threads   a review thread is unresolved
#                               local review   no review covers its head: neither a local review nor, during a
#                                              Sentinel outage, a CI round
#                               merge          a review covers its head (agent-review.sh reviewed) and every thread is resolved
#                             Labels don't decide it: local reviews set none.
#   scripts/sweep.sh issues   one line per open issue that isn't on the "agentflows roadmap" project, then one per open issue with no milestone
# shellcheck disable=SC2016 # jq and GraphQL variables, not shell ones
# No -e: each command runs as it did in the shell function the docs used to define, and the exit status is the last one's.
set -u

case ${1:-} in
  prs)
    # Candidates from one query; then each one's comments and reviews are read whole, as the merge gate reads them.
    # Every field is non-empty (labels come bracketed), since read merges adjacent tabs.
    dir=$(dirname "$0")
    tab=$(printf '\t')
    list=$(gh api graphql -F owner=adamTrz -F name=agentflows -f query='
      query($owner: String!, $name: String!) {
        repository(owner: $owner, name: $name) { pullRequests(states: OPEN, first: 100) { nodes {
          number title updatedAt headRefOid isDraft
          labels(first: 20) { nodes { name } }
          reviewThreads(first: 100) { nodes { isResolved } }
        } } }
      }' --jq '
      .data.repository.pullRequests.nodes[]
      | [.labels.nodes[].name] as $l
      | select(any($l[]; . == "autorelease: pending" or . == "agent-reviewing") | not)
      | select(.isDraft | not)
      | select((.updatedAt | fromdateiso8601) < now - 3600)
      | [.number, .updatedAt, .headRefOid, all(.reviewThreads.nodes[]; .isResolved), ("[" + ($l | join(",")) + "]"), .title] | @tsv') ||
      { echo "sweep.sh: couldn't list the open PRs, so nothing was swept" >&2; exit 1; }
    printf '%s\n' "$list" |
      while IFS=$tab read -r n since head resolved labels title; do
        [ -n "$n" ] || continue
        [ "$("$dir"/merge-gate.sh held "$n")" = true ] && continue
        if [ "$resolved" != true ]; then waits='open threads'
        elif "$dir"/agent-review.sh reviewed "$n" | grep -qx "$head"; then waits=merge
        else waits='local review'; fi
        echo "#$n idle since $since, waits on $waits $labels $title"
      done
    ;;
  issues)
    gh issue list -R adamTrz/agentflows --state open --limit 500 --json number,title,projectItems --jq '
      .[] | select(any(.projectItems[]; .title == "agentflows roadmap") | not) | "#\(.number) not on the project: \(.title)"'
    gh issue list -R adamTrz/agentflows --state open --limit 500 --json number,title,milestone --jq '
      .[] | select(.milestone == null) | "#\(.number) no milestone: \(.title)"'
    ;;
  *) echo 'usage: scripts/sweep.sh prs | issues' >&2; exit 2 ;;
esac
