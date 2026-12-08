#!/bin/sh
# Whether the orchestrator may pick up an issue (docs/agents/workflow.md, Implement).
# A maintainer's issue: yes. An outsider's issue: only when the last ready-for-agent label event
# on its timeline is adamTrz adding it, so a label someone else (or a bot) added, or one Adam
# later removed, doesn't count.
# Prints one line starting "pick up:" or "leave it:".
# Usage: scripts/pickup-check.sh <number> [owner/repo]   (the repo defaults to the current clone's)
set -eu

n=${1:?usage: scripts/pickup-check.sh <number> [owner/repo]}
n=${n#\#}
case $n in '' | *[!0-9]*) echo "pickup-check: '$1' is not an issue number" >&2; exit 2 ;; esac
repo=${2:-$(gh repo view --json nameWithOwner --jq .nameWithOwner)}

author=$(gh api "repos/$repo/issues/$n" --jq '"\(.user.login) \(.author_association)"')
case ${author#* } in
  OWNER | MEMBER | COLLABORATOR) echo "pick up: #$n is a maintainer's issue ($author)"; exit 0 ;;
esac

last=$(gh api --paginate "repos/$repo/issues/$n/timeline" --jq '.[] | select((.event == "labeled" or .event == "unlabeled") and .label.name == "ready-for-agent") | "\(.event) by \(.actor.login)"' | tail -n 1)
if [ "$last" = "labeled by adamTrz" ]; then
  echo "pick up: #$n is an outsider's issue ($author), and adamTrz added ready-for-agent"
else
  echo "leave it: #$n is an outsider's issue ($author); last ready-for-agent event: ${last:-none}. It needs adamTrz to add ready-for-agent"
fi
