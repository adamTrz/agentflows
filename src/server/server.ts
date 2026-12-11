// Local server for the editor and run canvas. Binds to 127.0.0.1 only; open it in T3's Browser panel
// (preview_open with { kind: "environment-port", port }) or any browser on this machine.
import { execFile, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, extname, isAbsolute, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { compileFlow, FlowIssues, flowIdOf, installedProject, loadLibrary, workflowName, type Library } from "../compiler/compile.ts";
import { nodeIdOfStep, type Flow, type FlowSource, type RuntimeMode } from "../model/flow.ts";
import { missingInputs, withDefaults } from "../model/inputs.ts";
import { checkReadiness, validateFlow } from "../model/validate.ts";
import { isOpenRun, type HandoffEntry, type ListedRun, type Produced, type PullRequest, type RunSource, type RunSummary, type RunTags, type Ticket } from "../model/run.ts";
import { agentsFile, checkModels, commandProblem, limitAgents, loadAgents, resolveOne, startAgents, stepsByKey, substitutionAsks, type AgentConfig, type Ask } from "../runner/agents.ts";
import { checkDeclaredSkills, detectSkills, runCli, skillNeeds, type RunCli, type SkillsHere } from "../skills.ts";
import { NO_SUBSTITUTIONS, parseTarget, saveSubstitutions, targetText, substitutionStore, type SubstitutionStore, type Substitutions } from "../runner/substitutions.ts";
import { orphans, spawnRunner } from "../runner/runner.ts";
import { startSim } from "../sim/run.ts";
import { outputsIn, PRODUCED_LINE } from "../../web/src/outputs.ts";
import { retrustOwnWrite, trustNeeded, trustProject, untrusted } from "../trust.ts";
import { activeProject, checkProject, withoutCredentials, flowLayers, mainRepo, migrateDefaults, originOf, packageDir, projectFile, projectFolder, projectRoot, readConfig, readProject, rememberProject, runtimeModeOf, simScriptFile, writeConfig, writeProject, type Home } from "../home.ts";
import { briefFromRun, CLAUDE_PROMPT_LIMIT, escapeBrief, execNoShell, handoffDisclaimer, handoffRefusal, handoffTargets, HANDOFF_TARGETS, isHandoffTarget, launchAndRecord, launchDetached, isRecordableRunId, readHandoffs, realProbes, type LaunchDeps, type TargetProbes, type TargetState } from "../handoff.ts";
import { noteStartedFrom, requestedStart, startedFromOf } from "./started-from.ts";
import { runWorktree, stopServersIn, sweepKeepingOpenRuns, SWEEP_EVERY_MS } from "./cleanup.ts";
import { createRunSource, type RunAdapter } from "./run-source.ts";
import { agentRuns } from "./agent-runs.ts";
import { agentModelsCache } from "./agent-models.ts";
import { simRuns } from "./sim-runs.ts";
import { openT3RunFolders, t3Command, t3Runs } from "./t3-runs.ts";
import { readT3Db, t3LinkedPrs, t3RunInputs } from "./t3-db.ts";
import { newToken, runLink, sameToken, tokenFile, tokenOf, writePrivate, writeToken } from "./token.ts";
import { buildReport, isReportKind, REPORT_ITEMS, REPORT_KINDS, type ReportItem } from "../report.ts";
import { reportInputs } from "../report-facts.ts";

export type ServerOptions = {
  home: Home;
  /** `--project`: the project to start on. Else the project found from `cwd`, else the last pick. */
  projectFlag?: string;
  /** The folder `serve` runs from; left out, no project is looked for there. */
  cwd?: string;
  port: number;
  /** Where Install writes generated files: T3CODE_WORKFLOWS of the T3 server that should run them. */
  workflowsDir: string | null;
  /** How to call the `t3` CLI, e.g. ["node", "/path/apps/server/dist/bin.mjs"]. */
  t3Cli: string[] | null;
  /** Where runs come from; tests pass an in-memory adapter. Defaults to the Flows runner, then T3. */
  runAdapters?: RunAdapter[];
  /** The home folder agents read their skills from (`~/` in agents.json); tests pass a fixture. Defaults to the user's. */
  userHome?: string;
  /** Runs an agent's plugin CLI (`claude plugin list --json`) for skill detection; tests pass a stand-in. Defaults to `runCli`. */
  skillsCli?: RunCli;
  /** Posts a notification; tests pass a recorder. Defaults to a macOS notification. */
  notify?: (title: string, text: string, runId: string) => void;
  /** Brings web/dist up to date once the port is bound (#77); pages wait on it with a short "rebuilding" page. */
  rebuildWeb?: () => Promise<unknown>;
  /** The API token (#130), written to `<data>/server.token` once the port is bound. Left out, a new random one. */
  token?: string;
  /** How many run event streams may be open at once; defaults to MAX_STREAMS. */
  maxStreams?: number;
  /** How hand-offs (#303) find the apps and launch them; tests pass stand-ins. Defaults to this machine, with `t3Cli`. */
  handoff?: { probes?: TargetProbes; run?: LaunchDeps["run"]; detach?: LaunchDeps["detach"] };
};

/** How long the Start dialog's skill notes reuse what the agents' plugin lists said; an install shows within this. */
export const SKILLS_TTL_MS = 30_000;
/** How many detections the Start dialog's notes keep at once (agents.json, project and needs pairs); the oldest goes first. */
const SKILLS_CACHE_MAX = 16;

/** The largest request body the API reads, in bytes. A bigger one is cut off while it streams in. */
export const MAX_BODY = 2_000_000;
/** Run event streams open at once: each polls its run, so a client opening them without end would load the machine. */
export const MAX_STREAMS = 32;

/**
 * Reads a request body, refusing it once it passes `limit` bytes, before the rest arrives. It listens for chunks rather
 * than leaving a `for await` early, which would destroy the socket before the 413 could be sent.
 */
export function readBody(req: IncomingMessage, limit = MAX_BODY): Promise<string> {
  const tooLarge = () => Object.assign(new Error(`The request body is over ${limit / 1_000_000} MB; Flows takes at most that.`), { status: 413 });
  return new Promise((resolve, reject) => {
    if (Number(req.headers["content-length"] ?? 0) > limit) return reject(tooLarge());
    const chunks: Buffer[] = [];
    let size = 0;
    const onData = (c: Buffer) => {
      size += c.length;
      if (size <= limit) return void chunks.push(c);
      // The rest is read and dropped, not kept: closing with it unread would reset the connection, losing the 413 (see the 413 answer).
      req.off("data", onData);
      chunks.length = 0;
      reject(Object.assign(tooLarge(), { cutOff: true }));
    };
    req.on("data", onData);
    req.on("end", () => resolve(Buffer.concat(chunks).toString()));
    req.on("error", reject);
  });
}

/** On every HTML response: the page loads only its own scripts, styles and API, and shows no remote images (#136). */
export const PAGE_CSP = "default-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'";
const MIME: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".json": "application/json" };
const HTML_HEADERS = { "content-type": MIME[".html"], "content-security-policy": PAGE_CSP };
// Files a step can point to that Flows shows. No SVG or HTML: they could run script on this origin.
export const OUTPUT_MIME: Record<string, string> = {
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp",
  ".mp4": "video/mp4", ".mov": "video/quicktime", ".webm": "video/webm",
  ".pdf": "application/pdf", ".md": "text/markdown; charset=utf-8", ".txt": "text/plain; charset=utf-8",
};

export function insideAny(file: string, roots: string[]) {
  return roots.some((root) => file === root || file.startsWith(root.endsWith("/") ? root : `${root}/`));
}

// T3 has no time limit on agent steps; a lost provider request leaves the run waiting forever.
export const STUCK_MS = 30 * 60_000;
/** How often the server looks for open runs it does not watch yet, and asks an unreachable T3 CLI again. */
const REWATCH_MS = 30_000;
/** How long the "Continue in" dialog reuses its answer about which apps are available. */
const HANDOFF_PROBE_TTL_MS = 30_000;

/** What the run list shows about a run. Outcome is the ending's name once ended, otherwise the node the run is at. */
export function summarizeRun(
  r: ListedRun,
  ctx: {
    source: RunSource;
    flows: Map<string, Flow>;
    input: Record<string, unknown> | undefined;
    project: string | null;
    pr: PullRequest | null;
    ticket: Ticket | null;
    /** `<parentRunId>/<parentStep>` of each ended child run. */
    childEnded: ReadonlySet<string>;
    now: number;
  },
): Omit<RunSummary, "produced" | keyof RunTags> {
  const runId = (r.runId ?? r.id)!;
  const flowId = flowIdOf(r.workflow);
  const flow = ctx.flows.get(flowId);
  const ending = (r.result as { ending?: string } | null)?.ending;
  const atNode = !ending && r.detail ? flow?.nodes.find((n) => n.id === nodeIdOfStep(String(r.detail).split(" ").pop()!)) : undefined;
  const needsYou = atNode?.kind === "human";
  const outcome = ending ? (flow?.nodes.find((n) => n.id === ending)?.name ?? ending) : atNode ? `${needsYou ? "Needs you" : "At"}: ${atNode.name}` : (r.detail ?? null);
  const subject = ctx.input ? aboutRun(flow, ctx.input) : flow && String(r.title).startsWith(`${flow.name}: `) ? String(r.title).slice(flow.name.length + 2) : r.title;
  const stuck =
    ctx.source === "t3" &&
    r.status === "waiting" &&
    (ctx.childEnded.has(`${runId}/${r.detail}`) || (atNode?.kind === "agent" && ctx.now - Date.parse(r.updatedAt) > STUCK_MS));
  const { project, pr, ticket, source } = ctx;
  return { runId, flowId, flowName: flow?.name ?? flowId, subject, project, pr, ticket, status: r.status, outcome, needsYou, stuck, source, startedAt: r.startedAt, endedAt: r.endedAt ?? null };
}

/** The T3 home this machine uses: `T3CODE_HOME`, or `~/.t3`. */
export const t3Home = () => process.env.T3CODE_HOME ?? join(homedir(), ".t3");

