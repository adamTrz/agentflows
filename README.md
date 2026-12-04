# Flows

Visual Flows for T3 Code. You draw a graph of Agent, Human, Command, Condition, Join, Subflow and End blocks. It compiles to a T3 native workflow file, and each run shows live on a read-only canvas in T3's Browser panel.

- Spec: [SPEC.md](SPEC.md). Decisions: [DECISIONS.md](DECISIONS.md).
- Flows: `flows/implement-chain`, `two-axis-review`, `verify-ticket`, `morning-digest`, `pr-review` (PR link required), `ticket-to-fix` (triage, then the implement chain as a subflow), `investigate-and-decide` (investigate, grill one decision at a time, write decisions.md and plan.md, optionally hand to the implement chain), plus `live-smoke` (no agents).

## Install

```sh
npm i -g agentflows-studio                    # or: npx agentflows-studio serve
agentflows serve                              # http://127.0.0.1:4747
```

To run flows on real agents without T3 (`agentflows start`), install the agents yourself: Claude Code through its ACP adapter, tested with version 0.113.0 (`npm install -g @agentclientprotocol/claude-agent-acp@0.113.0`), and Copilot through `copilot --acp`, which is built in. `agents.json` in the data folder can override each agent's command. `agentflows agents` shows which ones are found here and the models and modes each offers; `agentflows check --runner` checks each step's model against them. A flow written for an agent or model you lack runs once `substitutions.json` in the data folder maps it, for example `{ "acpRegistry_github_copilot/gpt-6.1-terra": "claude/opus" }`: the key is the flow's `<instanceId>/<model>`, the value an agent and, optionally, its model. The map applies to every flow; `check --runner` names the line to add, and each step records the substitution, any options it dropped and the model that ran.

Everything it writes (`config.json`, `flows/`, `runs/`, `agents.json`, `substitutions.json`) goes to one data folder: `--root <folder>`, else `AGENTFLOWS_HOME`, else `~/.agentflows`. Flow worktrees go to `AGENTFLOWS_WORKTREES`, else `~/.agentflows/worktrees`, whatever the root. Needs Node 26.

## Use it in your repo

A repo with a committed `.agentflows/` folder at its git root is a project. `agentflows init` in the repo sets one up: it writes `.agentflows/project.json` from the git remote, asks only what it cannot tell, and adds the repo to your known projects (`--yes`, or `CI` set, asks nothing):

```
my-app/.agentflows/
  project.json      # ticket tracker and code link, written by `agentflows init` or the editor's Defaults dialog
  flows/            # project flows (optional), *.flow.json
  sims/             # sim answers for project flows (optional), <flow>.sim.json
```

Run `agentflows serve`, `check`, `compile`, `install` or `sim` anywhere inside the repo (a worktree uses its main checkout's `.agentflows/`), or pass `--project <folder>`. `serve` otherwise opens on the project last picked in the editor. Nothing private goes in `.agentflows/`; runs and the list of known projects stay in the data folder.

Flows come from three layers: the built-in examples, your personal flows (`<data>/flows`) and the project's `.agentflows/flows`. On the same id the project wins over personal, personal over built-in. The editor shows each flow's source; saving keeps a flow in its layer, saves a new flow to the project, and saves an edited built-in as your own copy. A flow file that does not load is listed with its path and hides its id in lower layers, so nothing else runs in its place. `check` exits non-zero for it even when a higher layer overrides it. A file that does not parse is known by its file name.

## Run it from a checkout

```sh
npm install                                   # exact pins
npm test                                      # simulator and validation tests
npm run build:web                             # editor and canvas into web/dist
node src/cli.ts check --root .sandbox/home    # readiness of every flow
npm run serve                                 # http://127.0.0.1:4747, simulator only, data in .sandbox/home
scripts/serve-isolated.sh                     # same, wired to the isolated T3 build in research/t3home
npm pack                                      # builds web/dist and dist/, then the tarball
```

To open it inside T3, ask an agent in a thread to run `preview_open` with `{ target: { kind: "environment-port", port: 4747 } }`.

To run flows in real T3:
1. Turn on Workflows (Settings, Labs, Workflows).
2. Point `T3CODE_WORKFLOWS` at that T3's workflows folder.
3. Set `AGENTFLOWS_T3_CLI` to the `t3` command.

The server refuses to write into `~/.t3` unless `AGENTFLOWS_ALLOW_LIVE_T3=1`.

## CLI

```
node src/cli.ts check [flow] [--runner]
node src/cli.ts agents [--agents id,...]
node src/cli.ts compile <flow> [--out file]
node src/cli.ts sim <flow> [--input k=v ...]
node src/cli.ts answer <run> <step> <choice> [reason]
node src/cli.ts serve [--port 4747]
```

Every command takes `--root <folder>`; `check`, `compile`, `install`, `sim` and `serve` also take `--project <folder>`.

## Releases

PRs are squash merged with a conventional-commit title (`feat: ...`, `fix: ...`), which becomes the commit on `main`; CI checks the title. release-please turns `feat:` and `fix:` commits into a release PR; merging it publishes to npm from `.github/workflows/release.yml`.

## License

MIT
