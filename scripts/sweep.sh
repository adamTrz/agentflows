#!/bin/sh
# The orchestrator's sweep (docs/agents/workflow.md, Orchestrator).
# Usage:
#   scripts/sweep.sh prs      one line per idle open PR: number, idle since, labels, title. The release-please PR is left out.
#                             A PR is idle when nothing has updated it for more than 1 h and it has no label, is labelled
#                             agent-changes-requested, or is labelled agent-needs-review or ready-for-human or edits
#                             agent-review.yml and no clean local review covers its head yet.
#   scripts/sweep.sh issues   one line per open issue that isn't on the "agentflows roadmap" project, then one per open issue with no milestone
# shellcheck disable=SC2016 # jq and GraphQL variables, not shell ones
# No -e: each command runs as it did in the shell function the docs used to define, and the exit status is the last one's.
set -u

case ${1:-} in
  prs)
    gh api graphql -F owner=adamTrz -F name=agentflows -f query='
      query($owner: String!, $name: String!) {
        repository(owner: $owner, name: $name) { pullRequests(states: OPEN, first: 100) { nodes {
          number title updatedAt headRefOid
          labels(first: 20) { nodes { name } }
          files(first: 100) { nodes { path } }
          reviews(first: 100) { nodes { body commit { oid } } }
          reviewThreads(first: 100) { nodes { isResolved } }
        } } }
      }' --jq '
      .data.repository.pullRequests.nodes[]
      | [.labels.nodes[].name] as $l
      | .headRefOid as $h
      | (any(.reviews.nodes[]; ((.body // "") | startswith("Local review of ")) and .commit.oid == $h)
         and all(.reviewThreads.nodes[]; .isResolved)) as $covered
      | select(any($l[]; . == "autorelease: pending") | not)
      | select(($l | length == 0)
          or any($l[]; . == "agent-changes-requested")
          or (any($l[]; . == "agent-needs-review") and ($covered | not))
          or (any($l[]; . == "ready-for-human") and ($covered | not))
          or (any(.files.nodes[]; .path == ".github/workflows/agent-review.yml") and ($covered | not)))
      | select((.updatedAt | fromdateiso8601) < now - 3600)
      | "#\(.number) idle since \(.updatedAt) [\($l | join(","))] \(.title)"'
    ;;
  issues)
    gh issue list -R adamTrz/agentflows --state open --limit 500 --json number,title,projectItems --jq '
      .[] | select(any(.projectItems[]; .title == "agentflows roadmap") | not) | "#\(.number) not on the project: \(.title)"'
    gh issue list -R adamTrz/agentflows --state open --limit 500 --json number,title,milestone --jq '
      .[] | select(.milestone == null) | "#\(.number) no milestone: \(.title)"'
    ;;
  *) echo 'usage: scripts/sweep.sh prs | issues' >&2; exit 2 ;;
esac
