#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { compileFlow, FlowIssues, loadLibrary, type InvalidFlow, type Library } from "./compiler/compile.ts";
import { overrideWarning } from "./model/override.ts";
import { isActiveRun, type RunSummary } from "./model/run.ts";
import { checkModels, t3SetUp } from "./model/models.ts";
import { checkReadiness, flowWarnings, type Issue } from "./model/validate.ts";
import { NO_SUBSTITUTIONS, substitutionHint, substitutionStore, targetText } from "./runner/substitutions.ts";
import { agentsFile, checkPick, checkRunner, detectAgents, detectForCheck, limitAgents, loadAgents, runRecorded, unusedSubstitutions } from "./runner/agents.ts";
import { checkDeclaredSkills, declaredSkills, detectSkills, skillNeeds, type SkillsHere } from "./skills.ts";
import { declinedAgents, offerSkillInstalls } from "./skills-install.ts";
import { modelOption } from "./runner/acp.ts";
import { readStart, requestCancel } from "./runner/runner.ts";
import { readRun } from "./runner/host.ts";
import { simOf } from "./sim/run.ts";
import { simFromRun, writeSimScript } from "./sim/save.ts";
import { factsJson, readFacts, renderFacts } from "./facts-cli.ts";
import { startServer } from "./server/server.ts";
import { installFlow } from "./t3-install.ts";
import { t3Home } from "./runs/t3-db.ts";
import { openRuns, type Runs } from "./runs/open-runs.ts";
import { escapeBrief, execNoShell, handOff, HANDOFF_TARGETS, isHandoffTarget, isRecordableRunId, launchDetached, realProbes, t3CliOf } from "./handoff.ts";
import { init, lineAsker } from "./init.ts";
import { activeProject, checkProject, findProject, isDataFolder, mainRepo, flowLayers, gitRoot, openHome, originOf, packageDir, projectFile, projectFolder, projectRoot, readConfig, readProject, readableMode, ensureWorktreesRoot, resolveHome, runtimeModeOf } from "./home.ts";
import { ensureWebBuild } from "./web-build.ts";
import { checkAgents, checkSkillsInstalled, configuredAgentIds, doctor, failed, startable, MIN_NODE, octalMode, report, servePreflight, SKILLS_CHECK, useColor, type TrackerScope } from "./doctor.ts";
import { usageJson } from "./runs/usage-history.ts";
import { CHECKS_EXIT, readChecks, renderChecks, repoOf, runGh, targetOf, waitForChecks, waitOptions } from "./checks.ts";
import { newToken, readToken, tokenFile } from "./token.ts";
import { isCI } from "./ci.ts";
import { buildReport } from "./report.ts";
import { reportInputs, stepError } from "./report-facts.ts";
import { browserOpener, clipboard, kindArg, printReport } from "./report-cli.ts";
import { hashesOf, trustProject, trustText, type TrustAsk } from "./trust.ts";
import { parseOrigin } from "./model/brief.ts";
import { flowsText, listFlows } from "./flows-list.ts";
import { runCopy, runExport, runImport, terminalConfirm, type ShareDeps } from "./share-cli.ts";
import type { FlowSource } from "./model/flow.ts";
import { checkStart, StartRefused, startRun, type StartRequest, type Started } from "./runs/start-run.ts";

