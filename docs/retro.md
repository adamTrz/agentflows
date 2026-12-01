# Retro: spec

Status: spec, not approved. First step only: a `retro` flow and a Retro button. Signals, a weekly sweep, applying proposals and the trend chart come later.

## Goal

After a run went badly, get concrete proposals for what to change so the next run goes better: flow prompts, the project's AGENTS.md, coding standards or checks. Proposals only; nothing is edited, committed or posted.

## What exists today

- The retro skill (`~/.claude/skills/retro/SKILL.md`) reviews one coding session and lists improvements by severity. It sets `disable-model-invocation: true`, so an agent step cannot call it through the Skill tool; the prompt tells the agent to read the file, as the PR draft step does with pr-body (`flows/implement-chain.flow.json:208`).
- A run's detail (`getDetail` in `src/server/server.ts`) already holds every step's result message, the reasons given at Human steps, each agent step's thread, child runs, retries, and per-agent time, model and context.

## Behavior

1. A run page shows **Retro** when the run is not running or waiting.
2. Clicking it makes the server write the run's detail, children included, to `.runs/retros/<runId>/run.json`, then start the `retro` flow with `{ project, run: <that path> }`. The new run links back like a retry does ("Retro of <run>").
3. The `retro` flow has one agent step and one end:
   - The agent reads the retro skill, then `run.json`, then the files the run touched in `project` and in this repo's `flows/`.
   - It treats Human-step reasons as the strongest evidence, then review rounds, failed verify, timeouts and retries.
   - It writes proposals to `.runs/retros/<runId>/proposals.md` and returns the same text as its message. Each proposal has: target file, the exact change, evidence (step and quote), and the signal it should reduce.
   - Read only: it edits no file outside `.runs/retros/<runId>/`, and runs no git, `gh` or `az` command that writes.
4. The proposals show as the retro run's result, like any end message.

## Changes

- New `flows/retro.flow.json`: input `project` and `run`; one agent node, one end.
- `src/server/server.ts`: `POST /api/runs/:id/retro` writes `run.json` and starts the flow; `retroOf` stored with the retry links (`.runs/retries.json` grows a kind, or a sibling `retros.json`).
- `web/src/App.tsx`, `web/src/api.ts`: the Retro button and the back link.
- Test: a sim run of `retro` against a recorded sim run's detail ends with a proposals message, and the endpoint writes `run.json`.

## Not in scope

Signals that flag runs, the weekly sweep over many runs, applying proposals, the per-flow trend, and retros of retros.

## Open questions (defaults unconfirmed)

1. Agent session transcripts: the default gives only step results and reasons. Whether a T3 agent step's session file can be found from its thread id is not checked; if it can, its path goes into `run.json`.
2. Global rules in `~/.claude` as targets: no, only project files and flow files.
3. Model: the same as the review steps.
4. Should flows in this repo be valid targets while v2 moves flows into the user data folder? Yes, by path, whatever the root is.

Implement it?