export function liveT3Home(dir: string) {
  const live = resolve(homedir(), ".t3");
  const abs = resolve(dir);
  return abs === live || abs.startsWith(live + "/");
}

// A worktree's runs belong to the repo it was made from.
export { mainRepo };

// What a run is about at a glance: "ticket 4242", or "local changes" when it names no PR or ticket. The PR shows as its own badge.
export function aboutRun(flow: Flow | undefined, input: Record<string, unknown>) {
  const short = (v: string) => (v.length > 50 ? `${v.slice(0, 47)}...` : v);
  const parts: string[] = [];
  const pr = String(input.pr ?? "").trim();
  if (pr && !prNumber(pr)) parts.push(short(pr));
  for (const key of ["ticket", "workItem"]) {
    const v = String(input[key] ?? "").trim();
    if (v && !ticketId(v)) parts.push(short(v.split("\n")[0]));
  }
  if (!parts.length && !pr && !ticketOf(input) && flow?.inputs.some((i) => i.id === "pr")) parts.push("local changes");
  return parts.join(" · ");
}

const ticketId = (v: string) => /\/edit\/(\d+)/.exec(v)?.[1] ?? /\/issues\/(\d+)/.exec(v)?.[1] ?? /[?&]workitem=(\d+)/i.exec(v)?.[1] ?? /^(?:AB)?#?(\d+)$/.exec(v)?.[1] ?? null;

export type Tracker = { kind: "none" | "azure" | "github"; url: string };
export type ProjectDefaults = { tickets: Tracker; code: { url: string } };

