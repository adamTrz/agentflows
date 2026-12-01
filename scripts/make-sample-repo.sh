#!/usr/bin/env bash
# Recreates the throwaway fixture repo used by implement-chain test runs.
set -euo pipefail
dir="${1:-$(cd "$(dirname "$0")/.." && pwd)/.sandbox/sample-repo}"
rm -rf "$dir" && mkdir -p "$dir" && cd "$dir" && git init -q
cat > package.json <<'J'
{ "name": "sample-repo", "private": true, "type": "module", "scripts": { "test": "node --test" } }
J
cat > slugify.js <<'J'
export function slugify(text) {
  return text.toLowerCase().replace(/\s+/g, '-');
}
J
cat > slugify.test.js <<'J'
import test from 'node:test';
import assert from 'node:assert/strict';
import { slugify } from './slugify.js';

test('lowercases and dashes spaces', () => {
  assert.equal(slugify('Hello World'), 'hello-world');
});
J
cat > TICKET.md <<'J'
# TICKET-1: slugify should strip punctuation and trim dashes

Acceptance:
- `slugify("  Hello, World!  ")` returns `hello-world`
- Repeated separators collapse to one dash
- Existing test keeps passing
J
cat > AGENTS.md <<'J'
# Standards
- ES modules, no dependencies.
- Every exported function has a node:test test.
- No comments that narrate code.
J
git add -A
git -c user.name=fixture -c user.email=fixture@example.invalid commit -qm "fixture baseline"
echo "$dir"
