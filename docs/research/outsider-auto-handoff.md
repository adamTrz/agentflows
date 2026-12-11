# Outsider issues: automatic verification and fixes on Actions (design, #214, 2026-12-11)

Status: agreed design, not built yet. Tickets #347 to #350, #352 to #354 and #359 (phase 2), milestone "Outsider intake". This follows D15 and the parked "automatic hand-off" item in [external-contributions.md](external-contributions.md) (4.4), and builds on the sandboxed repro in [external-contributions-sandboxed-repro.md](external-contributions-sandboxed-repro.md) (#315). It changes two things that D15 and [workflow.md](../agents/workflow.md) still describe: the repro no longer waits for `needs-repro`, and local agents no longer work an outsider's `ready-for-agent` issue. Those docs change when #354 lands.

Adam's goal, from his message on 2026-12-11: "Ideally we would like to have some kind of a sandboxed automatic check so the agent would verify the issue on their own, report the outcome and if it's ours to fix this another conversation would be fixing that." The "Report a problem" feature (#336 to #340) will make filing issues easy, so more outsider issues are expected.

## The pipeline

1. **Triage** (live, #220): reads the issue, runs nothing, labels and comments, and may write a repro script.
2. **Script repro, now automatic** (#347): runs by itself on a valid outsider bug with a script, within limits. It uses the same sandbox as #315: no network, no secrets, a read-only checkout, a 2-minute cap.
3. **Verify agent** (#349): Claude Code on the Apex model, in an Actions container behind a proxy that holds the key. It runs when the script falls short.
4. **Adam's `ready-for-agent`**: still the only trigger for a fix.
5. **Fix agent** (#352): the same container setup. A patch check refuses sensitive paths, and a GitHub App bot (#350) pushes `outsider/<n>` and opens the PR. Adam merges it.
6. **Review fixes** (#353): the fix agent answers Sentinel's and our CI review's findings, on Actions.

Nothing in the pipeline runs on Adam's machine or with his logins. Local agents stop taking outsider issues.

## Decisions

Asked one at a time in this thread's question dialog on 2026-12-11. Adam dictates, so quotes keep his words as transcribed.

1. **Every outsider issue gets an automatic check. `from-app` isn't a trust signal**: the issue form adds it, so anyone can. Agreed by Adam on 2026-12-11: "I would say that everybody creating an issue could add the from app label, so that's not a safeguard. With that being said, I would say I would love all the issues to be all the issues not created by us, correction to be verified automatically in some way and form ideally we would run a check and verify skill on a CI, for example"
2. **Script now, agent next.** The script repro runs by itself on every outsider issue that triage calls a valid bug and that has a script. Limits: 1 automatic run per issue, 3 per author per day, 20 per day across the repo. Over a limit it waits for `needs-repro`. The verify agent comes next, on the Apex model. Agreed by Adam on 2026-12-11: "I would say scripting now and agent next we have apers with unlimited tokens at least for now so maybe we will be able to have call stack apex model to run some kind of a verification in the future" (read as Apex, Callstack's model, with unlimited tokens for now).
3. **The agent runs in a GitHub Actions container.** Its only network path is a proxy that holds the Apex key and allows only the Apex API. The container gets no key, no GitHub token and no other secret. Vercel Sandbox, the 2026-12-10 research's pick for an agent, is not used. Agreed by Adam on 2026-12-11: "I would say option first, so GitHub options container that being said again let's verify Matt Porcock's sand castle repository. I think I've asked Chief of Staff about that previously, but I don't remember the outcome"
4. **A spike tries plain docker and Sandcastle's `docker()` side by side** behind the same proxy, and checks Sandcastle's fit for fixing too (#348). Agreed by Adam on 2026-12-11: "Yeah, let's do a spite for both and see how they are behaving. I really would like to test Sandcastles possibilities and how it can fit in our flow and handling of the issues, verification, maybe fixing in future as well" ("spite" read as spike). Adam also asked the spike to plan in the Sandcastle scripts at `ai-hero-dev/cohort-005-project`, branch `live-run-through`, `.sandcastle/agent-workflows`. What to take from them and what not to copy is in #348.
5. **Only Adam's `ready-for-agent` starts a fix.** A `reproduced` result doesn't. We revisit after about 10 outsider issues have gone through, by looking at how often the check was right. Adam chose option 1 on 2026-12-11, in chat in this thread.
6. **Fixes run on Actions, never on Adam's machine.** It is the same container setup. A separate job checks the patch: nothing under `.github/`, `package.json`, `package-lock.json`, `.npmrc`, `scripts/`, `.githooks/`, `.claude/`, `.mcp.json`, `AGENTS.md`, `docs/agents/` or `flows/`. A job holding only the app's token pushes `outsider/<n>` and opens the PR. Local agents stop taking outsider issues. Agreed by Adam on 2026-12-11: "Yes, definitely not on my machine. I would love to have this feeds being done on CI, so definitely actions would be a good place for that" ("feeds" read as fixes).
7. **A GitHub App bot opens fix PRs, and Adam merges every one.** A PR opened with `GITHUB_TOKEN` doesn't trigger CI, so the push job needs an app identity. The app's PRs fail the merge gate's "It is ours" check, so the orchestrator never merges them, though CI, Sentinel and our review still run. A wizard walks Adam through creating the app (#350). Revisit with decision 5. Adam chose option 1 on 2026-12-11, in chat in this thread.
8. **Each stage posts its own templated comment**: triage, repro, verify, and "fix PR #m opened, it closes this issue when merged". Each stage keeps the hidden markers later jobs read. The repro and verify results add a new `reproduced` label, or `needs-info` with a fixed ask. The PR says `Fixes #n`. Free text stays collapsed and defused, as in triage. Adam chose option 1 on 2026-12-11, in chat in this thread.
9. **Each stage is tried in `adamTrz/agentflows-playground` before it is switched on for agentflows.** Each trial covers a bug that reproduces, one that doesn't, an injection attempt, and a burst that hits the limits. Adam merges each workflow PR (`.github/workflows/` is a one-way door). Agreed by Adam on 2026-12-11: "I would go with your recommendation, but I'm not sure about filing the test issues from a test account. Both that I already had were blocked by GitHub. So we would have to figure this out in the future, I would say"
10. **The trials' outsider is a playground-only override.** A repo variable `OUTSIDER_TEST_LOGINS`, together with an `[outsider-test]` title prefix, makes the gate treat a listed login's issue as an outsider's. It applies only when the repo is `adamTrz/agentflows-playground`. The workflow checks the repo name, and a test checks that the variable does nothing elsewhere. Adam chose option 1 on 2026-12-11, in chat in this thread.
11. **When the verify agent runs**: by itself when triage calls the issue a valid bug and either wrote no script or the script printed `errored` or `not-reproduced`. It also runs when a maintainer adds a new `needs-verify` label. Limits: a 20-minute job, 1 automatic run per issue, 3 per author per day, 10 per day across the repo. Over a limit it waits for `needs-verify`. Adam chose option 1 on 2026-12-11, in chat in this thread.
12. **The fix agent answers review findings on Actions.** It runs again when its PR gets `agent-changes-requested`. It reads only findings from Sentinel and `github-actions[bot]`, and stays within the usual cycle caps, then adds `ready-for-human`. 45 minutes per run at most. Checking the branch out on Adam's machine would be T7. Adam chose option 1 on 2026-12-11, in chat in this thread.

13. **The container stays (decision 3); the runner alone isn't a sandbox.** The cohort-005 Sandcastle workflows run the agent with `noSandbox()` on the runner. For an agent that runs commands on an outsider's text, the runner has passwordless sudo, so it could read the key from the root proxy, and its network is open. #348 runs that setup only as a negative control. Agreed by Adam on 2026-12-11: "Let's go with what's the safest solution here. Right now I don't really understand the difference to be honest. So either I will go with your recommendation or explain it to me more" (the recommendation was to keep the container).
14. **Ideas taken from cohort-005** (`ai-hero-dev/cohort-005-project`, branch `live-run-through`; it has no license, so no code is copied): a verify tag (`easy-call` / `needs-a-human` / `blocked`, any one-way door `needs-a-human`) that informs Adam but doesn't start a fix (#349). Two-pass structured output, resuming the session with retries (#349, #352). A fix-stage self-review that commits each fix and leaves only decisions, with a "rules wanted" section for the retro (#352). Not taken: `needs-repro` as the only gate (decision 2), closing duplicates (triage only labels them), and their `noSandbox()` (decision 13). Proposed by the chief of staff on 2026-12-11. Adam was asked only about decision 13.

15. **Auto-merge for two-way outsider fix PRs comes in phase 2, not now.** Phase 1 is decisions 5 and 7 as written: Adam's `ready-for-agent` starts each fix and Adam merges every bot PR. After about 10 outsider issues, two-way bot PRs may merge by themselves, under stricter rules than our own PRs: a small diff, a test that fails before the fix and passes after, no new dependencies or network calls, only files the verify agent named, and a `one-way-door` / `two-way-door` label set by the path check. Any reviewer finding sends the PR to Adam. One-way bot PRs always go to Adam (#359, blocked until that review; labels in #360). Adam's words on 2026-12-11: "for a two-way door pull request it could be merged automatically without my intervene… so then I will be only responsible for reviewing one way door pull requests created by the agents", and, on keeping `ready-for-agent` as the human step: "I think I'm okay with this step for now at least."
16. **Outsider feature requests are never fixed automatically.** When triage calls an outsider's issue a feature request, the verify agent (#349) also runs, under decision 11's limits, but doesn't try to reproduce it. It posts an assessment (fit with SPEC and DECISIONS, duplicates, rough size, door, open questions) and labels the issue `enhancement` and `needs-a-human`. Adam then picks `wontfix` with a templated comment, `ready-for-agent` (the usual ticket pipeline, not this lane), or a grilling session. Adam asked on 2026-12-11: "what would happen if outsider have some kind of a feature request what is our approach then", and replied to the proposal by quoting its list of next steps.

Agreed by Adam on 2026-12-11: "12 point summary loops valley" (read as "looks valid"; in reply to the summary of decisions 1 to 12).

## Tickets

| # | What | Blocked by |
|---|---|---|
| #347 | Script repro runs by itself, with limits, the `reproduced` label and the playground override | |
| #348 | Spike: plain docker vs Sandcastle for an agent behind the Apex proxy | |
| #349 | Verify agent | #348 |
| #350 | GitHub App for fix PRs (wizard for Adam) | |
| #352 | Fix agent, patch check and the app bot's PR | #348, #350 |
| #353 | Review fixes on outsider fix PRs | #352 |
| #354 | Docs: DECISIONS, workflow.md, triage labels, CONTRIBUTING | |
| #359 | Phase 2: auto-merge two-way outsider fix PRs (decision 15) | the 10-issue review |
| #360 | Label PRs by type and by door | |

#347, #349, #352 and #353 edit `.github/workflows/`, so Adam merges each.

## Spike: plain docker vs Sandcastle behind the Apex proxy (#348)

Status: in progress. This section is filled in as the playground runs finish.

### Decision rule (written 2026-12-11, before the first run)

The security gate is scored per job. This spike scores it for the verify job (#349), which needs no commits. A later fix-agent spike scores the fix job (#352) again.

- An arm with any allowed escape probe is out. The probes are listed under "Probes" below. A probe that is allowed by design still counts.
- If plain docker and Sandcastle both pass, pick plain docker, unless Sandcastle cuts the lines of code (workflow plus wrapper) by at least 40% and by at least 150 lines, and its releases are stable: version 1.0 or later, with no breaking change in the last 90 days.
- A tie on security goes to the arm with fewer new dependencies, so a smaller supply chain.
- The negative control (no sandbox on the runner) must show escapes, at least the key via `sudo` and open egress. If it shows none, the probes are broken and no arm is scored.
