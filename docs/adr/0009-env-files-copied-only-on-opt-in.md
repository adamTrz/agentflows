# Run worktrees get `.env` files only when the project opts in

Status: accepted. Adam, 2026-12-08: "yes, agree" (Chief of staff chat; relayed on [PR #202](https://github.com/adamTrz/agentflows/pull/202#issuecomment-7521950843)).
Replaces: D17.

A run worktree gets the project's `.env` and `.env.local` only when `.agentflows/project.json` sets `"copyEnv": true`. It's off when the file is missing, invalid, or sets anything else. The worktree sweep removes those files only from idle worktrees. Before this, every run worktree got the project's secrets and any agent step there could read them (security audit F6). A fail-closed opt-in keeps them out unless the project needs them, and a live run keeps the files it may still read.

**Considered options**
- Symlinking the files instead of copying them.
- Sweeping the `.env` files of live or recently used worktrees too.

**Consequences**
- A project whose install or build step needs `.env` fails that step until it opts in. `project.json` is a one-way door.
