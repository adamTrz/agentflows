# Software factories: takeaways for how we build Flows, and for Flows itself

Status: research, 2026-12-03. Nothing here is decided. Adam picks proposals from section 5 before any ticket is filed.

## Sources

- **PDF**: `Factories.pdf`, "Software Factories for Real Engineers: complete recap, recipe, and Matt's real setup". It is 40 A4 pages, of which 1–30 have content and 31–40 are blank. Its author summarised the aihero.dev course lessons "in my own words; I did not watch the videos" and cloned `mattpocock/sandcastle` at v0.14.0 (p. 30). It is a **secondary source**, so treat its claims about the course as one person's reading. Page numbers below are PDF pages; `§n` is the PDF's own section number.
- **Brief**: `FACTORY-BRIEF.md`, a template brief for a Wayfinder map whose destination is a factory spec.
- **Glossary**: `GLOSSARY.md`, the factory vocabulary.
- **Repo**: this worktree at `288961f` (main), plus open issues and PRs on adamTrz/agentflows.

Text was taken from the PDF with OCR. A few lines at page bottoms came out garbled (p. 1, 4, 15, 17), and I don't quote any of them.

---

## 1. The factory model in brief

The whole model fits in one sentence. Label-triggered **tasks** run on disposable **runners** through the **pipeline** Explore → Approve → Implement → Review → Merge. Three **brakes** (automated checks, automated review, human review) come before any **accelerator**, and every step moves from HITL to AFK one at a time, as trust is earned (p. 1, §4 p. 9–12, §7 p. 15).

The brief asked for each concept to be mapped to the nearest **CONTEXT.md** term. **There is no `CONTEXT.md` in the repo, and no `docs/adr/` either**, although `AGENTS.md` and `docs/agents/domain.md` point at both. The nearest Flows terms below come from `SPEC.md`, `DECISIONS.md`, `docs/v2-agent-agnostic.md` and `docs/agents/workflow.md` instead. Where a word **collides**, the table says so, because those collisions will hurt as soon as Flows runs its own dev loop.

