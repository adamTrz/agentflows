# DECISIONS

Each entry: the decision, the reason, and a status line. The status line is one of:

- `- Unconfirmed.`
- `- Confirmed by Adam on <date> (<link to his words>).`

Only Adam's own words confirm a decision, and agents never write the second form for him. Running a check isn't approval: evidence from a live check goes in the entry's `Sources:` line as "Checked live by <who ran it> on <date> (<link to the results>)", never in the status line. Write "by Adam" only when the linked results say he ran it; otherwise name the thread that did.

## D1. Throwaway fixture repo gets one local baseline commit
- Decision: `scripts/make-sample-repo.sh` creates `.sandbox/sample-repo` (gitignored) with a single local "fixture baseline" commit, copied from the template in `test/fixtures/playground/` plus a `TICKET.md` made from seed issue 1. `scripts/seed-playground.ts` pushes the same template, with the issues and PRs in `test/fixtures/playground-seed/`, to the GitHub playground.
- Reason: the review and implement flows diff against a base ref; a repo with no commit has no base. The fixture is generated, never pushed, and is not part of agentflows history, so the "no commit" rule for agentflows itself is untouched.
- Unconfirmed.

## D2. Integration shape: compile Flows to T3's native Workflows engine
- Decision: a Flow is a JSON graph. The `agentflows` compiler turns it into one self-contained workflow file for T3 Code's native Workflows (Labs) engine (`<T3 home>/workflows/*.ts`). The editor and the live run canvas are pages served by a small local `agentflows` server, opened in T3's Browser panel (`preview_open` with an `environment-port` target, or a `t3.json` script with `previewUrl`). The canvas reads run state with `t3 workflow show <run> --json` and answers Human steps with `t3 workflow signal`.
- Reason: T3 has no plugin or panel API (research/notes-t3.md section 1), but it already ships a durable engine with agent steps in real threads, structured results (`returns` via `t3_submit_output`), human questions (`ask`), parallelism (`Effect.all`), subflows (`invoke`), journaling, restart-safe replay, pause/resume, a CLI and a mobile view (notes-t3.md section 2). Easel needed about 5k lines of runner and 60 SQL tables to get the same durability (notes-easel.md section 4.6). Building on the engine means our "runner" is a few hundred lines of graph walker that the engine journals.
- Rejected: forking T3 (fast-moving repo, a 15k-line engine to track; upstream asks for simple systems); a separate Easel-style engine driving `t3_thread_*` over OAuth MCP (duplicates the engine); Claude Code's own Workflow tool (`t3_workflow_stop` belongs to it; Claude-only, per thread, not durable); MCP Apps as the main canvas (only below a tool call, needs a live session).
- Cost: Workflows are Labs and off on Adam's install. Turning them on is Adam's call (Settings, Labs, Workflows). Until then live runs use a T3 server built from source with an isolated home in `research/t3home` (rule: never touch `~/.t3`).
- Unconfirmed.

