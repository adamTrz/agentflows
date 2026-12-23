# Flows

Visual Flows for coding agents. You draw a graph of Agent, Human, Command, Condition, Join, Subflow and End blocks, then run it on the built-in Flows runner, with real agents (Claude Code, Copilot, Codex) or in the simulator, which spends no tokens. Each run shows live on a read-only canvas. T3 Code is optional: a flow can also compile to a T3 native workflow file.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/img/implement-chain-run-dark.png">
  <img src="docs/img/implement-chain-run-light.png" width="830" alt="The run canvas after a simulated implement-chain run, wrapped into two rows. Top row: Flow input, Plan given?, Build and Verify. Bottom row: the Two-axis review subflow, Draft PR text, Approve commit, push and PR?, Review rounds, Fix attempts, Build is stuck, Plan, Implement it? and the Rejected, Approved to ship and Abandoned endings. Build, Verify and the review show Done ×2, and the exits the run took are green.">
</picture>

A simulated `implement-chain` run on the canvas, wrapped into two rows at the dashed line. Each box is a step: an agent, a command, a condition or a human question. Each line is one of the step's exits, and the exits the run took are green, so the review's findings sent it back to Build once.

## Set it up with your agent

Paste this into Claude Code or Copilot, in the repo you want to use Flows in:

```text
Help me set up agentflows in this repo. Ask before you install anything.
With my yes, run `npm i -g agentflows-studio@latest`, then read
`$(npm root -g)/agentflows-studio/skills/set-up-agentflows/SKILL.md` and follow it step by step.
I do every login myself; never ask for or read a token.
```

After your yes, the agent installs the package, then checks Node and git and walks you through agents, the project, skills and the optional extras, with a yes before each install. It checks the setup with `doctor` and a simulator run, which spends no tokens, and never starts a run on real agents. The steps it follows are in [skills/set-up-agentflows/SKILL.md](skills/set-up-agentflows/SKILL.md). To do it by hand instead, read on.

## Quick start