const USAGE = `agentflows <command>

  init [--yes] [--tickets <kind>[=<url>]] [--code <url>] [--agents id,...]   set up the repo you run it in as a project: writes
                                  .agentflows/project.json (ticket tracker kind none, azure or github, and
                                  repo link) and adds the repo to the known projects. It always asks for the
                                  ticket tracker, saying what each needs (github: gh signed in; azure:
                                  AZURE_DEVOPS_EXT_PAT and the org and project link), suggests one from the
                                  git remote, and asks the links only when it cannot tell them (github and
                                  azure need a tickets link; none asks for no link); after writing
                                  it prints what the tracker still lacks. Run again, it shows the current
                                  values and a blank answer keeps each. Then, for each agent that
                                  can start and lacks skills the flows here declare, shows the commands that
                                  install them and runs them only on a y; a no is kept in config.json
                                  (skills.declined) and not asked again. --yes, or CI set, asks nothing; then,
                                  or with no terminal, the install commands are only printed. --agents id,...
                                  limits the offer to those agents, as it limits doctor's checks
  flows [--json]                  list the flows a start can name here (built-in, personal and project layers, as
                                  start resolves them): id, version, source, name, description, inputs (required or
                                  default), and whether check finds it ready. Reads files only: no agent, no
                                  server. --json prints { "flows": [...] } for an agent to read, each with ready
                                  and takesBrief (false for a flow with an input named message)
  check [flow] [--runner [--agents id,...] [--agent id [--model m]]]   structural validation, readiness
                                  and T3 models for one or all flows, with where each comes from: built-in,
                                  personal or project. --runner also checks each step, subflows included,
                                  against the agent it runs on in the Flows runner as start resolves it, as
                                  detected here (a session opens, no prompt is sent). Both warn on each skill
                                  a step declares that its agent lacks (skill folders and enabled plugins),
                                  with the command that installs it; without --runner the agent is the one
                                  agents.json or a substitution names for the step's model (no session opens),
                                  and only those agents' plugin lists are read, when a step declares skills
  agents [--agents id,...]        detect the agents in agents.json: the command is found, a session opens
                                  (no prompt is sent), and the models and modes it offers. Exits non-zero
                                  only when none of them can run here
  compile <flow> [--out file] [--force] [--trust]   print or write the generated T3 workflow file; like install, it
                                  will not replace a changed file while T3 has open runs of it, unless --force
  sim <flow> [--input k=v ...] [--trust] [--brief <file|-> [--origin <app>[:<id>]]] [--detach]   run a flow in the simulator (<flow>.sim.json answers agents, from the
                                  project's .agentflows/sims for a project flow, else the package's sims/).
                                  "save" is reserved here for sim save, so a flow with the id save can't be
                                  simulated by name
  sim save <run> [--out file] [--force]   write a finished run's agent answers, its subflows' included, in visit
                                  order as the flow's sim script, each failed attempt it retried or took the failed
                                  exit after as a fail answer (an attempt that paused the run is saved as the answer
                                  its resume finished with): the project's .agentflows/sims/<flow>.sim.json for
                                  a project flow, else --out (required for a built-in or personal flow). Will not
                                  replace an existing file unless --force.
                                  Replaying it with sim reaches the same ending when Human steps get the same
                                  answers and command steps the same exit codes and output, since commands run
                                  for real
  copy <flow> --as <id> [--yes]   copy a personal or built-in flow into the project's .agentflows/flows as
                                  <id>, with its sim script into .agentflows/sims. A project flow can't take a
                                  built-in or personal id, so --as names a new one. It lists the subflows only
                                  you have, and the skills the flow declares that are only in your personal
                                  skill folders (~/.claude/skills, ...), which teammates won't have, and offers
                                  to copy those into the repo's skill folder (the one most of the flow's agents
                                  read, .claude/skills by default); only a y, or --yes, copies them. With no
                                  terminal it copies the flow and not the skills. A declared skill in no skill
                                  folder gets the hint to commit it; Flows never guesses where a skill comes
                                  from. Every check comes before the first write, so a refused copy writes
                                  nothing. Commit the files; the first run asks to trust them
  export <flow> [--out file] [--force] [--yes]   write one file (default <flow>.agentflows.json; never a
                                  link, and an existing file only with --force) holding the flow, its sim
                                  script and the text files of the skills it declares that are in a skill
                                  folder here; subflows and plugin skills aren't in it. Then lists and offers
                                  the skills as copy does; with no terminal it writes the file and copies no
                                  skills
  import <file> [--to personal|project] [--as <id>] [--yes]   read an export, or a flow JSON file, into
                                  your personal flows or the project's (default: the project, when there is
                                  one). It lists the flow's command steps, its agent steps that approve their
                                  own requests and the subflows it runs, which resolve to flows already in your
                                  library, and writes only on a y (with no terminal it stops). The id checks
                                  are a new flow's: an id any flow file already has is refused, so pass --as. A
                                  sim script goes to .agentflows/sims for a project flow; a personal flow takes
                                  none. For a project import, skills in the file that no skill folder here has
                                  are written into the repo's skill folder only on another y; a personal import
                                  writes no skills. --yes answers both questions, so it also writes the skills:
                                  read them in the file first. Every check comes before the first write, so a
                                  refused import writes nothing. A project flow it writes asks to be trusted
                                  before its first run, as any project flow does
  answer <run> <step> <choice> [reason]   answer a run's open question
  start <flow> [--input k=v ...] [--agents id,...] [--agent id [--model m]] [--trust] [--brief <file|-> [--origin <app>[:<id>]]] [--detach]
                                  run a flow on real agents on the Flows runner and wait for it to end or
                                  pause. Each step's model resolves through substitutions.json in the data
                                  folder ({ "<instanceId>/<model>": "<agent>[/<model>]" }), then agents.json
                                  (defaults: claude, alias claudeAgent; copilot, alias acpRegistry_github_copilot;
                                  codex);
                                  --agents limits that config, --agent runs every step on one agent
    --brief <file|-> [--origin <app>[:<sessionId>]]   (start and sim) hand a conversation's work to the flow:
                                  the brief, from a file or from stdin with -, never an argument, is kept with the
                                  run and given to its first step as the incoming message, after one header line
                                  ("Hand-off brief from a <app> conversation, approved by the person who started
                                  this run. ..."), control characters written out. An empty brief, or one over
                                  16,000 characters, is refused, never cut. --origin names the conversation: app is
                                  claude-code, claude-desktop, copilot-cli or copilot-app, and sessionId the app's
                                  session id when it has one. A flow with an input named message takes no brief.
                                  With --brief -, stdin can't answer the trust question, so pass --trust if asked
    --detach                      (start and sim) start the run, print its id and its page on serve
                                  (http://127.0.0.1:<--port, 4747>/#/run/<id>, no API token), and exit while the
                                  run goes on; follow it with wait
  run <run> [--runs dir]          run or resume a run on the Flows runner, on the backend its start.json
                                  records (the server starts this)
  serve [--port 4747] [--skip-doctor]   editor and run canvas on http://127.0.0.1:<port>; runs doctor first
                                  and stops on a failure, unless --skip-doctor. It prints the link to open,
                                  with a new API token each start (/#token=...), and writes that token to
                                  <data>/server.token, readable only by you
  doctor [folder ...] [--agents id,...] [--yes]   environment preflight: Node ${MIN_NODE} or newer (running, and first on
                                  PATH), each agent's command on PATH (a missing one fails when agents.json or
                                  --agents names it, else warns), web/dist against web/src in a checkout, no
                                  AGENTS.md or CLAUDE.md above the worktrees folder or a given fixture folder,
                                  the project serve opens has run init and its tracker is set up (azure:
                                  AZURE_DEVOPS_EXT_PAT and the project link; github: gh signed in, read
                                  offline with gh auth token), else a failure naming the fix (a cwd repo
                                  that isn't a project only warns), no AZURE_DEVOPS_EXT_PAT when the
                                  project's tracker is GitHub, and a warning
                                  with the chmod 700 for a data folder, runs root or worktrees root that group
                                  or other users can open, and a warning per agent that can start listing the
                                  skills the flows here declare that it lacks, with the install command; then
                                  it offers to run that command, as init does (--yes, CI set, or no terminal
                                  only prints; serve's doctor never asks). Run it before live checks
  install <flow> [--force] [--trust] [--port 4747]   install a flow into T3 through the running server; refuses while
                                  a changed flow has open T3 runs, which installing would retire, unless --force,
                                  and refuses a flow id installed from another project
  handoff <run> [--to t3|claude|copilot] [--edit] [--yes]   continue a finished top-level run in a new
                                  conversation in T3 Code, Claude or the GitHub Copilot app (macOS only). Prints
                                  the brief (a short summary, the files and links the run produced, the project
                                  and the run's id and folder) and asks y/N; --edit opens it in $VISUAL or
                                  $EDITOR first, and needs a terminal. With no terminal, or CI set, it stops
                                  unless --yes. Claude and T3 open a draft you send (T3 falls back to the
                                  clipboard and opens the project when it can't draft); Copilot gets the brief
                                  on the clipboard (replacing what is there) and opens on the project, for you
                                  to paste. Without --to: the app of the conversation the run's brief came
                                  from (start --origin: Claude for claude-*, Copilot for copilot-*), else the
                                  app it was started from (T3 for a T3 run, Copilot for a Copilot start), each
                                  when it is available, else the first app that is. With an origin session id
                                  it also prints that app's resume command (claude --resume <id>) to run
                                  yourself; Flows never sends into that conversation. Each hand-off is added to
                                  <data>/runs/<run>/handoffs.json.
  report [run] [--what <text>] [--kind agentflows|flow|agent] [--logs] [--copy]   report a problem to
                                  adamTrz/agentflows: prints a scrubbed report and a link to a pre-filled GitHub
                                  issue, and opens the link in a browser when there is one. You check the report
                                  and submit it on GitHub; nothing is sent until you do, and there is no telemetry.
                                  With a run (a runner or T3 run): version, OS, engine, agents and their
                                  versions, flow id and version, the failed step and its error, and declared
                                  skills; without one, version and OS only. Never the run's inputs, prompts, a
                                  flow file, tokens, environment variables, or the repo or project name as an item
                                  of its own (adamTrz/agentflows's own name is kept). Paths under your
                                  home become ~, the project folder and repo become <project> when the run has
                                  an absolute project input (else check names yourself), and anything that
                                  looks like a key or token, serve's API token included, is blanked. A project or
                                  repo name in another spelling (inside a branch name, say) isn't chased: check
                                  for it before you submit. --what says
                                  what happened (asked for on a terminal when left out); --kind defaults to
                                  agentflows ("flow", for a flow agentflows ships, is refused for your own
                                  flows); --logs adds the scrubbed ends of the failed step's output, log.jsonl
                                  and runner.log. Logs that don't fit in the link are left out of it and
                                  printed; --copy puts them (else the whole report) on the clipboard, macOS only
  facts <run> [--json]            what happened in a Flows runner run, its subflow runs included, read from the
                                  data folder's run folders: how it ended, the time agents worked, waited for a
                                  slot and waited on a person, tokens, nodes that ran more than once, failed
                                  attempts, correction prompts, rejects (Human answers that ask for a reason)
                                  with their reasons, permission questions and the model each step ran on. Each
                                  fact names its step. --json prints all of them per step, for a script or an
                                  agent, starting with "version": 1. Not for T3 runs, whose record is in T3
  wait <run> [--port 4747]        block until the run ends, pauses, is stuck or needs you; prints its summary
  usage --json [--range 7d|30d|90d|all] [--by day|week|month] [--project <folder>] [--port 4747]   print the
                                  Usage page's history from the running server as JSON: runs, agent time, tokens
                                  in and out and cost per day, week or month, by agent and by model, for the last
                                  30 days by day unless --range or --by say otherwise (90d groups by week, all by
                                  month). Every project's runs, or only --project's. Counts only that serve's data
                                  folder, and T3 runs only while it reads T3. A cost is only what an agent
                                  reported: "unpriced" counts runs with a step that reported none, never estimated
  checks <pr|branch> [--project <folder>]   read a PR's (number or link) or a branch's or SHA's CI checks on
                                  GitHub, now, without waiting or writing anything. Prints "checks: passing",
                                  "failing", "pending" or "none", then one line per failing or pending check
                                  (name, state, link). Exits 0 passing, 1 failing, 2 pending, 3 none or error.
                                  Skipped and neutral checks pass. The repo comes from the origin of --project,
                                  else of the git repo you run it from; a PR link names its own repo
    --wait --timeout <dur> [--interval <dur>]   while pending, sleep and read again, until passing, failing
                                  or none, or the timeout runs out: then it prints "checks: timeout" and the
                                  pending checks, and exits 4. --timeout is required, at most 6h (90s, 30m, 2h,
                                  1h30m); --interval defaults to 30s, at least 10s, and doubles (up to 5m) on a
                                  rate-limit reply; if every read was rate-limited it ends as an error (exit 3),
                                  and a timeout whose last read was rate-limited says so on stderr. Ctrl-C or SIGTERM stops the wait at once (exit 130); a
                                  cancelled run kills the wait outright (SIGKILL), with no exit code.
                                  The ci-gate flow wraps this, for a flow to drop in as a subflow

--root <folder> is the data folder for config.json, flows/ and runs/ (default AGENTFLOWS_HOME, else
~/.agentflows). init, flows, check, agents, compile, sim, sim save, copy, export, import, answer, start, run, serve, handoff, doctor, report and facts use it; install and
wait and usage talk to the running server, which uses the folder it was started with: they read its token from that
folder, so pass the same --root.

--project <folder> is the repo to use. Without it, serve, flows, check, start, compile, install, sim, sim save, copy, export, import and doctor use the git
repo you run them from (its main checkout, for a worktree) when it has a committed .agentflows/ folder;
serve then falls back to the project last picked in the editor. Flows come from three layers: the
built-in examples, your personal flows (<data>/flows) and the project's .agentflows/flows; on the same
id, personal wins over built-in. A project flow can't take a built-in or personal id: it is refused and
listed with both paths, and the flow you know stays.

Project trust: before sim, start, install or compile --out first uses a project flow, and again after any of
the project's .agentflows/flows or sims files changes, the command lists those files with their command steps
and asks whether to trust them. The trusted hashes go in config.json (trustedProjects). --trust answers yes
without asking; with no terminal to ask on (or CI set), the command stops instead. The editor asks in its
Start dialog.

Environment: T3CODE_HOME (T3 home, default ~/.t3; check reads its caches/, or says once it has none and AGENTFLOWS_T3_CLI is unset), T3CODE_WORKFLOWS (install target), AGENTFLOWS_T3_CLI (e.g. "node /path/bin.mjs"),
AGENTFLOWS_WORKTREES (default ~/.agentflows/worktrees), AGENTFLOWS_ALLOW_LIVE_T3=1 to allow installing into ~/.t3,
AGENTFLOWS_NO_WEB_BUILD=1 to stop serve rebuilding a stale web/dist in a checkout.`;

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: { out: { type: "string" }, input: { type: "string", multiple: true }, port: { type: "string" }, force: { type: "boolean" }, help: { type: "boolean", short: "h" }, "run-id": { type: "string" }, runs: { type: "string" }, root: { type: "string" }, project: { type: "string" }, yes: { type: "boolean", short: "y" }, tickets: { type: "string" }, code: { type: "string" }, agents: { type: "string" }, runner: { type: "boolean" }, "skip-doctor": { type: "boolean" }, agent: { type: "string" }, trust: { type: "boolean" }, model: { type: "string" }, wait: { type: "boolean" }, timeout: { type: "string" }, interval: { type: "string" }, to: { type: "string" }, edit: { type: "boolean" }, what: { type: "string" }, kind: { type: "string" }, logs: { type: "boolean" }, copy: { type: "boolean" }, brief: { type: "string" }, origin: { type: "string" }, detach: { type: "boolean" }, json: { type: "boolean" }, as: { type: "string" }, range: { type: "string" }, by: { type: "string" } },
});
const [command, ...rest] = values.help ? [] : positionals;
let opened: ReturnType<typeof openHome> | undefined;
const home = () => (opened ??= openHome(resolveHome(values.root)));
// shortcut: commands other than serve ignore the editor's last pick, since a pick can be stale for the folder you run from; add it if people ask.
const project = () => (values.project ? checkProject(resolve(values.project), home()) : findProject(process.cwd(), home()));
const library = () => loadLibrary(flowLayers(home(), project()));
/** serve's port: --port, else the default serve listens on. */
const port = values.port ?? "4747";
const server = `http://127.0.0.1:${port}`;
/** Calls the running server with the token it wrote to the data folder (#130), and says what to do when that fails. */
async function callServer(path: string, init: RequestInit = {}) {
  const dir = resolveHome(values.root);
  const token = readToken(dir);
  if (!token) throw new Error(`No API token at ${tokenFile(dir)}. Start agentflows serve first, and pass the --root it uses if that is not ${dir}.`);
  let res: Response;
  try {
    res = await fetch(`${server}${path}`, { ...init, headers: { ...init.headers, authorization: `Bearer ${token}` } });
  } catch (e) {
    throw new Error(`Nothing answers on ${server}: start agentflows serve, or pass the --port it uses. (${(e as Error).message})`);
  }
  const out = await res.json();
  if (res.status === 401) throw new Error(`The server on ${server} refused the token in ${tokenFile(dir)}. Either it serves another data folder, so pass the --root and --port it uses, or another serve on that folder wrote a newer token; stop the extra serves and try again.`);
  if (!res.ok) throw Object.assign(new Error(out.error), { trust: out.trust });
  return out;
}
/**
 * Starts a run of `req.flowId` on the `--input` values through the run-start module (#367), the one serve's run route
 * uses. Call trustBeforeStart first: a refusal here, untrusted included, becomes an error that says what to do.
 */
