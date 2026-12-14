# Hand off to a flow

You've been working with Claude Code or Copilot CLI in a terminal, and the rest of the work fits a flow: `implement-chain` for an agreed plan, say. The **Hand off to a flow** skill lets the agent start that flow for you, with a brief of what the conversation already settled, so the run doesn't start cold.

It is the reverse of [Continue in…](continue.md), which carries a finished run into a new conversation.

## What the agent does

1. Lists the flows with `agentflows flows --json` and picks the one that fits the work.
2. Fills the flow's inputs from the conversation, and asks you for any required one it can't find.
3. Writes the brief in five sections: **Goal**, **Done so far**, **Decisions made**, **Files and links**, **Open questions**.
4. Shows you the flow, its inputs and the whole brief, and waits. Nothing starts until you say yes to that proposal: asking it to run or start a flow isn't the yes, since you haven't seen the proposal yet.
5. Starts the run with `agentflows start <flow> --brief - --detach --origin <app>[:<session id>]`, the brief on stdin.
6. Gives you the run id and its page, and the conversation carries on while the run goes.

Ask it to follow the run when you want: it waits with `agentflows wait <run>` and passes your answers to the run's questions with `agentflows answer`.

The run's first step gets the brief as its incoming message, after one line Flows adds: "Hand-off brief from a Claude Code conversation, approved by the person who started this run." The run page shows **Started from a Claude Code conversation** and the brief in a collapsed block. With Claude Code, the agent also records its session id.

The brief never goes into a command-line argument, so it isn't in the process list. Flows refuses an empty brief and one over 16,000 characters, and never cuts one.

## Install the skill

The skill ships in the npm package, in `skills/hand-off-to-a-flow`. Copy it into each CLI's personal skills folder:

```sh
skill="$(npm root -g)/agentflows-studio/skills/hand-off-to-a-flow"

# Claude Code
mkdir -p ~/.claude/skills && cp -R "$skill" ~/.claude/skills/

# Copilot CLI
mkdir -p ~/.copilot/skills && cp -R "$skill" ~/.copilot/skills/
```

From a checkout of this repo, set `skill` to the checkout's `skills/hand-off-to-a-flow` instead. Copy it again after you update agentflows.

- **Claude Code** picks up a new skill in `~/.claude/skills` in the running session, once that folder exists; if you just created it, start a new session. Check it with `/skills`.
- **Copilot CLI** loads it in a new session, or after `/skills reload`. Check it with `/skills info hand-off-to-a-flow`.

To share it with everyone on a repo instead, copy it into the repo's `.claude/skills/` (both CLIs read it) and commit it.

## Use it

Ask the agent to hand the work off: "hand this off to a flow", or name one, "run implement-chain on this". Read what it proposes before you say yes: the flow's steps run with the brief as their context, and any input it filled in, such as the project folder, decides where they work.

To try a hand-off without real agents, ask for a sim run: `agentflows sim` takes the same flags and answers the agent steps from the flow's sim script.

The page link opens while `agentflows serve` runs on the same data folder. If you keep your data somewhere other than `~/.agentflows`, or serve listens on another port than 4747, tell the agent the `--root` or `--port` to use.

A flow with an input named `message` takes no brief, and `agentflows flows` marks it. A project flow you haven't trusted yet stops the start; the agent shows you what to trust and passes `--trust` only after you say yes.
