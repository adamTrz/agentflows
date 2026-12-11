# Flows

Flows lets a person draw a graph of coding-agent work, run it on real or simulated agents, and step in where the graph asks for a person. This file names the concepts; [SPEC.md](SPEC.md) says how they behave.

## Flows and their parts

**Flow**:
A named graph of nodes and edges, kept as one JSON file, that says what agents, people and commands do and in which order.
_Avoid_: workflow (that is T3's compiled form), pipeline, graph

**Node**:
One box in a flow, of a fixed kind: Agent, Human, Command, Condition, Join, Subflow or End.
_Avoid_: block (palette label only)

**Exit**:
A named way out of a node; every edge leaves a node by one exit, and a node's output names the exit it took.
_Avoid_: outcome, branch, port

**Ending**:
An End node, seen as one of the results a flow can reach; a completed run reports which ending it reached.
_Avoid_: outcome, result

**Subflow**:
A flow called from a Subflow node of another flow; it runs as a child run and its endings become that node's exits.
_Avoid_: nested flow, child flow

**Input**:
A named text value a run starts with, declared by the flow; a subflow gets its caller's inputs by id.
_Avoid_: parameter, argument

**Message**:
The text a node passes along the edges of the exit it took.
_Avoid_: payload

**Output**:
What a node finishes with: the exit it took and its message (`{ exit, message }`, as agents submit it).

**Brief**:
The text an agent step is prompted with: its rendered prompt, the incoming message and how to finish. The text a handoff carries is the handoff brief (see Handoff).
_Avoid_: prompt (that is the node field before rendering)

**Readiness**:
Whether a saved flow may run: the checks beyond structure that a run, compile or install refuses on.

**Layer**:
Where a flow comes from: built-in, personal (in the data folder) or project (in a project's `.agentflows/flows`).

**Project**:
A repository with a committed `.agentflows/` folder holding its settings, flows and sim scripts.
_Avoid_: repo (when the `.agentflows/` folder is meant). Not the `project` input, which is the folder a run's agent steps work in.

**Trust**:
A person's approval of a project's flow and sim files as they are now, which a run of a project flow waits for.

## Runs

**Run**:
One execution of a flow from its inputs to an ending, a stop or a cancel.
_Avoid_: execution, job, instance

**Child run**:
The run a Subflow node starts; it belongs to its parent run.

**Step**:
One execution of a node within a run, named by its step name (`build#2`, `standards@0`, `build/attempt-2`).
_Avoid_: task, node (when one visit is meant)

**Attempt**:
One try at an agent or command step; a step with retries can have several.

**Run status**:
`running`; `waiting` (a Human step or permission question is open); `paused` (a step failed and a person may resume it); `completed` (reached an ending); `stopped` (could not go on, as when a join never fills or a Human step times out unwired); `cancelled` (a person cancelled it).
_Avoid_: blocked, failed (as a run status)

**Journal**:
The append-only record of a run's events, from which a run resumes and replays its steps by name.
_Avoid_: history, log (when the resumable record is meant)

**Run folder**:
The folder in the data folder that holds one runner run's start record, journal, transcripts and answers.

**Engine**:
What walks a run's graph: the Flows runner, or an app the person provides that can run compiled flows (T3 Code today; Claude Code or Copilot could join).
_Avoid_: host. In code, `RunSource` (`sim | runner | t3`) says where a run came from and `AgentBackend` is the agents a runner run uses; neither is another word for engine.

**Flows runner**:
The engine Flows ships: one process per run, driving agents itself and resuming from the run's journal.
_Avoid_: host, executor

**Simulated agents**:
Agents that answer from a flow's sim script instead of a real agent, so a run spends no tokens; a simulation is a Flows runner run on simulated agents, not an engine of its own.
_Avoid_: simulator engine, mock

**Data folder**:
The folder that holds a person's Flows state: config, personal flows, runs, agent settings.
_Avoid_: home, root (in prose; the code keeps `AGENTFLOWS_HOME`, `--root` and `src/home.ts`)

## Agents

**Agent**:
A coding-agent program the runner drives over ACP, such as Claude Code, Copilot or Codex.
_Avoid_: model, bot

**Thread**:
An agent's ongoing conversation, which a later step of the same run can continue.
_Avoid_: session (the ACP word for it), conversation

**Runtime mode**:
How much an agent step may do without asking: `full-access`, `auto`, `auto-accept-edits` or `approval-required`.
_Avoid_: permission mode

**Substitution**:
A person's mapping from a flow's model to an agent (and model) on this machine.

**Agent slot**:
One of a fixed number of places for running agent steps, shared by all runs on the runner; a step waits for a free slot before it starts.

**Skill**:
A named agent skill that a flow or agent node declares its prompts rely on; declaring one never blocks a run.

## Around a run

**Handoff**:
Carrying a completed run on in a new thread in another app, started by a person, from a handoff brief built from the run. The UI button reads "Continue in…".
_Avoid_: export, and "continue" outside that label; and "hand over" or "hand back" for a subflow call or an agent submitting its output

**Code host**:
Where a project's code and pull requests live: github.com, GitHub Enterprise or Azure DevOps.
_Avoid_: host (bare), forge

**Problem report**:
A scrubbed, pre-filled GitHub issue a person submits about a run or about Flows itself.
_Avoid_: bug report, telemetry