async function startHere(lib: Library, req: Omit<StartRequest, "input">) {
  try {
    return await startRun({ ...req, input, ...handoff() }, { home: home(), library: lib, project: project() });
  } catch (e) {
    throw e instanceof StartRefused ? new Error(refusalText(lib, req.flowId, e)) : e;
  }
}
/**
 * `--brief <file|->` and `--origin <app>[:<sessionId>]` (#394), read once. The brief comes from a file or stdin, never
 * from an argument, so it never shows in the process list. The start module checks it; a bad --origin is refused here.
 */
let readHandoff: { brief?: string; origin?: unknown } | undefined;
function handoff() {
  if (readHandoff) return readHandoff;
  let brief: string | undefined;
  if (values.brief !== undefined) {
    if (values.brief === "-" && process.stdin.isTTY) throw new Error("--brief - reads the brief from stdin; pipe it in, or pass a file.");
    try {
      brief = readFileSync(values.brief === "-" ? 0 : values.brief, "utf8");
    } catch (e) {
      throw new Error(`Can't read the brief from ${values.brief === "-" ? "stdin" : values.brief}: ${(e as Error).message}`);
    }
  }
  const origin = values.origin === undefined ? undefined : parseOrigin(values.origin);
  return (readHandoff = { ...(brief !== undefined ? { brief } : {}), ...(origin ? { origin } : {}) });
}
/** `--detach`: the run's id and its page on serve (no API token), for an agent to hand to the person and move on. */
function printDetached(runId: string) {
  console.log(runId);
  console.log(`${server}/#/run/${encodeURIComponent(runId)}`);
  console.error(`Started; follow it with  agentflows wait ${runId}  or open the link while agentflows serve runs on this data folder.`);
}
/**
 * Asks for trust when the start would be refused for it, before `start` takes over Ctrl-C for the agent check, so a
 * Ctrl-C at the prompt stops the CLI at once. It runs only the checks that write nothing and open no agent (checkStart),
 * so inputs still come before trust; other refusals are left to the start.
 */
