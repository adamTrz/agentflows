# n8n: what it is, and what Flows can borrow

Status: research, 2026-12-03. Nothing here is decided. Adam picks which ideas become tickets.

Sources are n8n's own: the repo [n8n-io/n8n](https://github.com/n8n-io/n8n) on `master` (latest release `n8n@3.4.3`, 2026-12-03, about 213k stars), the docs at [docs.n8n.io](https://docs.n8n.io) and their source [n8n-io/n8n-docs](https://github.com/n8n-io/n8n-docs), and [n8n.io](https://n8n.io). I did not install or run n8n. Many docs pages moved to `/build/...`, `/connect/...` and `/administer/...` paths in 2026, and the old URLs redirect. Links below are the pages I read.

Flows terms come from [SPEC.md](../../SPEC.md) section 3 and the README. The repo has no `CONTEXT.md` or `docs/adr/` yet, so SPEC.md is the glossary used here.

**Not legal advice.** Section 2 reads the license texts and n8n's own FAQ closely. If Flows ever ships something that touches n8n code, ask a lawyer or `license@n8n.io`.

## 1. What n8n is

n8n is a workflow-automation tool: a node canvas, hundreds of built-in app integrations, a durable executor, and a LangChain-based AI layer. It is self-hostable (Docker, npm until 3.0) or runs on n8n Cloud.

### 1.1 Core model