// A bare ticket number links through the project's ticket tracker.
export function ticketOf(input: Record<string, unknown>, tracker?: Tracker) {
  const v = String(input.ticket ?? input.workItem ?? "").trim();
  const id = ticketId(v);
  if (!id) return null;
  if (/^https?:\/\//.test(v)) return { id, url: v };
  const base = tracker?.url.replace(/\/+$/, "");
  const url = !base ? null : tracker!.kind === "azure" ? `${base}/_workitems/edit/${id}` : tracker!.kind === "github" ? `${base}/issues/${id}` : null;
  return { id, url };
}


export const prNumber = (pr: string) => /\/pull(?:request)?\/(\d+)/.exec(pr)?.[1] ?? /^#?(\d+)$/.exec(pr.trim())?.[1] ?? null;

// The PR's web page: the link given, or the number on the project's origin remote.
export function prOf(input: Record<string, unknown>, folder: string | null) {
  const pr = String(input.pr ?? "").trim();
  const number = prNumber(pr);
  if (!number) return null;
  if (/^https?:\/\//.test(pr)) return { number, url: pr };
  const base = folder ? originOf(folder) : null;
  return { number, url: base?.startsWith("https://") ? `${base}/${/\/_git\//.test(base) ? "pullrequest" : "pull"}/${number}` : null };
}

// Refuses a PR link from another repo than the project's origin; a bare number or an unknown origin passes.
export function prRepoMismatch(input: Record<string, unknown>, folder: string | undefined) {
  const pr = String(input.pr ?? "").trim();
  const repo = /^(https?:\/\/.+?)\/pull(?:request)?\/\d+/.exec(pr)?.[1];
  const origin = folder ? originOf(folder) : null;
  if (!repo || !origin?.startsWith("https://") || repo.toLowerCase() === origin.toLowerCase()) return null;
  return `PR ${prNumber(pr)} is in ${repo.split("/").pop()}, but the project is ${folder!.split("/").pop()}. Pick that repo's checkout as the project.`;
}

const stepText = (r: any): string => (typeof r === "string" ? r : (r?.value?.message ?? r?.message ?? ""));

// What a run's agents made: items they list as "Produced: <path or URL>", files they name that changed during the run,
// and PRs T3 linked to their threads. Flows itself never makes any of these.
export function producedIn(steps: { name: string; result: unknown }[], startedAt: string, linked: { step: string; url: string }[] = []) {
  const out = new Map<string, Produced>();
  const since = Date.parse(startedAt) - 1000;
  for (const s of steps) {
    const text = stepText(s.result);
    for (const m of text.matchAll(PRODUCED_LINE)) {
      if (out.has(m[1]) || (m[1].startsWith("/") && !existsSync(m[1]))) continue;
      out.set(m[1], { target: m[1], step: s.name, how: "the agent listed it" });
    }
    for (const path of outputsIn(text)) {
      if (out.has(path)) continue;
      try {
        if (statSync(path).mtimeMs >= since) out.set(path, { target: path, step: s.name, how: "changed during the run" });
      } catch {}
    }
  }
  for (const l of linked) if (!out.has(l.url)) out.set(l.url, { target: l.url, step: l.step, how: "T3 linked it to the agent's thread" });
  return [...out.values()];
}

/** An agent or model name from a request: it ends up in an agent's argv, so never a flag, a space or a control character. */
const NAME = /^[^\s\p{Cc}-][^\s\p{Cc}]*$/u;

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);
const hostname = (host: string) => {
  try {
    return new URL(`http://${host}`).hostname;
  } catch {
    return "";
  }
};

/**
 * Why an API request is refused, or null. Any web page the user has open can send requests here, so a request must name
 * this machine as its host (no DNS rebinding), and one that changes anything must come from this server's own page (or
 * from no page, as the CLI) and be JSON, which a page elsewhere cannot send without a CORS preflight this server never allows.
 */
export function refuseForeign(req: Pick<IncomingMessage, "method" | "headers">): string | null {
  const host = req.headers.host ?? "";
  if (!LOOPBACK.has(hostname(host))) return "Flows answers only requests to 127.0.0.1 or localhost.";
  if (req.method === "GET" || req.method === "HEAD") return null;
  const origin = req.headers.origin;
  if (origin !== undefined && origin !== `http://${host}`) return "Flows takes changes only from its own page.";
  if (!/^application\/json\s*(;|$)/i.test(req.headers["content-type"] ?? "")) return "Send changes as JSON (content-type: application/json).";
  return null;
}

/** Whether writing a compiled flow over this installed file changes what it does. */
export const replacesChanged = (installed: string, hash: string) => !!installed && !installed.includes(`(hash ${hash})`);

/**
 * Refuses to replace an installed flow compiled from another project's `.agentflows/flows`, since the ids clash.
 * A project folder that is gone (moved, renamed, deleted) does not block, and `force` replaces it; both return a note saying so.
 */
export function refuseOtherProject(installed: string, flowId: string, library: Library, force: boolean, how: string): string {
  const from = installedProject(installed);
  if (!from) return "";
  const file = library.fileOf(flowId);
  const ours = library.sourceOf(flowId) === "project" && file ? file.slice(0, file.indexOf("/.agentflows/flows/")) : null;
  if (from === ours) return "";
  if (!existsSync(from)) return `Replaced ${workflowName(flowId)} installed from ${from}, which no longer exists.`;
  if (!force) {
    const what = ours ? `project ${ours}` : library.sourceOf(flowId) === "personal" ? "your personal flows" : "the built-in examples";
    throw Object.assign(new Error(`${workflowName(flowId)} is installed from project ${from}, and this "${flowId}" comes from ${what}. Installing would replace the other project's flow; rename one of them, or ${how}.`), { status: 409 });
  }
  return `Replaced ${workflowName(flowId)} installed from project ${from}.`;
}

/** Where to look for a flow's open runs. `reachable` asks the T3 CLI; it is left out when none is configured. */
export type OpenRunsCheck = {
  reachable?: () => Promise<boolean>;
  list: () => Promise<{ run: ListedRun & { runId: string }; input: Record<string, unknown> | undefined; source: RunSource }[]>;
};

/**
 * Replacing an installed flow retires its open T3 runs, so that is refused while it has any, or while T3
 * cannot say. `force` finishes the refusal with how to install anyway.
 */
export async function refuseOverOpenRuns(flow: Flow, check: OpenRunsCheck, force: string) {
  const refuse = (message: string) => {
    throw Object.assign(new Error(message), { status: 409 });
  };
  if (check.reachable && !(await check.reachable()))
    refuse(`T3 is not answering, so Flows cannot check ${flow.name} for open runs, which installing the changed flow would retire. Try again when T3 answers, or ${force}.`);
  const open = (await check.list()).filter((r) => r.source === "t3" && r.run.workflow === workflowName(flow.id) && isOpenRun(r.run.status));
  const about = open.map(({ run, input }) => `"${(input && aboutRun(flow, input)) || run.title}"`).join(", ");
  if (open.length === 1) refuse(`${flow.name} has an open run on T3 (${about}). Installing the changed flow would retire it. Wait for it to end, or ${force}.`);
  if (open.length > 1) refuse(`${flow.name} has ${open.length} open runs on T3 (${about}). Installing the changed flow would retire them. Wait for them to end, or ${force}.`);
}

/** Writes the notifier's pending.txt (title, text, link) at 0600, since the link carries the API token. */
export function writeNotice(dir: string, title: string, text: string, link: string) {
  const line = (v: string) => v.replace(/\s+/g, " ").trim();
  return writePrivate(join(dir, "pending.txt"), [line(title), line(text), link].join("\n"));
}

export function startServer(opts: ServerOptions) {
  const { runsDir } = opts.home;
  const token = opts.token ?? newToken();
  const maxStreams = opts.maxStreams ?? MAX_STREAMS;
  let streams = 0;
  const webDist = join(packageDir, "web", "dist");
  // When a runner was last started per run, so a slow starter is not started twice.
  const started = new Map<string, number>();

  // The active project: the one the server started on, then whatever the picker switches to.
  let active: string | null = null;
  const activate = (folder: string | null) => {
    active = folder;
    if (!folder) return;
    rememberProject(opts.home, folder);
    migrateDefaults(opts.home, folder);
  };
  activate(activeProject(opts.home, { flag: opts.projectFlag, cwd: opts.cwd }));

  // The Start dialog asks for notes when it opens and on each pause in typing. Detection runs the agents' plugin CLIs
  // (execFile, about 1.5 s), so each agents.json, project and needs key keeps the pending or settled detection for
  // SKILLS_TTL_MS: requests that arrive meanwhile await the same promise, and none blocks the event loop.
  const skillsCache = new Map<string, { at: number; here: Promise<SkillsHere> }>();
  // The plugin CLIs read no project, so each command, its arguments and env run once per SKILLS_TTL_MS whatever the
  // project: typing a project path re-reads only the skill folders, not the plugin lists. Capped like skillsCache, since
  // each distinct env (an agents.json entry's) is its own key.
  const cliRuns = new Map<string, { at: number; out: Promise<string | undefined> }>();
  const baseRun = opts.skillsCli ?? runCli;
  const run: RunCli = (command, args, env) => {
    const key = JSON.stringify([command, args, env]);
    const now = Date.now();
    for (const [k, e] of cliRuns) if (now - e.at >= SKILLS_TTL_MS) cliRuns.delete(k);
    const hit = cliRuns.get(key);
    if (hit) return hit.out;
    const out = baseRun(command, args, env);
    while (cliRuns.size >= SKILLS_CACHE_MAX) cliRuns.delete(cliRuns.keys().next().value!);
    cliRuns.set(key, { at: now, out });
    return out;
  };
  const skillsFor = (config: AgentConfig, project: string | undefined, needs: Map<string, string[]>, detect: string[]) => {
    const key = JSON.stringify([config, project ?? null, [...needs].sort(), [...detect].sort()]);
    const now = Date.now();
    for (const [k, e] of skillsCache) if (now - e.at >= SKILLS_TTL_MS) skillsCache.delete(k);
    const hit = skillsCache.get(key);
    if (hit) return hit.here;
    const here = detectSkills(config, needs, { userHome: opts.userHome ?? homedir(), project, run }, detect);
    while (skillsCache.size >= SKILLS_CACHE_MAX) skillsCache.delete(skillsCache.keys().next().value!);
    skillsCache.set(key, { at: now, here });
    here.catch(() => skillsCache.get(key)?.here === here && skillsCache.delete(key));
    return here;
  };
  const libraryFor = (project: string | null) => loadLibrary(flowLayers(opts.home, project));
  const library = () => libraryFor(active);
  /** Where a save to a layer goes. Built-in flows live in the package, which is never written to. */
  const layerDir = (target: FlowSource, project: string | null) => {
    if (target === "project") {
      if (!project) throw Object.assign(new Error("Choose a project first; there is no project to save the flow in."), { status: 400 });
      return join(projectFolder(projectRoot(project)), "flows");
    }
    return opts.home.flowsDir;
  };
  const writeFlow = (flow: Flow, target: FlowSource, project: string | null) => {
    const dir = layerDir(target, project);
    mkdirSync(dir, { recursive: true });
    const file = join(dir, `${flow.id}.flow.json`);
    // A broken file at the target holds the user's own edits (#260, #266): refuse rather than overwrite it, whatever
    // stands behind it. That refusal comes first, since it names the file the save would actually change.
    const invalid = libraryFor(project).invalid;
    if (invalid.some((f) => f.file === file))
      throw Object.assign(new Error(`${file} doesn't load, so it would be overwritten. Fix or delete that file first.`), { status: 409, file });
    // A broken file with this id that loads after the target, in the same folder, drops it on the next load
    // (`loadLibrary` reads names in sorted order): refuse rather than save a flow that disappears. One read before it hides nothing.
    const hider = invalid.find((f) => f.id === flow.id && dirname(f.file) === dir && basename(f.file) > basename(file));
    if (hider)
      throw Object.assign(new Error(`${hider.file} has the id "${flow.id}" but doesn't load, so the flow saved at ${file} is dropped when it is read. Fix or delete ${hider.file} first.`), { status: 409, file: hider.file });
    writeFileSync(file, JSON.stringify(flow, null, 2) + "\n");
    return file;
  };

  const t3 = t3Command(opts.t3Cli);

  let t3Status = { ok: false, detail: opts.t3Cli ? "checking" : "no T3 CLI configured" };
  const checkT3 = () =>
    t3(["workflow", "list", "--json"])
      .then(() => void (t3Status = { ok: true, detail: "connected" }))
      .catch((e) => void (t3Status = { ok: false, detail: String(e.message).split("\n")[0].slice(0, 200) }));
  // Settles once the latest check of the T3 CLI has; until then the T3 adapter lists no runs.
  let t3Checked = opts.t3Cli ? checkT3() : Promise.resolve();

  // What the canvas shows: the run as its adapter reads it, plus what it produced and its retries.
  const getDetail = async (runId: string) => {
    const detail = await runs.detail(runId);
    const retries = readRetries();
    const view = { ...detail, flowId: flowIdOf(detail.run.workflow) };
    // The run's flow comes from its own project, which may not be the active one any more.
    const folder = (detail.run.input as Record<string, unknown> | null)?.project;
    const lib = libraryFor(typeof folder === "string" && folder.startsWith("/") && existsSync(folder) ? folder : active);
    const flows: Record<string, Flow> = {};
    const add = (id: string) => {
      const f = lib.get(id);
      if (!f || flows[id]) return;
      flows[id] = f;
      for (const n of f.nodes) if (n.kind === "subflow") add(n.flow);
    };
    add(view.flowId);
    return {
      ...view,
      flows,
      produced: producedIn(detail.steps, detail.run.startedAt, detail.source === "t3" ? linkedPrs(detail.steps) : []),
      retry: await retryOf(view, lib),
      retryOf: retries[runId] ?? null,
      retries: Object.keys(retries).filter((k) => retries[k] === runId),
      startedFrom: startedFromOf(runsDir, runId, detail.source),
      ...handoffsOf(runId),
    };
  };

  // "Continue in <App>" (#303): the run view's dialog previews the hand-off, then serve launches it. The project and
  // everything in the brief come from the run; a request names only the app and the (edited) brief.
  const probes = (): TargetProbes => opts.handoff?.probes ?? { ...realProbes(), t3Cli: opts.t3Cli };
  // Opening the dialog asks LaunchServices and PATH; the answer is kept briefly (and shared while it is being asked), so
  // reopening the dialog or a burst of requests starts at most one round of probes. A launch checks afresh.
  let targetsCache: { at: number; states: Promise<TargetState[]> } | null = null;
  const cachedTargets = () => {
    if (!targetsCache || Date.now() - targetsCache.at > HANDOFF_PROBE_TTL_MS) {
      const states = handoffTargets(probes());
      targetsCache = { at: Date.now(), states };
      states.catch(() => (targetsCache = null));
    }
    return targetsCache.states;
  };
  /** The run's hand-offs, and why handoffs.json couldn't be read when it couldn't, for the run view to show. */
  const handoffsOf = (runId: string): { handoffs: HandoffEntry[]; handoffsProblem: string | null } => {
    // readHandoffs throws only for an id it can't keep a record for, which has no hand-offs.
    if (!isRecordableRunId(runId)) return { handoffs: [], handoffsProblem: null };
    const { records, problem } = readHandoffs(runsDir, runId);
    return { handoffs: records.map(({ target, threadId, at }) => ({ target, threadId, at })), handoffsProblem: problem };
  };
  /** The run to hand off and its project folder, or a 409 saying why it can't be. */
  const handoffSource = async (runId: string) => {
    const detail = await getDetail(runId);
    const refusal = handoffRefusal(detail.run);
    if (refusal) throw Object.assign(new Error(refusal), { status: 409 });
    const folder = (detail.run.input as Record<string, unknown> | null | undefined)?.project;
    const cannot = (why: string) => Object.assign(new Error(`${why}, so there is no project to open the app on.`), { status: 409 });
    if (typeof folder !== "string" || !folder.trim()) throw cannot(`Run ${runId} names no project folder`);
    // Absolute, so it can't read as an option to `t3`, `open` or `copilot`, nor resolve against serve's own folder.
    if (folder.startsWith("-")) throw cannot(`Run ${runId}'s project ${JSON.stringify(folder)} starts with "-" and would read as an option`);
    if (!isAbsolute(folder)) throw cannot(`Run ${runId}'s project ${JSON.stringify(folder)} is a relative path, not an absolute folder`);
    if (!existsSync(folder)) throw cannot(`The run's project folder ${folder} no longer exists`);
    return { detail, folder };
  };

  /**
   * A run's report (#337), or the general one with no run. The query, or a POST's JSON object of strings, may set `kind`,
   * `what`, `logs=1` and `exclude` (items to leave out, comma-separated). The scrubber's context (paths, the token) stays
   * here: only scrubbed text goes out.
   */
  const reportFor = async (runId: string | null, req: IncomingMessage, body?: unknown) => {
    // The pop-up POSTs the same fields as JSON, so a long "what happened" never goes in a URL (a query string past Node's
    // header limit is a 431). Every field is a string, as it is in a query; anything else is refused, not dropped.
    if (req.method === "POST") {
      if (!body || typeof body !== "object" || Array.isArray(body)) throw Object.assign(new Error("Send the report's fields as a JSON object."), { status: 400 });
      const wrong = Object.entries(body).filter(([, v]) => typeof v !== "string").map(([k]) => k);
      if (wrong.length) throw Object.assign(new Error(`Report fields are strings; ${wrong.map((k) => JSON.stringify(k)).join(", ")} ${wrong.length === 1 ? "isn't" : "aren't"}.`), { status: 400 });
    }
    const q = req.method === "POST" ? new URLSearchParams(Object.entries(body as Record<string, string>)) : new URL(req.url ?? "/", "http://localhost").searchParams;
    const kind = q.get("kind") ?? undefined;
    if (kind !== undefined && !isReportKind(kind)) throw Object.assign(new Error(`Unknown kind ${JSON.stringify(kind)}. Pick one of: ${REPORT_KINDS.join("; ")}.`), { status: 400 });
    const include: Partial<Record<ReportItem, boolean>> = { logs: q.get("logs") === "1" };
    for (const id of (q.get("exclude") ?? "").split(",").filter(Boolean)) {
      if (!(REPORT_ITEMS as readonly string[]).includes(id)) throw Object.assign(new Error(`Unknown item ${JSON.stringify(id)}. Items: ${REPORT_ITEMS.join(", ")}.`), { status: 400 });
      include[id as ReportItem] = false;
    }
    const opts = { kind, what: q.get("what") ?? "", include, logsCopied: q.get("copied") === "1" };
    // The logs are always read for the pop-up, which shows them unticked; the link carries them only when ticked.
    const detail = runId ? await getDetail(runId) : null;
    const { facts, ctx } = reportInputs(detail && { detail, engine: detail.engine, runsDir, library: (project) => libraryFor(project ?? active) }, token);
    return buildReport(facts, ctx, opts);
  };

  const retriesFile = join(runsDir, "retries.json");
  const readRetries = (): Record<string, string> => (existsSync(retriesFile) ? JSON.parse(readFileSync(retriesFile, "utf8")) : {});

  // A finished parent whose Implement chain did not reach "Approved to ship" can restart that chain alone, with the approved plan.
  const retryOf = async (detail: { run: { status: string; parentRunId: string | null }; children?: { runId: string; step: string }[]; flowId: string }, lib: Map<string, Flow>) => {
    if (detail.run.parentRunId || isOpenRun(detail.run.status)) return null;
    const parent = lib.get(detail.flowId);
    const child = [...(detail.children ?? [])].reverse().find((c) => parent?.nodes.some((n) => n.kind === "subflow" && n.flow === "implement-chain" && n.id === nodeIdOfStep(c.step)));
    if (!child) return null;
    const kid = await runs.detail(child.runId).catch(() => null);
    if (!kid || isOpenRun(kid.run.status) || (kid.run.result as { ending?: string } | null)?.ending === "ship-approved") return null;
    const input = { ...((kid.run.input ?? {}) as Record<string, unknown>) };
    const worktree = (input.worktree as string | undefined) ?? runWorktree(kid.steps);
    delete input.worktree;
    const exists = !!worktree && existsSync(worktree);
    const strings = Object.fromEntries(Object.entries(input).filter(([, v]) => v != null).map(([k, v]) => [k, String(v)]));
    return { childRunId: child.runId, input: exists ? { ...strings, worktree: worktree! } : strings, worktree: exists ? worktree : null };
  };

  // A small "Flows" app posts the notification, so clicking it opens the run here instead of Script Editor.
  const notifierDir = join(runsDir, "notifier");
  const notifierApp = join(notifierDir, "Flows.app");
  const notifierSource = join(packageDir, "scripts", "notifier.applescript");
  const notifier = (() => {
    try {
      if (existsSync(notifierApp) && statSync(notifierApp).mtimeMs >= statSync(notifierSource).mtimeMs) return true;
      mkdirSync(notifierDir, { recursive: true });
      execFileSync("osacompile", ["-o", notifierApp, notifierSource]);
      execFileSync("plutil", ["-replace", "LSUIElement", "-bool", "true", join(notifierApp, "Contents", "Info.plist")]);
      execFileSync("codesign", ["--force", "--sign", "-", notifierApp]);
      return true;
    } catch (e) {
      console.error("building the notifier app:", (e as Error).message);
      return false;
    }
  })();
  // shortcut: one pending.txt, so two notifications in the same second keep only the last; clicking any opens the latest run.
  // The link holds the API token, so pending.txt is written at 0600; the notifier moves it to last.txt, which keeps that mode.
  const notify = opts.notify ?? ((title: string, text: string, runId: string) => {
    if (notifier) {
      writeNotice(notifierDir, title, text, runLink(opts.port, token, runId));
      return execFile("open", ["-g", notifierApp], () => {});
    }
    // Text goes in as argv so run output never becomes AppleScript.
    execFile("osascript", ["-e", "on run argv", "-e", "display notification (item 2 of argv) with title (item 1 of argv)", "-e", "end run", title, text], () => {});
  });

  // Notifies whether or not a canvas is open: a Human step waits, an agent stops answering, the run pauses, or it ends.
  // Each run is watched once; the timers stop when the server closes.
  const watchers = new Map<string, ReturnType<typeof setInterval>>();
  function watchRun(runId: string, flow: Flow, source: RunSource, subflow = false) {
    if (watchers.has(runId)) return;
    const asked = new Set<string>();
    const stuck = new Set<string>();
    let paused = false;
    let busy = false;
    const timer = setInterval(async () => {
      if (busy) return;
      busy = true;
      const detail = await runs.detail(runId).catch(() => null);
      busy = false;
      if (!detail) return;
      for (const s of detail.steps)
        if (s.kind === "ask" && s.status === "running" && !asked.has(s.name)) {
          asked.add(s.name);
          notify(`${flow.name} needs you`, (s as any).request?.title ?? s.name, runId);
        }
      for (const s of detail.steps)
        // The runner has real timeouts (decision 8), so the "looks stuck" guess is for T3 runs only.
        if (source === "t3" && s.kind === "agent" && s.status === "running" && Date.now() - Date.parse(s.startedAt) > STUCK_MS && !stuck.has(s.name)) {
          stuck.add(s.name);
          notify(`${flow.name} looks stuck`, `"${flow.nodes.find((n) => n.id === nodeIdOfStep(s.name))?.name ?? s.name}" has not finished in 30 minutes.`, runId);
        }
      for (const c of detail.children ?? []) watchRun(c.runId, flow, source, true);
      const status = detail.run.status as string;
      if (status === "paused" && !paused) notify(`${flow.name} paused`, detail.run.detail ?? "Open the run canvas.", runId);
      paused = status === "paused";
      if (isOpenRun(status)) return;
      clearInterval(timer);
      const worktree = runWorktree(detail.steps);
      if (worktree) stopServersIn(worktree);
      if (subflow) return;
      const ending = (detail.run.result as { ending?: string } | null)?.ending;
      notify(`${flow.name} ${status}`, ending ? `Ended at "${flow.nodes.find((n) => n.id === ending)?.name ?? ending}"` : (detail.run.detail ?? status), runId);
    }, runs.poll(source).watch);
    watchers.set(runId, timer);
  }

  // Watchers live in memory, so the server watches the open runs again on start and looks again every
  // REWATCH_MS. T3 lists no runs until its CLI answers, so this waits for that check first.
  // A flow file that does not load is logged and tried again on the next look, never left to crash the server.
  const watchOpenRuns = async () => {
    try {
      await t3Checked;
      const lib = library();
      for (const { run, source } of await runs.list()) {
        if (!isOpenRun(run.status)) continue;
        const flow = lib.get(flowIdOf(run.workflow));
        if (flow) watchRun(run.runId, flow, source);
        else console.error(`not watching run ${run.runId}: no flow for ${run.workflow}`);
      }
    } catch (e) {
      console.error("watching open runs:", (e as Error).message);
    }
  };

  // Reads T3's database (src/server/t3-db.ts) only while serve talks to a T3 CLI.
  const t3Db = <T>(read: (db: DatabaseSync) => T, fallback: T): T =>
    opts.t3Cli ? readT3Db(t3Home(), read, fallback, (e) => console.error("reading T3's database:", e.message)) : fallback;
  const runInputs = () => t3Db((db) => t3RunInputs(db), new Map<string, Record<string, unknown>>());

  const linkedPrs = (steps: { name: string; threadId?: string | null }[]) =>
    steps.some((s) => s.threadId) ? t3Db((db) => t3LinkedPrs(db, steps), [] as { step: string; url: string }[]) : [];

  const runs = createRunSource(
    opts.runAdapters ?? [simRuns(runsDir), agentRuns(runsDir), t3Runs({ cli: t3, connected: () => t3Status.ok, runInputs, logDir: join(runsDir, "t3") })],
  );

  // Ended runs do not change, so what they produced is worked out once.
  const producedFile = join(runsDir, "produced.json");
  const producedCounts = async (listed: { runId: string; status: string }[]) => {
    const known: Record<string, number> = existsSync(producedFile) ? JSON.parse(readFileSync(producedFile, "utf8")) : {};
    const ended = listed.filter((r) => !isOpenRun(r.status) && !(r.runId in known));
    await Promise.all(ended.map(async (r) => (known[r.runId] = (await getDetail(r.runId).catch(() => null))?.produced.length ?? 0)));
    if (ended.length) writeFileSync(producedFile, JSON.stringify(known, null, 2) + "\n");
    return known;
  };

  // Remembers each run's repo, so its history stays with the project after its worktree is deleted.
  const projectsFile = join(runsDir, "projects.json");
  const runProject = (runId: string, folder: unknown, known: Record<string, string>) => {
    if (known[runId] || typeof folder !== "string" || !folder) return known[runId] ?? null;
    if (!existsSync(folder)) return folder;
    known[runId] = mainRepo(folder);
    return known[runId];
  };
  const withProjects = async <T>(use: (known: Record<string, string>) => Promise<T> | T) => {
    const known = existsSync(projectsFile) ? JSON.parse(readFileSync(projectsFile, "utf8")) : {};
    const before = JSON.stringify(known);
    const out = await use(known);
    if (JSON.stringify(known) !== before) writeFileSync(projectsFile, JSON.stringify(known, null, 2) + "\n");
    return out;
  };

  const prefs = () => readConfig(opts.home);
  // A project not active since its defaults moved to project.json still has them in config.json until it is.
  const defaultsOf = (folder: string | null): ProjectDefaults => {
    let saved: Partial<ProjectDefaults> | undefined;
    try {
      saved = (folder && existsSync(folder) ? readProject(projectRoot(folder)) : null) ?? (folder ? prefs().defaults?.[folder] : undefined);
    } catch (e) {
      console.error(`reading ${projectFile(projectRoot(folder!))}:`, (e as Error).message);
    }
    const origin = folder ? originOf(folder) : null;
    return { tickets: saved?.tickets ?? { kind: "none", url: "" }, code: saved?.code ?? { url: origin?.startsWith("https://") ? origin : "" } };
  };
  /** Known projects whose folder still exists, then the `projectDirs` scan. */
  const projectSuggestions = () => {
    const known = (prefs().knownProjects ?? []).filter((p) => existsSync(p));
    const dirs = [...prefs().projectDirs, ...(existsSync(join(packageDir, ".git")) ? [join(packageDir, ".sandbox")] : [])];
    const scanned = dirs.flatMap((d) => (existsSync(d) ? readdirSync(d).map((n) => join(d, n)).filter((p) => existsSync(join(p, ".git")) && statSync(join(p, ".git")).isDirectory()) : []));
    return [...new Set([...known, ...scanned])];
  };
  const settingsOf = (project: string | null) => ({ project, projectFile: project ? projectFile(projectRoot(project)) : null, defaults: defaultsOf(project) });

  const detectedModels = agentModelsCache(() => loadAgents(agentsFile(opts.home.dir)), agentsFile(opts.home.dir));

  const routes: [string, RegExp, (m: RegExpMatchArray, body: any, req: IncomingMessage, res: ServerResponse) => Promise<unknown> | unknown][] = [
    [
      "GET",
      /^\/api\/settings$/,
      () => {
        // The agents a runner run can be put on, for the Start dialog; a broken agents.json is shown, not thrown.
        let agents: string[] = [];
        let agentsError: string | null = null;
        try {
          agents = Object.keys(loadAgents(agentsFile(opts.home.dir)));
        } catch (e) {
          agentsError = (e as Error).message;
          console.error(e);
        }
        // The mode of agent steps that set none (#127), for the Start dialog; a typo in config.json is shown, not thrown.
        let runtimeMode: RuntimeMode | null = null;
        let runtimeModeError: string | null = null;
        try {
          runtimeMode = runtimeModeOf(opts.home);
        } catch (e) {
          runtimeModeError = (e as Error).message;
        }
        const runtimeModeSet = runtimeMode !== null && prefs().runtimeMode !== undefined;
        return { workflowsDir: opts.workflowsDir, t3: t3Status.ok, t3Cli: !!opts.t3Cli, t3Detail: t3Status.detail, agents, agentsError, runtimeMode, runtimeModeSet, runtimeModeError, projects: projectSuggestions(), ...settingsOf(active) };
      },
    ],
    // The editor's model picker (#159): each agent's detected models; `?fresh=1` detects again.
    ["GET", /^\/api\/agents\/models$/, (_m, _body, req) => detectedModels(new URL(req.url ?? "/", "http://localhost").searchParams.get("fresh") === "1").then((agents) => ({ agents }))],
    [
      "PUT",
      /^\/api\/settings$/,
      (_m, body) => {
        const project = String(body.project ?? "").trim();
        if (project) checkProject(project, opts.home);
        writeConfig(opts.home, { project: project || undefined });
        activate(project || null);
        return settingsOf(active);
      },
    ],
    [
      "PUT",
      /^\/api\/settings\/defaults$/,
      (_m, body) => {
        const project = active;
        if (!project) throw Object.assign(new Error("Choose a project first; defaults are saved per project."), { status: 400 });
        const link = (v: unknown, what: string) => {
          const url = String(v ?? "").trim();
          if (url && !/^https:\/\/[^\s/]+/.test(url)) throw Object.assign(new Error(`The ${what} must be an https link.`), { status: 400 });
          if (url && withoutCredentials(url) !== url)
            throw Object.assign(new Error(`The ${what} has a user name or token in it. Remove it: project.json is committed.`), { status: 400 });
          return url;
        };
        const kind = body.tickets?.kind;
        if (!["none", "azure", "github"].includes(kind)) throw Object.assign(new Error("Pick a ticket tracker."), { status: 400 });
        const defaults: ProjectDefaults = { tickets: { kind, url: kind === "none" ? "" : link(body.tickets.url, "ticket tracker link") }, code: { url: link(body.code?.url, "repo link") } };
        const file = writeProject(projectRoot(project), defaults);
        return { defaults, file };
      },
    ],
    [
      "GET",
      /^\/api\/flows$/,
      () => {
        const lib = library();
        return { flows: [...lib.values()], sources: Object.fromEntries([...lib.keys()].map((id) => [id, lib.sourceOf(id)])), invalid: lib.invalid };
      },
    ],
    [
      "PUT",
      /^\/api\/flows\/([a-z0-9-]+)$/,
      (m, body, req) => {
        const issues = validateFlow(body);
        if (issues.length) throw Object.assign(new Error("The flow is malformed; not saved."), { status: 400, issues });
        if (body.id !== m[1]) throw Object.assign(new Error("Flow id does not match the URL."), { status: 400 });
        const query = new URL(req.url ?? "", "http://localhost").searchParams;
        const to = query.get("to");
        if (to !== "project" && to !== "personal") throw Object.assign(new Error("Say where to save the flow: ?to=project or ?to=personal."), { status: 400 });
        // A new flow (?new=1) may not take any id a flow file already has, loaded or broken: it would overwrite that
        // file, or hide a built-in or project flow behind an empty one (#206).
        const existing = query.get("new") === "1" ? library().holderOf(body.id) : undefined;
        if (existing)
          throw Object.assign(new Error(`A ${existing.source} flow already uses the id "${body.id}". Pick another id for the new flow.`), { status: 409, file: existing.file });
        const taken = to === "project" ? library().ownerOf(body.id) : undefined;
        if (taken)
          throw Object.assign(new Error(`A ${taken.source} flow already uses the id "${body.id}" (${taken.file}), and a project flow cannot take it. Save it to the project under a new id, or to your flows.`), { status: 409 });
        const file = writeFlow(body, to, active);
        const lib = library();
        return { flow: body, source: lib.sourceOf(body.id), file, issues: checkReadiness(body, lib) };
      },
    ],
    ["POST", /^\/api\/flows\/([a-z0-9-]+)\/readiness$/, (_m, body) => ({ issues: checkReadiness(body, library()) })],
    [
      // Non-blocking notes for the Start dialog, read from files and the agents' plugin lists (no agent session), never
      // blocking a start: each declared skill a step's agent lacks (#45), and on the runner the skill note (decision 9).
      // A T3 start (`mode: "t3"`) runs each model as written, so its agent is the one agents.json maps the instance id to.
      "POST",
      /^\/api\/flows\/([a-z0-9-]+)\/runner-notes$/,
      async (m, body) => {
        const lib = library();
        if (!lib.has(m[1])) throw Object.assign(new Error("No such flow."), { status: 404 });
        const t3 = body.mode === "t3";
        const agent = !t3 && typeof body.agent === "string" && body.agent ? body.agent : undefined;
        const config = loadAgents(agentsFile(opts.home.dir));
        if (agent && !Object.hasOwn(config, agent)) return { notes: [] };
        const subs = agent || t3 ? {} : substitutionStore(opts.home.dir).map;
        const project = typeof body.project === "string" && body.project.startsWith("/") ? body.project : (active ?? undefined);
        const pick = agent ? { agent } : {};
        // The decision-9 note compares agents, so the runner reads every agent's skills; T3 needs only the declared ones.
        let here: SkillsHere;
        try {
          here = await skillsFor(config, project, skillNeeds([m[1]], lib, config, pick, subs), t3 ? [] : Object.keys(config));
        } catch (e) {
          // The notes never block a start, so a failed detection (say, a plugin folder removed mid-read) shows none.
          console.error(`Start notes for ${m[1]}: could not read the agents' skills: ${e instanceof Error ? e.message : e}`);
          return { notes: [] };
        }
        return { notes: checkDeclaredSkills(m[1], lib, config, here, pick, subs, !t3) };
      },
    ],
    ["GET", /^\/api\/flows\/([a-z0-9-]+)\/compiled$/, (m) => compileFlow(m[1], library(), "t3", runtimeModeOf(opts.home))],
    [
      "POST",
      /^\/api\/flows\/([a-z0-9-]+)\/install$/,
      (m, body) => {
        if (!opts.workflowsDir) throw Object.assign(new Error("No workflows folder configured (T3CODE_WORKFLOWS)."), { status: 400 });
        if (liveT3Home(opts.workflowsDir) && process.env.AGENTFLOWS_ALLOW_LIVE_T3 !== "1")
          throw Object.assign(new Error("Refusing to write into ~/.t3. Set AGENTFLOWS_ALLOW_LIVE_T3=1 to install into the live T3 home."), { status: 403 });
        const project = "project" in body ? (body.project === null ? null : checkProject(String(body.project), opts.home)) : active;
        // An installed flow runs on T3 whenever T3 starts it, so it is trusted before it is installed (#165).
        const ask = trustNeeded(opts.home, project, libraryFor(project), m[1]);
        if (ask) throw untrusted(ask);
        return install(m[1], body.force === true, project);
      },
    ],
    [
      // Trusts the active project's flows and sims as the page showed them (#165): `files` maps each file to the hash it
      // read. Only the active project, the one whose flows the page lists: a `project` naming another is refused.
      "POST",
      /^\/api\/trust$/,
      (_m, body) => {
        const project = active;
        if (!project) throw Object.assign(new Error("Choose a project first; there is nothing to trust."), { status: 400 });
        if (body.project !== undefined && (typeof body.project !== "string" || projectRoot(body.project) !== projectRoot(project)))
          throw Object.assign(new Error(`Only the active project, ${projectRoot(project)}, can be trusted here. Switch to the other project first.`), { status: 409 });
        const files = body.files && typeof body.files === "object" ? (body.files as Record<string, string>) : {};
        trustProject(opts.home, project, files);
        return { ok: true };
      },
    ],
    [
      "POST",
      /^\/api\/flows\/([a-z0-9-]+)\/runs$/,
      async (m, body, _req, res) => {
        const lib = library();
        const flow = lib.get(m[1]);
        if (!flow) throw Object.assign(new Error("No such flow."), { status: 404 });
        const issues = checkReadiness(flow, lib);
        if (issues.length) throw Object.assign(new Error("The flow is not ready to run."), { status: 409, issues });
        const ask = trustNeeded(opts.home, active, lib, flow.id);
        if (ask) throw untrusted(ask);
        // Every input value is text. A non-string would slip past withDefaults (false counts as missing) or reach the
        // run's payload schema and pause the run with a raw SchemaError, so refuse it here, naming the input.
        if (body.input != null && (typeof body.input !== "object" || Array.isArray(body.input))) throw Object.assign(new Error("The run's input must be an object of input ids to text values."), { status: 400 });
        const nonString = Object.entries(body.input ?? {}).find(([, v]) => typeof v !== "string");
        // Name only the value's type: the value itself can be as large as the request body.
        const kind = (v: unknown) => (v === null ? "null" : Array.isArray(v) ? "a list" : typeof v === "object" ? "an object" : `a ${typeof v}`);
        if (nonString) throw Object.assign(new Error(`The input "${nonString[0]}" must be text, not ${kind(nonString[1])}.`), { status: 400 });
        const input = Object.fromEntries(Object.entries(body.input ?? {}).filter(([, v]) => v !== "")) as Record<string, string>;
        const startedFrom = requestedStart(body.startedFrom);
        const noteRetry = (runId: string) => {
          if (typeof body.retryOf === "string") writeFileSync(retriesFile, JSON.stringify({ ...readRetries(), [runId]: body.retryOf }, null, 2));
          if (startedFrom) noteStartedFrom(runsDir, runId, startedFrom);
        };
        // A flow's own default comes first, as on the CLI; the active project and the runs folder's plans stand in only for
        // a `project` or `out` the flow declares with no default (an empty default is none, as in withDefaults).
        Object.assign(input, withDefaults(flow, input));
        const undefaulted = (id: string) => flow.inputs.some((i) => i.id === id && !i.default);
        if (!input.project && active && undefaulted("project")) input.project = active;
        if (!input.out && undefaulted("out")) input.out = join(runsDir, "plans");
        const missing = missingInputs(flow, input);
        if (missing) throw Object.assign(new Error(missing), { status: 400 });
        const mismatch = prRepoMismatch(input, input.project);
        if (mismatch) throw Object.assign(new Error(mismatch), { status: 400 });
        if (body.mode === "t3") {
          await install(flow.id, body.force === true);
          // An agent step pauses when its folder is not a registered T3 project; adding an existing one fails, which is fine.
          const project = (flow.project ?? "").replace(/\{\{\s*input\.([a-zA-Z0-9_]+)\s*\}\}/g, (_, k) => input[k] ?? flow.inputs.find((i) => i.id === k)?.default ?? "");
          if (project.startsWith("/")) await t3(["project", "add", project, "--title", project.split("/").pop()!]).catch(() => {});
          const args = ["workflow", "start", workflowName(flow.id), "--input", JSON.stringify(input), "--key", `editor-${Date.now()}`, "--json"];
          // T3 reloads the workflows folder on its own; a file written a moment ago may not be registered yet.
          let out: any;
          for (let attempt = 1; !out; attempt++) {
            try {
              out = JSON.parse(await t3(args));
            } catch (e: any) {
              if (attempt >= 20 || !/No workflow named/.test(e.message)) throw e;
              await new Promise((r) => setTimeout(r, 3000));
            }
          }
          const runId = (out.run ?? out).runId;
          noteRetry(runId);
          watchRun(runId, flow, "t3");
          return { runId };
        }
        if (body.mode === "runner") {
          // A named agent runs every step; without one, each step's model resolves through the agent config's ids and aliases.
          const bad = (message: string): never => {
            throw Object.assign(new Error(message), { status: 400 });
          };
          const name = (v: unknown, what: string) =>
            v === undefined || v === null || v === "" ? undefined : typeof v === "string" && NAME.test(v) ? v : bad(`${what} is a name such as claude, with no spaces, that does not start with "-".`);
          const agent = name(body.agent, "agent");
          const model = name(body.model, "model");
          const limit: string[] | undefined =
            body.agents === undefined ? undefined : Array.isArray(body.agents) ? body.agents.map((a: unknown) => name(a, "Each of agents") ?? bad("agents lists agent names, such as [\"claude\"].")) : bad("agents lists agent names, such as [\"claude\"].");
          const runId = `run-${flow.id}-${Date.now().toString(36)}`;
          // The same start as `agentflows start`: models checked up front, a flow that continues a session refused.
          // A config, agent or model problem is the caller's (400), as is an agent that opens no session within the
          // check's own timeout; a failure writing the run folder is the server's. A caller that goes away during the
          // check cancels it, which closes the agent it opened.
          const gone = new AbortController();
          res.on("close", () => res.writableEnded || gone.abort());
          // Without a named agent, a step this machine cannot run as written is a question (409, `question`). Answers sent
          // back in `substitutions` are tried in memory and saved to the store once the start's check passes with them,
          // so they apply to every later start of any flow and a model the agent lacks is never saved.
          let config: AgentConfig = {};
          const ask = (asks: Ask[], store: { file: string }): never => {
            throw Object.assign(new Error("Some steps need an agent to run on here."), {
              status: 409,
              question: { file: store.file, asks, agents: Object.keys(config).map((id) => ({ id, problem: commandProblem(id, config[id]) ?? null })) },
            });
          };
          try {
            config = limitAgents(loadAgents(agentsFile(opts.home.dir)), limit);
            if (agent && body.substitutions !== undefined) bad("substitutions answer the question of a start without an agent; with agent, every step runs on it.");
            const saved = agent ? NO_SUBSTITUTIONS : substitutionStore(opts.home.dir);
            const steps = stepsByKey(flow.id, lib);
            const answers = !agent && body.substitutions !== undefined ? answersOf(body.substitutions, steps, config, bad) : {};
            await askedFor(flow.id, lib, config, saved, answers, gone.signal, bad);
            const store = { ...saved, map: { ...saved.map, ...answers } };
            if (!agent) {
              const asks = substitutionAsks(flow.id, lib, config, store.map);
              if (asks.length) ask(asks, store);
            }
            try {
              await startAgents(flow.id, lib, input, runsDir, runId, runtimeModeOf(opts.home), config, { ...(agent ? { agent } : {}), ...(model ? { model } : {}) }, gone.signal, store);
            } catch (e) {
              const needs = (e as { needs?: Ask[] }).needs;
              if (!needs) throw e;
              // A saved entry that fails is shown with its value, so the dialog can fix it; a failed answer is only re-asked.
              const kept = (key: string) => (saved.map[key] && !answers[key] ? { saved: targetText(saved.map[key]), why: needs.find((n) => n.key === key)!.why.replace(/^it maps/, `${saved.file} maps it`) } : {});
              ask(needs.map((n) => ({ ...n, steps: steps.get(n.key) ?? [], ...kept(n.key) })), store);
            }
            saveSubstitutions(saved.file, answers);
          } catch (e) {
            if (e instanceof FlowIssues || (e as NodeJS.ErrnoException).code || (e as { status?: number }).status || existsSync(join(runsDir, runId, "start.json"))) throw e;
            bad((e as Error).message);
          }
          noteRetry(runId);
          started.set(runId, Date.now());
          // The canvas opens the run at once; until the runner writes run.json no adapter has it.
          for (const until = Date.now() + 5000; !existsSync(join(runsDir, runId, "run.json")) && Date.now() < until; ) await new Promise((r) => setTimeout(r, 50));
          watchRun(runId, flow, "runner");
          return { runId };
        }
        const scriptFile = simScriptFile(flow.id, active, lib.sourceOf(flow.id));
        const script = existsSync(scriptFile) ? JSON.parse(readFileSync(scriptFile, "utf8")) : { agents: {} };
        const runId = `sim-${flow.id}-${Date.now().toString(36)}`;
        noteRetry(runId);
        startSim(flow.id, lib, input, script, runsDir, runId, runtimeModeOf(opts.home));
        started.set(runId, Date.now());
        await new Promise((r) => setTimeout(r, 300));
        watchRun(runId, flow, "sim");
        return { runId };
      },
    ],
    [
      "GET",
      /^\/api\/runs$/,
      () => withProjects(async (known) => {
        const lib = library();
        const all = (await runs.list()).map(({ run, input, source, engine, agents, childEnded }) => {
          const project = runProject(run.runId, input?.project, known);
          const pr = input ? prOf(input, project) : null;
          const ticket = input ? ticketOf(input, defaultsOf(project).tickets) : null;
          return { ...summarizeRun(run, { source, flows: lib, input, project, pr, ticket, childEnded, now: Date.now() }), engine, agents };
        });
        const counts = await producedCounts(all);
        return all.map((r) => ({ ...r, produced: counts[r.runId] ?? null })).sort((a, b) => String(b.startedAt).localeCompare(String(a.startedAt)));
      }),
    ],
    ["GET", /^\/api\/runs\/([^/]+)$/, (m) => getDetail(decodeURIComponent(m[1]))],
    [
      "GET",
      /^\/api\/runs\/([^/]+)\/handoff$/,
      async (m) => {
        const runId = decodeURIComponent(m[1]);
        const { detail, folder } = await handoffSource(runId);
        const { brief, warnings } = briefFromRun(detail, { flow: detail.flows[detail.flowId], produced: detail.produced, repo: originOf(folder), runFolder: detail.source === "runner" ? join(runsDir, runId) : null });
        const disclaimers = Object.fromEntries(HANDOFF_TARGETS.map((t) => [t, handoffDisclaimer(t)]));
        return { brief, warnings, targets: await cachedTargets(), disclaimers, startedFrom: detail.startedFrom, project: folder, claudeLimit: CLAUDE_PROMPT_LIMIT };
      },
    ],
    [
      // The dialog's confirm is the approval; no project-trust check, since a hand-off runs no project flow or sim (#165).
      "POST",
      /^\/api\/runs\/([^/]+)\/handoff$/,
      async (m, body) => {
        const runId = decodeURIComponent(m[1]);
        if (!isHandoffTarget(body.target)) throw Object.assign(new Error(`Unknown app ${JSON.stringify(body.target ?? null)}. Pick one of ${HANDOFF_TARGETS.join(", ")}.`), { status: 400 });
        // What the box showed is what is sent: escaped again, since the page's text is not trusted to be.
        const brief = typeof body.brief === "string" ? escapeBrief(body.brief) : "";
        if (!brief.trim()) throw Object.assign(new Error("The brief is empty, so nothing was handed off."), { status: 400 });
        const { folder } = await handoffSource(runId);
        const p = probes();
        const state = (await handoffTargets(p)).find((s) => s.target === body.target)!;
        if (!state.available) throw Object.assign(new Error(`${state.app} isn't available: ${state.reason}`), { status: 409 });
        // The CLI's launch-then-record step: a record that can't be written after the app opened is a warning for the page.
        const done = await launchAndRecord(runsDir, runId, body.target, brief, folder, { t3Cli: p.t3Cli, schemeHandler: p.schemeHandler, run: opts.handoff?.run ?? execNoShell, detach: opts.handoff?.detach ?? launchDetached }).catch((e: Error) => {
          // launchHandoff's own refusals carry their status (400 or 409); anything else is a launcher that failed: a bad gateway.
          throw Object.assign(new Error(e.message), { status: (e as { status?: number }).status ?? 502 });
        });
        return { handoff: done.record, clipboard: done.launched.clipboard, notice: done.launched.notice ?? null, warning: done.warning };
      },
    ],
    // "Report a problem" (#337): the report and its pre-filled issue link, scrubbed. Read only: nothing is sent anywhere.
    ["GET", /^\/api\/report$/, (_m, _body, req) => reportFor(null, req)],
    ["GET", /^\/api\/runs\/([^/]+)\/report$/, (m, _body, req) => reportFor(decodeURIComponent(m[1]), req)],
    // The same reports, read with a JSON body; nothing is written or sent (the token guards them as it does every read).
    ["POST", /^\/api\/report$/, (_m, body, req) => reportFor(null, req, body)],
    ["POST", /^\/api\/runs\/([^/]+)\/report$/, (m, body, req) => reportFor(decodeURIComponent(m[1]), req, body)],
    ["GET", /^\/api\/runs\/([^/]+)\/transcript\/(.+)$/, (m) => runs.transcript(decodeURIComponent(m[1]), decodeURIComponent(m[2]))],
    [
      "POST",
      /^\/api\/runs\/([^/]+)\/answer$/,
      async (m, body) => {
        await runs.answer(decodeURIComponent(m[1]), { step: body.step, choice: body.choice, reason: body.reason });
        return { ok: true };
      },
    ],
    [
      "POST",
      /^\/api\/runs\/([^/]+)\/cancel$/,
      async (m, body) => {
        const runId = decodeURIComponent(m[1]);
        const reason = String(body.reason ?? "").trim() || "Cancelled from Flows.";
        await runs.cancel(runId, reason);
        return { ok: true };
      },
    ],
    [
      "GET",
      /^\/api\/usage$/,
      async () => {
        // Runs on real agents, from their journals; T3 runs from T3's database.
        const fromRunner = await runs.usage();
        return withProjects((known) => {
          // Per top-level run, its subflow runs included: each agent thread's context use and its turns' token counts.
          const rows = t3Db(
            (db) =>
              db
                .prepare(
                  `WITH RECURSIVE tree(root, run_id) AS (
                     SELECT run_id, run_id FROM workflow_runs WHERE workflow LIKE 'flow-%' AND parent_run_id IS NULL
                     UNION ALL SELECT tree.root, r.run_id FROM workflow_runs r JOIN tree ON r.parent_run_id = tree.run_id),
                   threads AS (
                     SELECT tree.root, s.thread_id, SUM((julianday(COALESCE(s.ended_at, 'now')) - julianday(s.started_at)) * 86400000) AS ms
                     FROM tree JOIN workflow_steps s ON s.run_id = tree.run_id WHERE s.kind = 'agent' AND s.thread_id IS NOT NULL GROUP BY tree.root, s.thread_id)
                   SELECT r.run_id AS runId, r.workflow, r.status, r.started_at AS startedAt, r.ended_at AS endedAt, r.input_json AS input,
                     t.thread_id AS thread, t.ms,
                     (SELECT json_extract(payload_json, '$.modelSelection.model') FROM orchestration_v2_projection_threads WHERE thread_id = t.thread_id) AS model,
                     (SELECT MAX(json_extract(payload_json, '$.contextUsage.usedTokens')) FROM orchestration_v2_projection_provider_threads WHERE thread_id = t.thread_id) AS context,
                     (SELECT MAX(json_extract(payload_json, '$.contextUsage.maxTokens')) FROM orchestration_v2_projection_provider_threads WHERE thread_id = t.thread_id) AS window,
                     (SELECT COUNT(*) FROM orchestration_v2_projection_provider_turns WHERE thread_id = t.thread_id) AS turns,
                     (SELECT COUNT(*) FROM orchestration_v2_projection_provider_turns WHERE thread_id = t.thread_id AND json_extract(payload_json, '$.turnTokenUsage.usageStatus') = 'complete') AS counted,
                     (SELECT SUM(json_extract(payload_json, '$.turnTokenUsage.inputTokens')) FROM orchestration_v2_projection_provider_turns WHERE thread_id = t.thread_id) AS inputTokens,
                     (SELECT SUM(json_extract(payload_json, '$.turnTokenUsage.outputTokens')) FROM orchestration_v2_projection_provider_turns WHERE thread_id = t.thread_id) AS outputTokens
                   FROM workflow_runs r LEFT JOIN threads t ON t.root = r.run_id
                   WHERE r.workflow LIKE 'flow-%' AND r.parent_run_id IS NULL`,
                )
                .all() as any[],
            null,
          );
          const lib = library();
          const byRun = new Map<string, any>();
          const about = (runId: string, workflow: string, input: Record<string, unknown>) => {
            const flowId = flowIdOf(workflow);
            const project = runProject(runId, input.project, known);
            return { runId, flowId, flowName: lib.get(flowId)?.name ?? flowId, subject: aboutRun(lib.get(flowId), input), project, pr: prOf(input, known[runId] ?? null), ticket: ticketOf(input, defaultsOf(project).tickets) };
          };
          for (const r of fromRunner)
            byRun.set(r.runId, {
              ...about(r.runId, r.workflow, r.input),
              engine: "runner",
              status: r.status,
              startedAt: r.startedAt,
              endedAt: r.endedAt,
              agents: r.agents,
            });
          for (const row of rows ?? []) {
            const run = byRun.get(row.runId) ?? {
              ...about(row.runId, row.workflow, JSON.parse(row.input ?? "{}")),
              engine: "t3",
              status: row.status,
              startedAt: row.startedAt,
              endedAt: row.endedAt,
              agents: [],
            };
            byRun.set(row.runId, run);
            if (row.thread)
              run.agents.push({ model: row.model, ms: Math.round(row.ms ?? 0), context: row.context, window: row.window, turns: row.turns, counted: row.counted, inputTokens: row.inputTokens ?? 0, outputTokens: row.outputTokens ?? 0 });
          }
          return { available: !!rows || fromRunner.length > 0, runs: [...byRun.values()].sort((a, b) => String(b.startedAt).localeCompare(String(a.startedAt))) };
        });
      },
    ],
  ];

  // Asks T3 now, not at the last check: a T3 that stopped since then lists no runs instead of failing.
  const openRuns: OpenRunsCheck = {
    reachable: opts.t3Cli ? async () => (await (t3Checked = checkT3()), t3Status.ok) : undefined,
    list: () => runs.list(),
  };

  async function install(flowId: string, force = false, project = active) {
    const lib = libraryFor(project);
    let compiled = compileFlow(flowId, lib, "t3", runtimeModeOf(opts.home));
    const target = join(opts.workflowsDir!, compiled.fileName);
    const installed = existsSync(target) ? readFileSync(target, "utf8") : "";
    const replaced = refuseOtherProject(installed, flowId, lib, force, `force the install from the CLI (agentflows install ${flowId} --force)`);
    const flow = lib.get(flowId)!;
    const changed = replacesChanged(installed, compiled.hash);
    if (changed && !force) await refuseOverOpenRuns(flow, openRuns, `force the install from the CLI (agentflows install ${flowId} --force)`);
    let note = replaced;
    const sameVersion = installed.includes(`"version": ${flow.version},`) && installed.includes(`const PREFIX = "${workflowName(flowId)}"`);
    if (changed && sameVersion) {
      // T3 replays runs by step name; changing a body under the same version would corrupt open runs.
      // shortcut: a built-in flow is never rewritten in the package, so its raised version becomes a personal copy that
      // freezes it and hides later built-in updates; give built-ins a version that outpaces such copies if that bites.
      const builtIn = lib.sourceOf(flowId) === "built-in";
      flow.version += 1;
      const source = lib.fileOf(flowId);
      const before = source && existsSync(source) ? readFileSync(source, "utf8") : "";
      const file = writeFlow(flow, lib.sourceOf(flowId) === "project" ? "project" : "personal", project);
      // The project's trust was checked before this write; the raised version is Flows' own change, not the repo's (#165).
      if (project && lib.sourceOf(flowId) === "project") retrustOwnWrite(opts.home, project, file, before);
      compiled = compileFlow(flowId, libraryFor(project), "t3", runtimeModeOf(opts.home));
      note = [note, "Raised the version because the flow changed; runs of the old version will show as retired.", builtIn ? `Saved your own copy at ${file}, so the built-in ${flowId} no longer applies; delete that file to go back to it.` : ""].filter(Boolean).join(" ");
    }
    mkdirSync(opts.workflowsDir!, { recursive: true });
    writeFileSync(target, compiled.source);
    return { path: target, version: flow.version, note };
  }

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const send = (status: number, data: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(data));
    };
    try {
      if (url.pathname.startsWith("/api/")) {
        const refused = refuseForeign(req);
        if (refused) return send(403, { error: refused });
        const given = tokenOf(req, url);
        if (!given || !sameToken(given, token))
          return send(401, {
            error: `${given ? "That API token is not this server's" : "Flows needs its API token"}: open the link agentflows serve printed (it ends in #token=…). The CLI reads the token from ${tokenFile(opts.home.dir)}; each serve makes a new one.`,
            auth: "token",
          });
        const events = /^\/api\/runs\/([^/]+)\/events$/.exec(url.pathname);
        if (events && req.method === "GET") return streamRun(decodeURIComponent(events[1]), req, res);
        if (url.pathname === "/api/file" && req.method === "GET") return sendOutput(url.searchParams.get("path") ?? "", res);
        const route = routes.find(([method, re]) => method === req.method && re.test(url.pathname));
        if (!route) return send(404, { error: "not found" });
        let body: unknown;
        if (req.method !== "GET") {
          const text = await readBody(req);
          body = text ? JSON.parse(text) : {};
        }
        return send(200, await route[2](url.pathname.match(route[1])!, body, req, res));
      }
      if (webRebuilding) {
        res.writeHead(503, { ...HTML_HEADERS, "retry-after": "1" });
        return res.end('<meta http-equiv="refresh" content="1">Rebuilding the page for this checkout…');
      }
      const file = join(webDist, url.pathname === "/" ? "index.html" : url.pathname);
      if (!file.startsWith(webDist) || !existsSync(file) || statSync(file).isDirectory()) {
        res.writeHead(existsSync(join(webDist, "index.html")) ? 200 : 503, HTML_HEADERS);
        return res.end(existsSync(join(webDist, "index.html")) ? readFileSync(join(webDist, "index.html")) : "Run npm run build:web first.");
      }
      res.writeHead(200, extname(file) === ".html" ? HTML_HEADERS : { "content-type": MIME[extname(file)] ?? "application/octet-stream" });
      res.end(readFileSync(file));
    } catch (e: any) {
      const status = e instanceof FlowIssues ? 409 : (e.status ?? 500);
      if (status === 413 && e.cutOff) {
        // A lingering close, only for a body cut off mid-stream. The client may still be sending, and closing a socket with
        // unread data makes Linux reset the connection, which drops the 413 before the client reads it. So no
        // `connection: close` (Node would destroy the socket as soon as the answer is written): once the answer is out,
        // send FIN, keep reading and dropping what still comes, and close when the client does, or after 5 s. A body that
        // was all in by then, or one refused on its Content-Length before any read (Node reads and drops it), leaves the
        // keep-alive connection open for the next request.
        const socket = req.socket;
        res.on("finish", () => {
          if (req.complete) return;
          socket.end();
          socket.resume();
          setTimeout(() => socket.destroy(), 5000).unref();
        });
      }
      send(status, { error: e.message, issues: e.issues, question: e.question, file: e.file, trust: e.trust });
    }
  });

  // A step's output file, only from a run's project folder, T3's attachments, Claude Code's tool output, or the temp folder agents save screenshots to.
  async function sendOutput(path: string, res: ServerResponse) {
    const type = OUTPUT_MIME[extname(path).toLowerCase()];
    let file = "";
    try {
      file = realpathSync(path);
    } catch {}
    const roots = await withProjects((known) => [
      ...Object.values(known),
      ...[...runInputs().values()].map((i) => String(i.project ?? "")),
      active ?? "",
      join(runsDir, "plans"),
      join(process.env.T3CODE_HOME ?? join(homedir(), ".t3"), "userdata"),
      tmpdir(),
    ]);
    const allowed = roots.filter((r) => r.startsWith("/")).map((r) => (existsSync(r) ? realpathSync(r) : r));
    // Claude Code keeps tool output, like Figma screenshots, in ~/.claude/projects/<project>/<session>/tool-results.
    const agentCache = insideAny(file, [join(homedir(), ".claude", "projects")]) && file.split("/").at(-2) === "tool-results";
    const status = !type ? 415 : !file || !statSync(file).isFile() ? 404 : !insideAny(file, allowed) && !agentCache ? 403 : 200;
    if (status !== 200) {
      res.writeHead(status, { "content-type": "text/plain" });
      return res.end(status === 415 ? "Flows only shows images, videos, PDF, Markdown and text files." : status === 404 ? "File not found." : "That file is outside the run's project.");
    }
    res.writeHead(200, { "content-type": type, "content-security-policy": "sandbox", "x-content-type-options": "nosniff" });
    res.end(readFileSync(file));
  }

  function streamRun(runId: string, req: IncomingMessage, res: ServerResponse) {
    const every = runs.poll(runs.sourceOf(runId)).canvas;
    if (streams >= maxStreams) {
      res.writeHead(429, { "content-type": "application/json" });
      return res.end(JSON.stringify({ error: `Flows already has ${maxStreams} run views open, its limit. Close some run tabs and reload this one.` }));
    }
    streams++;
    res.on("close", () => streams--);
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
    let last = "";
    let busy = false;
    const tick = async () => {
      if (busy) return;
      busy = true;
      try {
        const detail = await getDetail(runId);
        runs.shown(detail);
        const text = JSON.stringify(detail);
        if (text !== last) res.write(`data: ${text}\n\n`), (last = text);
      } catch (e: any) {
        res.write(`event: problem\ndata: ${JSON.stringify(e.message)}\n\n`);
      } finally {
        busy = false;
      }
    };
    tick();
    // shortcut: polls (T3 has no per-step push events yet); upgrade to MCP milestone events plus show on change.
    const timer = setInterval(tick, every);
    req.on("close", () => clearInterval(timer));
  }

  // Runners outlive the server; one that died mid-run is started again on its journal.
  const resumeOrphans = () => {
    for (const runId of orphans(runsDir))
      if (Date.now() - (started.get(runId) ?? 0) > 60_000) {
        started.set(runId, Date.now());
        console.log(`resuming run ${runId}`);
        spawnRunner(runsDir, runId);
      }
  };
  resumeOrphans();
  setInterval(resumeOrphans, 5000).unref();

  // Only once the port is ours: a serve that loses the port to another one never touches web/dist.
  let webRebuilding = false;
  if (opts.rebuildWeb) {
    const rebuildWeb = opts.rebuildWeb;
    server.once("listening", () => {
      webRebuilding = true;
      rebuildWeb()
        .catch((e) => console.error(`agentflows: the web/dist check failed: ${(e as Error).message}`))
        .finally(() => (webRebuilding = false));
    });
  }
  // Only once the port is ours, so a serve that loses the port to another one keeps that one's token valid.
  server.once("listening", () => {
    try {
      writeToken(opts.home.dir, token);
    } catch (e) {
      console.error(`agentflows: could not write the API token to ${tokenFile(opts.home.dir)}, so the CLI cannot reach this server: ${(e as Error).message}`);
    }
  });
  server.listen(opts.port, "127.0.0.1");
  watchOpenRuns();
  const rewatch = setInterval(() => {
    if (opts.t3Cli && !t3Status.ok) t3Checked = checkT3();
    watchOpenRuns();
  }, REWATCH_MS);
  server.on("close", () => [rewatch, ...watchers.values()].forEach((timer) => clearInterval(timer)));
  const sweep = async () => {
    try {
      const { report, t3Error } = await sweepKeepingOpenRuns(opts.home.runsDir, opts.t3Cli ? () => openT3RunFolders({ cli: t3, runInputs }) : null);
      if (t3Error) console.error(`worktree sweep: every worktree kept, since T3's runs could not be read: ${t3Error}`);
      for (const r of report) if (r.action !== "kept") console.log(`worktree ${r.action}: ${r.path} (${r.reason})`);
    } catch (e) {
      console.error("worktree sweep:", (e as Error).message);
    }
  };
  setTimeout(sweep, 10_000).unref();
  setInterval(sweep, SWEEP_EVERY_MS).unref();
  return server;
}

