#!/bin/sh
# Post a local review (docs/agents/merging.md#local-review) as one COMMENT review pinned to the head it reviewed.
# Usage:
#   scripts/post-local-review.sh <pr> <body-file> --head <sha> --model <model> --author-thread <id> --merger-thread <id>
#                                [--thread <id>] [--comments <file>]
#   <body-file>        the review's summary, in Markdown: the findings, or that there were none. Not a path to another file.
#   --head             the full SHA you reviewed. The script refuses unless it is the PR's head now.
#   --model            the model that ran the review, for the first line.
#   --author-thread    the thread that wrote the PR, and --merger-thread the one that will merge it, as the review brief
#                      names them. The script refuses when the reviewing thread is either one.
#   --thread           the reviewing thread, only outside T3 Code. In a T3 Code thread it is $T3CODE_THREAD_ID, and a
#                      different --thread is refused.
#   --comments         a JSON array of inline findings, each {"path": ..., "line": ..., "body": ...}. Each becomes a
#                      thread the author answers.
# The review's first line is the one `scripts/agent-review.sh reviewed` reads:
#   Local review of <head> by review delegate (<model>), independent of author and merger.
# and its second names the reviewing, author and merger threads, for the merger to check. It prints `posted <head>`
# once `agent-review.sh reviewed` lists the head, and fails otherwise.
# The script can't verify the author and merger thread ids it's given: it only knows they differ from the reviewing
# thread. A native sub-agent runs with its parent's T3CODE_THREAD_ID, so a merger's own sub-agent is refused too.
# Outside T3 Code the reviewing thread is whatever --thread says, so nothing there is checked.
set -eu

usage='usage: scripts/post-local-review.sh <pr> <body-file> --head <sha> --model <model> --author-thread <id> --merger-thread <id> [--thread <id>] [--comments <file>]'
die() { echo "post-local-review: $*" >&2; exit 2; }

[ $# -ge 2 ] || die "$usage"
n=$1 body_file=$2
shift 2
head='' model='' author='' merger='' thread='' comments=''
while [ $# -gt 0 ]; do
  [ $# -ge 2 ] || die "$1 needs a value"
  case $1 in
    --head) head=$2 ;;
    --model) model=$2 ;;
    --author-thread) author=$2 ;;
    --merger-thread) merger=$2 ;;
    --thread) thread=$2 ;;
    --comments) comments=$2 ;;
    *) die "$usage" ;;
  esac
  shift 2
done

case $n in '' | *[!0-9]*) die "PR number must be a number: $n" ;; esac
printf '%s' "$head" | grep -Eqx '[0-9a-f]{40}' || die "--head must be the full 40-character SHA you reviewed"
# The model and the thread ids go into the review's first two lines: one line each, as given, nothing hidden.
plain() {
  [ -n "$2" ] || die "$1 is required"
  [ "$(printf '%s' "$2" | tr -d '[:cntrl:]')" = "$2" ] || die "$1 has a newline or a control character"
  case $2 in [[:space:]]* | *[[:space:]]) die "$1 starts or ends with whitespace" ;; esac
}
plain --model "$model"
plain --author-thread "$author"
plain --merger-thread "$merger"
if [ -n "${T3CODE_THREAD_ID:-}" ]; then
  [ -z "$thread" ] || [ "$thread" = "$T3CODE_THREAD_ID" ] || die "--thread $thread isn't this thread ($T3CODE_THREAD_ID)"
  thread=$T3CODE_THREAD_ID
fi
[ -n "$thread" ] || die "no reviewing thread: pass --thread, or run in a T3 Code thread (T3CODE_THREAD_ID)"
plain "the reviewing thread" "$thread"
[ "$thread" != "$author" ] || die "the reviewing thread $thread wrote the PR: the review must come from another thread"
[ "$thread" != "$merger" ] || die "the reviewing thread $thread is the merger: the review must come from another thread"

[ -f "$body_file" ] || die "no body file: $body_file"
body=$(cat "$body_file")
trimmed=$(printf '%s' "$body" | awk 'NF' | sed 's/^[[:space:]]*//; s/[[:space:]]*$//')
[ -n "$trimmed" ] || die "the body is empty"
# A path in place of the review's text: one line that starts like a path, or one word that ends in a file extension or names a file.
if [ "$(printf '%s\n' "$trimmed" | wc -l | tr -d ' ')" = 1 ]; then
  case $trimmed in /* | ./* | ../* | \~/*) die "the body looks like a path ($trimmed): pass a file that holds the review" ;; esac
  if ! printf '%s' "$trimmed" | grep -q '[[:space:]]'; then
    case $trimmed in *.md | *.txt | *.json) die "the body looks like a path ($trimmed): pass a file that holds the review" ;; esac
    [ ! -e "$trimmed" ] || die "the body looks like a path ($trimmed): pass a file that holds the review"
  fi
fi
case $trimmed in "Local review of "*) die "leave out the 'Local review of' line: the script writes it" ;; esac

if [ -n "$comments" ]; then
  jq -e 'type == "array" and all(.[]; (.path | type == "string") and (.line | type == "number") and (.body | type == "string"))' "$comments" >/dev/null 2>&1 ||
    die "--comments must be a JSON array of {\"path\", \"line\", \"body\"}"
fi

current=$(gh pr view "$n" --repo adamTrz/agentflows --json headRefOid --jq .headRefOid) || die "can't read PR #$n"
[ "$current" = "$head" ] || die "PR #$n's head is ${current:-unknown}, not $head: review the new head, then post"

first="Local review of $head by review delegate ($model), independent of author and merger."
second="Reviewing thread: $thread. Author thread: $author. Merger thread: $merger."
tmp=$(mktemp)
trap 'rm -f "$tmp"' EXIT
jq -n --arg commit "$head" --arg text "$first
$second

$body" --slurpfile comments "${comments:-/dev/null}" \
  '{commit_id: $commit, event: "COMMENT", body: $text, comments: ($comments[0] // [])}' >"$tmp"

gh api "repos/adamTrz/agentflows/pulls/$n/reviews" --method POST --input "$tmp" >/dev/null || die "GitHub refused the review"

if "$(dirname "$0")/agent-review.sh" reviewed "$n" | grep -qx "$head"; then
  echo "posted $head"
else
  die "posted, but agent-review.sh reviewed doesn't list $head"
fi