| Factory concept (source) | Nearest Flows term | Fit |
|---|---|---|
| **Task**: a kind of work defined once and run many times (Glossary) | **Flow** (`flows/*.flow.json`) | Good. A flow is a task definition. |
| **Run**: one execution, trigger to finish (Glossary) | **Run** (SPEC 5.7) | Same word, same meaning. Difference: a factory run "never waits for a human", while a Flows run pauses at Human steps. |
| **Runner**: the disposable machine a run executes on (Glossary, p. 12–13) | none. ⚠️ **Collision**: "Flows runner" (`src/runner/`) is our local *engine* process. | Rename one of them (proposal 5). |
| **Sandbox**: isolation inside a runner (Glossary) | the per-run **worktree** (`AGENTFLOWS_WORKTREES`) | Good. ⚠️ `.sandbox/home` is a data folder, not isolation. |
| **Orchestrator**: receives triggers, starts runs, keeps records (Glossary, p. 12) | **Engine** (T3 Workflows or the Flows runner) plus the **Flows server** | Partial: there are no triggers (see below). ⚠️ "Orchestrator" also names our Chief-of-staff *thread*. |
| **Harness**: the agent program, swappable in one place (p. 13) | **Agent** / `AgentBackend`, `agents.json`, model substitution (D-v2-1, #38) | Good, and further along than Sandcastle (ACP covers any agent). |
| **Trigger** (Glossary) | none | Runs start only from the editor or the CLI. |
| **Label** as a state machine (p. 22, p. 27) | the `agent-*` PR labels in `agent-review.yml` | Exists for CI review only. |
| **Explore** + **verdict** (`easy-call` / `needs-a-human` / `blocked`) (p. 11, p. 21–22) | the `triage` node of `ticket-to-fix` and its **exits**, and the triage labels `ready-for-agent` / `ready-for-human` / `needs-info` | Good. A verdict is an agent node exit. |
| **Implement** → **draft PR** (p. 22) | `implement-chain` → "Draft PR text" | Partial: D8 stops at text, with no commit or PR. |
| **Automated review**, two-axis (p. 8, p. 23) | `two-axis-review` (Standards + Spec, with claim checkers on a second model, D7) | Good. The claim checkers go beyond the course. |
| **Rework** (Glossary) | the review-findings wire back to `build` in `implement-chain` | Good. |
| **Circuit breaker**: a few tries, then a human (Glossary, p. 12) | `condition` with `fromVisit` → `stuck` Human step; CI review cap of 3 rounds (D12) | Good. |
| **Plan (structured output)** + **apply step** (p. 22, p. 27 item 3) | `returns {exit, message}` via `submit_output`; `command` nodes | Partial: the output has no schema beyond exit + message. |
| **Concurrency group**: stops two runs doing the same work (p. 22–23) | none. `--key editor-${Date.now()}` (`src/server/server.ts:568`) is unique per start. | Missing. |
| **Throttle** / **trust ladder** (p. 12) | agent concurrency limit, default 3 (D-v2-3 item 7) | Partial: it caps agents, not starts. |
| **Observability platform** (p. 12–13) | the run canvas, `log.jsonl`, usage and transcript (#40) | Good enough; the course calls this "-ish" too. |
| **HITL / AFK** (Glossary) | **Human step** (`ask`) / everything else | Good. |
| **Retro** (p. 8–10) | `docs/retro.md` (spec, not built) | Planned. |
| **Ratchet**, **exception list** (p. 14, p. 23–24) | none | Missing. The repo has no linter at all. |
| **Decompose** / **implement-spec night shift** / **frontier** / **integration branch** (p. 15, p. 25) | `investigate-and-decide` writes `plan.md`; no frontier | Missing. |
| **Fix task** (Glossary) | none | Missing. |
| **Merge Danger**: door + blast radius (p. 7–8) | the `/pr` body section (workflow.md step 4) | Written, but **nothing reads it**. |
| **Steering file** (Glossary) | `AGENTS.md`, `CODING_STANDARDS.md` (8 lines), `docs/agents/*.md` | Exists; the standards file is thin. |
| **Ticket tracker** / **git host** | GitHub Issues / GitHub (`docs/agents/issue-tracker.md`, `.agentflows/project.json`) | Good. |
| **Ticket source** (Glossary) | none (only Adam and agents file tickets) | Not needed yet. |
| **Agent identity** (p. 13) | `GITHUB_TOKEN` in CI on purpose, so label edits can't loop (`agent-review.yml` header) | A deliberate choice; see section 4. |
| **Data source** / **feedback loop** (p. 10–11) | `command` nodes (Verify), `verify-ticket`'s device pass | Partial. |

Three more collisions to settle in a glossary: "**workflow**" (the glossary's avoided word, but also a compiled T3 workflow and a GitHub workflow file), "**review**" (automated or human, always qualify it) and "**session**" (an ACP session per agent step, which matches the glossary's meaning).

---

## 2. Gap analysis (A): how we build Flows today

The brief's five questions per task (FACTORY-BRIEF.md, Destination item 3) applied to our current process. Gaps are in bold.

| Task | Trigger | What stops two runs doing the same work? | Where a human re-enters |
|---|---|---|---|
| Implement (agent thread + worktree) | Chief of staff or Scope thread briefs it | **Nothing written down.** workflow.md has no claim step for tickets, only for Wayfinder tickets. | when an agent asks the parent agent |
| CI review (`agent-review.yml`) | the `agent-needs-review` label | `concurrency: agent-review-<PR>`, round markers | `ready-for-human` |
| Merge | the orchestrator thread, after `agent-ready-to-merge` | **The rule lives only in agent memory** (A1) | **none for one-way doors** (A2) |
| Release | the release-please PR | Adam only | always |

### A1. The real process rules live in agent memory, and the repo says the opposite

- The merge rule ("an agent-made PR reviewed by a different agent, with every comment answered, may be merged without Adam"), the release-PR rule and the no-CPU-stress-loops rule are in `~/.claude/.../memory/`. `docs/agents/workflow.md` says the opposite: step 6 says "Adam merges", and the Orchestrator section says "Never merge."
- The course: "A lesson only sticks once written into the codebase (agents are stateless)" (p. 9). It also says to keep AGENTS.md short and pointer-heavy, with the detail in `docs/agents/*.md` (p. 9, p. 25).
- What that costs here: the Apex CI reviewer, Copilot agents and any non-Claude harness never see those memories. A fresh Claude agent that follows the repo also contradicts the actual practice.

### A2. The merge rule is blind to doors

- The course: "review every one-way door; sample two-way doors (e.g. 1 in 10)"; only small two-way PRs with no data migration may skip human review (p. 7–8, §4 2c p. 10, p. 15, office hours p. 18). Our rule lets any agent PR merge once a different agent reviewed it.
- Flows has real one-way doors, where users or open runs build on the format:
  - the `agentflows/v1` flow format;
  - the **step-name contract** (SPEC 3.3): changing it breaks the replay of open T3 runs;
  - the run-folder layout that resume reads (`start.json`, `log.jsonl`, D-v2-3);
  - `.agentflows/project.json`;
  - the npm package name and bin, and CLI flags;
  - `release.yml` and `agent-review.yml`.
- `/pr` already writes a Merge Danger section (door + blast radius), but no step reads it before `agent-ready-to-merge`.

### A3. Silent greens

The course: "Watch for silent greens… confirm the check actually inspects something" (p. 10). The glossary adds "Verify new checks actually fail on a bad input".

- **The CI review skip that reported success.** claude-code-action's workflow-validation skip returned `success` with no conclusion. It is fixed for that one path (`6a231ea`; the `OUTCOME=success && CONCLUSION empty` branch in `agent-review.yml`). Nothing proves the gate logic fails when it should: it is about 80 lines of inline bash in YAML with no test, inline on purpose so that main's copy vouches for it (comment at `LABEL_LIB`).
- **The pre-commit typecheck skips itself in every fresh worktree.** `.githooks/pre-commit` exits 0 when `node_modules/.bin/tsc` is missing. T3 worktrees start without dependencies; this one has none, so this commit skips the typecheck too. `AGENTS.md` still says "Typecheck also runs on pre-commit." CI is the real backstop (`ci.yml` runs `npm run verify`), so the risk is a misleading steering file and a late signal, not bad code on main.

### A4. Agents share one machine with no isolation

- The course's core infrastructure rule is "one agent per disposable runner… limits damage" (p. 1, p. 12–13, §7 p. 15).
- What happened here: on 2026-12-03 a reviewer delegate's busy loops pushed the load above 120 on 14 cores (memory `no-cpu-stress-loops`). #54's flake was seen at load above 100. The git stash stack is shared across worktrees.
- Sandcastle hit the same class of bug: its pre-commit hook has `check-no-partially-staged` because lint-staged's stash "would race across parallel worktrees on the shared `refs/stash`" (p. 24).
- The repo is **public**, so GitHub Actions minutes are free (p. 13, p. 15). Load-sensitive verification can run there instead of on Adam's laptop.

### A5. Flaky timing tests (#54)

- `gone(pid)` in `test/runner.test.ts:181` polls `kill(pid, 0)` 100 times at 20 ms, a wall-clock bound. The course's remedy is a seam with an adapter, such as a fake clock or an event to wait on (p. 17–18, Glossary "Seam / adapter"). #54 already proposes waiting for the journal's `group_ended` event.
- CI runs only `ubuntu-latest`, while Adam's machine and the runner's process-group code paths are darwin. Sandcastle runs "separate Windows and macOS jobs" (p. 24).

### A6. Wizards have no feedback loop

- Four fixes to the release wizard were each found only when Adam ran it: `a9cc2be` (2FA mode), `1038799` (npm stderr), `0f74945` (another package name) and `c9c113c` (`set -u` aborting on `$APEX_MODEL…`). The wizard has since been removed (`c976e69`), but `scripts/setup-agent-review.sh` and the #44 setup wizard follow the same pattern.
- The course: "build a feedback loop first" (p. 11, `/diagnosing-bugs`), and "every review comment becomes a rule… ideally an automated check" (§4 2d, p. 10). The repo already has the pattern: `test/fake-gh.ts` and `test/fake-t3.ts` stand in for real CLIs in `npm test`. No shell script has a test or shellcheck in CI.
- Using wizards for human-only steps is exactly the course's practice (`wayfinder:task` + `/wizard`, p. 5). Keep it; only the testing is missing.

### A7. Stacked PRs stuck behind one parent (#58 → #59)

- workflow.md says "Stacked PRs are fine: branch from the PR below." It sets no depth limit and doesn't say what to do after a parent squash-merges. A squash merge leaves the child branch carrying the parent's original commits, so the child needs a `rebase --onto`.
- The course has two answers:
  - a pile-up rule: "if the previous PR is still unreviewed, don't open another" (p. 14);
  - deterministic first: try `git merge` or a rebase, and start an agent only on conflict (p. 14 "Morning rebase", p. 23 `agent-update-branch`).
- Sandcastle's daemon passes `FACTORY_BASE` for stacked branches (p. 26), so stacking is a supported case there, not an exception.

### A8. We're about to swap reviewers without evidence

- The plan is to let the CI Apex review replace local reviewer agents. The course says to A/B test model changes "by running both and judging" (p. 12, office hours p. 18).
- Apex is Callstack's model (comment in `agent-review.yml`). We have no data on how its findings compare with the local `/code-review` with claim checking (D7).
- Two gaps open when the local reviewers go:
  - PRs that edit `agent-review.yml` can't be CI-reviewed (D12 Limit, workflow.md Limits), so they would have no reviewer at all.
  - The CI prompt doesn't ask for "rules wanted but couldn't find" (p. 10, p. 16). That list is the cheapest input for growing `CODING_STANDARDS.md`, which today has 8 lines, all about UI. On runner, process and test code the Standards axis is mostly judgement.
- One thing I would keep: the course's reviewer *fixes* what it finds (p. 8), while ours only comments, and the author agent fixes. With no human between the two agents, comment-only costs round trips but keeps the reviewer read-only (`contents: read`). That is the course's own privilege split (p. 21–22), so I'd keep it.

### A9. Smaller gaps

- **Duplicate work.** Nothing stops two threads taking the same ticket. Sandcastle refuses to implement when an open PR already "closes #N" (p. 22). There is no incident yet, so this is a one-line rule, not a project.
- **Untrusted input.** The repo is public, and the CI reviewer reads issue bodies as its spec (`gh issue view`). The course quarantines that text in files and tags (p. 25). The blast radius is small, because the reviewer's tools are limited to reading and inline comments. Note it; don't build anything for it.

---

## 3. Gap analysis (B): Flows developing Flows

### What Flows already has

In factory terms, Flows has most of a factory, minus triggers:

- a durable orchestrator: T3 Workflows or the Flows runner, journaled and restart-safe (D2, D-v2-3);
- implement (`implement-chain`) and two-axis automated review (`two-axis-review`), with claim checkers on a second model;
- explore with verdicts (`ticket-to-fix` triage exits) and HITL steps;
- a circuit breaker (`fromVisit` conditions);
- a throttle (the agent semaphore);
- a one-place harness swap (`agents.json`, #38);
- a run canvas for observability.

The Sandcastle build needs GitHub Actions YAML for all of that, and its run memory is labels only.

### What it lacks

**B1. Triggers.** Every run starts from the editor or the CLI. Even `morning-digest` is started by hand.

- A factory needs a label, PR or clock trigger (Glossary "Trigger"; p. 11 Stage 5; p. 14 tasks).
- The cheapest version is in the Flows server. It already polls every 30 s for runs it isn't watching (SPEC 5.7), and it could also poll for issues that carry a configured label.
- Throttle it the way the course says: one open run per flow at first, and never one run per event, with a buffer in between (p. 14, slow-query monitor; FACTORY-BRIEF.md Destination item 6).
- `src/runner/host.ts:254` accepts T3 `workflow()` options called `triggers` and `concurrency`, which Flows never sets. If T3 already has triggers, use them. See Open questions.
- No ticket covers this.

**B2. One run per ticket.** `--key editor-${Date.now()}` (`src/server/server.ts:568`) means a ticket can have any number of open runs.

- Use the ticket as the key (`ticket-<n>`), and have the Flows runner refuse a second open run with the same key. This is the course's concurrency group (p. 22–23). It costs little, and B1 depends on it.

**B3. Structured output with a deterministic apply step.**

- This is the most copyable pattern in the repo study: "Make agents emit JSON and let scripts apply it" (p. 27 item 3). The agent job holds no token, and a separate step validates the plan and applies a fixed set of effects (p. 21–22).
- Flows agent nodes return only `{exit, message}`, and the "read only" promise in every review prompt is enforced by the prompt alone (SPEC 8, 9). The PDF puts it bluntly: "the token is not a wall" (p. 13, p. 25).
- What Flows needs:
  - an optional JSON schema on an agent node's output, which T3's `returns` and our `submit_output` already enforce for the exit and message;
  - a `command` node that applies the validated output;
  - review and verify nodes defaulting to `approval-required` (SPEC 9 already asks for this).

**B4. The last mile: commit, PR, request review.**

- D8 stops `implement-chain` at "Approved to ship", and memory limits flow writes to `adamTrz/agentflows-playground`. To run its own dev loop, Flows needs a ship subflow after that Human step, made only of `command` nodes:
  1. commit;
  2. push;
  3. write the `/pr` body;
  4. `gh pr create` with `Closes #n`;
  5. add `agent-needs-review`.
- Our CI review loop already takes over from there.
- This reverses D8 for one repo and needs Adam's explicit decision (see Open questions). It depends on #45, so the `pr` skill ships with the flow instead of the `~/.claude/skills/pr-body` fallback.

**B5. Bootstrap safety: never run the factory from the checkout it edits.**

- Sandcastle is "both the library and the first project it builds itself with" (p. 19), but its runs are disposable Actions VMs built from main.
- Our server is long-lived (`npm run serve` from a checkout). The flow snapshot (D-v2-3 item 3) protects an open run's *flow*, but nothing protects the runner and interpreter *code*.
- Rule: self-hosted runs use a released package (`npx agentflows-studio@<version>`) with its own data folder. The code under change runs only in sims and tests. This mirrors the release rule: Adam cuts releases, so Adam also decides which factory version runs.

**B6. Headless runs for CI.**

- Once #24 and #27 land (PRs #58 and #59: runner on real agents without T3), `agentflows start` can run on a GitHub Actions VM. That gives Flows the course's disposable runner for free on a public repo, and it addresses A4.
- One catch: a Human step on a CI VM has nobody to answer it. Wire its `timeout` exit (SPEC 5.6) to a `command` that labels the ticket `ready-for-human` and posts the run URL. That is the glossary's "a run never waits for a human". It needs no new feature, only a convention, plus a readiness warning for an unwired Human timeout in headless flows.
- #28 (live proof with only Claude and only Copilot) must pass first.

**B7. Retro as a flow.** `docs/retro.md` is fully specced. The course's version also takes PR review comments and run URLs as evidence (p. 10 2d, p. 16). Add our PR review threads (the same GraphQL query as in workflow.md) to its input. It serves both (A) and (B), and no ticket covers it.

**Later, not v1**:

- batch explore across tickets (p. 21): we have no external ticket source;
- a ratchet (p. 23–24): there is no linter to ratchet;
- implement-spec with a frontier (p. 15, p. 25): wait for B1–B4;
- stats across runs (cost and success rate per flow, p. 13): #40 adds per-run cost first.

### Existing tickets on the path

- **Runner on real agents:** #24 and #27 (PRs #58 and #59). This is the precondition for B6.
- **Model readiness:** #25, #38 and #39 (models and readiness).
- **Live proof:** #28. This is the trust gate for any AFK self-hosting.
- **Skills shipped with flows:** #45. Needed by B4.
- **Runner run visibility:** #40 (the canvas for runner runs, cost). This is observability.
- **Timing flake:** #54. This is A5.

---

## 4. Things we should deliberately NOT adopt

1. **A parallel GitHub Actions factory (the Sandcastle shape) for implement.** Flows *is* our orchestrator product. Five `agent-*.yml` workflows would duplicate it and bring the "workflows run from main" trap with them (p. 13), which already bit us in D12. Dogfood Flows (B1–B6) instead. The one CI agent we have, the review, stays.
2. **An agent identity (PAT or App) just to auto-chain labels.** `agent-review.yml` uses `GITHUB_TOKEN` *because* its label edits can't trigger workflows, so the review can't loop on itself. The author agent re-requests review, and that is the hand-off. Add a PAT only when a flow must trigger CI.
3. **Climbing the trust ladder** (p. 12: 6–10, 10–25 agents…). The runner is Adam's laptop, and the load has already passed 100. Keep the default of 3 agents until runs leave the machine (B6).
4. **An agent-owned glossary.** The course is explicit: "No… fastest way to a dumpster fire" (p. 4). Write `CONTEXT.md` with Adam in a grilling session, not by having an agent dump SPEC.md terms into it.
5. **Banning code comments and avoiding human docs** (office hours, p. 18). The comments in `agent-review.yml` record constraints you can't recover from the code (the app-token check, the gateway headers). And Flows is a product with users, so README and SPEC stay.
6. **Mutation testing, Biome and TS7 swaps, file-size caps** (p. 10). They're good ideas, but the problem they solve hasn't shown up here. Measure the pre-commit time first (Open questions).
7. **A tracing platform such as Langfuse** (p. 12–13). The run canvas, `log.jsonl` and Actions logs are enough. A deliberate "none" is allowed (FACTORY-BRIEF.md Destination item 2).
8. **Running the full FACTORY-BRIEF.md Wayfinder map now.** Its destination is a slot-by-slot factory spec, which assumes we are buying an orchestrator. We are building one. Borrow its five questions per task and its "what stops a duplicate" question as a checklist for B1–B4, and skip the 18 seed tickets.
9. **Auto-merging the release PR, ever.** npm publish is a one-way door: an unpublish is limited, and the version number is burned. That is consistent with the door policy in A2, so keep it Adam-only.

---

## 5. Ranked proposals

| # | Proposal | Value | Effort | For | Depends on | Draft ticket title |
|---|---|---|---|---|---|---|
| 1 | Move the merge rule, the release-PR rule, the no-stress-loop rule (cap ncpu/2, timeout, trap) and a ticket-claim rule into `docs/agents/workflow.md`; delete the "Adam merges" / "Never merge" contradiction. Note in AGENTS.md that the hook skips without deps (A1, A3, A4, A9). | High: every agent and harness, including Apex, then follows the actual process. | S | A | none | `docs(agents): move the merge, release and machine-safety rules from agent memory into workflow.md` |
| 2 | Door-aware merge gate: list Flows' one-way doors in workflow.md; the orchestrator sets `agent-ready-to-merge` only when Merge Danger says two-way, otherwise `ready-for-human`. Adam samples about 1 in 10 two-way merges (A2). | High: today the one unguarded path to breaking users or open runs. | S | A, later B | 1 | `workflow: send one-way-door PRs to ready-for-human, read from the Merge Danger section` |
| 3 | Before retiring local reviewers: shadow-run Apex and a local `/code-review` on the next ~10 PRs and compare the findings each author fixed or declined. Add "rules wanted but not found" to the CI summary. Keep a local reviewer for PRs that touch `agent-review.yml` and for one-way doors (A8). | High: it is time-sensitive, because the switch is imminent. | M | A | none | `agent-review: shadow Apex against local /code-review on 10 PRs before retiring local reviewers` |
| 4 | Scripts and wizards get a feedback loop: a stub-PATH test in `npm test` (the `fake-gh.ts` pattern) for each `scripts/*.sh` path that writes, shellcheck in CI, and a `--dry-run` flag (A6). | Med-high: it stops the "found when Adam ran it" class of bug. | S–M | A | none | `test: run setup scripts against stub CLIs and shellcheck them in CI` |
| 5 | `CONTEXT.md` via a grilling session with Adam: settle runner / engine / orchestrator / sandbox / workflow / review; add only the terms we need (section 1). | Med: cheap now, and costly once B work names things. | S | both | none | `docs: CONTEXT.md glossary that settles runner, engine, orchestrator and sandbox` |
| 6 | Fix #54 by waiting on journal events instead of 2 s of polling; add a `macos-latest` CI job for `test/runner.test.ts` (A5). | Med: it ends flaky verifies and covers the platform the runner ships on. | M | A, B | #54 | (existing #54) + `ci: run runner tests on macOS` |
| 7 | Stacking rules plus a deterministic restack: max stack depth 2; no child before the parent passes agent review; a script that, after a parent squash-merges, rebases the child onto `main` with `rebase --onto` and retargets it, starting an agent only on conflict (A7). | Med: it unblocks the #58/#59 shape for good. | S–M | A | 1 | `scripts: restack a child PR onto main after its parent squash-merges` |
| 8 | Build the retro flow from `docs/retro.md` and add PR review threads to its input; run it after each merged PR batch (B7). | Med: compounding, the "never leave the same comment twice" loop. | M | both | 3 (for the "rules wanted" input) | `feat(flows): retro flow fed by run detail and PR review threads` |
| 9 | One run per ticket, then a label trigger: run key `ticket-<n>` with the runner refusing a duplicate open run; the server starts `ticket-to-fix` for issues labelled `ready-for-agent`, with at most one open triggered run (B1, B2). | High for (B), but only after the runner is trusted. | M–L | B | #24, #27, #28; the T3 `triggers` question | `feat(server): start a flow when an issue gets a label, one open run per ticket` |
| 10 | Ship subflow plus schema'd agent output: after "Approved to ship", `command` nodes commit, push, open the PR with the `/pr` body and request agent review; agent nodes may declare an output schema the next `command` applies (B3, B4, B5). | High for (B): this is self-hosting. | M | B | Adam reverses D8 and the playground-only rule for agentflows; #45; 2 | `feat(flows): ship subflow that opens the PR and requests agent review after approval` |

My read: proposals 1–4 cost about two days in total and remove most of the failures we've actually seen. Proposals 9 and 10 are the self-hosting path, and they should wait for #28.

---

## Open questions

1. **T3's `triggers`, `concurrency` and `onEnd` workflow options** (named in `src/runner/host.ts:254`). What do they do? If T3 has label or clock triggers, B1 may be mostly wiring. I haven't checked this against T3's source.
2. **The semantics of T3's `--key`.** Does a repeated key refuse, join or start a new run? B2 depends on the answer.
3. **Self-hosting writes.** Should flows ever write to `adamTrz/agentflows`? Memory limits them to the playground, and D8 limits them to drafts. This is Adam's call, and it is a one-way door for the project's trust model.
4. **Pre-commit duration.** Not measured: this worktree has no `node_modules`, which is itself the A3 point. The course's budget is about 3 s (p. 10).
5. **Does #54 reproduce on Linux CI**, or only under load on macOS? That decides whether proposal 6 needs the macOS job.
6. **How to score the Apex shadow run** (proposal 3). "Fixed in <sha>" versus declined replies is a proxy. The course gives no metric: "No clean metric per retro change" (p. 18).
7. **What "review on main" means in the PDF.** The door table cell reads "might not need human review (review on main)" (p. 7–8). I read it as reviewing after merge, but the text is cut at the page break.
8. **The sampling rate.** "About 1 in 10" for two-way doors appears as an example in the PDF (p. 10, p. 18), not as a rule. Adam should pick a rate.
