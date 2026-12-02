#!/usr/bin/env bash
# Starts the Flows server wired to the isolated T3 build in research/t3home (never ~/.t3).
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
export T3CODE_HOME="$root/research/t3home"
export T3CODE_WORKFLOWS="$T3CODE_HOME/workflows"
export AGENTFLOWS_T3_CLI="node $root/research/t3code/apps/server/dist/bin.mjs"
exec node "$root/src/cli.ts" serve --root "$root/.sandbox/home" --port "${PORT:-4747}"
