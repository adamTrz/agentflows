# Flows user guide

Flows lets you draw a graph of steps for coding agents and run it. Agents, people, shell commands and conditions are the blocks; their exits are the wires. Runs show live on a canvas. They run on the built-in Flows runner with Claude Code, Copilot or Codex, or in the simulator, which spends no tokens.

1. [Getting started](getting-started.md): install, `agentflows serve`, a first look
2. [A tour of a flow](tour.md): blocks, exits and step settings, on `implement-chain`
3. [Create a new flow](new-flow.md): add blocks, wire them, set prompts and models, save
4. [Readiness and substitutions](readiness.md): `check`, `agents`, and what to run a missing model on
5. [Run a flow](running.md): the Start dialog, the live canvas, Human steps, transcripts, cancel and resume, `babysit-ci`, the Usage page and its history of tokens and cost
6. [Continue a run in another app](continue.md): hand a finished run to T3 Code, Claude or the GitHub Copilot app
7. [Hand off to a flow](hand-off.md): start a run from a Claude Code or Copilot CLI conversation, with a brief of the work so far
8. [Report a problem](report.md): a pre-filled, scrubbed GitHub issue from a run, any page or the CLI
9. [Use Flows in your repo](your-repo.md): `agentflows init`, project flows, sharing a flow and its skills with your team, which layer wins
10. [The Copilot app canvas](copilot-app.md): install the extension, then open, start and answer runs from the GitHub Copilot app's chat
11. [Reference](reference.md): CLI commands, the built-in flows, the data folder, `agents.json`, `substitutions.json`, block types

The screenshots come from `npm run docs:capture`. The recordings and the real Claude run were made by hand. [assets/README.md](assets/README.md) has the details.