async function trustBeforeStart(lib: Library, flowId: string) {
  try {
    checkStart({ flowId, input, ...handoff() }, { home: home(), library: lib, project: project() });
  } catch (e) {
    if (e instanceof StartRefused && e.refusal.kind === "untrusted") await confirmTrust(e.refusal.ask);
  }
}
/** A start refusal as the terminal shows it: the module's message, and what to do about it. */
function refusalText(lib: Library, flowId: string, e: StartRefused) {
  const r = e.refusal;
  switch (r.kind) {
    case "no-flow": {
      // A flow whose only file doesn't load is on the invalid list, so say what is wrong with that file.
      const broken = lib.invalid.find((f) => f.id === flowId);
      return broken ? new FlowIssues(broken.file, broken.issues).message : `No flow "${flowId}" here; agentflows check lists the flows.`;
    }
    case "not-ready":
      return [e.message, ...r.issues.map((i) => `${flowId}: ${i.code} at ${i.path}: ${i.message}`)].join("\n");
    case "missing-input":
      return `${e.message} Pass ${r.missing.map((id) => `--input ${id}=<value>`).join(" ")}.`;
    case "needs-substitution": {
      // The terminal can't ask it yet (#374), so it shows what the Start dialog would ask, with an agent that can run here.
      // A saved mapping that fails is fixed where it is saved; a new one gets the question's example, when it has one.
      const { file, asks } = r.question;
      const { example } = r;
      const unmapped = asks.filter((a) => !a.saved).map((a) => a.key);
      const saved = asks.filter((a) => a.saved).map((a) => `"${a.key}"`);
      const more = unmapped.length > 1 ? `, and likewise ${unmapped.slice(1).map((k) => `"${k}"`).join(", ")}` : "";
      return [
        e.message,
        ...asks.map((a) => `  ${a.key} (${a.steps.join(", ")}): ${a.why}`),
        ...(saved.length ? [`Fix ${saved.join(", ")} in ${file}.`] : []),
        ...(!unmapped.length ? [] : example ? [`To run them, ${substitutionHint(file, unmapped[0], example)}${more}.`] : ["No agent in the agent config can run here; install one, or fix its command in agents.json."]),
        "Or run every step on one agent with --agent <id>. Nothing ran.",
      ].join("\n");
    }
    case "untrusted":
      // Trusted a moment ago by trustBeforeStart, so a project file changed in between.
      return `${trustText(r.ask)}\n\nNothing ran: the project's files changed after this command trusted them. Read the list above, then run again.`;
    default:
      return e.message;
  }
}
const agentConfig = () => limitAgents(loadAgents(agentsFile(home().dir)), values.agents?.split(",").map((s) => s.trim()).filter(Boolean));
/** Runs `detect` with a signal that Ctrl-C aborts, since the agents it starts run in their own process groups. */
async function interruptible<T>(detect: (signal: AbortSignal) => Promise<T>) {
  const ctrl = new AbortController();
  const stop = () => ctrl.abort();
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  try {
    const out = await detect(ctrl.signal);
    if (ctrl.signal.aborted) throw new Error("cancelled");
    return out;
  } finally {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
  }
}
/**
 * The agents doctor checks: the loaded config, and the configured ids whose missing command fails (agents.json's, or
 * with --agents exactly those, since limitAgents keeps only them). init's skills offer uses the same set.
 */
const doctorAgents = () => {
  const agents = agentConfig();
  return { agents, configured: values.agents ? Object.keys(agents) : configuredAgentIds(agentsFile(home().dir)) };
};
/** `doctor`'s checks, on the worktrees folder flows make plus any fixture `folders`, and the active project's tracker, with the declared skills the install offer reuses. */
const preflight = async (folders: string[]) => {
  const projects = trackerScope();
  // Made here so serve's T3 runs find it at 0700 too; the compiled walker leaves a missing root to git and the umask (#134).
  const worktrees = ensureWorktreesRoot();
  const { agents, configured } = doctorAgents();
  const findings = doctor({
    env: process.env,
    node: process.versions.node,
    packageDir,
    agents,
    configuredAgents: configured,
    folders: [{ path: worktrees, kind: "worktrees" as const }, ...folders.map((f) => ({ path: resolve(f), kind: "fixture" as const }))],
    projects,
    ownerOnlyFolders: [
      { name: "data folder", path: home().dir },
      { name: "runs root", path: home().runsDir },
      { name: "worktrees root", path: worktrees },
    ],
  });
  const declared = await declaredHere(agents, startable(findings));
  if (declared.skills) {
    const after = findings.findLastIndex((f) => f.check.startsWith("agent"));
    findings.splice(after + 1, 0, ...checkSkillsInstalled(declared.declared, declared.skills, declared.ready, { agents: projects.configError ? [] : declinedAgents(home()), configFile: home().configFile }, agents));
  }
  return { findings, declared };
};
/** Another known project's ticket tracker kind; a `project.json` doctor can't read leaves it unknown, so one broken project doesn't stop serve. */
const trackerOf = (root: string) => {
  try {
    return readProject(root)?.tickets?.kind;
  } catch {
    return undefined;
  }
};
/** The project serve opens, as checkProject judges it: its tracker, or why `project.json` gave none (missing, or not valid JSON). */
const activeOf = (root: string, from: "flag" | "cwd" | "picked"): NonNullable<TrackerScope["active"]> => {
  if (!existsSync(projectFile(root))) return { root, from, file: "missing" };
  // readProject reports a read error as bad JSON, so a file that can't be read at all (mode, a folder) is told apart here.
  try {
    readFileSync(projectFile(root));
  } catch (e) {
    return { root, from, file: "unreadable", error: (e as NodeJS.ErrnoException).code ?? "read error" };
  }
  try {
    const tickets = readProject(root)?.tickets;
    return { root, from, ...(tickets && { tickets: tickets.kind, url: tickets.url }) };
  } catch {
    return { root, from, file: "invalid" };
  }
};
/**
 * What the tracker env check judges: the project serve opens and how it found it, the cwd's git repo when it has no
 * `.agentflows/project.json` yet (no `--project`), and the other projects config.json remembers, each with its tracker kind.
 */
function trackerScope(): TrackerScope {
  const cwd = process.cwd();
  // config.json is read for the last pick and the known projects; a malformed one becomes a finding, not a crash.
  let config: { project?: string; knownProjects?: string[] } = {};
  let configError: string | undefined;
  try {
    config = readConfig(home());
  } catch (e) {
    if (!(e instanceof SyntaxError)) throw e;
    configError = home().configFile;
  }
  // activeProject alone decides which project serve opens; `from` says which of its sources gave it, read off its answer.
  const folder = configError ? (values.project ? activeProject(home(), { flag: values.project }) : findProject(cwd, home())) : activeProject(home(), { flag: values.project, cwd });
  const root = folder && projectRoot(folder);
  const here = values.project ? null : findProject(cwd, home());
  const from = values.project ? "flag" : root && here && root === projectRoot(here) ? "cwd" : "picked";
  const repo = values.project ? null : gitRoot(cwd);
  const uninitialized = repo && !existsSync(projectFile(repo)) && !isDataFolder(repo, home()) ? repo : null;
  const known = [...new Set([...(config.knownProjects ?? []), ...(config.project ? [config.project] : [])].map((p) => projectRoot(p)))];
  return {
    active: root ? activeOf(root, from) : null,
    uninitialized,
    others: known.filter((p) => p !== root && existsSync(p)).map((p) => ({ root: p, tickets: trackerOf(p) })),
    ...(configError && { configError }),
  };
}
/**
 * The skills the flows here declare (#45; a project folder that can't be read leaves them out), and for the agents that
 * can start (`ready`), their installed skills and install commands. Plugin CLIs run only when some flow declares a skill.
 */
