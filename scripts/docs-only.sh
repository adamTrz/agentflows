#!/bin/sh
# Whether a PR's changes are all docs-only, so CI can take the fast path (#538): the verify jobs start and report
# success, but skip npm ci, npm run verify and the packed-tarball smoke run.
#
#   git diff --no-renames --name-only <base> <head> | scripts/docs-only.sh
#
# Reads changed paths, one per line, on stdin. Exits 0 when every path is docs-only, 1 otherwise, and 1 for no paths.
# Docs-only is an allow-list: Markdown that no test and no package file reads. Any other path, a new one included,
# gets the full run. Kept out on purpose, because tests or the package read them: docs/agents/ (review-scripts and
# agent-review tests), docs/research/external-contributions.md (actions-allowlist test), SPEC.md, AGENTS.md,
# README.md (ships in the package), skills/, flows/, sims/, test/, and anything in docs/ that isn't Markdown.
# test/docs-only.test.ts fails when a test names a file this list calls docs-only, or a folder that holds one. It reads
# only the test files' own text: a read through code in src/ or scripts/ that a test calls is not caught, so check
# those by hand before adding a path here.
# This file is a one-way door (docs/agents/merging.md, One-way doors): Adam merges a change to it.

docs_only() {
  case $1 in
    docs/research/external-contributions.md) return 1 ;;
    CONTEXT.md | CHANGELOG.md | CODING_STANDARDS.md | CONTRIBUTING.md | SECURITY.md) return 0 ;;
    docs/adr/*.md | docs/research/*.md | docs/guide/*.md) return 0 ;;
    docs/*/*) return 1 ;;
    docs/*.md) return 0 ;;
    *) return 1 ;;
  esac
}

seen=0
while IFS= read -r path || [ -n "$path" ]; do
  [ -n "$path" ] || continue
  seen=1
  docs_only "$path" || exit 1
done
[ "$seen" = 1 ]