Needs Node 24 or newer. The package is `agentflows-studio`, and its command is `agentflows`. Use 0.5.0 or later: in 0.4.0, agent steps fail when the package comes from npm (#174).

```sh
npm i -g agentflows-studio@latest    # or run `npx agentflows-studio@latest <command>`
agentflows serve                     # editor and run canvas: open the link it prints (http://127.0.0.1:4747/#token=…)
```

`serve` checks the machine first and stops when no agent can start here; `agentflows serve --skip-doctor` opens it anyway, for the simulator.

Try a flow in the simulator first. It spends no tokens: agents answer from a script, commands run for real, and Human steps wait for you. Run it from a git repo with at least one commit and an uncommitted change:

```sh
agentflows sim two-axis-review --input project=$PWD
```

That runs the built-in `two-axis-review` flow: two reviews of your local diff in parallel, each claim checked, then one verified report.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/img/two-axis-review-run-dark.png">
  <img src="docs/img/two-axis-review-run-light.png" width="830" alt="The run canvas after a simulated two-axis-review run, wrapped into two rows. Top row: Flow input, Read the change, then Standards review and Spec review in parallel, Check standards claims and Both axes checked. Bottom row: Check spec claims, Merge findings, Verify against the codebase and the Clean and Has findings endings. Every step is marked Done, and the exits taken, ending at Clean, are green.">
</picture>

On real agents, install [Claude Code's ACP adapter](docs/guide/readiness.md#which-agents-are-here-agentflows-agents), Copilot or Codex, then:

```sh
agentflows agents                    # which agents are here, with their models and modes
agentflows check --runner            # can each flow's steps run on them
agentflows start two-axis-review --input project=$PWD
```

## User guide

[docs/guide](docs/guide/README.md) covers the rest, with screenshots. It's also the site at <https://adamtrz.github.io/agentflows/>.

1. [Getting started](docs/guide/getting-started.md)
2. [A tour of a flow](docs/guide/tour.md)
3. [Create a new flow](docs/guide/new-flow.md)
4. [Readiness and substitutions](docs/guide/readiness.md)
5. [Run a flow](docs/guide/running.md)
6. [Continue a run in another app](docs/guide/continue.md)
7. [Report a problem](docs/guide/report.md): from a run, from any page, or with `agentflows report [run] [--what <text>] [--kind agentflows|flow|agent] [--logs] [--copy]`
8. [Use Flows in your repo](docs/guide/your-repo.md)
9. [The Copilot app canvas](docs/guide/copilot-app.md): install the extension, then open, start and answer runs from the GitHub Copilot app's chat
10. [Reference](docs/guide/reference.md): CLI, data folder, `agents.json`, `substitutions.json`, block types, T3 Code

Built-in flows: `implement-chain`, `two-axis-review`, `verify-ticket`, `morning-digest`, `pr-review` (PR link required), `ticket-to-fix` (triage, then the implement chain as a subflow), `investigate-and-decide` (investigate, grill one decision at a time, write decisions.md and plan.md, optionally hand to the implement chain), `ci-gate` (wait for a PR's CI, then end pass, fail or timeout; a subflow to drop in), `babysit-ci` (fix a PR's failing CI, at most 3 rounds, asking "Push this fix?" before each push; Don't push discards the change and lets you try again with a note or stop), plus `live-smoke` (no agents). Spec: [SPEC.md](SPEC.md). Decisions: [docs/adr/](docs/adr/README.md).

## Run it from a checkout

```sh
npm install                                   # exact pins (on Node 24, needs npm 11.16 or newer: npm i -g npm@11.16)
npm test                                      # simulator and validation tests
npm run build:web                             # editor and canvas into web/dist
node src/cli.ts check --root .sandbox/home    # readiness of every flow
npm run serve                                 # prints http://127.0.0.1:4747/#token=…, data in .sandbox/home
scripts/serve-isolated.sh                     # same, wired to the isolated T3 build in research/t3home
npm run screenshots:readme                    # regenerate the README's run canvas screenshots in docs/img
npm run docs:capture                          # regenerate the user guide's screenshots in docs/guide/assets
npm run images:brand                          # regenerate the app icons in web/public and the docs link card from the logo
npm run site:dev                              # the docs site (docs/.vitepress) on http://localhost:5173/agentflows/
npm pack                                      # builds web/dist and dist/, then the tarball
```

`serve` runs `agentflows doctor` first and stops on a failure: Node below 24 (running, or first on PATH), an agent's command missing from PATH (only agents named in `agents.json` or `--agents` fail; a missing default warns, and fails only when no default agent can start), a fixture or the worktrees folder under an `AGENTS.md` or `CLAUDE.md`, a project it opens that never ran `agentflows init` (no `.agentflows/project.json`, or one that names no ticket tracker), a tracker setup that lacks what it needs (Azure Boards: `AZURE_DEVOPS_EXT_PAT` and the project link; GitHub Issues: `gh` signed in, which doctor reads offline with `gh auth token`), or a stale, missing or unstamped `web/dist` while `AGENTFLOWS_NO_WEB_BUILD=1` keeps serve from rebuilding it (run `npm run build:web` first). Each failure names its fix. It also warns, without stopping serve, when the data folder, runs root or worktrees root lets group or other users in, and prints the `chmod 700 <path>` that fixes it; doctor never changes a mode itself. When you start it from a git repo that has no `.agentflows/project.json` yet, it warns that it judged your last picked project instead and names the `agentflows init` to run there; when that repo is the project serve opens (an `.agentflows/` folder but no file), it fails instead. `--skip-doctor` starts it anyway (`npm run serve -- --skip-doctor`).

In a checkout, `serve` rebuilds `web/dist` once it is listening when the build no longer matches the source, such as after a pull, and warns loudly if that rebuild fails. Pages show "Rebuilding" until it ends; `AGENTFLOWS_NO_WEB_BUILD=1` turns the rebuild off.

## Releases

PRs are squash merged with a conventional-commit title (`feat: ...`, `fix: ...`), which becomes the commit on `main`; CI checks the title. release-please turns `feat:` and `fix:` commits into a release PR; merging it stages the release on npm from `.github/workflows/release.yml`, and Adam approves it with 2FA (see [docs/publishing.md](docs/publishing.md)).

## Contributing

Open an issue: pull requests are for collaborators only. See [CONTRIBUTING.md](CONTRIBUTING.md), and [SECURITY.md](SECURITY.md) for security reports.

## License

MIT