async function declaredHere(agents: ReturnType<typeof agentConfig>, ready: string[]) {
  let declared: string[] = [];
  let here: string | undefined;
  try {
    here = project() ?? undefined;
    declared = declaredSkills(library().values());
  } catch {}
  const ids = declared.length ? ready : [];
  const skills: SkillsHere | undefined = ids.length ? await detectSkills(agents, new Map(ids.map((id) => [id, declared])), { userHome: homedir(), project: here }) : undefined;
  return { agents, declared, ready: ids, skills };
}
/**
 * init and doctor's offer to install each of `ids`' missing declared skills (#45). It asks only with a terminal on stdin
 * and stdout and neither --yes nor CI set; otherwise it prints the commands and changes nothing.
 */
async function offerSkills(found: Awaited<ReturnType<typeof declaredHere>>, ids: string[], ask: (question: string) => Promise<string>) {
  if (!found.skills || !ids.length) return;
  const attended = !values.yes && !isCI() && Boolean(process.stdin.isTTY) && Boolean(process.stdout.isTTY);
  await offerSkillInstalls({
    home: home(),
    config: found.agents,
    agents: ids,
    declared: found.declared,
    here: found.skills,
    ask: attended ? ask : undefined,
    log: (line) => console.log(line),
    userHome: homedir(),
  });
}
/** The override warnings for the broken files of `id` (#260): `check` prints them in its report on stdout; the other
 * commands put them on stderr, since `compile` writes the workflow source to stdout. */
const overrideLine = (f: InvalidFlow) => f.inEffect && `warning: ${overrideWarning(f, f.inEffect)}`;
const warnOverride = (lib: Library, id: string) => {
  for (const f of lib.invalid) {
    const line = f.id === id && overrideLine(f);
    if (line) console.error(line);
  }
};
/**
 * Asks before a run, install or compile uses a project flow the user has not trusted as it is now (#165): lists what
 * `ask` asks to trust (the project's flows and sims with their command steps) and trusts it on --trust or a y; refuses
 * with no terminal to ask on.
 */
async function confirmTrust(ask: TrustAsk) {
  console.error(trustText(ask));
  if (!values.trust) {
    if (!process.stdin.isTTY || isCI()) throw new Error("Not trusted, so nothing ran. Read the files above, then run again with --trust, or trust them from the Start dialog in the editor.");
    const asker = lineAsker(process.stdin, process.stderr);
    const answer = await asker.ask("Trust this project's flows and sims and go on? (y/N)", "").finally(() => asker.close());
    if (!/^y(es)?$/i.test(answer)) throw new Error("Not trusted, so nothing ran.");
  }
  trustProject(home(), ask.project, hashesOf(ask));
  console.error(`Trusted. ${ask.files.length} file(s) recorded in ${home().configFile}; a change to any of them asks again.`);
}
let openedRuns: Runs | undefined;
let t3DbWarned = false;
/** The run source on this data folder, with T3's runs when AGENTFLOWS_T3_CLI is set: the one serve opens too. */
const runs = () =>
  (openedRuns ??= openRuns(
    { runsDir: home().runsDir },
    // Warned at once: a run whose input only the database holds is refused next for naming no project folder, and this says why.
    { cli: t3CliOf(), warn: (e) => void (t3DbWarned ||= (console.error(`warning: T3's database could not be read, so the run's input and linked PRs may be missing: ${e.message.split("\n")[0]}`), true)) },
    { library: (folder) => (folder ? loadLibrary(flowLayers(home(), folder)) : library()) },
  ));
/**
 * Reads `runId` through the run source with `use`; a run in neither the runs folder nor T3 gets a message that says where
 * it was looked for. The id also names a folder in the runs folder, so one that can't is refused before anything is read.
 */