/** The Start dialog's answers, `{ "<instanceId>/<model>": "<agent>[/<model>]" }`, each for a model this flow uses and an agent in the config. */
function answersOf(raw: unknown, steps: Map<string, string[]>, config: AgentConfig, bad: (m: string) => never): Substitutions {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) bad('substitutions maps a flow model to an agent, such as { "acpRegistry_github_copilot/gpt-6.1-terra": "claude/opus" }.');
  const out: Substitutions = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!steps.has(key) || key === "default") bad(`substitutions: no step of this flow uses "${key}".`);
    const target = typeof value === "string" ? parseTarget(value) : undefined;
    if (!target || !Object.hasOwn(config, target.agent)) bad(`substitutions: "${key}" must map to an agent in the config (${Object.keys(config).join(", ")}), as "<agent>" or "<agent>/<model>".`);
    const problem = commandProblem(target!.agent, config[target!.agent]);
    if (problem) bad(`substitutions: "${key}" maps to ${target!.agent}, which cannot run here: ${problem}`);
    if (target!.model !== undefined && (!NAME.test(target!.model) || target!.model.length > 200)) bad(`substitutions: the model for "${key}" is a name such as opus, at most 200 characters, with no spaces, that does not start with "-".`);
    out[key] = target!;
  }
  return out;
}

/**
 * Refuses an answer for a model the start would not ask about: one the store does not map, that resolves to an agent
 * here, and that the agent opens a session on. Only that last case needs a session, opened as the start's check does.
 */
async function askedFor(flowId: string, library: Map<string, Flow>, config: AgentConfig, store: SubstitutionStore, answers: Substitutions, signal: AbortSignal, bad: (m: string) => never) {
  const asked = new Set([...substitutionAsks(flowId, library, config, store.map).map((a) => a.key), ...Object.keys(store.map)]);
  const native = Object.keys(answers).filter((k) => !asked.has(k));
  if (!native.length) return;
  const check = Object.fromEntries(native.flatMap((k) => {
    const at = k.indexOf("/");
    const resolved = resolveOne(config, { instanceId: k.slice(0, at), model: k.slice(at + 1) }, {}, store.map);
    return resolved ? [[k, resolved]] : [];
  }));
  try {
    await checkModels(config, check, signal, undefined, { ...store, config });
  } catch (e) {
    if ((e as { needs?: Ask[] }).needs?.length) return;
    throw e;
  }
  bad(`substitutions: ${native.map((k) => `"${k}"`).join(", ")} already runs here as written, so there is nothing to answer.`);
}
