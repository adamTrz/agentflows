# Flows

Visual Flows for T3 Code. You draw a graph of Agent, Human, Command, Condition, Join, Subflow and End blocks. It compiles to a T3 native workflow file, and each run shows live on a read-only canvas in T3's Browser panel.

- Spec: [SPEC.md](SPEC.md). Decisions: [DECISIONS.md](DECISIONS.md).
- Flows: `flows/implement-chain`, `two-axis-review`, `verify-ticket`, `morning-digest`, `pr-review` (PR link required), `ticket-to-fix` (triage, then the implement chain as a subflow), `investigate-and-decide` (investigate, grill one decision at a time, write decisions.md and plan.md, optionally hand to the implement chain), plus `live-smoke` (no agents).

## Run it

```sh
npm install                                   # exact pins
npm test                                      # simulator and validation tests
npm run build:web                             # editor and canvas into web/dist
node src/cli.ts check                         # readiness of every flow
node src/cli.ts serve                         # http://127.0.0.1:4747, simulator only
scripts/serve-isolated.sh                     # same, wired to the isolated T3 build in research/t3home
```

To open it inside T3, ask an agent in a thread to run `preview_open` with `{ target: { kind: "environment-port", port: 4747 } }`.

To run flows in real T3:
1. Turn on Workflows (Settings, Labs, Workflows).
2. Point `T3CODE_WORKFLOWS` at that T3's workflows folder.
3. Set `AGENTFLOWS_T3_CLI` to the `t3` command.

The server refuses to write into `~/.t3` unless `AGENTFLOWS_ALLOW_LIVE_T3=1`.

## CLI

```
node src/cli.ts check [flow]
node src/cli.ts compile <flow> [--out file]
node src/cli.ts run <flow> [--input k=v ...] [--run-id id]   # Flows runner; "sim" is the same
node src/cli.ts answer <run> <step> <choice> [reason]
node src/cli.ts serve [--port 4747]
```

Every command takes `--root <folder>` (or `AGENTFLOWS_ROOT`) for `flows/`, `sims/` and `.runs/`; the default is this repo.