async function withRun<T>(runId: string, verb: string, use: (runs: Runs) => Promise<T>): Promise<T> {
  const { runsDir } = home();
  if (!isRecordableRunId(runId)) throw new Error(`Not a run id Flows can ${verb}: ${JSON.stringify(runId)}`);
  // With no T3 CLI, no adapter has a run outside the runs folder, so sourceOf refuses it (404): T3's case below says why.
  const inRunsFolder = (() => {
    try {
      return runs().sourceOf(runId) !== "t3";
    } catch {
      return false;
    }
  })();
  if (inRunsFolder) return use(runs());
  if (!t3CliOf()) throw new Error(`No run ${runId} in ${runsDir}, and AGENTFLOWS_T3_CLI is not set, so T3's runs can't be read.`);
  // Only a failed `t3 workflow show` means T3 has no such run (or is down); the run source's refusals and a failed
  // signal or cancel pass through as they are.
  return use(runs()).catch((e: Error) => {
    throw e.message.startsWith("t3 workflow show ") ? new Error(`No run ${runId} in ${runsDir}, and T3 can't show it: ${e.message.split("\n")[0]}`) : e;
  });
}
/** Opens the brief in $VISUAL or $EDITOR (vi when neither is set) and returns what was saved, escaped again (#288). */
function editBrief(brief: string) {
  const dir = mkdtempSync(join(tmpdir(), "flows-handoff-"));
  const file = join(dir, "brief.md");
  try {
    writeFileSync(file, brief, { mode: 0o600 });
    const [cmd, ...args] = (process.env.VISUAL || process.env.EDITOR || "vi").split(" ").filter(Boolean);
    const r = spawnSync(cmd, [...args, file], { stdio: "inherit" });
    if (r.error || r.status !== 0) throw new Error(`The editor (${cmd}) did not finish cleanly, so nothing was handed off.`);
    const edited = escapeBrief(readFileSync(file, "utf8")).trim();
    if (!edited) throw new Error("The brief is empty, so nothing was handed off.");
    return edited;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const input = Object.fromEntries((values.input ?? []).map((kv) => [kv.slice(0, kv.indexOf("=")), kv.slice(kv.indexOf("=") + 1)]));

try {
  switch (command) {
    case "init": {
      const ci = isCI();
      let asker: ReturnType<typeof lineAsker> | undefined;
      try {
        await init({
          cwd: values.project ? checkProject(resolve(values.project), { dir: resolveHome(values.root) }) : process.cwd(),
          dataDir: resolveHome(values.root),
          flags: { yes: values.yes || ci, tickets: values.tickets, code: values.code },
          ask: (question, current) => (asker ??= lineAsker(process.stdin, process.stdout)).ask(question, current),
          log: (line) => console.log(line),
        });
        // The agents that can start here, as doctor finds them, get the offer for the skills the flows here declare (#45).
        // init's own work is written by now, so a failure here (an unreadable agents.json) only skips the offer.
        try {
          const { agents, configured } = doctorAgents();
          const found = await declaredHere(agents, startable(checkAgents(agents, configured, process.env)));
          await offerSkills(found, found.ready, (question) => (asker ??= lineAsker(process.stdin, process.stdout)).ask(question, ""));
        } catch (e) {
          console.log(`Skipped the skills offer: ${(e as Error).message}`);
        }
      } finally {
        asker?.close();
      }
      break;
    }
    case "flows": {
      const flows = listFlows(library());
      console.log(values.json ? JSON.stringify({ flows }, null, 2) : flowsText(flows));
      break;
    }
    case "check": {
      const lib = library();
      const caches = join(t3Home(), "caches");
      // With no T3 CLI and no T3 caches, T3's model lists are skipped, and one line says so instead of a warning per model (#190).
      const t3SetUpHere = t3SetUp(caches);
      const flows = [...lib.values()].filter((f) => !rest[0] || f.id === rest[0]);
      if (!t3SetUpHere && flows.length)
        console.log(
          `note models_not_checked: ${caches} has no model caches and AGENTFLOWS_T3_CLI is unset, so the flows' models were not checked against T3${values.runner ? "; the runner lines below check them against the agents here." : "; run `check --runner` to check them against the agents here."}`,
        );
      const agentsPath = agentsFile(home().dir);
      const permissions = readableMode(agentsPath);
      // agents.json can hold env keys (F7, #134).
      if (permissions !== null) console.log(`warning agents_file_readable: ${agentsPath} is readable by its group or other users (mode ${octalMode(permissions)}); it can hold env keys, so run chmod 600 on it.`);
      let runner: ((flow: (typeof flows)[number]) => ReturnType<typeof checkRunner>) | undefined;
      if (values.runner) {
        const config = agentConfig();
        const pick = { ...(values.agent ? { agent: values.agent } : {}), ...(values.model ? { model: values.model } : {}) };
        checkPick(config, pick);
        // --agent bypasses the store, so it still works while the file is broken.
        const subs = pick.agent ? NO_SUBSTITUTIONS : substitutionStore(home().dir);
        for (const key of unusedSubstitutions(lib, subs.map)) console.log(`warning runner substitution_unused: "${key}" in ${subs.file} matches no step of any flow here; check it for a typo.`);
        const detected = await interruptible((signal) => detectForCheck(flows.map((f) => f.id), lib, config, pick, subs.map, signal));
        // Every agent is read, since the decision-9 note compares them; install commands only for the ones that lack a skill.
        const skills = await detectSkills(config, skillNeeds(flows.map((f) => f.id), lib, config, pick, subs.map), { userHome: homedir(), project: project() ?? undefined }, Object.keys(config));
        const tag = (issues: Issue[]) => issues.map((i) => ({ ...i, code: `runner ${i.code}` }));
        runner = (flow) => {
          const r = checkRunner(flow.id, lib, config, detected, runtimeModeOf(home()), pick, subs);
          return { errors: tag(r.errors), warnings: tag([...r.warnings, ...checkDeclaredSkills(flow.id, lib, config, skills, pick, subs.map)]) };
        };
      }
      // Without --runner, a step's agent is the one its model's instance id names in agents.json, or a substitution maps it
      // to, with no session opened (#45). A broken agents.json or substitutions file leaves this out; check --runner reports it.
      let declared: ((flow: (typeof flows)[number]) => Issue[]) | undefined;
      if (!values.runner && flows.length) {
        let config: ReturnType<typeof agentConfig> | undefined;
        let subs: ReturnType<typeof substitutionStore>["map"] = {};
        try {
          config = agentConfig();
          subs = substitutionStore(home().dir).map;
        } catch {
          config = undefined;
        }
        // Only the agents that steps declaring skills resolve to are read; with none, no plugin CLI runs.
        const needs = config ? skillNeeds(flows.map((f) => f.id), lib, config, {}, subs) : new Map();
        if (config && needs.size) {
          const skills = await detectSkills(config, needs, { userHome: homedir(), project: project() ?? undefined });
          declared = (flow) => checkDeclaredSkills(flow.id, lib, config, skills, {}, subs, false);
        }
      }
      let bad = 0;
      for (const flow of flows) {
        const models = t3SetUpHere ? checkModels(flow, caches) : { errors: [], warnings: [] };
        const onRunner = runner?.(flow);
        const issues = [...checkReadiness(flow, lib), ...models.errors, ...(onRunner?.errors ?? [])];
        bad += issues.length ? 1 : 0;
        console.log(`${issues.length ? "NOT READY" : "ready    "} ${flow.id} v${flow.version} (${lib.sourceOf(flow.id)})`);
        for (const i of issues) console.log(`  ${i.code} at ${i.path}: ${i.message}`);
        for (const i of [...flowWarnings(flow), ...models.warnings, ...(onRunner?.warnings ?? []), ...(declared?.(flow) ?? [])]) console.log(`  warning ${i.code} at ${i.path}: ${i.message}`);
      }
      for (const flow of lib.invalid) {
        if (rest[0] && flow.id !== rest[0]) continue;
        bad++;
        console.log(`INVALID   ${flow.file} (${flow.source})`);
        for (const i of flow.issues) console.log(`  ${i.code}${i.path ? ` at ${i.path}` : ""}: ${i.message}`);
        const line = overrideLine(flow);
        if (line) console.log(`  ${line}`);
      }
      if (rest[0] && !lib.has(rest[0]) && !lib.invalid.some((f) => f.id === rest[0])) throw new Error(`No flow "${rest[0]}".`);
      process.exitCode = bad ? 1 : 0;
      break;
    }
    case "agents": {
      const config = agentConfig();
      const detected = await interruptible((signal) => detectAgents(config, signal));
      for (const [id, d] of Object.entries(detected)) {
        if (d.problem) {
          console.log(`missing ${id}: ${d.problem}`);
          continue;
        }
        const info = d.info && [d.info.title ?? d.info.name, d.info.version].filter(Boolean).join(" ");
        console.log(`ready   ${id} (${config[id].command.join(" ")}${info ? `, ${info}` : ""})`);
        console.log(`  models: ${d.models ? d.models.join(", ") || "none" : `not listed over ACP${config[id].modelArg ? `; set through ${config[id].modelArg}` : ""}`}`);
        const model = modelOption(d.options ?? []);
        for (const o of d.options ?? []) if (o !== model) console.log(`  ${o.id}: ${o.values.join(", ")}`);
      }
      process.exitCode = Object.values(detected).every((d) => d.problem) ? 1 : 0;
      break;
    }
    case "compile": {
      const lib = library();
      warnOverride(lib, rest[0]);
      if (values.out) {
        // A file written to T3's workflows folder runs when T3 starts it, so it goes through the same checks as install.
        const deps = { home: home(), openRuns: runs().openT3Runs(), askTrust: confirmTrust };
        const done = await installFlow({ flowId: rest[0], project: project(), target: { file: values.out }, force: values.force === true }, deps);
        if (done.note) console.log(done.note);
        console.log(`wrote ${done.path} (hash ${done.hash})`);
      } else process.stdout.write(compileFlow(rest[0], lib, "t3", runtimeModeOf(home())).source);
      break;
    }
    case "sim": {
      if (rest[0] === "save") {
        if (!rest[1]) throw new Error("Which run? agentflows sim save <run> [--out file] [--force]");
        const { flowId, script } = simFromRun(values.runs ?? home().runsDir, rest[1]);
        const proj = project();
        if (!values.out && !proj) throw new Error("No project here to save into; run from one, or pass --project <folder> or --out <file>.");
        if (!values.out) {
          // sim reads the project's sims folder only for the project's own flows (#189), so a script saved there for
          // a built-in or personal flow would never replay and would fail check as a shadow.
          const lib = library();
          const source = lib.sourceOf(flowId);
          // A project flow file that doesn't load is on the invalid list, not in the library, so sourceOf misses it.
          const broken = source ? undefined : lib.invalid.find((f) => f.id === flowId && f.source === "project");
          if (broken)
            throw new Error(
              `${flowId} is a project flow, but ${broken.file} doesn't load: ${broken.issues[0]?.message.replace(/\.$/, "")}. Fix it and run sim save again, or pass --out <path> to save the script elsewhere.`,
            );
          if (source !== "project")
            throw new Error(
              source
                ? `${flowId} is a ${source} flow (${lib.fileOf(flowId)}), and sim reads the project's .agentflows/sims only for the project's own flows; pass --out <path> to save it elsewhere.`
                : `${flowId} is not a flow in this project, and sim reads the project's .agentflows/sims only for the project's own flows; pass --out <path> to save it elsewhere.`,
            );
        }
        // Where simScriptFile looks first; home.ts is a one-way door, so the path is built here rather than shared.
        const file = values.out ?? join(projectFolder(projectRoot(proj!)), "sims", `${flowId}.sim.json`);
        writeSimScript(file, script, values.force === true);
        console.log(`wrote ${file}`);
        break;
      }
      const lib = library();
      // The warnings come first: a broken file that another flow stands in for explains a refusal that names the other one.
      for (const f of lib.invalid) {
        const shadow = f.id === rest[0] && f.issues.find((i) => i.code === "shadows");
        if (shadow) console.error(`warning: ${f.file} is not used: ${shadow.message}`);
      }
      warnOverride(lib, rest[0]);
      await trustBeforeStart(lib, rest[0]);
      const { runId, child } = await startHere(lib, { flowId: rest[0], engine: "sim", ...(values["run-id"] ? { runId: values["run-id"] } : {}) });
      if (values.detach) {
        printDetached(runId);
        break;
      }
      console.log(`run ${runId}: answer questions with  agentflows answer ${runId} <step> <choice>`);
      child.ref();
      await once(child, "exit");
      const { runsDir } = home();
      const detail = readRun(join(runsDir, runId));
      if (!detail) throw new Error(`runner did not start ${runId}: ${readFileSync(join(runsDir, runId, "runner.log"), "utf8").slice(-2000)}`);
      console.log(JSON.stringify(detail.run, null, 2));
      break;
    }
    case "run": {
      const runsDir = values.runs ?? home().runsDir;
      const detail = await runRecorded(runsDir, rest[0], () => simOf(runsDir, rest[0]));
      console.log(`${detail.run.runId} ${detail.run.status}${detail.run.detail ? `: ${detail.run.detail}` : ""}`);
      break;
    }
    case "start": {
      if (!rest[0]) throw new Error("Which flow? agentflows start <flow> [--agents id,...] [--agent id [--model m]] [--brief <file|-> [--origin <app>[:<id>]]] [--detach]");
      const lib = library();
      warnOverride(lib, rest[0]);
      const { runsDir } = home();
      const pick = { ...(values.agent ? { agent: values.agent } : {}), ...(values.model ? { model: values.model } : {}) };
      await trustBeforeStart(lib, rest[0]);
      // A terminal Ctrl-C reaches neither the agents of the check before the run nor the detached runner, so it is passed on:
      // the check's signal aborts (its sessions close), then the runner is cancelled through cancel.json.
      const checking = new AbortController();
      let started: Started | undefined;
      let stopping = false;
      const stop = () => {
        if (stopping) process.exit(130);
        stopping = true;
        if (!started) return checking.abort();
        // This process holds the live runner, so cancel.json alone reaches it; cancelRun could start a second runner before it takes its lock.
        requestCancel(runsDir, started.runId, "cancelled from the terminal");
        console.log(`cancelling ${started.runId}...`);
      };
      process.on("SIGINT", stop);
      process.on("SIGTERM", stop);
      try {
        const limit = values.agents?.split(",").map((s) => s.trim()).filter(Boolean);
        started = await startHere(lib, { flowId: rest[0], engine: "runner", ...(values["run-id"] ? { runId: values["run-id"] } : {}), agents: { pick, limit }, signal: checking.signal });
        const { runId, child, substitutionsFile } = started;
        for (const [key, m] of Object.entries(readStart(runsDir, runId).models ?? {})) if (m.by === "substitution") (values.detach ? console.error : console.log)(`substituted: ${key} -> ${targetText(m)} (${substitutionsFile})`);
        // The runner is detached and unref'd, so this process can exit while the run goes on.
        if (values.detach) {
          printDetached(runId);
          break;
        }
        console.log(`run ${runId} in ${join(runsDir, runId)}: answer questions with  agentflows answer ${runId} <step> <choice>`);
        console.log("Ctrl-C cancels the run; a second Ctrl-C leaves it finishing its cancel in the background.");
        child.ref();
        await once(child, "exit");
      } finally {
        process.off("SIGINT", stop);
        process.off("SIGTERM", stop);
      }
      const { runId } = started;
      const detail = readRun(join(runsDir, runId));
      if (!detail) throw new Error(`runner did not start ${runId}: ${readFileSync(join(runsDir, runId, "runner.log"), "utf8").slice(-2000)}`);
      console.log(JSON.stringify(detail.run, null, 2));
      if (detail.run.status !== "completed") process.exitCode = 1;
      for (const s of detail.steps)
        if (s.kind === "agent")
          console.log(`${s.name}: ${s.status}, ${s.usage?.totalTokens ?? 0} tokens${s.usage?.cost ? `, ${s.usage.cost.amount} ${s.usage.cost.currency}` : ""}${s.status === "failed" && s.detail ? `\n  ${stepError(s.detail)}` : ""}`);
      break;
    }
    case "copy":
    case "export":
    case "import": {
      if (!rest[0]) throw new Error(command === "import" ? "Which file? agentflows import <file> [--to personal|project] [--as <id>]" : `Which flow? agentflows ${command} <flow>${command === "copy" ? " --as <id>" : ""}`);
      if (command !== "import" && values.to !== undefined) throw new Error(`--to is for import; ${command === "copy" ? "copy always writes into the project" : "export writes a file (--out)"}.`);
      if (values.to !== undefined && values.to !== "personal" && values.to !== "project") throw new Error("--to is personal or project.");
      if (command === "export" && values.as !== undefined) throw new Error("--as is for copy and import; an export keeps the flow's id, and the importer picks a new one with --as.");
      if (command === "copy" && !values.as) throw new Error("Name the project copy: --as <id>. A project flow can't take a built-in or personal id.");
      let asker: ReturnType<typeof lineAsker> | undefined;
      const deps: ShareDeps = {
        home: home(),
        project: project(),
        config: agentConfig(),
        userHome: homedir(),
        log: (line) => console.log(line),
        confirm: terminalConfirm({
          yes: !!values.yes,
          stdinTTY: !!process.stdin.isTTY,
          stdoutTTY: !!process.stdout.isTTY,
          ci: isCI(),
          ask: (question) => (asker ??= lineAsker(process.stdin, process.stderr)).ask(question, ""),
          say: (line) => console.error(line),
        }),
      };
      try {
        if (command === "copy") await runCopy(deps, rest[0], values.as);
        else if (command === "export") await runExport(deps, rest[0], values.out, !!values.force);
        else await runImport(deps, rest[0], values.to as FlowSource | undefined, values.as);
      } finally {
        asker?.close();
      }
      break;
    }
    case "answer":
      if (!rest[0] || !rest[1] || !rest[2]) throw new Error("Which answer? agentflows answer <run> <step> <choice> [reason]");
      await withRun(rest[0], "answer", (r) => r.answer(rest[0], { step: rest[1], choice: rest[2], ...(rest[3] ? { reason: rest[3] } : {}) }));
      break;
    case "doctor": {
      const { findings, declared } = await preflight(rest);
      console.log(report(findings, { color: useColor(process.stdout, process.env), home: homedir(), summary: true }));
      if (failed(findings)) process.exitCode = 1;
      // The offer reads and writes config.json, so a malformed one (its FAIL above) skips it.
      if (findings.some((f) => f.check === "config")) break;
      // Each agent whose skills finding warns gets the offer, except a declined one, whose warning above already says so;
      // serve's doctor only prints (#45).
      const declined = declinedAgents(home());
      const lacking = findings.filter((f) => f.check.startsWith(SKILLS_CHECK) && f.status === "warn").map((f) => f.check.slice(SKILLS_CHECK.length)).filter((id) => !declined.includes(id));
      if (lacking.length) console.log("");
      let asker: ReturnType<typeof lineAsker> | undefined;
      try {
        await offerSkills(declared, lacking, (question) => (asker ??= lineAsker(process.stdin, process.stdout)).ask(question, ""));
      } catch (e) {
        // The findings are printed by now; a failed write (a read-only data folder) only cuts the offer short, as after init.
        console.log(`Skipped the skills offer: ${(e as Error).message}`);
      } finally {
        asker?.close();
      }
      break;
    }
    case "serve": {
      if (!values["skip-doctor"]) {
        const { findings } = await preflight([]);
        const said = servePreflight(findings, { color: useColor(process.stderr, process.env), home: homedir() });
        if (said.text) console.error(said.text);
        if (!said.start) process.exit(1);
      }
      const listen = Number(port);
      const token = newToken();
      const listening = startServer({
        home: home(),
        projectFlag: values.project,
        cwd: process.cwd(),
        port: listen,
        workflowsDir: process.env.T3CODE_WORKFLOWS ?? null,
        t3Cli: process.env.AGENTFLOWS_T3_CLI ? process.env.AGENTFLOWS_T3_CLI.split(" ") : null,
        rebuildWeb: process.env.AGENTFLOWS_NO_WEB_BUILD === "1" ? undefined : () => ensureWebBuild(packageDir),
        token,
      });
      // The token changes on every start, so an old link or bookmark asks for the new one.
      listening.once("listening", () => console.log(`agentflows on http://127.0.0.1:${port}/#token=${token}\nData folder: ${home().dir} (runs, usage and settings; the Usage page counts only this one)\nThe CLI and the Copilot extension read the token from ${tokenFile(home().dir)}.`));
      break;
    }
    case "install": {
      if (!rest[0]) throw new Error("Which flow? agentflows install <flow> [--force]");
      const install = () => callServer(`/api/flows/${encodeURIComponent(rest[0])}/install`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ force: values.force === true, project: project() }) });
      // Serve checks trust; on its 409 list this asks here, where there is a terminal, and tries once more. Serve reads the
      // same config.json when it shares this --root, so a second list means a project file changed after this trusted it.
      const out = await install().catch(async (e) => {
        if (!e.trust) throw e;
        await confirmTrust(e.trust);
        return install().catch((again) => {
          if (!again.trust) throw again;
          throw new Error(`${trustText(again.trust)}\n\nNothing was installed: the project's files changed after this command trusted them. Read the list above, then run install again.`);
        });
      });
      console.log(`installed ${rest[0]} v${out.version} at ${out.path}${out.note ? `\n${out.note}` : ""}`);
      break;
    }
    case "handoff": {
      if (!rest[0]) throw new Error("Which run? agentflows handoff <run> [--to t3|claude|copilot] [--edit] [--yes]");
      const to = values.to;
      if (to !== undefined && !isHandoffTarget(to)) throw new Error(`Unknown target "${to}". Pick one of ${HANDOFF_TARGETS.join(", ")}.`);
      const { view, folder, brief, warnings } = await withRun(rest[0], "hand off", (r) => r.handoff(rest[0]));
      const terminal = Boolean(process.stdin.isTTY) && !isCI();
      await handOff(
        { runId: rest[0], runsDir: home().runsDir, source: view.engine, startedFrom: view.startedFrom, origin: view.origin, folder, brief, warnings, to, edit: values.edit, yes: values.yes },
        {
          probes: realProbes(),
          launch: { run: execNoShell, detach: launchDetached },
          terminal,
          ask: async (question) => {
            const asker = lineAsker(process.stdin, process.stderr);
            return asker.ask(question, "").finally(() => asker.close());
          },
          edit: editBrief,
          show: (text) => console.log(text),
          note: (text) => console.error(text),
        },
      );
      break;
    }
    case "report": {
      const kind = kindArg(values.kind);
      const token = readToken(resolveHome(values.root));
      const include = { logs: !!values.logs };
      const { facts, ctx } = rest[0] ? await withRun(rest[0], "report on", (r) => r.reportInputs(rest[0], token)) : reportInputs(null, token);
      const build = (what: string, logsCopied: boolean) => buildReport(facts, ctx, { kind, what, include, logsCopied });
      const terminal = Boolean(process.stdin.isTTY) && !isCI();
      await printReport({ what: values.what, copy: values.copy }, build, {
        terminal,
        ask: async (question) => {
          const asker = lineAsker(process.stdin, process.stderr);
          return asker.ask(question, "").finally(() => asker.close());
        },
        open: browserOpener({ terminal: terminal && Boolean(process.stdout.isTTY), env: process.env, platform: process.platform }),
        copy: clipboard(process.platform),
        show: (text) => console.log(text),
        note: (text) => console.error(text),
      });
      break;
    }
    case "wait": {
      for (;;) {
        const runs: RunSummary[] = await callServer("/api/runs");
        const run = runs.find((r) => r.runId === rest[0]);
        if (!run) throw new Error(`No run ${rest[0]} on ${server}/api/runs`);
        if (!isActiveRun(run.status) || run.stuck || run.needsYou) {
          console.log(JSON.stringify(run, null, 2));
          break;
        }
        await new Promise((r) => setTimeout(r, 5000));
      }
      break;
    }
    case "facts": {
      if (!rest[0]) throw new Error("Which run? agentflows facts <run> [--json]");
      if (values.runs !== undefined) throw new Error("agentflows facts reads the runs folder of a data folder: pass --root <folder>, not --runs.");
      // Reads only: the runs folder isn't created, as home() would.
      const report = readFacts(join(resolveHome(values.root), "runs"), rest[0]);
      console.log(values.json ? JSON.stringify(factsJson(report), null, 2) : renderFacts(report));
      break;
    }
    case "usage": {
      if (!values.json) throw new Error("agentflows usage prints JSON only, for now: pass --json.");
      // Checked like every other command's --project, and as its main checkout, which is how runs record their project.
      const proj = values.project ? mainRepo(checkProject(resolve(values.project), home())) : null;
      const query = new URLSearchParams({ ...(values.range ? { range: values.range } : {}), ...(values.by ? { by: values.by } : {}), ...(proj ? { project: proj } : {}) });
      const { dataFolder, t3, history } = await callServer(`/api/usage?${query}`);
      console.log(JSON.stringify(usageJson({ dataFolder, t3, history, project: proj }), null, 2));
      break;
    }
    case "checks": {
      const ctrl = new AbortController();
      const stop = () => ctrl.abort();
      process.on("SIGINT", stop);
      process.on("SIGTERM", stop);
      try {
        if (!rest[0]) throw new Error("Which PR or branch? agentflows checks <pr|branch> [--project <folder>] [--wait --timeout <duration>]");
        const target = targetOf(rest[0]);
        const wait = waitOptions(values);
        const dir = resolve(values.project ?? process.cwd());
        const origin = originOf(gitRoot(dir) ?? dir);
        const repo = origin ? repoOf(origin) : null;
        const read = () => readChecks(target, repo, (args) => runGh(args, ctrl.signal));
        const result = wait ? await waitForChecks(read, { ...wait, signal: ctrl.signal }) : await read();
        if ("note" in result && result.note) console.error(result.note);
        console.log(renderChecks(result));
        process.exitCode = CHECKS_EXIT[result.state];
      } catch (e) {
        console.error(ctrl.signal.aborted ? "checks: cancelled" : (e as Error).message);
        process.exitCode = ctrl.signal.aborted ? CHECKS_EXIT.cancelled : CHECKS_EXIT.error;
      } finally {
        process.off("SIGINT", stop);
        process.off("SIGTERM", stop);
      }
      break;
    }
    default:
      console.log(USAGE);
      process.exitCode = command ? 1 : 0;
  }
} catch (e) {
  if (e instanceof FlowIssues) for (const i of e.issues) console.error(`${e.flowId}: ${i.code} at ${i.path}: ${i.message}`);
  else console.error((e as Error).message);
  process.exitCode = 1;
}
