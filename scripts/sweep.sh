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
#                               merge          a review covers its head and every thread is resolved
#                             Labels don't decide it: local reviews set none.
#   scripts/sweep.sh issues   one line per open issue that isn't on the "agentflows roadmap" project, then one per open issue with no milestone
# shellcheck disable=SC2016 # jq and GraphQL variables, not shell ones
# No -e: each command runs as it did in the shell function the docs used to define, and the exit status is the last one's.
set -u

case ${1:-} in
  prs)
    gh api graphql -F owner=adamTrz -F name=agentflows -f query='
      query($owner: String!, $name: String!) {
        repository(owner: $owner, name: $name) { pullRequests(states: OPEN, first: 100) { nodes {
          number title updatedAt headRefOid isDraft
          labels(first: 20) { nodes { name } }
          reviews(first: 100) { nodes { body commit { oid } } }
          reviewThreads(first: 100) { nodes { isResolved } }
          comments(last: 100) { nodes { author { login } body } }
        } } }
      }' --jq '
      .data.repository.pullRequests.nodes[]
      | [.labels.nodes[].name] as $l
      | .headRefOid as $h
      # $held is the rule of merge-gate.sh held: change both together.
      | ([.comments.nodes[] | select(.author.login == "adamTrz" and (.body | startswith("One-way door:"))) | .body] | last) as $door
      | ($door != null and ($door | contains($h[0:7]))) as $held
      | (any(.reviews.nodes[]; ((.body // "") | startswith("Local review of ")) and .commit.oid == $h)
         or any(.comments.nodes[]; (.author.login | IN("github-actions", "github-actions[bot]"))
                and (.body | startswith("<!-- agent-review round=")) and (.body | contains("sha=\($h)")))) as $reviewed
      | all(.reviewThreads.nodes[]; .isResolved) as $resolved
      | select(any($l[]; . == "autorelease: pending" or . == "agent-reviewing") | not)
      | select((.isDraft | not) and ($held | not))
      | select((.updatedAt | fromdateiso8601) < now - 3600)
      | (if ($resolved | not) then "open threads" elif $reviewed then "merge" else "local review" end) as $waits
      | "#\(.number) idle since \(.updatedAt), waits on \($waits) [\($l | join(","))] \(.title)"'
    ;;
  issues)
    gh issue list -R adamTrz/agentflows --state open --limit 500 --json number,title,projectItems --jq '
      .[] | select(any(.projectItems[]; .title == "agentflows roadmap") | not) | "#\(.number) not on the project: \(.title)"'
    gh issue list -R adamTrz/agentflows --state open --limit 500 --json number,title,milestone --jq '
      .[] | select(.milestone == null) | "#\(.number) no milestone: \(.title)"'
    ;;
  *) echo 'usage: scripts/sweep.sh prs | issues' >&2; exit 2 ;;
esac
