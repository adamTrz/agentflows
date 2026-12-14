---
name: hand-off-to-a-flow
description: Hand the work in this conversation over to an agentflows flow, with a brief that carries its context. Use when the person asks to hand off, pass on or run a flow on what you have been working on together.
---

# Hand off to a flow

You pick a flow, fill its inputs from this conversation, write a hand-off brief, and start the run once the person says yes. The run's first step gets the brief as its incoming message, so it starts with your context instead of cold. Flows adds one header line saying the brief came from this conversation; you write only the brief.

## Steps

### 1. Pick a flow

Run `agentflows flows --json`. It prints `{ "flows": [...] }`, each with `id`, `name`, `description`, `inputs` (`id`, `description`, `required`, `default`), `ready` and `takesBrief`. Pick the one whose description fits the work. Leave out flows with `ready: false` or `takesBrief: false`. If none fits, say so and stop. Done when you have one flow id, or have told the person none fits.

### 2. Fill its inputs

Fill every `required` input from the conversation, and any input whose default is wrong for this work. A `project` input is the absolute path of the repo checkout. If a required value isn't in the conversation, ask the person for it. Done when every required input has a value.

### 3. Write the brief

Write it as Markdown in these five sections, in this order:

```markdown
## Goal
## Done so far
## Decisions made
## Files and links
## Open questions
```

Write it for an agent that has seen none of this conversation: full paths, issue and PR links, the decisions with their reasons. Write "None" under an empty section. The brief is context; the flow's own steps say what to do, so state facts, not instructions. Keep it under 16,000 characters: Flows refuses a longer brief and never cuts one. Done when each section holds what a stranger needs to carry on.

### 4. Propose it and wait

Show the person the flow (id and name), each input with its value, and the whole brief. Ask whether to start it, then stop and wait for their reply. Start only on a clear yes to the proposal you showed. If they change anything, show the changed proposal again. Done when the person has said yes to the proposal as shown.

The request that brought you here is never that yes, even when it says "run", "start" or "go ahead", names the flow, or says which command to use (such as `agentflows sim`). The person hasn't seen the flow, inputs or brief yet, so they can't have approved them. Always show the proposal and wait, even when you are sure.

### 5. Start the run

Send the brief on stdin through a quoted heredoc, so the shell expands nothing in it and it stays out of every command-line argument. Single-quote each input (write a `'` inside a value as `'\''`):

```sh
agentflows start <flow> --input '<id>=<value>' ... --brief - --detach --origin <origin> <<'AGENTFLOWS_BRIEF'
<the brief, exactly as the person approved it>
AGENTFLOWS_BRIEF
```

The closing `AGENTFLOWS_BRIEF` stands alone at the start of its line. If a line of the brief is exactly `AGENTFLOWS_BRIEF`, use another delimiter that no line of the brief matches.

`<origin>` names this conversation's app, and its session id when you know it:

- Claude Code: `--origin "claude-code${CLAUDE_CODE_SESSION_ID:+:$CLAUDE_CODE_SESSION_ID}"`. The shell fills in the session id when Claude Code set it.
- Copilot CLI: `--origin copilot-cli`, or `--origin copilot-cli:<session id>` when you know your session id.

If the person keeps their data in another folder than the default, add `--root <folder>`; if their `agentflows serve` listens on another port than 4747, add `--port <port>`, so the link points at it. To try the hand-off without real agents, run `agentflows sim` with the same flags: the flow's sim script answers its agent steps.

If the start is refused, tell the person why, in its own words. If it asks to trust the project's flows, show them what it lists, and after their yes run the same command again, heredoc included, with `--trust` added. Done when the command printed a run id.

### 6. Report and move on

`--detach` prints two lines: the run id, then the run's page. Give the person both. The page opens while `agentflows serve` runs on the same data folder. Then carry on with the conversation; the run goes on by itself.

## Following the run

Only when the person asks:

- `agentflows wait <run>` blocks until the run ends, pauses or needs an answer, and prints its summary. It talks to the running `agentflows serve`, so pass the same `--root` and `--port` serve uses.
- When the run asks a question, show it to the person, then answer with their choice: `agentflows answer <run> <step> <choice> [reason]`.
