# Progressive disclosure for agent instruction files: research

**Question.** Every agent working on this repo should start with only the instructions it needs. When it needs more, it should know which file holds them and when to read it, without loading that file up front. For example, the before-and-after screenshot rule (#446) matters only to an agent opening a PR that changes the web app. It doesn't matter to one doing research or implementation.

**Constraint.** Keep every rule. This note is about where rules live and when they load. It doesn't remove any.

**Answer.** Today one line in `AGENTS.md` sends every agent that starts a ticket or opens a PR to read all of `docs/agents/workflow.md`: about 11,900 tokens, of which a given role needs 10–40%. The fix is to split by role and step:

- keep a short core in `AGENTS.md`;
- move `workflow.md`'s sections into per-step files, each behind one pointer line that says when to read it;
- move the screenshot procedure into its own short doc, behind one line in the PR file;
- have orchestrator briefs name the files a role needs.

That brings the start-of-task load from about 12,300–15,800 tokens to 800–3,000 for every role but the merger and the orchestrator, which need about 3,500 and 6,800 (section 4).

Sources: this repo at `main` (`1ca5830`), and the vendors' docs, cited inline. Read only: nothing was built or run, and no file other than this one changed.

Token counts here are estimates: characters ÷ 4. Shell and `jq` blocks tokenize worse than prose, so the real counts for `workflow.md` are likely somewhat higher. The comparisons hold either way.

## 1. How the three agent CLIs load instructions

Flows runs agents through Claude Code, Codex and Copilot CLI. They agree on the main point: in a main session the instruction file at the repo root is always in context, and anything it only names by path loads only when the agent decides to read it. They differ on nested files and on skills.

### 1.1 Claude Code

**CLAUDE.md and AGENTS.md.**
- At launch, Claude Code loads `CLAUDE.md` and `CLAUDE.local.md` "from your current working directory and the directories above it", plus the user-level and managed files ([memory](https://code.claude.com/docs/en/memory.md#how-claude-md-files-load), [features overview](https://code.claude.com/docs/en/features-overview.md)).
- A `CLAUDE.md` in a subdirectory loads "once Claude reads, writes, or edits another file in that subdirectory", not at launch ([memory](https://code.claude.com/docs/en/memory.md#how-claude-md-files-load)).
- Claude Code "can read `AGENTS.md` as your project instructions", but only "when you have no `CLAUDE.md` in your working directory or above it", unless the Project instructions setting is `claude-md-and-agents-md`. Otherwise `@AGENTS.md` in a `CLAUDE.md` imports it. This is version-gated (v2.1.277 and later) ([memory, AGENTS.md](https://code.claude.com/docs/en/memory.md#agents-md)). This repo has no `CLAUDE.md`, so a current Claude Code reads `AGENTS.md` directly.
- The content arrives "as a user message after the system prompt" ([memory, troubleshooting](https://code.claude.com/docs/en/memory.md)).

**`@` imports load eagerly.** "Imported files are expanded and loaded into context alongside the CLAUDE.md that references them", up to four hops deep. They "help you organize a long file but don't reduce its context cost" ([memory, imports](https://code.claude.com/docs/en/memory.md#import-additional-files)). So `@docs/agents/workflow.md` would make things worse: it would load the whole file for every agent, every session. A pointer must be a plain path, which loads only when the agent reads it. Paths in backticks or code blocks are never parsed as imports.

**Path-scoped rules.** `.claude/rules/*.md` files with `paths:` frontmatter "only load into context when Claude works with matching files". Rules without `paths:` load at launch like `CLAUDE.md` ([memory, rules](https://code.claude.com/docs/en/memory.md#path-specific-rules)). They trigger on files touched, not on the task, so they suit "editing `web/`" but not "opening a PR". They are also Claude-only.

**Skills.** "Skill descriptions are loaded into context so Claude knows what's available, but full skill content only loads when invoked", and "unlike CLAUDE.md content, a skill's body loads only when it's used" ([skills](https://code.claude.com/docs/en/skills.md)).
- The description plus `when_to_use` is cut at 1,536 characters in the listing.
- Project skills live in `.claude/skills/<name>/SKILL.md`.
- Bundled scripts are "executed, not loaded".
- `disable-model-invocation: true` takes a skill out of the agent's reach, so only a person can invoke it.
- Once invoked, the body stays in context for the rest of the session.

The cost table puts skills at "Low (descriptions every request)" and CLAUDE.md at "every request" ([features overview, context cost](https://code.claude.com/docs/en/features-overview.md#context-cost-by-feature)).

**Subagents.**
- "Each subagent starts with a fresh, isolated context window". It doesn't see the parent's conversation, skills or files read. It does get "every level of the CLAUDE.md hierarchy the main conversation loads", git status and any skills listed in its `skills:` field, injected in full ([sub-agents](https://code.claude.com/docs/en/sub-agents.md#what-loads-at-startup)).
- `omitClaudeMd: true` starts one without CLAUDE.md. The built-in Explore and Plan agents skip it.
- The parent sees each subagent's description, and the docs say to "keep them short" and move detail into the system prompt, "which only loads when that subagent runs" (same page).

So a delegate's start-of-task load is the root instruction file, plus its brief, plus whatever the brief or that file tells it to read.

**Guidance and measurement.**
- "Target under 200 lines per CLAUDE.md file. Longer files consume more context and reduce adherence." A warning starts at 40,000 characters per file ([memory](https://code.claude.com/docs/en/memory.md)).
- The overview says: "Keep CLAUDE.md under 200 lines. Move reference material to skills, which load on demand." ([features overview](https://code.claude.com/docs/en/features-overview.md)).
- Best practices: "every line in it takes a little of Claude's attention on every task, whether it's relevant or not" ([best practices](https://code.claude.com/docs/en/best-practices.md)).
- `/context` gives a live breakdown by category, including which CLAUDE.md files loaded ([context window](https://code.claude.com/docs/en/context-window.md#check-your-own-session)).
- The project-root file is re-read after `/compact`. Nested files and path rules load again on demand (same page).

**Headless and SDK.** `claude -p` "discovers and loads them as an interactive session would" unless `--bare` is set ([headless](https://code.claude.com/docs/en/headless.md#start-faster-with-bare-mode)). The Agent SDK's `query()` reads CLAUDE.md and `.claude/` skills when `settingSources` is left out ([SDK, Claude Code features](https://code.claude.com/docs/en/agent-sdk/claude-code-features.md)). So flow steps that run Claude get the target repo's instruction files too.

### 1.2 Codex and Copilot CLI

OpenAI now serves the Codex docs from `learn.chatgpt.com/docs` (the `developers.openai.com/codex` links redirect there). Where the docs are silent, the claims below come from the Codex source at `982d987b` or the Copilot CLI changelog at `ec33a302`, and say so.

**Codex: AGENTS.md** ([AGENTS.md guide](https://learn.chatgpt.com/docs/agent-configuration/agents-md)).
- Codex reads a global `AGENTS.md` (or `AGENTS.override.md`) from `~/.codex`.
- For the project, "starting at the project root (typically the Git root), Codex walks down to your current working directory", taking "at most one file per directory".
- Codex "concatenates files from the root down", so "files closer to your current directory override earlier guidance".
- It "rebuilds the instruction chain on every run", and "stops searching once it reaches your current directory". Neither the docs nor the loader ([`agents_md.rs`](https://github.com/openai/codex/blob/982d987bbb76b2a5a66a4c9574657c63c1b9649d/codex-rs/core/src/agents_md.rs)) shows a file below the working directory being read later in a session. Not stated outright.
- The combined size stops at `project_doc_max_bytes`, "32 KiB by default". Past it, the loader cuts the file that crosses the cap and skips the rest, with a warning (source only). `workflow.md` alone is 47 KB, so inlining it into `AGENTS.md` would also get it cut off in Codex.

**Codex: skills** ([skills](https://learn.chatgpt.com/docs/build-skills)).
- "Skills use progressive disclosure. ChatGPT and Codex start with a list of available skills and read the full SKILL.md instructions when they select one."
- "Starting in version 0.176.0, Codex CLI omits skill descriptions from the model's initial skill list by default": "the default list includes only names and locations", to "prevent unrelated descriptions from triggering a skill". Setting `omit_skill_descriptions = false` under `[features]` puts the descriptions back.
- It scans "`.agents/skills` in every directory from your current working directory up to the repository root", plus `$HOME/.agents/skills`. It doesn't read `.claude/skills`.
- "By default, Codex uses up to 2% of the model's context window for all skill names and locations combined." Descriptions, when included, count toward the same limit. Past it, "Codex shortens any descriptions first", then "omits some skills and shows a warning".
- A skill is invoked explicitly (`$` or `/skills`) or implicitly: "By default, the model can select a skill when its name matches your task."

**Codex: subagents.** Custom agents are TOML files under `.codex/agents/`, with `name`, `description` and `developer_instructions`. "Skills inherit from the parent" ([subagents](https://learn.chatgpt.com/docs/agent-configuration/subagents.md)). The docs don't say whether a subagent loads AGENTS.md.

**Copilot CLI: instruction files** ([custom instructions](https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-custom-instructions)).
- "Copilot CLI discovers repository and agent instruction files in the standard locations: the repository root, the current working directory, intermediate directories between them, and any directories nested in the path of a file it is working on."
- It reads `AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, `.github/copilot-instructions.md` and `.github/instructions/**/*.instructions.md`, and "combines their instructions" with no general precedence.
- Path-specific files "are included only when their `applyTo` value matches a file that Copilot CLI is working with". Since 1.0.100 they are "applied automatically when the agent reads or edits a matching file". Since 1.0.26 they are listed "in a table instead of inlining full content, reducing context window usage" ([changelog](https://github.com/github/copilot-cli/blob/ec33a3025ed18084949a1efb16dd63517bec88be/changelog.md)).
- When exactly a nested `AGENTS.md` loads isn't documented.

**Copilot CLI: skills** ([skills](https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-skills)).
- Project skills live in "a `.github/skills`, `.claude/skills`, or `.agents/skills` directory".
- "Copilot will decide when to use your skills based on your prompt and the skill's description". Then "the `SKILL.md` file will be injected in the agent's context". `/skill-name` invokes one explicitly.
- The docs draw the same line this note does: custom instructions are for "simple instructions relevant to almost every task", and skills are for "more detailed instructions that Copilot should only access when relevant".
- Descriptions have a prompt budget (`SKILL_CHAR_BUDGET`, changelog 1.0.123). Its default isn't documented.

**Copilot CLI: custom agents** ([custom agents](https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/create-custom-agents-for-cli)).
- Custom agents live in `.github/agents/`. Delegated work runs in "a subagent with its own context window".
- Such a subagent "does not follow your repository's custom instructions by default", unless `include-custom-instructions: true` is set. That's the opposite of Claude Code, so a brief can't rely on `AGENTS.md` being there in a Copilot subagent.

**The open standards.**
- [agents.md](https://agents.md/): "Agents automatically read the nearest file in the directory tree, so the closest one takes precedence."
- The [Agent Skills spec](https://agentskills.io/specification) names the three tiers:
  - "**Metadata** (~100 tokens)", loaded at startup;
  - "**Instructions** (< 5000 tokens recommended)", loaded on activation;
  - "**Resources** (as needed)".
- It also says: "Keep your main `SKILL.md` under 500 lines."

### 1.3 What this means for a pointer

Across the three tools there are four ways to keep a rule out of context until it's needed:

| Mechanism | Claude Code | Codex | Copilot CLI | Fires on |
|---|---|---|---|---|
| Plain path in the root file ("Opening a PR: read `docs/agents/pr.md`") | yes | yes | yes | the agent's judgement, from the pointer's wording |
| Nested instruction file in a subdirectory | on touching that subtree | only between the root and the working directory, at start | in directories on the path to files it works on (timing undocumented) | where the agent works, not what it does |
| Skill (description up front, body on use; Codex lists only names by default) | `.claude/skills` | `.agents/skills` | `.github/skills`, `.claude/skills` or `.agents/skills` | the agent matching the task to the description (in Codex, to the name), or a person typing its name |
| Brief from the orchestrator naming the files | yes | yes | yes | the orchestrator's knowledge of the role |

Our rules split by **step** (implementing, opening a PR, merging), not by directory. So nested files and path rules don't fit. Plain-path pointers and briefs work in all three tools. Skills work in all three too, but there's no shared folder: Claude Code reads `.claude/skills` and Codex reads `.agents/skills`. A repo skill needs both, as a copy or a symlink, and Copilot reads either one.

The `writing-for-agents` guidance (mattpocock-skills) gives the test for what goes where. A pointer is "a reference held in the agent's context that names some out-of-context material and encodes the condition for reaching it", and "the pointer's *wording*, not its target, decides when the agent reaches the material". The branching test: "inline what every branch needs, and push behind a pointer what only some branches reach." Every word of an always-loaded pointer costs on every turn, so each pointer should be one line that leads with its trigger.

## 2. What we load today

### 2.1 The files

| File | Lines | ~Tokens | Loaded | Who needs it |
|---|---:|---:|---|---|
| `AGENTS.md` | 28 | 400 | always, by every agent working in a checkout of this repo, flow steps included | everyone |
| `docs/agents/workflow.md` | 388 | 11,900 | eagerly: `AGENTS.md` says "read `docs/agents/workflow.md` before starting a ticket or opening a PR" | parts, by role (2.2) |
| `docs/agents/issue-tracker.md` | 66 | 1,700 | on a pointer from `AGENTS.md` and from `workflow.md` step 2 | the trusted-read rule: anyone who reads a ticket. The rest: skills that file or triage issues, and `/wayfinder` |
| `docs/agents/review-rules.md` | 42 | 900 | read by the CI reviewer from `main` | the CI reviewer and local reviewers |
| `docs/agents/triage-labels.md` | 23 | 575 | on a pointer from `AGENTS.md` | `/triage` and anyone setting labels |
| `docs/agents/domain.md` | 36 | 370 | on a pointer from `AGENTS.md`. It then says "Before exploring, read these": `CONTEXT.md`, `docs/adr/` (which doesn't exist) and the `DECISIONS.md` entries for the area | implementers, researchers |
| `CONTEXT.md` | 133 | 1,400 | through `domain.md`, before exploring | implementers, researchers, reviewers |
| `DECISIONS.md` | 230 | 15,900 | through `domain.md` ("the entries that touch your area") and the brief rule's "see DECISIONS.md" | an entry or two per task |
| `SPEC.md` | 275 | 14,800 | named in `AGENTS.md`'s first line, with no condition | the sections a task touches |
| `skills/hand-off-to-a-flow/SKILL.md` | 70 | 1,200 | not by agents working on this repo: it ships to users and isn't under `.claude/skills/` | Flows users |
| `CLAUDE.md`, `.claude/`, `.agents/` | none | 0 | — | — |

No file uses `@` imports, so nothing loads eagerly by mechanism. Everything past `AGENTS.md` loads because an instruction says to read it. The heavy eager read is `workflow.md`, because of its pointer's wording: "before starting a ticket or opening a PR" covers every ticket, so the agent reads the whole file at the start of any ticket.

Agents also get user-level files from outside the repo: the user's global instruction file, their memory and their installed skill descriptions. Those aren't in scope here. Section 4 counts only the repo's share.

### 2.2 `workflow.md` by section, and who needs it

| Section | Lines | ~Tokens | Implementer | Reviewer | Researcher | PR author | Merger / orchestrator | Flow step |
|---|---:|---:|:-:|:-:|:-:|:-:|:-:|:-:|
| Pipeline steps 1–2 (tickets, claim, pickup check, outsider rule, trusted read) | 6 | 470 | ✓ | | | | ✓ | |
| Pipeline steps 3–7 (review, `/pr` body, screenshots, open, agent review, merge pointer) | 14 | 680 | | | (docs PR) | ✓ | | |
| — of which: screenshots for visual changes | 6 | 280 | | | | UI PRs only | | |
| Agent review: CI workflow, Sentinel, `sentinel_ok`, docs-only rules, label table | 30 | 1,270 | | ✓ (label meanings) | | ✓ | ✓ | |
| Author agent: watch, Sentinel first, answer and resolve threads, our rounds, caps | 27 | 1,260 | | | | ✓ | | |
| Limits: workflow on `main`, recovered rounds, Apex outage, time budget, debugging; thread query and reply snippets | 30 | 930 | | | | when a round misbehaves | ✓ | |
| Orchestrator: watch, `agent-reviewed`, sweep, `ready-for-human`, Sentinel results, releases, briefs | 83 | 2,250 | | | | | ✓ | |
| Issue triage (the CI triage workflow) | 12 | 920 | | | | | when handling an outsider's issue | |
| Merging: who may merge, 5 conditions, code-owner `--admin` | 94 | 2,140 | | | | | ✓ | |
| One-way doors: table, `route`, holds, `adam-sample` | 59 | 1,250 | | | | Door line only | ✓ | |
| Local review | 13 | 330 | | ✓ | | | ✓ | |
| Machine safety | 8 | 190 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| Flow runs and repo writes, scoping a PR, when unsure | 12 | 170 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |

About 2,000 tokens of the file are shell and `jq` (the Sentinel, merge, sweep and routing snippets). Only the orchestrator runs them.

### 2.3 Eager reads in briefs

- **`AGENTS.md`'s Workflow line** is the main one: "read `docs/agents/workflow.md` before starting a ticket or opening a PR". One condition covers almost every task, so the whole file loads at the start.
- **`domain.md`'s "Before exploring, read these"** sends an agent to `CONTEXT.md` and `DECISIONS.md` up front. It narrows `DECISIONS.md` to "the entries that touch your area", but the file has no index, so finding them means reading or grepping 15,900 tokens.
- **`AGENTS.md`'s first line** names `SPEC.md` and `DECISIONS.md` with no trigger. It's weak as a pointer, and some agents read both to be safe.
- **The required brief text** (`workflow.md`, Orchestrator → Briefs) adds about 110 tokens to every brief. That's fine: every agent needs the approval and trusted-read rules. It ends "(see DECISIONS.md)", which can send an agent to read all of `DECISIONS.md`.
- **Orchestrator briefs.** Today's briefs and the `AGENTS.md` line both say "read `workflow.md`", and nothing smaller exists to point at.
- **Flow steps.** A flow run on this repo works in a worktree of it, so every step agent loads `AGENTS.md` (1.1 and 1.2: Claude Code, Codex and Copilot all read the root `AGENTS.md`). An `implement-chain` step told to implement a ticket meets "read `workflow.md` before starting a ticket". It may load 11,900 tokens of PR and merge process, though D8 says that chain never commits, pushes or opens a PR. Two of the shipped flows (`two-axis-review` Standards, `investigate-and-decide`) also tell their agent to judge against `AGENTS.md` and the repo's convention docs, which is intended.

## 3. Proposal

### 3.1 Principles

1. **The core holds what every branch needs.** It covers commands, machine safety, flow write limits, the approval rule, the trusted read, when unsure, and the pointer list.
2. **One pointer per step, worded as the trigger.** "Opening a PR: read `docs/agents/pr.md`". The step comes first, then the file. A plain path, never `@`.
3. **Files by step, not by topic.** An agent reads a file when it reaches that step, not at the start of the task.
4. **Skills only where a doc can't do the job.** A skill needs a trigger word agents already use, and a copy in both `.claude/skills` and `.agents/skills`. A short doc behind a pointer does the same in every CLI.
5. **Scripts for shell the agent runs, not reads.** A script's `--help` or one doc line replaces a pasted function. The environment is the source of truth.
6. **Briefs name files.** The orchestrator knows the role, so it names that role's files and nothing else.

### 3.2 The always-loaded core: `AGENTS.md` (~800 tokens)

It keeps today's commands and adds three short blocks moved from `workflow.md`: Machine safety, Flow runs and repo writes, and When unsure. Every branch needs them, and they cost about 360 tokens. The Agent skills section becomes the pointer list:

```markdown
## When you reach a step, read its file

- Picking up or claiming a ticket: `docs/agents/tickets.md`
- Reading any issue or PR: only `scripts/read-ticket.sh <n> adamTrz/agentflows` (why: `docs/agents/issue-tracker.md#trusted-read`)
- Exploring an area to change it: `CONTEXT.md`, then `DECISIONS.md` entries for that area (`grep -n '^## D' DECISIONS.md`)
- Opening a PR: `docs/agents/pr.md`
- After opening a PR, answering its reviews: `docs/agents/pr-reviews.md`
- Running a local review: `docs/agents/review-rules.md`, then `docs/agents/merging.md#local-review`
- Orchestrating (handing out tickets, tracking and merging PRs): `docs/agents/orchestrator.md`
- Merging a PR: `docs/agents/merging.md`
- Filing, triaging or labelling issues: `docs/agents/issue-tracker.md`, `docs/agents/triage-labels.md`
- Inside a flow run: your step's prompt is your task; this pipeline doesn't apply.
```

The last line closes the flow-step leak (2.3) at the cost of one line.

The SPEC and DECISIONS line gets a trigger: "Changing behaviour SPEC.md describes: read its section". `domain.md`'s rules (use the glossary's terms, flag decision conflicts) are short, so they move into the Exploring line's target or stay in `domain.md` behind it.

### 3.3 Per-step files

Everything moves; nothing is dropped. Each file opens with one line saying who reads it and when.

| New file | Content from `workflow.md` | ~Tokens | Read by |
|---|---|---:|---|
| `docs/agents/tickets.md` | Pipeline steps 1–2: `/to-tickets`, project and milestone, claim, `pickup-check.sh`, outsider `ready-for-agent` rule, open-PR check, trusted read, `/implement`, done-when | 600 | implementer, orchestrator |
| `docs/agents/pr.md` | Pipeline steps 3–5: `/code-review`, `/pr` body rules (Evidence, `Closes`/`Refs`, `Stacked on`), the Door line rule from One-way doors, conventional title, `Co-Authored-By`, scoping a PR, stacking; one pointer line to the screenshot skill | 700 | PR author |
| `docs/agents/pr-reviews.md` | Pipeline step 6, Agent review (workflow, Sentinel, label table, docs-only), Author agent, thread list and reply commands, a pointer to Limits | 2,600 | PR author after opening |
| `docs/agents/ci-review-limits.md` | Limits (recovered rounds, Apex outage, time budget, debug output, PRs editing `agent-review.yml`) | 930 | whoever handles a round that skipped or failed |
| `docs/agents/orchestrator.md` | Orchestrator (watch, `agent-reviewed`, sweep, `ready-for-human`, Sentinel results, releases, briefs, the brief template in 3.5), Issue triage, `adam-sample` | 3,300 | orchestrator |
| `docs/agents/merging.md` | Merging, One-way doors (table, `route`, holds), Local review | 3,700 | orchestrator when merging; local reviewers |
| `workflow.md` | Becomes a 20-line map of the pipeline: each step and the file that holds it, for people and for any old pointer | 300 | anyone who follows an old link |

Sections link to each other, as they do today: "condition 1 in Merging" becomes a link to `merging.md#…`.

### 3.4 Skills

A skill fits when a procedure is long, only some tasks reach it, and a word agents already use can trigger it. Project skills would live where all three CLIs find them (`.claude/skills/<name>/` for Claude Code, mirrored at `.agents/skills/<name>/` for Codex, as in 1.3; Copilot reads either).

- **Not a skill: the screenshot procedure.** Adam's call, in chat on 2026-12-14: a plain doc is enough, since "agents already should know how to do a screenshot". The #446 rule (take, commit, link, remove, re-take after a rebase, check) moves to `docs/agents/pr-screenshots.md`, about 300 tokens. `pr.md` keeps one line: "A PR that changes how the web app looks: read `docs/agents/pr-screenshots.md`." That line keeps the rule visible to every PR author, and the steps load only for UI PRs. A doc works the same in all three CLIs and needs no mirrored skill folders.
- **Not a skill: the merge-gate shell, which moves to scripts.** Adam agreed in chat on 2026-12-14: "Yes, definitely. I don't like an idea that each agent is reading those scripts, even if they are not needed. So let's strip them definitely". The snippets are `sentinel_ok`, `reviewed`, `route`, `code_owner_block`, the Sentinel cap count, the thread queries and the sweep queries. They move into `scripts/` next to `read-ticket.sh` and `pickup-check.sh`. Each doc keeps one line per script: what it prints and when to run it. That takes about 2,000 tokens of shell out of the docs, with no skill and no mirrored folders.
- **Not a skill: the `/pr` body rules.** `/pr` is a user-level skill we don't own, so the repo's additions (Door line, `Closes`, Evidence) stay in `pr.md`, which `pr.md`'s pointer already reaches at the right step.
- **Not a skill: the orchestrator file.** The orchestrator is a role, not a task, and it needs the file for its whole session. A file named in its brief does the job without adding a description to every agent's listing.

So the proposal adds no skills. Each model-invoked skill would add a line to every session in every tool (its description in Claude Code and Copilot, its name and location in Codex; 1.1, 1.2), and a doc behind a pointer or a script does each job here for less. Since Codex 0.176.0 a skill fires implicitly only when its name matches the task, which makes a skill a less reliable trigger there than a pointer line that names its step.

### 3.5 Orchestrator briefs

The Briefs bullet in the orchestrator file gets a per-role list. The orchestrator pastes the line for the role into each brief instead of "read `workflow.md`":

| Role in the brief | Files the brief names |
|---|---|
| Implement a ticket and open its PR | `docs/agents/tickets.md` now; `pr.md` when opening the PR; `pr-reviews.md` after |
| Implement only (stacked work, a fix round) | none beyond `AGENTS.md`; `pr-reviews.md` for a fix round |
| Research | none; `pr.md` when opening the PR |
| Local review | `review-rules.md`, `merging.md#local-review` |
| Merge or rebase | `merging.md` |

The two required sentences (approval words, trusted read) stay in every brief. "(see DECISIONS.md)" becomes "(see the top of DECISIONS.md)": the first 10 lines define the status forms, so the agent has no reason to read the 15,900 tokens below them.

### 3.6 Keeping rules in one place

Split files drift less when each rule has one home and other files link to it, the way Merging already says "Other docs and agent memory point here". The follow-up PRs move text and fix links; they don't reword it. A reviewer can check that with `git diff --color-moved`. `review-rules.md` already treats `docs/agents/` edits as full-review PRs, so each split gets a full review.

## 4. Measurement: tokens at the start of a task

"Start" is what the agent loads before its first action under today's instructions, plus what it loads at each later step. Counts are the repo's files only, estimated as characters ÷ 4.

| Role | Today at start | After, at start | After, by the end of its task |
|---|---:|---:|---:|
| Implementer (ticket to branch) | ~15,800: `AGENTS.md` 400, `workflow.md` 11,900, `issue-tracker.md` 1,700, `domain.md` 370, `CONTEXT.md` 1,400; plus `DECISIONS.md` entries | ~2,800: core 800, `tickets.md` 600, `CONTEXT.md` 1,400; plus `DECISIONS.md` entries | same |
| Reviewer (local review) | ~13,200: `AGENTS.md`, `workflow.md`, `review-rules.md` | ~2,000: core, `review-rules.md` 900, Local review 300 | same |
| Researcher | ~12,300: `AGENTS.md`, `workflow.md` (the task is a ticket) | ~800: core | ~1,500 with `pr.md` for its docs PR |
| PR author | ~12,300: `AGENTS.md`, `workflow.md` | ~1,500: core, `pr.md` | ~4,100 with `pr-reviews.md`; +300 with `pr-screenshots.md` on a UI PR |
| Merger | ~12,300: `AGENTS.md`, `workflow.md` | ~3,500: core, `merging.md` with its shell moved to scripts | same |
| Orchestrator | ~14,500: `AGENTS.md`, `workflow.md`, `issue-tracker.md`, `triage-labels.md` | ~6,800: core, `orchestrator.md`, `merging.md`, `tickets.md`, with the shell in scripts | ~11,700 if it also reads `issue-tracker.md`, `triage-labels.md` and `pr-reviews.md` for the label table |
| Flow step on this repo | 400–12,300, depending on whether it follows the Workflow line | ~800: core, with the line saying the pipeline doesn't apply | same |

The Merger and Orchestrator "after" figures take the shell out of the 3.3 sizes, which include it. Fenced code at `1ca5830` is 4,030 characters (~1,000 tokens) in Merging, One-way doors and Local review, and 2,593 (~650) in Orchestrator. So `merging.md` is about 3,700 − 1,000 = 2,700 without shell, and `orchestrator.md` about 3,300 − 650 = 2,650.
- Merger: core 800 + `merging.md` 2,700 = 3,500.
- Orchestrator at start: 800 + `orchestrator.md` 2,650 + `merging.md` 2,700 + `tickets.md` 600 = 6,750, so about 6,800. By the end, + `issue-tracker.md` 1,700 + `triage-labels.md` 575 + `pr-reviews.md` 2,600 = about 11,700. Today's start is 400 + 11,875 + 1,695 + 575 = 14,545.

The PR author's end-of-task load is still about a third of today's start load, because it loads `pr-reviews.md` only after the PR is open.

How to check this after the split: run `/context` in Claude Code at the start of a delegate for each role and read the memory-files line ([context window](https://code.claude.com/docs/en/context-window.md#check-your-own-session)). Pointer reads show up as Read tool calls in the transcript, so a brief that names the wrong file shows as an extra read.

## 5. Follow-up PRs, if agreed

1. **Split `workflow.md`** into `tickets.md`, `pr.md`, `pr-reviews.md`, `ci-review-limits.md`, `orchestrator.md` and `merging.md`. Move text without rewording it. `workflow.md` becomes the map. Fix inbound links: `AGENTS.md`, `issue-tracker.md`, `triage-labels.md`, the comment at the top of `.github/workflows/agent-review.yml` (a one-way-door path, so that line goes to Adam or stays pointing at the map), DECISIONS D21, and agent memory that points at `workflow.md` sections.
2. **Rewrite `AGENTS.md`** as the core plus the pointer list (3.2), with machine safety, flow writes and when unsure moved in.
3. **Move the #446 sub-bullets to `docs/agents/pr-screenshots.md`**, leaving the one-line pointer in `pr.md`.
4. **Brief table** (3.5) in `orchestrator.md`.
5. **Move the shell into `scripts/`** (agreed): the merge gate, Sentinel and thread snippets. This is a code PR. It can land before or after the split; landing it first makes the split smaller.

Steps 1–4 are docs-only; step 5 adds scripts, and `scripts/` is no one-way door. Each touches `docs/agents/` or `AGENTS.md`, so each gets a full review (`review-rules.md`, Docs-only rounds).

## 6. Open questions for Adam

- `DECISIONS.md`: Adam would rather replace it with ADRs (chat, 2026-12-14). Section 8 sorts its entries; the questions there are his.

## 7. Settling the unconfirmed points

Each is a small canary test: a throwaway folder under `$TMPDIR` (no `AGENTS.md` above it, as `doctor` checks), one short prompt, and the transcript read afterwards. Each runs one agent once, so it needs Adam's go-ahead first.

- **Does Codex read an `AGENTS.md` below the working directory later in a session?**
  - Set up a root `AGENTS.md` that says nothing, and `pkg/AGENTS.md` with a canary: "When you reply, end with the word KUMQUAT."
  - Start `codex exec --json` at the root. Ask it to read `pkg/notes.txt` and summarise it, and to read no other file.
  - Pass: `KUMQUAT` appears and the JSON event log shows no read of `pkg/AGENTS.md`. Then Codex loaded it by itself.
  - Fail: no `KUMQUAT`, or the log shows the agent opening the file itself.
  - Control: start a second run in `pkg/`, where the docs say the file loads.
- **When does Copilot CLI load a nested `AGENTS.md`?** The same canary with `copilot -p` at the root, with the session log on.
  - Run 1 touches no file under `pkg/`.
  - Run 2 reads `pkg/notes.txt`.
  - Run 3 edits it.
  - The first run whose reply carries the canary shows the trigger. If none does, Copilot loads nested files only at start.
- **Copilot's default `SKILL_CHAR_BUDGET`.**
  - First, without running an agent: search the installed Copilot CLI package for `SKILL_CHAR_BUDGET` and read its default.
  - If that's unclear, add generated skills with 1,000-character descriptions to a throwaway repo until the 1.0.123 "shortened or omitted" warning appears.

Only the first two bear on the proposal, and neither changes it: the proposal uses root pointers and briefs, which all three CLIs handle the same way. They matter only if we later want nested `AGENTS.md` files.

## 8. Replacing `DECISIONS.md` with ADRs

Adam doesn't want an index on `DECISIONS.md`; he'd rather move to ADRs (chat, 2026-12-14). This section sorts today's entries with the `domain-modeling` skill's test. An ADR is written only when a decision is all three of:

- **hard to reverse**;
- **surprising without context**;
- **the result of a real trade-off**.

The rest goes where its reader already looks:
- SPEC for designed behaviour;
- `docs/agents/` for how the repo is worked;
- a code comment or the test docs for an implementation detail;
- nowhere, once it's superseded.

### 8.1 Why ADRs fit progressive disclosure

- One decision per file (`docs/adr/0001-slug.md`). The file names are the index, so `ls docs/adr` costs about 10 tokens a decision and needs no upkeep.
- An agent opens only the ADR its work touches: about 150–400 tokens, against 15,900 for `DECISIONS.md` today.
- `domain.md` already expects `docs/adr/` and says to read "ADRs that touch the area you're about to work in". The folder just doesn't exist yet.

### 8.2 Where each entry goes

The table shows where each entry went in #452. Five rows (D6, D7, D9, D10, D19) differ from the first plan, which is noted in each row. [`docs/adr/README.md`](../adr/README.md) is the full map from old numbers to new homes.

`DECISIONS.md` has D1–D27 (no D18; it was renumbered to D25). `docs/v2/agent-agnostic/decisions.md` has 14 more, confirmed by Adam on 2026-12-02. 18 of `DECISIONS.md`'s entries are still `Unconfirmed`.

| Entry | Goes to | Why |
|---|---|---|
| D2 compile to T3 Workflows, with v2 1 (runner as its own process) and v2 3 (engine when T3 is present) | **ADR**: "The built-in runner by default; T3's engine when configured" | Architecture, real alternatives (fork T3, a separate engine), costly to undo. D2's T3-only part is superseded, so it becomes the ADR's history |
| D3 one graph walker embedded in each generated file | **ADR** | Surprising (why not codegen?), a real trade-off, and step names depend on it |
| D4 simulator runs the same generated file | **ADR** | A deliberate testing architecture someone would otherwise "simplify" |
| D5 block set | **ADR** | The flow format is a one-way door (`workflow.md`, One-way doors) |
| D8 implement chain never pushes, and D25 the `babysit-ci` exception | **ADR**, one for both: "Shipped flows don't push; `babysit-ci` pushes behind an approval each round" | A safety boundary users rely on. The exception belongs beside the rule |
| D14 approval-required by default (superseding v2 5) | **ADR** | A security default, reversed once already |
| D15 outsiders open issues, not PRs | **ADR** for the boundary (collaborator-only PRs, Adam's label hands issues on). The triage workflow mechanics stay in `workflow.md` | The "no" is the decision |
| D16 environment allowlist for agents | **ADR** | Security, non-obvious, breaks users' agents if changed |
| D17 `.env` copied only on opt-in | **ADR** | Security default, `project.json` is a one-way door |
| D20 project flows ask for trust | **ADR** | Security model, nine choices worth keeping |
| D22 runner allows its own `submit_output` | **ADR**, short | Surprising next to D14; someone will "fix" it |
| D24 skills declared, never block a run | **ADR**, short | A deliberate "never block" a reader would assume the opposite of |
| D26 report a problem as an issue the person submits | **ADR** for the "no automatic filing" boundary; the design is already SPEC 7.2 | The rejected alternative is the point |
| v2 11 where flows live, v2 13 flows write only to the playground | **ADR** each | Layout users build on; an external-write constraint not visible in code |
| D23 continue in another app, D27 hand off into a flow | **SPEC** 7.1 and 7.3 already hold them; fold any missing why into SPEC | Feature design, cheap to change, no lock-in |
| D13 Copilot canvas extension | **SPEC** for the shape; a short **ADR** only if pinning a preview SDK counts as lock-in | Mostly prototype answers |
| D12 CI agent review, D21 Sentinel first | **`docs/agents/`** (`pr-reviews.md`, `merging.md`), with one "why" line each | How the repo is worked, not the product, and easy to change: CI rounds have already stopped. `workflow.md` restates both today |
| D11 seed script, D1 fixture baseline commit, v2 12 and 14 test repos | **test docs** (`docs/v2/agent-agnostic/testing.md` or the scripts' headers) | Dev-environment setup, easy to change |
| D6 isolated T3 home | **`scripts/serve-isolated.sh`** and **SPEC** 9 (planned: test docs) | Dev-environment setup, easy to change |
| D10 live-run fencing | **ADR** with v2 13 (ADR-0015), plus **SPEC** 10 (planned: test docs) | The fence is the playground-only write rule, so it sits with that ADR |
| D7 a different model checks claims | **SPEC** 12, question 3 (planned: a flow file comment, or nowhere) | One field to change |
| D9 canvas answers through `t3 workflow signal` | **SPEC** 9 (planned: code comments) | The only supported way, so no trade-off |
| D19 `agent.try` on T3 | **SPEC** 3.1, Retries (planned: code comments) | Behaviour a flow author relies on |
| v2 2, 4, 6–10 (timeouts, shipping the ACP agent, substitutions, late results, concurrency, skill note, cost) | **SPEC** sections 5–6 where not already there, else code comments | Behaviour, not decisions |

That comes to about 15 ADRs from 40 entries.

### 8.3 Status and approval

The approval rule stays as it is: only Adam's own words approve a decision. It moves from the `DECISIONS.md` preamble into `docs/adr/README.md` (or into `domain.md`, which points at the folder):
- each ADR starts at `Status: proposed`;
- it becomes `accepted` only with Adam's exact quoted words, their date and where he wrote them, as `Agreed` requires today;
- `Confirmed` becomes `accepted` with a link to his words;
- `superseded by ADR-NNNN` replaces "Superseded in part".

The brief sentence "(see DECISIONS.md)" then points at that README.

### 8.4 Outcome

Adam settled section 8 in a grilling session on 2026-12-14 and 2026-12-15, agreeing to every recommendation. The move is PR #452.

1. **Process decisions:** D12, D21 and the triage half of D15 went to `docs/agents/workflow.md`, each with a one-line why. Swapping a reviewer is a doc edit.
2. **Unconfirmed entries:** the move doubled as a review. Adam accepted each ADR candidate (D3, D4, D5, D8, D20, D24, D26). No ADR is `proposed`. D13 went to SPEC only.
3. **The v2 log:** folded into `docs/adr/` and deleted. v2 1 and 3 merged with D2, and v2 5 with D14.
4. **The old file:** deleted. `docs/adr/README.md` maps every `D<n>` and `v2 <n>` to its new home and links both old files at the last commit that had them.

Also agreed:
- ADRs use the minimal template plus a required `Status:` line, and hold only the decision, the why and the alternatives worth keeping.
- They are numbered in the order of the old entries: D-number order, each v2 entry with the D entry it merged into, then v2 11 and 13.
- The approval rule lives in `docs/adr/README.md`.
- `docs/adr/` is a one-way door, so Adam merges ADR changes.
- That makes 15 ADRs.