## D3. One generic graph walker embedded in each generated file, not structured code generation
- Decision: the generated `.ts` file embeds the flow JSON plus a small interpreter (`src/runtime/interpreter.ts`) that walks the graph and calls `agent`, `ask`, `step`, `invoke` with deterministic step names.
- Reason: flows contain cycles (correction loops), fan-out and joins; turning an arbitrary graph into structured `if`/`while` code is hard and fragile, while a walker is small and replay-safe because the engine journals every result and the walk is a pure function of the graph and journaled results. Step name = node id, plus `@<branch path>` inside parallel branches and `#<visit>` on revisits, so names are stable on replay even when branches finish in a different order. The canvas maps a step back to its node by the part before `@`, `#` or `/` (`nodeIdOfStep`; T3 journals an invoke's launch as `<step>/start`).
- Unconfirmed.

## D4. A simulator runs the same generated file against a fake `T3`
- Decision: `src/sim` provides a fake `T3` global (same primitive names and option checks, real `effect` 4.1.5 as T3 pins) that journals to `.runs/<runId>/run.json` in the `WorkflowRunDetail` shape, answers agent steps from a script, and pauses Human steps until answered from the canvas.
- Reason: tests and the screen recording must not depend on Labs being on or on spending model tokens, and running the exact generated file keeps the simulator honest about step names, joins and loops.
- Unconfirmed.

## D5. Block set
- Decision: node kinds `agent`, `human`, `command`, `condition`, `join`, `subflow`, `end`; parallel = one exit wired to several nodes (as in Easel); loops = a wire back to an earlier node, bounded by a `condition` that counts visits. Human steps take any list of choices (approval is the two-choice case), which Easel lacks and T3's `ask` supports. `command` (a shell command whose exit code picks `pass` or `fail`) is new; it makes verification deterministic.
- Reason: smallest set that covers the brief (agent, human approval and decision, parallel with joins, conditions, correction loops, subflows, named endings). Easel's `wait` and `continuation` are left out: T3 has `sleep` if needed later, and an agent node can continue another node's thread with `continueThreadOf`.
- Unconfirmed.
## D6. Live runs use a T3 server built from source with an isolated home
- Decision: `research/t3home` is the T3 home (`--base-dir`), with `workflowsEnabled: true` and the `claudeAgent` and `acpRegistry_github_copilot` provider entries copied (read only) from Adam's settings. `scripts/serve-isolated.sh` points the Flows server at it. The installed apps and `~/.t3` are untouched; the Flows server refuses to install into `~/.t3` unless `AGENTFLOWS_ALLOW_LIVE_T3=1`.
- Reason: Workflows are off on Adam's install and the brief forbids changing `~/.t3`. Copying the two provider entries is the smallest way to let flows reach Opus and Terra there.
- Unconfirmed.

## D7. Checking claims uses a different model than the reviewer
- Decision: in the two-axis review, the Standards and Spec reviewers run on Terra (as specified); the "check claims against the code" steps and the merged report run on Claude Opus 5.5.
- Reason: the brief does not name a model for the checking step; a second model is less likely to confirm its own mistakes. It is one field per node in the editor if Adam prefers Terra throughout.
- Unconfirmed.

## D8. The implement chain ends at approval; it never commits, pushes or opens a PR
- Decision: the last Human step ("Approve commit, push and PR?") leads to the ending "Approved to ship". No node runs git commit, git push or gh pr create.
- Reason: Adam's standing rule is explicit approval each time for commits, pushes and PRs, and this weekend's brief forbids them. A later flow version can add a commit/PR step after the approval once Adam wants that.
- Unconfirmed.

## D9. Human steps answered from the canvas go through `t3 workflow signal`
- Decision: the canvas answer buttons call the Flows server, which validates the choice (and a required reason) and runs `t3 workflow signal '{"choice":...,"reason":...}' --run <id> --wait <step>`. Questions also show up in T3's own Workflows page and `t3 workflow questions`, so Adam can answer from either place.
- Reason: that is the supported way to answer an `ask` from outside (research/notes-t3-build.md shows it working).
- Unconfirmed.

## D10. What runs live against real systems, and how it is fenced
- Decision: the two-axis review runs live in the isolated T3 against a real PR, reading a shallow clone of the PR head in `.sandbox/` whose push URL is set to an invalid value. Verify-ticket and morning-digest run in the simulator; the read-only `gh` and `az` commands their prompts use were run directly once to prove access (`gh pr list`, `az boards query`). No flow posts, comments or changes state; every review, verify and digest prompt says so.
- Reason: the brief allows reading real PRs and Azure items but nothing else. A live verify run would need an app build and a device lease, and a live digest adds little over the review run for the cost of letting more unattended agents loose with write-capable credentials. Reported as skipped, not passed.
- Unconfirmed.

## D11. Playground seed script: where it differs from testing.md 2.1
- Decision: the seed script is `scripts/seed-playground.ts`, not `.sh`. Each seed branch gets its own tag (`baseline-fix-duration`, `baseline-slugify-shortcut`) next to `baseline`. `--reset` moves `main` and `seed/*` to the tags on the remote, and makes them from the template only when a tag is missing. GitHub writes go only to `adamTrz/agentflows-playground`, pinned in the script; `.sandbox/playground.json` must name the same repo, so seeding stays off until Adam writes that file. A different repo is accepted only with `--remote <local bare repo>` and a stand-in `gh` in `AGENTFLOWS_GH`, run with no token and an unreachable `GH_HOST`. Seeding stops before any write when a seed ref already holds another commit.
- Reason: the script reads `gh` JSON and is tested end to end in `npm test`, which is easier in TypeScript. Reset needs a tag per branch to go back to. Resetting to the remote tags keeps the playground stable when the template changes.
- To roll the playground forward after the template or a seed PR changes: delete the `baseline*` tags on the remote, then run `--reset`.
- Unconfirmed.

## D12. CI agent review: Apex by default, label-gated, 3 rounds
- Decision: `.github/workflows/agent-review.yml` runs one `mattpocock-skills:code-review` round when a PR gets `agent-needs-review`. The reviewer is Callstack Apex (`callstack/Apex` at `https://api.callstack.ai`, secret `APEX_API_KEY`) unless the repo variable `REVIEW_PROVIDER` is `claude`, which uses Claude Sonnet 5.5 on Adam's Callstack Team seat (`CLAUDE_CODE_OAUTH_TOKEN`). The cap is 3 rounds. Rounds are counted from summary-comment markers posted by `github-actions[bot]` only, and a round-3 finding goes to `ready-for-human`. Nothing in it approves or merges.
- Reason: Adam wants CI reviews on Apex, with the Claude seat as a one-variable fallback. The marker comes from `GITHUB_TOKEN`, so the round count can't be faked.
- Limit: claude-code-action's app-token exchange skips any run whose workflow file differs from the default branch's copy. So the first live review can only happen after merge, and a PR that edits `agent-review.yml` can't be agent-reviewed. A skipped run says so and puts `agent-needs-review` back.
- Incomplete rounds: the reviewer must report `complete: true`, meaning both axes (or Standards plus a deliberate Spec skip) reported. Otherwise the run posts no round marker, so it counts no round and never sets `agent-reviewed`; it puts `agent-needs-review` back, or `ready-for-human` when it repeats before a round completes. Reason: on PR #60 the reviewer returned while its sub-agents were still running and the PR got `agent-reviewed` with nothing reviewed.
- Time limits: the review step gets 30 minutes and the job 40, so the finish step keeps 10. Reason: on PR #68 an Apex round took 15 minutes and the next hit the earlier 20-minute step limit.
- Review scope (#99): `docs/agents/review-rules.md`, read from the default branch, splits findings into blocking ones and summary-only notes, and only blocking ones count toward `agent-changes-requested`. On a docs-only PR (every changed file is `*.md`, none of them `AGENTS.md` or under `docs/agents/`), wording judgement calls are notes. From round 2 the fixed point is the last reviewed SHA and inline comments go only on lines changed since then, falling back to the base after a rebase, force-push or merge. Reason: #79 used 3 rounds and 22 minutes for 11 changed lines, with only wording points after round 1 (proposal 3 of the 2026-12 dev-loop retro).
- Unconfirmed.

## D13. Copilot app canvas extension (#46): what the prototype questions came to
- Decision: `.github/extensions/agentflows/` is a Copilot extension (`extension.mjs`) built on `createCanvas` and `joinSession({ canvases: { definitions } })` from `@microsoft/copilot-sdk/extension`, pinned to 2.0.2-preview.6. The canvas URL is the `agentflows serve` page; its actions call serve's HTTP routes through one client (`httpClient` in `lib.mjs`). All logic lives in `lib.mjs`, which does not import the SDK, so the tests drive it against a stand-in serve (`test/fake-agentflows.ts`).
- Reason: the run canvas already exists as serve's page, so the canvas only needs its URL; wrapping serve's routes, not the CLI, gives one transport for every action (the CLI has no start or cancel that leaves a run on serve's runner), and keeping the SDK out of `lib.mjs` keeps the agentflows package free of it and the logic testable without the app.
- Sources: the npm packages `@github/copilot-sdk` 1.0.34 and `@microsoft/copilot-sdk` 2.0.6 (types and `docs/extensions.md`), and a static read of `/Applications/GitHub Copilot.app` 1.5.0. The app bundles `Contents/Resources/copilot-sdk`, whose `cliVersion` 1.0.115-7 matches `@microsoft/copilot-sdk` 2.0.2-preview.6 (its `canvas.d.ts` and `extension.d.ts` match that release; the app's copy is a bundled build), and its extension loader (`copilot-extension-host/preloads/extension_sdk_resolver.mjs`) resolves both `@microsoft/copilot-sdk` and `@github/copilot-sdk` to that copy. `@microsoft` is the current name, so the extension imports that. Checked live by Adam on 2026-12-04 in GitHub Copilot app 1.5.0 with `scripts/copilot-canvas-check.sh` ([results on #46](https://github.com/adamTrz/agentflows/issues/46#issuecomment-7420308768)).
- Q1, can `open()` return the URL of a server that is already running? Yes. `open` returns `{ url?, title?, status? }` (`CanvasProviderOpenResult`) and the SDK only relays it, so the extension decides the URL; ours returns the running serve's URL, or starts serve when nothing answers on the port. Backed by the types and the app's SDK, and by the 2026-12-04 live check: its row `Q1: open() returns the URL of a serve that is already running, and the canvas shows it` (`scripts/copilot-canvas-check.sh:321`, run against a serve the wizard starts first) passed, and the app's canvas renders the plain `http://127.0.0.1:<port>` serve page.
- Q2, do canvases show up for sessions started over ACP? No. The runtime offers the canvas tools (`list_canvas_capabilities`, `open_canvas`, `invoke_canvas_action`) only to a connection that opts in as a renderer (`canvases.requestRenderer`, host capability `canvases`), defaults off "so SDK callers that cannot display canvases stay clean"; an ACP client such as T3 Code is not the app's renderer. The app's binary also lists `copilot_app` and `acp` as separate permission surfaces. Inferred from types, and observed in the 2026-12-04 live check: Adam's note on #46 says the T3 (ACP) session's canvas list held only T3's Browser, HTML and Device preview canvases, not Agentflows. (The script's row `Q2: canvases show up for sessions started over ACP` (`scripts/copilot-canvas-check.sh:381`) is worded so that `pass` means they did not show up, so it doesn't back this on its own.) It does not change the design: the extension is for app sessions, and T3 has its own canvas (D2).
- Q3, does a flow launched from a canvas run on our runner or on the Copilot session's agent? On our runner. An action handler is our own in-process closure; `launch_flow` posts to serve's `/api/flows/<id>/runs`, which starts a detached runner whose journal is `<data>/runs/<runId>/run.json`, and never calls the session. Backed by the design and by an end-to-end run against the real serve (morning-digest sim, answered through `answer_human`), and in the 2026-12-04 live check, where the sim run's journal landed in `.sandbox/home/runs` and the Human node was answered the same way.
- Limit: launches use the Flows runner, on real agents by default (`mode: "runner"`, #63) or scripted ones with `mode: "sim"`; cancel is serve's one cancel route for both. One serve per port serves every session, started in the first session's folder. The 2026-12-04 live check also launched a real-agent run from the canvas and cancelled it (#63).
- Known issue, open as of the 2026-12-04 live check: a second extension copy from the repo's worktree loads without config and fails to open its canvas (`spawn agentflows ENOENT` on port 4747) ([#78](https://github.com/adamTrz/agentflows/issues/78)).
- Unconfirmed.