- **Workflow:** "a collection of nodes connected together to automate a process" ([understand workflows](https://docs.n8n.io/build/understand-workflows.md)). Since n8n 2.0 a workflow is **published** (a version goes live) instead of toggled active ([CLI](https://docs.n8n.io/hosting/cli-commands/)).
- **Node:** an entry point, a processing function, or an exit ([nodes](https://docs.n8n.io/build/understand-workflows/workflow-components/work-with-nodes.md)). Each node has a `type` such as `n8n-nodes-base.slack`, a `typeVersion`, `parameters`, and optional `credentials`.
- **Trigger node:** starts a workflow on an event. "All production workflows need at least one trigger." Built-ins include Manual, Webhook, Schedule (intervals or cron), Form, Chat, Error Trigger, Execute Sub-workflow Trigger, MCP Server Trigger, and per-app triggers such as the GitHub Trigger ([`GithubTrigger.node.ts`](https://github.com/n8n-io/n8n/tree/master/packages/nodes-base/nodes/Github)), which registers a repo webhook.
- **Data between nodes** is always an array of items, each `{ json, binary? }`. A node runs once per item by default ([data structure](https://docs.n8n.io/build/work-with-data/understand-n8ns-data-structure.md)). Parameters are filled by JavaScript **expressions** such as `{{ $json.field }}`.
- **Execution:** "a single run of a workflow". There are two modes: manual (from the editor, for testing) and production (from a trigger after publish). Only production executions count toward the paid quota ([executions](https://docs.n8n.io/build/understand-workflows/understand-executions.md)).
- **Credentials** are stored encrypted in n8n's database. Sharing them, with a "can use but can't see" role, is a Cloud and Business/Enterprise feature ([sharing](https://docs.n8n.io/administer/manage-credentials/share-credentials-securely.md)). External secret stores (Vault, AWS, Azure, GCP, 1Password, Infisical) are Enterprise only. Secrets resolve only inside credential fields ([external secrets](https://docs.n8n.io/administer/manage-credentials/use-external-secret-stores.md)).

### 1.2 Workflow JSON format

From [`packages/workflow/src/interfaces.ts`](https://github.com/n8n-io/n8n/blob/master/packages/workflow/src/interfaces.ts) (`IWorkflowBase`, `INode`, `IConnections`, `IPinData`, `IWorkflowSettings`), paraphrased:

- Top level: `name`, `nodes[]`, `connections`, `settings`, `pinData`, plus ids, version ids, `meta` (such as `templateId`) and `nodeGroups`.
- A node has `id`, `name` (unique, and used as the key everywhere), `type`, `typeVersion`, `position: [x, y]`, `parameters`, `credentials` (references, not secrets), `disabled`, `notes`, and the error settings `retryOnFail`, `maxTries`, `waitBetweenTries` and `onError` (`stopWorkflow`, `continueRegularOutput` or `continueErrorOutput`).
- `connections` is keyed by the **source node's name**, then by connection type, then by output index, and lists `{ node, type, index }` targets. Connection types are `main` plus the AI wiring kinds: `ai_languageModel`, `ai_tool`, `ai_memory`, `ai_outputParser`, `ai_retriever`, `ai_vectorStore`, `ai_embedding`, `ai_document`, `ai_textSplitter`, `ai_reranker`, `ai_agent` and `ai_chain`.
- `pinData` is keyed by node name and holds the item arrays to use instead of running that node.
- `settings` includes `errorWorkflow`, `timezone`, `executionTimeout`, save-data policies, `callerPolicy` (who may call it as a sub-workflow) and `availableInMCP`.

Workflows also exist as code: [`@n8n/workflow-sdk`](https://github.com/n8n-io/n8n/tree/master/packages/%40n8n/workflow-sdk) (`workflow()`, `trigger()`, `node()`, `.to()`) compiles TypeScript into this JSON. n8n's AI builder writes workflows that way. Export and import: `n8n export:workflow --backup` and `n8n import:workflow` ([CLI](https://docs.n8n.io/hosting/cli-commands/)). Git-backed "source control and environments" needs a paid plan ([source control](https://docs.n8n.io/administer/use-source-control-and-environments.md)).

### 1.3 AI agents and LangChain

- The **AI Agent** node is a "root" node. You attach sub-nodes for the chat model, memory, tools and output parser through the `ai_*` connections. Every agent is now a tools agent and needs at least one tool ([AI Agent](https://docs.n8n.io/integrations/builtin/cluster-nodes/root-nodes/n8n-nodes-langchain.agent/)). The LangChain nodes live in [`@n8n/nodes-langchain`](https://github.com/n8n-io/n8n/tree/master/packages/%40n8n/nodes-langchain).
- **Workflows as tools:** a sub-workflow can be an agent tool.
- **MCP** works both ways. The MCP Client Tool lets an agent use external MCP servers, and the MCP Server Trigger exposes one workflow's tools over SSE or streamable HTTP ([MCP Server Trigger](https://docs.n8n.io/integrations/builtin/core-nodes/n8n-nodes-langchain.mcptrigger.md)). There is also an **instance-level MCP server**: one URL per instance that lets Claude Desktop and other clients search workflows, run the ones marked `availableInMCP`, and even create and edit workflows ([MCP server](https://github.com/n8n-io/n8n-docs/blob/main/docs/connect/connect-to-n8n-mcp-server.md)).
- **Evaluations:** datasets of test cases plus metrics, to compare AI output against known answers ([evaluations](https://docs.n8n.io/build/integrate-ai/test-and-improve-ai-workflows.md)).
- An in-product agent, "n8n Assistant" ([`@n8n/instance-ai`](https://github.com/n8n-io/n8n/tree/master/packages/%40n8n/instance-ai)), plans, builds workflows in a sandbox, validates them, and submits them.

### 1.4 Human in the loop

- **Tool-call approval:** an AI Agent can require a person to approve or deny a given tool call, or all of them, through Chat, Slack, Teams, Gmail, Telegram and other channels. A denial is reported back to the model ([HITL for tools](https://docs.n8n.io/build/integrate-ai/ai-examples/human-in-the-loop-for-tools.md)).
- **Wait node:** pauses an execution, with its data written to the database, until a time interval passes, a set time arrives, a webhook is called (`$execution.resumeUrl`) or a form is submitted. It can also have a time limit ([Wait](https://docs.n8n.io/integrations/builtin/core-nodes/n8n-nodes-base.wait/)).
- **Send and wait:** app nodes such as Slack and Gmail post a message with Approve or Decline buttons and continue with `approved`, `respondedAt` and who answered. You can limit who may approve ([Slack approvals](https://docs.n8n.io/integrations/builtin/app-nodes/n8n-nodes-base.slack/approvals.md)).

### 1.5 Errors, retries, pinned data, sub-workflows

- **Per-node:** Retry On Fail (max tries, wait between tries) and On Error, which can stop, continue, or continue through a separate **error output** ([node settings](https://docs.n8n.io/build/understand-workflows/workflow-components/work-with-nodes.md)).
- **Error workflow:** each workflow can name another workflow that starts with an Error Trigger. It receives the execution id and URL, the error, the last node and `retryOf`. One error workflow can serve many workflows. A Stop and Error node fails a run on purpose ([error handling](https://docs.n8n.io/build/flow-logic/handle-errors-gracefully.md)).
- **Retry an execution** "with currently saved workflow" or "with original workflow", reusing the earlier execution data ([retry options](https://github.com/n8n-io/n8n-docs/blob/main/docs/reusable-content/.gitbook/includes/workflows/executions/retry-options.md)).
- **Pinned data:** run a node once, then pin its output, and later runs use the pinned items instead of calling the service. Pinned output can be edited as JSON. It is for development only and never used in production. **Debug in editor** or **Copy to editor** loads a past execution's data into the editor, pinned ([pin and mock](https://docs.n8n.io/build/work-with-data/pin-and-mock-data.md), [debug](https://docs.n8n.io/build/understand-workflows/understand-executions/debug-executions.md)).
- **Sub-workflows:** the Execute Workflow node calls a workflow that starts with an Execute Sub-workflow Trigger. That workflow declares its inputs (as fields, a JSON example or anything) and decides who may call it. The last node's output comes back to the parent, and the parent's execution links to the child's ([sub-workflows](https://docs.n8n.io/build/flow-logic/break-workflows-into-smaller-parts.md)).

### 1.6 Templates, hosting, business model

- **Templates:** [n8n.io/workflows](https://n8n.io/workflows/) lists 14,139 templates by category and by app. Creators submit templates through a creator hub and earn affiliate money.
- **Self-hosting:** without a license key n8n runs as the free Community edition. A free "Registered Community" email sign-up unlocks folders, debug in editor and custom execution data. A Business or Enterprise license key unlocks paid features. Those features live in `.ee.` files under a separate license. A self-hosted license key pings n8n's license server daily, and telemetry is on by default ([hosting](https://docs.n8n.io/deploy/host-n8n.md), [community features](https://docs.n8n.io/deploy/host-n8n/community-edition-features.md), [pricing](https://n8n.io/pricing/)).
- **Pricing** is per production execution, "regardless of complexity" (annual billing): Starter €20 a month for 2.5k executions, Pro €50 for 10k, Business €667 for 40k (self-hosted only), and Enterprise on quote. Retention, history length and search are what change between tiers: Starter keeps executions 7 days and workflow history 1 day, while Enterprise keeps executions without limit and history 365+ days. Gated features include SSO, Git environments, external secrets, log streaming and execution-data redaction. The pricing table and its Business bullets disagree on which of these are Business and which are Enterprise only.

## 2. Licensing: what "yoink" may mean

### 2.1 The texts

- [`LICENSE.md`](https://github.com/n8n-io/n8n/blob/master/LICENSE.md): everything on `master` is under the **Sustainable Use License 1.0** (SUL), except `.ee.` files and folders, branches other than `master` ("not licensed" at all), and third-party components.
- The SUL grants you the right to "use, copy, distribute, make available, and prepare derivative works", but it is **non-sublicensable and non-transferable**. Two limits apply. You may use or modify the software "only for your own internal business purposes or for non-commercial or personal use", and you may distribute it "only if you do so free of charge for non-commercial purposes". Notices must stay, and anyone who gets a copy must also get the terms.
- [`LICENSE_EE.md`](https://github.com/n8n-io/n8n/blob/master/LICENSE_EE.md): `.ee.` code may be used in production only with an Enterprise license, and copied or modified only for development and testing. Copying, publishing, distributing or selling it is forbidden.
- n8n's [license FAQ](https://github.com/n8n-io/n8n-docs/blob/main/docs/n8n-community-license/license-faq.md) is explicit on our case. Using n8n's source code to build "a workflow automation platform, an iPaaS tool, or any product whose core value is automation orchestration" is outside permitted use, "whether or not you charge for the competing product, and whether or not you modify the source code". Forking "to launch a competing product" is not permitted either.
- n8n says itself that it is not open source under the OSI definition and calls the model "fair-code" ([license overview](https://github.com/n8n-io/n8n-docs/blob/main/docs/n8n-community-license/README.md)).

### 2.2 Applied to Flows

Flows is MIT (`package.json`), published to npm as `agentflows-studio`, and its core value is orchestrating workflows. Each kind of yoink comes out differently:

| What | Verdict | Why |
| --- | --- | --- |
| **n8n source code** (copy, port, or adapt any file, including types and JSON schemas from `n8n-workflow`) | **No** | MIT code can't contain SUL code: SUL forbids sublicensing, and Flows' users may use it commercially. The FAQ names an orchestration product as outside the license even when it's free. `.ee.` code is worse. |
| **Ideas, behaviour, UX patterns** (pinned data, error workflows, retry with original workflow, a run list) | **Yes** | The license covers "the software". Copyright protects expression, not ideas, methods or functional UI conventions. Build our own from n8n's docs, not by porting their code. Keep n8n's look (icons, styling) out. |
| **Their workflow JSON format** (reading or writing it in an importer or exporter) | **Yes, with care** | A data format for interoperability is a fact about the software, and n8n documents the format publicly. Write our own types from the docs and from exported examples. Don't vendor `interfaces.ts` or depend on `n8n-workflow` (SUL) at runtime. |
| **Docs text** (n8n-io/n8n-docs) | **Quote briefly with a link** | The docs are Apache-2.0 plus the Commons Clause ([`LICENSE.md`](https://github.com/n8n-io/n8n-docs/blob/main/LICENSE.md)). Short quotes with attribution are fine. Don't republish them in something sold. |
| **A Flows node for n8n** (a community node package) | **Yes** | [`n8n-nodes-starter`](https://github.com/n8n-io/n8n-nodes-starter) is MIT, and extending n8n this way is its intended use. Our package would be MIT, with `n8n-workflow` as a peer dependency supplied by the user's own n8n. Build tooling: see open question 2. |
| **The name "n8n"** | **Only to refer to n8n** | Trademark use "is subject to applicable law". "Works with n8n" is fine. A Flows feature, flow or package must not look like n8n's own. |

Packages in the n8n repo under other licenses, according to each package's `package.json` on `master`: `@n8n/codemirror-lang`, `codemirror-lang-html` and `codemirror-lang-sql` (MIT), `@n8n/typeorm` (MIT), `@n8n/json-schema-to-zod` (ISC) and `@n8n/tournament` (Apache-2.0, n8n's expression templating engine). Every other `@n8n/*` package, plus `n8n`, `n8n-core`, `n8n-workflow`, `n8n-nodes-base`, `n8n-editor-ui`, `@n8n/node-cli`, `@n8n/create-node` and `@n8n/workflow-sdk`, is under the SUL. `@n8n/task-runner-python` declares no license, so the repo-wide SUL applies. None of the permissively licensed packages is something Flows needs.

**Working rule:** agents that implement a borrowed idea read n8n's **docs**, not its source. That keeps a clean line between learning the behaviour and copying the code. This document read `interfaces.ts` only to describe the format, and none of it was copied.

## 3. Flows and n8n, concept by concept

| n8n | Flows (SPEC term) | Notes |
| --- | --- | --- |
| Workflow (JSON in a database, published versions) | Flow (`*.flow.json`, `agentflows/v1`), in three layers: built-in, personal, project `.agentflows/flows` | **Different on purpose.** Flows files are git-native and reviewed like code. n8n needs a paid plan for Git. |
| Node `type` + `parameters` (hundreds of app integrations) | Node kinds `agent`, `human`, `command`, `condition`, `join`, `subflow`, `end` (D5) | **Different on purpose.** Flows integrates through agents and their tools (gh, az, MCP), not per-app nodes. |
| Connection from an output index, keyed by node name | Edge `{from, exit, to}` with a **named exit** | Flows is clearer: an exit means something (`approved`, `fail`). n8n's IF and Switch nodes use numbered outputs. |
| Items `[{json, binary}]`, run per item | One `{exit, message}` per node; templates `{{input.x}}`, `{{nodes.<id>.message}}` | Flows passes text for agents, while n8n passes records for APIs. Neither model fits the other. |
| Expressions (JavaScript) | `{{...}}` templates and a condition `matches` regex | Flows deliberately has no code in templates. |
| Trigger nodes (webhook, schedule, app events) | None. A run starts from the editor, the CLI, `POST /api/flows/:id/runs` or T3 | **n8n is ahead.** Flows has no triggers at all. |
| Execution, manual or production | Run (runner or T3), `runs/<id>/run.json` + `log.jsonl` | **Overlap.** Both are durable and replay a journal. |
| Executions list, filters, retention by plan | Home run list with live status | **n8n is ahead** on filters, search, retention and custom data. |
| Pinned data, Copy to editor | Sim answers `sims/<flow>.sim.json` (per node, per visit) and the simulator (D4) | **Overlap.** Flows' sim files are hand-written pinned outputs. n8n can make them from a real run. |
| Retry execution (current or original workflow) | "Run again", Retry build for implement-chain (`retryOf`, [retry-and-cleanup.md](../retry-and-cleanup.md)), replay with the same run id | **Overlap.** n8n's version is generic; Flows' is specific to implement-chain. |
| Retry On Fail, On Error, error output | A failed agent pauses for a person (T3) or fails (runner). `command` has `pass`/`fail`. SPEC 5.5 plans a `failed` exit | **n8n is ahead.** |
| Error workflow + Error Trigger | None | **n8n is ahead.** |
| Execute Sub-workflow + input schema + caller policy | `subflow` node, child flow's `end` ids become exits, drill-down into the child run | **Overlap.** Flows' typed endings beat n8n's "last node output". n8n has caller policy and input schemas. Flows has `inputs[]`. |
| Wait node, send-and-wait approvals, tool-call approval | `human` node (any choices, required reasons, timeout exit), `approval-required` permission questions | **Flows is ahead** on in-flow decisions. Human steps are first-class nodes with named choices. **n8n is ahead** on channels (Slack, email, forms). |
| AI Agent + model, memory and tool sub-nodes | `agent` node runs a whole coding agent (Claude, Copilot or other ACP agents) in a worktree, with a thread, plan mode and runtime mode | **Different on purpose.** n8n assembles an LLM call. Flows hands a task to a full agent with its own tools and skills. |
| Credentials store | None. Agents and CLIs use their own logins. `.env` copied into worktrees | **Different on purpose** (section 5). |
| Templates gallery (14k) | Eight built-in flows | Gallery scale isn't the point. Describing what a flow needs is. |
| Instance MCP server, `availableInMCP` | None. Flows exposes `submit_output` to its own agents only | **n8n is ahead.** It is a cheap and useful integration path. |
| Git environments (paid) | Worktree per run, flows committed in the repo | **Flows is ahead** for developers. |
| Validation (mostly at run time) | Two-tier validation, the Ready badge, `check` | **Flows is ahead.** n8n mostly reports problems when a run fails. |

## 4. Ideas to borrow, ranked

Value is for Flows' users, who are developers running agent flows on their own repos. Effort: S is under a day, M a few days, L a week or more.

1. **Save a run as a sim ("Copy to editor" for sims)**
   - Value: high. Writing sim files by hand is the slowest part of testing a flow. With this, a real (expensive) run becomes a free, repeatable test fixture, and the simulator stays honest because the outputs come from a real agent.
   - Effort: S–M. Read the run's journal and write `{exit, message}` per node visit in `sims/<flow>.sim.json` order.
   - Extends: D4 (simulator) and `sim`.
   - Draft ticket: *Save a finished run's agent outputs as the flow's sim file*.
2. **Run again from a chosen node, with earlier outputs pinned**
   - Value: high. This generalises Retry build to any flow: rerun from Review without paying again for Plan and Build. It is n8n's partial execution plus pinned data, applied to agent steps.
   - Effort: M–L. The walker must seed journaled results for the nodes before the chosen one, and the step names must still match the replay rules (SPEC 3.3).
   - Extends: [retry-and-cleanup.md](../retry-and-cleanup.md) Part 1 (`retryOf`).
   - Draft ticket: *Run again from a chosen node, reusing the earlier steps' outputs*.
3. **Retries and a `failed` exit on agent and command nodes**
   - Value: high. Live agent steps fail or time out (SPEC 11 measured 6 to 25 minute steps), and today a flow can't route around a failure.
   - Effort: S–M. Add `retries`, `retryDelay` and an optional `failed` exit, which is taken only when wired, as SPEC 5.5 already says.
   - Extends: SPEC 5.5 "expose `agent.try` as an optional `failed` exit".
   - Draft ticket: *Agent and command nodes: retry count and an optional failed exit*.
4. **A per-flow failure handler**
   - Value: medium–high. A long unattended run that fails or gets stuck should tell someone, for example by starting a small flow that posts a notification or files a summary.
   - Effort: M. Add an `onFailure: <flowId>` flow setting, start that flow with `{run, flow, node, error, retryOf}` as its input, and add a readiness check for a missing handler.
   - Extends: nothing yet.
   - Draft ticket: *Flow setting: start a handler flow when a run fails or gets stuck*.
5. **Triggers: a schedule and GitHub events**
   - Value: medium–high. `morning-digest` is a daily flow that someone has to start by hand. "Label `agent-fix` starts `ticket-to-fix`" is the obvious GitHub one. The server already starts runs, so a trigger is a small supervisor around `POST /api/flows/:id/runs`.
   - Effort: M for a schedule, L for GitHub (webhooks need a public URL, so polling `gh` works locally). Triggers live in `config.json` or `.agentflows/project.json`, not in the flow graph, so a flow stays a pure function of its input.
   - Extends: none. It sits next to #44 (setup wizard).
   - Draft ticket: *Start flows on a schedule or when a GitHub issue gets a label*.
6. **A run list you can search**
   - Value: medium. Once there are dozens of runs, you need filters by flow, status, ending and project, a "needs you" view, and pruning of old `runs/` folders the way n8n prunes executions.
   - Effort: S–M.
   - Extends: #40 (canvas for runner runs). The worktree retention in retry-and-cleanup.md is the same idea for worktrees.
   - Draft ticket: *Run list: filter by flow, status and ending, and prune old runs*.
7. **An MCP server that offers flows as tools**
   - Value: medium. Any agent, including Claude Desktop, a T3 thread or Copilot, could list flows, start one, wait, read its result and answer its human steps. This is n8n's instance-level MCP for Flows, and an agent-native way in.
   - Effort: M. Flows already runs an MCP server for `submit_output`. This would be a second one on the server, with a token, because SPEC 9 says the server has no auth.
   - Extends: #46 (Copilot canvas extension) could use it.
   - Draft ticket: *MCP server exposing flows as tools: list, start, status, answer*.
8. **Human steps answered outside the canvas**
   - Value: medium. n8n's send-and-wait shows that approvals belong where people already are. T3 already shows questions on mobile, but runner-only users have only the canvas. A generic "resume URL" per open question, n8n's `$execution.resumeUrl`, lets any channel answer.
   - Effort: M. Most of it is the auth token.
   - Extends: D9 (canvas answers) and the runner's question files.
   - Draft ticket: *Signed answer links for open human steps, for notifications*.
9. **A flow card that lists what a flow needs**
   - Value: low–medium. n8n's template cards list the apps a template uses. A Flows card can list the agents, models, skills, commands and inputs a flow needs, which makes sharing flows between projects easy.
   - Effort: S.
   - Extends: #45 (skills shipped with flows) and #39 (skill readiness note).
   - Draft ticket: *Flow cards list required agents, skills and inputs*.
10. **Calling n8n from Flows, and Flows from n8n**
    - Value: low for now. Flows to n8n needs no new code: a `command` node can `curl` an n8n webhook, which hands "after approval, post to Slack or update the CRM" to n8n's integrations. n8n to Flows needs idea 5's authenticated start endpoint, or idea 7, plus an MIT community node built from `n8n-nodes-starter`.
    - Effort: S for a recipe in the docs, M for a community node.
    - Draft ticket: *Docs recipe: call an n8n webhook from a command node*.

I evaluated these and left them out of the ranking:

- **Importing or exporting n8n's format:** low value. Almost no n8n node maps to a Flows node kind, and the data models differ (items or messages). An exporter would produce a workflow that n8n can't do much with. Licensing allows it.
- **Credentials management:** see section 5.

## 5. What not to copy

- **Per-app integration nodes.** n8n's moat is its hundreds of hand-built app nodes. For Flows, the agent plus `gh`, `az` and MCP is the integration layer. A Slack node would be a maintenance burden that adds nothing an agent can't already do.
- **A credentials store.** Flows runs on a developer's machine with that person's own agent logins and CLIs. A store means encryption keys, rotation and sharing roles, which is the surface n8n sells as Enterprise. The cheap version that fits Flows is a readiness check that a flow's declared env vars or CLI logins exist. That is not a store.
- **Items and per-item execution, and JavaScript expressions.** These suit records flowing through APIs. Flows' unit is a text message for an agent. Adding JS expressions would make flow files run arbitrary code in more places (SPEC 9 already treats `command` nodes as code).
- **LangChain-style cluster nodes** (model, memory and tool sub-nodes). Flows hands work to a full coding agent that already has model choice, memory (threads, `continueThreadOf`) and tools. Rebuilding the agent inside the graph is the opposite of D2 and D-v2-1.
- **Workflows stored in a database, with publish states.** Flows files in git, readiness checks and the install version hash (SPEC 5.8) already do what publishing does, and they suit developers better.
- **n8n's look and naming.** Use the ideas and keep Flows' own UI (T3 colour roles, SPEC 6). That's the safer side of section 2 too.
- **Its business model mechanics** (paying per execution, gating retention and Git behind tiers, a license server ping). They don't fit an MIT developer tool. If Flows ever needs money, it should come from something other than throttling history.

## 6. Open questions

1. **Is Flows a "competing automation product" in the SUL's sense?** It is only relevant if anyone wants to reuse n8n code, which this document recommends against. If an idea ever seems to need their code, rewrite it from the docs instead, or ask `license@n8n.io`.
2. **Community node tooling:** `n8n-nodes-starter` is MIT, but its build tool `@n8n/node-cli` and the peer dependency `n8n-workflow` are under the SUL. Building and publishing a free community node is clearly the intended use. Whether a Callstack-maintained node is "internal business purposes" or "free of charge for non-commercial purposes" is the kind of edge case n8n says to email them about.
3. **Patents:** the SUL patent grant covers licensed use of n8n's software only. I found no n8n patents that touch pinned data or error workflows, but I didn't search patent databases.
4. **Where triggers live** (idea 5): in user `config.json`, in project `.agentflows/project.json`, or in the flow file? The draft says not in the flow, but that's a design choice for Adam.
5. **Do retries suit agent steps?** A retried coding agent works in the same worktree, which a first attempt may have left half-edited. Idea 3 may need "retry from a clean worktree", or a retry that continues the thread instead, which is closer to `continueThreadOf`.
6. **Pricing facts conflict.** n8n's pricing table and its Business bullets disagree on whether SSO, Git environments and queue mode are Business or Enterprise. Section 1.6 reports both. It doesn't matter for Flows, but don't cite one of them as settled.
