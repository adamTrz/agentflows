# Flows

Visual Flows for coding agents. You draw a graph of Agent, Human, Command, Condition, Join, Subflow and End blocks, then run it on the built-in Flows runner, with real agents (Claude Code, Copilot, Codex) or in the simulator, which spends no tokens. Each run shows live on a read-only canvas. T3 Code is optional: a flow can also compile to a T3 native workflow file.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/img/implement-chain-run-dark.png">
  <img src="docs/img/implement-chain-run-light.png" width="830" alt="The run canvas after a simulated implement-chain run, wrapped into two rows. Top row: Flow input, Plan given?, Build and Verify. Bottom row: the Two-axis review subflow, Draft PR text, Approve commit, push and PR?, Review rounds, Fix attempts, Build is stuck, Plan, Implement it? and the Rejected, Approved to ship and Abandoned endings. Build, Verify and the review show Done ×2, and the exits the run took are green.">
</picture>

A simulated `implement-chain` run on the canvas, wrapped into two rows at the dashed line. Each box is a step: an agent, a command, a condition or a human question. Each line is one of the step's exits, and the exits the run took are green, so the review's findings sent it back to Build once.

- Spec: [SPEC.md](SPEC.md). Decisions: [DECISIONS.md](DECISIONS.md).
- Flows: `implement-chain`, `two-axis-review`, `verify-ticket`, `morning-digest`, `pr-review` (PR link required), `ticket-to-fix` (triage, then the implement chain as a subflow), `investigate-and-decide` (investigate, grill one decision at a time, write decisions.md and plan.md, optionally hand to the implement chain), `ci-gate` (wait for a PR's CI, then end pass, fail or timeout; a subflow to drop in), plus `live-smoke` (no agents).

## Quick start

Needs Node 26. The package is `agentflows-studio`; its command is `agentflows`.

```sh
npx agentflows-studio serve          # editor and run canvas: open the link it prints (http://127.0.0.1:4747/#token=…)
npm i -g agentflows-studio           # or install it, then run `agentflows <command>`
```

The examples below use `agentflows`; without a global install, run `npx agentflows-studio <command>` instead.

Try a flow in the simulator first, from a git checkout with at least one commit (the example reviews its uncommitted changes). Agents answer from `<flow>.sim.json` (the project's `.agentflows/sims` for a project flow, else the package's `sims/`), commands run for real, and Human steps wait for you on the canvas or `agentflows answer`:

```sh
agentflows sim two-axis-review --input project=$PWD
```

That runs the built-in `two-axis-review` flow: two reviews of your local diff in parallel, each claim checked, then one verified report. Pass `--input pr=<number or link>` to review a PR instead, or `--input base=<ref>` to review a branch.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/img/two-axis-review-run-dark.png">
  <img src="docs/img/two-axis-review-run-light.png" width="830" alt="The run canvas after a simulated two-axis-review run, wrapped into two rows. Top row: Flow input, Read the change, then Standards review and Spec review in parallel, Check standards claims and Both axes checked. Bottom row: Check spec claims, Merge findings, Verify against the codebase and the Clean and Has findings endings. Every step is marked Done, and the exits taken, ending at Clean, are green.">
</picture>

## Run flows on real agents

`agentflows start` runs a flow on the Flows runner, with no T3 needed. Install the agents yourself:

- **Claude Code** through its ACP adapter, `claude-agent-acp`: `npm install -g @agentclientprotocol/claude-agent-acp@0.113.0`.
- **Copilot** through `copilot --acp`, which is built into the Copilot CLI.
- **Codex** through its ACP adapter, `codex-acp`, which brings its own `codex`: `npm install -g @agentclientprotocol/codex-acp@2.13.0`.

Then:

```sh
agentflows agents                    # which agents are found here, and their models and modes
agentflows check --runner            # check each step's model against those agents
agentflows start two-axis-review --input project=$PWD
agentflows start two-axis-review --input project=$PWD --agent claude   # every step on one agent
```

`start` blocks until the run ends, or pauses after a failed step. A Human step keeps it waiting until you answer, on the canvas or with `agentflows answer <run> <step> <choice>` from another terminal; Ctrl-C cancels the run. Runs show on the canvas in `agentflows serve` started with the same data folder.

`agents.json` in the data folder can override each agent's command; `--agents id,...` limits a command to some of them. A flow written for an agent or model you lack runs once `substitutions.json` in the data folder maps it, for example `{ "acpRegistry_github_copilot/gpt-6.1-terra": "claude/opus" }`: the key is the flow's `<instanceId>/<model>`, the value an agent and, optionally, its model. The map applies to every flow; `check --runner` names the line to add, and each step records the substitution, any options it dropped and the model that ran.

Agents the runner starts don't get the server's whole environment. They get `PATH`, `HOME`, `LANG`, `TERM`, `LC_*`, and the few more the supported agents need to run and sign in, such as `SHELL`, `TMPDIR`, proxies and company CAs; [src/runner/agent-env.ts](src/runner/agent-env.ts) lists them and says why each is there. Tokens and keys in your shell, such as `GH_TOKEN`, `ANTHROPIC_API_KEY` or `AWS_*`, stay out, so a prompt-injected step can't use them. The tools an agent runs, such as a step's tests, get the same environment, so a build that needs `JAVA_HOME` or `SSH_AUTH_SOCK` needs it passed too. To pass an agent one more variable, add it to that agent's `env` in `agents.json`:

```json
{ "claude": { "env": { "ANTHROPIC_API_KEY": "sk-ant-..." } } }
```

`env` replaces the default's `env`, so for Codex keep `"DISABLE_MCP_CONFIG_FILTERING": "true"` beside yours. When an agent exits while its session opens, or fails a turn with an error that sounds like a sign-in, the step's error names the withheld variables that look like tokens or keys, without their values. A server started without `PATH` or `HOME` (a LaunchAgent, systemd unit or cron job) gives agents a default `PATH` and your home folder.

Everything agentflows writes (`config.json`, `flows/`, `runs/`, `agents.json`, `substitutions.json`) goes to one data folder: `--root <folder>`, else `AGENTFLOWS_HOME`, else `~/.agentflows`. Flow worktrees go to `AGENTFLOWS_WORKTREES`, else `~/.agentflows/worktrees`, whatever the root.

## Use it in your repo

A repo with a committed `.agentflows/` folder at its git root is a project. `agentflows init` in the repo sets one up: it writes `.agentflows/project.json` from the git remote, asks only what it cannot tell, and adds the repo to your known projects (`--yes`, or `CI` set, asks nothing):

```
my-app/.agentflows/
  project.json      # ticket tracker and code link, written by `agentflows init` or the editor's Defaults dialog
  flows/            # project flows (optional), *.flow.json
  sims/             # sim answers for project flows (optional), <flow>.sim.json
```

Run `agentflows serve`, `check`, `compile`, `install` or `sim` anywhere inside the repo (a worktree uses its main checkout's `.agentflows/`), or pass `--project <folder>`. `serve` otherwise opens on the project last picked in the editor. Nothing private goes in `.agentflows/`; runs and the list of known projects stay in the data folder.

Flows come from three layers: the built-in examples, your personal flows (`<data>/flows`) and the project's `.agentflows/flows`. On the same id personal wins over built-in. A project flow can't take a built-in or personal id, so a cloned repo can't swap a flow you know for its own: `check`, the library and `sim` list such a file (and a project sim script for a flow the project doesn't own) with both paths, and the flow you know stays. The editor shows each flow's source; saving keeps a flow in its layer, saves a new flow to the project, and saves an edited built-in as your own copy. A flow file that does not load is listed with its path and hides its id in lower layers, so nothing else runs in its place. `check` exits non-zero for it even when a higher layer overrides it. A file that does not parse is known by its file name.

## Run flows in T3 (optional)

To run flows in T3 Code instead:
1. Turn on Workflows (Settings, Labs, Workflows).
2. Point `T3CODE_WORKFLOWS` at that T3's workflows folder.
3. Set `AGENTFLOWS_T3_CLI` to the `t3` command.

Then `agentflows install <flow>` installs a flow through the running server, and `agentflows compile <flow>` prints the generated workflow file. The server refuses to write into `~/.t3` unless `AGENTFLOWS_ALLOW_LIVE_T3=1`. To open the editor inside T3, ask an agent in a thread to open the link `serve` printed in T3's Browser panel: the page needs the API token at its end (`#token=…`), which changes on every start.

## CLI

```
agentflows init [--yes] [--tickets <kind>[=<url>]] [--code <url>]
agentflows agents [--agents id,...]
agentflows check [flow] [--runner [--agents id,...] [--agent id [--model m]]]
agentflows start <flow> [--input k=v ...] [--agents id,...] [--agent id [--model m]]
agentflows sim <flow> [--input k=v ...]
agentflows sim save <run> [--out file] [--force]
agentflows answer <run> <step> <choice> [reason]
agentflows doctor [folder ...] [--agents id,...]
agentflows serve [--port 4747] [--skip-doctor]
agentflows wait <run> [--port 4747]
```

`--root <folder>` sets the data folder; `install` and `wait` talk to the running server with the API token it wrote there, so give them the `--root` serve uses. `--project <folder>` picks the repo. `agentflows --help` lists every command, including `compile` and `install` for T3, with the details.

## Run it from a checkout

```sh
npm install                                   # exact pins
npm test                                      # simulator and validation tests
npm run build:web                             # editor and canvas into web/dist
node src/cli.ts check --root .sandbox/home    # readiness of every flow
npm run serve                                 # prints http://127.0.0.1:4747/#token=…, data in .sandbox/home
scripts/serve-isolated.sh                     # same, wired to the isolated T3 build in research/t3home
npm run screenshots:readme                    # regenerate the README's run canvas screenshots in docs/img
npm run docs:capture                          # regenerate the user guide's screenshots in docs/guide/assets
npm pack                                      # builds web/dist and dist/, then the tarball
```

`serve` runs `agentflows doctor` first and stops on a failure: Node below 26 (running, or first on PATH), an agent's command missing from PATH (only agents named in `agents.json` or `--agents` fail; a missing default warns, and fails only when no default agent can start), a fixture or the worktrees folder under an `AGENTS.md` or `CLAUDE.md`, `AZURE_DEVOPS_EXT_PAT` set when the project's tracker is GitHub, or a stale, missing or unstamped `web/dist` while `AGENTFLOWS_NO_WEB_BUILD=1` keeps serve from rebuilding it (run `npm run build:web` first). Each failure names its fix. `--skip-doctor` starts it anyway (`npm run serve -- --skip-doctor`).

In a checkout, `serve` rebuilds `web/dist` once it is listening when the build no longer matches the source, such as after a pull, and warns loudly if that rebuild fails. Pages show "Rebuilding" until it ends; `AGENTFLOWS_NO_WEB_BUILD=1` turns the rebuild off.

## Releases

PRs are squash merged with a conventional-commit title (`feat: ...`, `fix: ...`), which becomes the commit on `main`; CI checks the title. release-please turns `feat:` and `fix:` commits into a release PR; merging it stages the release on npm from `.github/workflows/release.yml`, and Adam approves it with 2FA (see [docs/publishing.md](docs/publishing.md)).

## License

MIT
