// Local server for the editor and run canvas. Binds to 127.0.0.1 only; open it in T3's Browser panel
// (preview_open with { kind: "environment-port", port }) or any browser on this machine.
import { execFile, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync, appendFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { homedir, tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { compileFlow, FlowIssues, loadLibrary, workflowName } from "../compiler/compile.ts";
import { nodeIdOfStep, type Flow } from "../model/flow.ts";
import { checkReadiness, validateFlow } from "../model/validate.ts";
import { isOpenRun, type Produced, type PullRequest, type RunDetail, type RunSource, type RunSummary, type RunView, type Ticket } from "../model/run.ts";
import { answerQuestion, readRun } from "../runner/host.ts";
import { cancelRun, orphans, spawnRunner } from "../runner/runner.ts";
import { startSim } from "../sim/run.ts";
import { outputsIn } from "../../web/src/outputs.ts";
import { runWorktree, stopServersIn, sweepWorktrees, SWEEP_EVERY_MS } from "./cleanup.ts";

export type ServerOptions = {
  root: string;
  port: number;
  /** Where Install writes generated files: T3CODE_WORKFLOWS of the T3 server that should run them. */
  workflowsDir: string | null;
  /** How to call the `t3` CLI, e.g. ["node", "/path/apps/server/dist/bin.mjs"]. */
  t3Cli: string[] | null;
};

const MIME: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".json": "application/json" };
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

export const flowIdOf = (workflow: string) => workflow.replace(/^flow-/, "").split("--").pop()!;

/** A run as `t3 workflow list --json` or a runner's run.json lists it; T3 may call the id `id`. */
export type ListedRun = {
  runId?: string;
  id?: string;
  workflow: string;
  title: string;
  status: string;
  detail: string | null;
  result: unknown;
  startedAt: string;
  updatedAt: string;
  endedAt?: string | null;
};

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
): Omit<RunSummary, "produced"> {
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

export function liveT3Home(dir: string) {
  const live = resolve(homedir(), ".t3");
  const abs = resolve(dir);
  return abs === live || abs.startsWith(live + "/");
}

// A worktree's runs belong to the repo it was made from.
export function mainRepo(path: string) {
  const git = join(path, ".git");
  if (!existsSync(git) || statSync(git).isDirectory()) return path;
  const dir = /^gitdir:\s*(.+?)\/\.git\/worktrees\//m.exec(readFileSync(git, "utf8"))?.[1];
  return dir ?? path;
}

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

const ticketId = (v: string) => /\/edit\/(\d+)/.exec(v)?.[1] ?? /[?&]workitem=(\d+)/i.exec(v)?.[1] ?? /^(?:AB)?#?(\d+)$/.exec(v)?.[1] ?? null;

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


export const prNumber = (pr: string) => /\/pull\/(\d+)/.exec(pr)?.[1] ?? /^#?(\d+)$/.exec(pr.trim())?.[1] ?? null;

// The folder's origin remote as an https page, or null.
const remotes = new Map<string, string | null>();
function originOf(folder: string) {
  if (!remotes.has(folder)) {
    let origin: string | null = null;
    try {
      origin = execFileSync("git", ["-C", folder, "remote", "get-url", "origin"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    } catch {}
    remotes.set(folder, origin && origin.replace(/^git@([^:]+):/, "https://$1/").replace(/\.git$/, ""));
  }
  return remotes.get(folder) ?? null;
}

// The PR's web page: the link given, or the number on the project's origin remote.
export function prOf(input: Record<string, unknown>, folder: string | null) {
  const pr = String(input.pr ?? "").trim();
  const number = prNumber(pr);
  if (!number) return null;
  if (/^https?:\/\//.test(pr)) return { number, url: pr };
  const base = folder ? originOf(folder) : null;
  return { number, url: base?.startsWith("https://") ? `${base}/pull/${number}` : null };
}

// Refuses a PR link from another repo than the project's origin; a bare number or an unknown origin passes.
export function prRepoMismatch(input: Record<string, unknown>, folder: string | undefined) {
  const pr = String(input.pr ?? "").trim();
  const repo = /^(https?:\/\/.+?)\/pull\/\d+/.exec(pr)?.[1];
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
    for (const m of text.matchAll(/^[\s>*-]*Produced:\s*<?([^\s<>]+?)>?[.,;)]?(?=\s|$)/gim)) {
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

export function startServer(opts: ServerOptions) {
  const flowsDir = join(opts.root, "flows");
  const runsDir = join(opts.root, ".runs");
  const simsDir = join(opts.root, "sims");
  const webDist = join(opts.root, "web", "dist");
  mkdirSync(runsDir, { recursive: true });
  // When a runner was last started per run, so a slow starter is not started twice.
  const started = new Map<string, number>();

  const library = () => loadLibrary(flowsDir);
  const writeFlow = (flow: Flow) => writeFileSync(join(flowsDir, `${flow.id}.flow.json`), JSON.stringify(flow, null, 2) + "\n");

  const t3 = (args: string[]) =>
    new Promise<string>((resolveRun, reject) => {
      if (!opts.t3Cli) return reject(new Error("T3 CLI not configured (set AGENTFLOWS_T3_CLI)"));
      execFile(opts.t3Cli[0], [...opts.t3Cli.slice(1), ...args], { timeout: 30000, maxBuffer: 32 * 1024 * 1024 }, (err, stdout, stderr) =>
        err ? reject(new Error(`t3 ${args.join(" ")}: ${stderr || err.message}`.slice(0, 2000))) : resolveRun(stdout),
      );
    });

  let t3Status = { ok: false, detail: opts.t3Cli ? "checking" : "no T3 CLI configured" };
  if (opts.t3Cli)
    t3(["workflow", "list", "--json"])
      .then(() => (t3Status = { ok: true, detail: "connected" }))
      .catch((e) => (t3Status = { ok: false, detail: String(e.message).split("\n")[0].slice(0, 200) }));

  const isSim = (runId: string) => existsSync(join(runsDir, runId, "run.json"));

  // Normalizes `t3 workflow show --json` into the canvas shape; questions carry their request.
  const t3Detail = async (runId: string): Promise<RunDetail & Pick<RunView, "flowId" | "children"> & { source: "t3" }> => {
    const raw = JSON.parse(await t3(["workflow", "show", runId, "--json"]));
    const run = raw.run ?? raw;
    const steps = (raw.steps ?? []).map((s: any) => ({ ...s, request: s.request ?? s.question?.request }));
    // `show` leaves out what an open ask asked; `questions` has it.
    const questions = steps.some((s: any) => s.kind === "ask" && s.status === "running" && !s.request)
      ? JSON.parse(await t3(["workflow", "questions", "--json"])).filter((q: any) => q.runId === runId)
      : [];
    for (const q of [...(raw.questions ?? []), ...questions]) {
      const step = steps.find((s: any) => s.name === q.name);
      if (step && !step.request) step.request = q.request;
    }
    // T3 sends choices as plain values plus `choiceDetails` for the described ones; the canvas wants one list.
    for (const step of steps) {
      const r = step.request;
      if (r?.choiceDetails) r.choices = r.choices.map((c: any) => r.choiceDetails.find((d: any) => d.value === c) ?? { value: c });
    }
    const children = steps.filter((s: any) => s.childRunId).map((s: any) => ({ runId: s.childRunId, step: s.name }));
    for (const ref of raw.references ?? []) if (ref.runId && ref.step) children.push({ runId: ref.runId, step: ref.step });
    // An invoke journals "<step>/start"; its child run is only findable through the run list.
    if (!children.length && steps.some((s: any) => s.name.endsWith("/start"))) {
      const listed = JSON.parse(await t3(["workflow", "list", "--json"]));
      for (const r of Array.isArray(listed) ? listed : []) if (r.parentRunId === runId) children.push({ runId: r.runId ?? r.id, step: r.parentStep });
    }
    return { run, steps, source: "t3", flowId: flowIdOf(run.workflow), children };
  };

  const simDetail = (runId: string) => {
    const detail = readRun(join(runsDir, runId))!;
    const children = readdirSync(runsDir)
      .filter((d) => d.startsWith(`${runId}.`) && !d.slice(runId.length + 1).includes("."))
      .map((d) => ({ runId: d, step: readRun(join(runsDir, d))!.run.parentStep! }));
    return { ...detail, source: "sim" as const, flowId: flowIdOf(detail.run.workflow), children };
  };

  const getDetail = async (runId: string) => {
    const detail = await (isSim(runId) ? Promise.resolve(simDetail(runId)) : t3Detail(runId));
    const input = detail.run.input ?? (isSim(runId) ? null : runInputs().get(runId) ?? null);
    const retries = readRetries();
    return {
      ...detail,
      run: { ...detail.run, input },
      produced: producedIn(detail.steps, detail.run.startedAt, linkedPrs(detail.steps)),
      retry: await retryOf(detail),
      retryOf: retries[runId] ?? null,
      retries: Object.keys(retries).filter((k) => retries[k] === runId),
    };
  };

  const retriesFile = join(runsDir, "retries.json");
  const readRetries = (): Record<string, string> => (existsSync(retriesFile) ? JSON.parse(readFileSync(retriesFile, "utf8")) : {});

  // A finished parent whose Implement chain did not reach "Approved to ship" can restart that chain alone, with the approved plan.
  const retryOf = async (detail: { run: { status: string; parentRunId: string | null }; children?: { runId: string; step: string }[]; flowId: string }) => {
    if (detail.run.parentRunId || isOpenRun(detail.run.status)) return null;
    const parent = library().get(detail.flowId);
    const child = [...(detail.children ?? [])].reverse().find((c) => parent?.nodes.some((n) => n.kind === "subflow" && n.flow === "implement-chain" && n.id === nodeIdOfStep(c.step)));
    if (!child) return null;
    const kid = await (isSim(child.runId) ? Promise.resolve(simDetail(child.runId)) : t3Detail(child.runId)).catch(() => null);
    if (!kid || isOpenRun(kid.run.status) || (kid.run.result as { ending?: string } | null)?.ending === "ship-approved") return null;
    const input = { ...((kid.run.input ?? runInputs().get(child.runId) ?? {}) as Record<string, unknown>) };
    const worktree = (input.worktree as string | undefined) ?? runWorktree(kid.steps);
    delete input.worktree;
    const exists = !!worktree && existsSync(worktree);
    const strings = Object.fromEntries(Object.entries(input).filter(([, v]) => v != null).map(([k, v]) => [k, String(v)]));
    return { childRunId: child.runId, input: exists ? { ...strings, worktree: worktree! } : strings, worktree: exists ? worktree : null };
  };

  // T3 keeps its own journal; this adds a local log of what the canvas saw change, for the run record.
  const lastSeen = new Map<string, string>();
  const logT3 = (detail: RunDetail) => {
    const key = detail.run.runId;
    const sig = JSON.stringify([detail.run.status, detail.steps.map((s) => [s.name, s.status])]);
    if (lastSeen.get(key) === sig) return;
    lastSeen.set(key, sig);
    mkdirSync(join(runsDir, "t3", key), { recursive: true });
    appendFileSync(join(runsDir, "t3", key, "log.jsonl"), JSON.stringify({ at: new Date().toISOString(), status: detail.run.status, steps: detail.steps.map((s) => ({ name: s.name, status: s.status })) }) + "\n");
  };

  // A small "Flows" app posts the notification, so clicking it opens the run here instead of Script Editor.
  const notifierDir = join(runsDir, "notifier");
  const notifierApp = join(notifierDir, "Flows.app");
  const notifierSource = join(opts.root, "scripts", "notifier.applescript");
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
  const notify = (title: string, text: string, runId: string) => {
    if (notifier) {
      const line = (v: string) => v.replace(/\s+/g, " ").trim();
      writeFileSync(join(notifierDir, "pending.txt"), [line(title), line(text), `http://localhost:${opts.port}/#/run/${encodeURIComponent(runId)}`].join("\n"));
      return execFile("open", ["-g", notifierApp], () => {});
    }
    // Text goes in as argv so run output never becomes AppleScript.
    execFile("osascript", ["-e", "on run argv", "-e", "display notification (item 2 of argv) with title (item 1 of argv)", "-e", "end run", title, text], () => {});
  };

  // Notifies whether or not a canvas is open: a Human step waits, an agent stops answering, the run pauses, or it ends.
  function watchRun(runId: string, flow: Flow, sim: boolean, subflow = false) {
    const asked = new Set<string>();
    const stuck = new Set<string>();
    const kids = new Set<string>();
    let paused = false;
    let busy = false;
    const timer = setInterval(async () => {
      if (busy) return;
      busy = true;
      const detail = await getDetail(runId).catch(() => null);
      busy = false;
      if (!detail) return;
      for (const s of detail.steps)
        if (s.kind === "ask" && s.status === "running" && !asked.has(s.name)) {
          asked.add(s.name);
          notify(`${flow.name} needs you`, (s as any).request?.title ?? s.name, runId);
        }
      for (const s of detail.steps)
        if (s.kind === "agent" && s.status === "running" && Date.now() - Date.parse(s.startedAt) > STUCK_MS && !stuck.has(s.name)) {
          stuck.add(s.name);
          notify(`${flow.name} looks stuck`, `"${flow.nodes.find((n) => n.id === nodeIdOfStep(s.name))?.name ?? s.name}" has not finished in 30 minutes.`, runId);
        }
      for (const c of detail.children ?? [])
        if (!kids.has(c.runId)) kids.add(c.runId), watchRun(c.runId, flow, sim, true);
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
    }, sim ? 1000 : 5000);
  }

  // shortcut: reads T3's own database, read-only, for run inputs and token use the CLI does not report; breaks if T3 changes its schema.
  const t3Db = <T>(read: (db: DatabaseSync) => T, fallback: T): T => {
    const file = join(process.env.T3CODE_HOME ?? join(homedir(), ".t3"), "userdata", "statev2.sqlite");
    if (!opts.t3Cli || !existsSync(file)) return fallback;
    let db: DatabaseSync | undefined;
    try {
      db = new DatabaseSync(file, { readOnly: true });
      return read(db);
    } catch (e) {
      console.error("reading T3's database:", (e as Error).message);
      return fallback;
    } finally {
      db?.close();
    }
  };
  const runInputs = () =>
    t3Db((db) => {
      const rows = db.prepare("SELECT run_id, input_json FROM workflow_runs WHERE workflow LIKE 'flow-%'").all() as { run_id: string; input_json: string | null }[];
      return new Map(rows.map((r) => [r.run_id, JSON.parse(r.input_json ?? "{}") as Record<string, unknown>]));
    }, new Map<string, Record<string, unknown>>());

  const linkedPrs = (steps: { name: string; threadId?: string | null }[]) => {
    const threads = steps.filter((s) => s.threadId);
    if (!threads.length) return [];
    return t3Db((db) => {
      const ask = db.prepare("SELECT url FROM projection_thread_pull_requests WHERE thread_id = ?");
      return threads.flatMap((s) => (ask.all(s.threadId!) as { url: string }[]).map((r) => ({ step: s.name, url: r.url })));
    }, [] as { step: string; url: string }[]);
  };

  // Ended runs do not change, so what they produced is worked out once.
  const producedFile = join(runsDir, "produced.json");
  const producedCounts = async (runs: { runId: string; status: string }[]) => {
    const known: Record<string, number> = existsSync(producedFile) ? JSON.parse(readFileSync(producedFile, "utf8")) : {};
    const ended = runs.filter((r) => !isOpenRun(r.status) && !(r.runId in known));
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

  const prefsFile = join(opts.root, ".settings.json");
  const prefs = (): { project?: string; defaults?: Record<string, ProjectDefaults> } => (existsSync(prefsFile) ? JSON.parse(readFileSync(prefsFile, "utf8")) : {});
  const defaultsOf = (folder: string | null): ProjectDefaults => {
    const saved = folder ? prefs().defaults?.[folder] : undefined;
    const origin = folder ? originOf(folder) : null;
    return { tickets: saved?.tickets ?? { kind: "none", url: "" }, code: saved?.code ?? { url: origin?.startsWith("https://") ? origin : "" } };
  };
  const projectSuggestions = () => {
    const dirs = [join(homedir(), "Documents", "GitHub"), join(opts.root, ".sandbox")];
    return dirs.flatMap((d) => (existsSync(d) ? readdirSync(d).map((n) => join(d, n)).filter((p) => existsSync(join(p, ".git")) && statSync(join(p, ".git")).isDirectory()) : []));
  };

  const routes: [string, RegExp, (m: RegExpMatchArray, body: any, req: IncomingMessage, res: ServerResponse) => Promise<unknown> | unknown][] = [
    ["GET", /^\/api\/settings$/, () => ({ workflowsDir: opts.workflowsDir, t3: t3Status.ok, t3Detail: t3Status.detail, project: prefs().project ?? null, projects: projectSuggestions(), defaults: defaultsOf(prefs().project ?? null) })],
    [
      "PUT",
      /^\/api\/settings$/,
      (_m, body) => {
        const project = String(body.project ?? "").trim();
        if (project && !(project.startsWith("/") && existsSync(project) && statSync(project).isDirectory()))
          throw Object.assign(new Error("The project must be an existing folder, given as an absolute path."), { status: 400 });
        writeFileSync(prefsFile, JSON.stringify({ ...prefs(), project: project || undefined }, null, 2) + "\n");
        return { project: project || null, defaults: defaultsOf(project || null) };
      },
    ],
    [
      "PUT",
      /^\/api\/settings\/defaults$/,
      (_m, body) => {
        const project = prefs().project;
        if (!project) throw Object.assign(new Error("Choose a project first; defaults are saved per project."), { status: 400 });
        const link = (v: unknown, what: string) => {
          const url = String(v ?? "").trim();
          if (url && !/^https:\/\/[^\s/]+/.test(url)) throw Object.assign(new Error(`The ${what} must be an https link.`), { status: 400 });
          return url;
        };
        const kind = body.tickets?.kind;
        if (!["none", "azure", "github"].includes(kind)) throw Object.assign(new Error("Pick a ticket tracker."), { status: 400 });
        const defaults: ProjectDefaults = { tickets: { kind, url: kind === "none" ? "" : link(body.tickets.url, "ticket tracker link") }, code: { url: link(body.code?.url, "repo link") } };
        const all = prefs();
        writeFileSync(prefsFile, JSON.stringify({ ...all, defaults: { ...all.defaults, [project]: defaults } }, null, 2) + "\n");
        return defaults;
      },
    ],
    ["GET", /^\/api\/flows$/, () => [...library().values()]],
    [
      "PUT",
      /^\/api\/flows\/([a-z0-9-]+)$/,
      (m, body) => {
        const issues = validateFlow(body);
        if (issues.length) throw Object.assign(new Error("The flow is malformed; not saved."), { status: 400, issues });
        if (body.id !== m[1]) throw Object.assign(new Error("Flow id does not match the URL."), { status: 400 });
        writeFlow(body);
        const lib = library();
        return { flow: body, issues: checkReadiness(body, lib) };
      },
    ],
    ["POST", /^\/api\/flows\/([a-z0-9-]+)\/readiness$/, (_m, body) => ({ issues: checkReadiness(body, library()) })],
    ["GET", /^\/api\/flows\/([a-z0-9-]+)\/compiled$/, (m) => compileFlow(m[1], library())],
    [
      "POST",
      /^\/api\/flows\/([a-z0-9-]+)\/install$/,
      (m) => {
        if (!opts.workflowsDir) throw Object.assign(new Error("No workflows folder configured (T3CODE_WORKFLOWS)."), { status: 400 });
        if (liveT3Home(opts.workflowsDir) && process.env.AGENTFLOWS_ALLOW_LIVE_T3 !== "1")
          throw Object.assign(new Error("Refusing to write into ~/.t3. Set AGENTFLOWS_ALLOW_LIVE_T3=1 to install into the live T3 home."), { status: 403 });
        return install(m[1]);
      },
    ],
    [
      "POST",
      /^\/api\/flows\/([a-z0-9-]+)\/runs$/,
      async (m, body) => {
        const lib = library();
        const flow = lib.get(m[1]);
        if (!flow) throw Object.assign(new Error("No such flow."), { status: 404 });
        const issues = checkReadiness(flow, lib);
        if (issues.length) throw Object.assign(new Error("The flow is not ready to run."), { status: 409, issues });
        const input = Object.fromEntries(Object.entries(body.input ?? {}).filter(([, v]) => v !== "")) as Record<string, string>;
        const noteRetry = (runId: string) => {
          if (typeof body.retryOf === "string") writeFileSync(retriesFile, JSON.stringify({ ...readRetries(), [runId]: body.retryOf }, null, 2));
        };
        if (!input.project && prefs().project && flow.inputs.some((i) => i.id === "project")) input.project = prefs().project!;
        if (!input.out && flow.inputs.some((i) => i.id === "out")) input.out = join(runsDir, "plans");
        const missing = flow.inputs.filter((i) => i.required && !input[i.id]);
        if (missing.length) throw Object.assign(new Error(`Missing input: ${missing.map((i) => i.id).join(", ")}`), { status: 400 });
        const mismatch = prRepoMismatch(input, input.project);
        if (mismatch) throw Object.assign(new Error(mismatch), { status: 400 });
        if (body.mode === "t3") {
          install(flow.id);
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
          watchRun(runId, flow, false);
          return { runId };
        }
        const scriptFile = join(simsDir, `${flow.id}.sim.json`);
        const script = existsSync(scriptFile) ? JSON.parse(readFileSync(scriptFile, "utf8")) : { agents: {} };
        const runId = `sim-${flow.id}-${Date.now().toString(36)}`;
        noteRetry(runId);
        startSim(flow.id, lib, input, script, runsDir, runId);
        started.set(runId, Date.now());
        await new Promise((r) => setTimeout(r, 300));
        watchRun(runId, flow, true);
        return { runId };
      },
    ],
    [
      "GET",
      /^\/api\/runs$/,
      () => withProjects(async (known) => {
        const lib = library();
        const inputs = runInputs();
        const listed = t3Status.ok ? JSON.parse(await t3(["workflow", "list", "--json"]).catch(() => "[]")) : [];
        const t3Runs: any[] = Array.isArray(listed) ? listed : (listed.runs ?? []);
        // A parent can miss its child's end and wait forever.
        const childEnded = new Set(t3Runs.filter((c) => c.parentRunId && c.endedAt).map((c) => `${c.parentRunId}/${c.parentStep}`));
        const summary = (r: any, source: RunSource) => {
          const runId = r.runId ?? r.id;
          const input = (source === "sim" ? r.input : inputs.get(runId)) as Record<string, unknown> | undefined;
          const project = runProject(runId, input?.project, known);
          const pr = input ? prOf(input, project) : null;
          const ticket = input ? ticketOf(input, defaultsOf(project).tickets) : null;
          return summarizeRun(r, { source, flows: lib, input, project, pr, ticket, childEnded, now: Date.now() });
        };
        const sims = readdirSync(runsDir)
          .filter((d) => existsSync(join(runsDir, d, "run.json")) && !d.includes("."))
          .map((d) => summary(simDetail(d).run, "sim"));
        const real = t3Runs.filter((r) => String(r.workflow).startsWith("flow-") && !r.parentRunId).map((r) => summary(r, "t3"));
        const all = [...real, ...sims] as any[];
        const counts = await producedCounts(all);
        return all.map((r) => ({ ...r, produced: counts[r.runId] ?? null })).sort((a, b) => String(b.startedAt).localeCompare(String(a.startedAt)));
      }),
    ],
    ["GET", /^\/api\/runs\/([^/]+)$/, (m) => getDetail(decodeURIComponent(m[1]))],
    [
      "POST",
      /^\/api\/runs\/([^/]+)\/answer$/,
      async (m, body) => {
        const runId = decodeURIComponent(m[1]);
        const detail = await getDetail(runId);
        const open = detail.steps.find((s) => s.name === body.step && s.kind === "ask" && s.status === "running") as any;
        if (!open) throw Object.assign(new Error(`No open question "${body.step}".`), { status: 409 });
        const choices = (open.request?.choices ?? []).map((c: any) => (typeof c === "string" ? { value: c } : c));
        const picked = choices.find((c: any) => c.value === body.choice);
        if (!picked) throw Object.assign(new Error(`"${body.choice}" is not a choice.`), { status: 400 });
        const details = open.request?.choiceDetails ?? choices;
        if (details.some((c: any) => c.value === body.choice && c.requireReason) && !body.reason?.trim())
          throw Object.assign(new Error("This choice needs a reason."), { status: 400 });
        const value = body.reason ? { choice: body.choice, reason: body.reason } : { choice: body.choice };
        if (detail.source === "sim") answerQuestion(runsDir, runId, body.step, body.choice, body.reason);
        else await t3(["workflow", "signal", JSON.stringify(value), "--run", runId, "--wait", body.step]);
        return { ok: true };
      },
    ],
    [
      "POST",
      /^\/api\/runs\/([^/]+)\/cancel$/,
      async (m, body) => {
        const runId = decodeURIComponent(m[1]);
        const reason = String(body.reason ?? "").trim() || "Cancelled from Flows.";
        if (isSim(runId)) cancelRun(runsDir, runId, reason);
        else await t3(["workflow", "cancel", runId, "--reason", reason]);
        return { ok: true };
      },
    ],
    [
      "GET",
      /^\/api\/usage$/,
      () =>
        withProjects((known) => {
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
          if (!rows) return { available: false, runs: [] };
          const lib = library();
          const runs = new Map<string, any>();
          for (const row of rows) {
            const flowId = flowIdOf(row.workflow);
            const input = JSON.parse(row.input ?? "{}");
            const run = runs.get(row.runId) ?? {
              runId: row.runId,
              flowId,
              flowName: lib.get(flowId)?.name ?? flowId,
              subject: aboutRun(lib.get(flowId), input),
              project: runProject(row.runId, input.project, known),
              pr: prOf(input, known[row.runId] ?? null),
              ticket: ticketOf(input, defaultsOf(runProject(row.runId, input.project, known)).tickets),
              status: row.status,
              startedAt: row.startedAt,
              endedAt: row.endedAt,
              agents: [],
            };
            runs.set(row.runId, run);
            if (row.thread)
              run.agents.push({ model: row.model, ms: Math.round(row.ms ?? 0), context: row.context, window: row.window, turns: row.turns, counted: row.counted, inputTokens: row.inputTokens ?? 0, outputTokens: row.outputTokens ?? 0 });
          }
          return { available: true, runs: [...runs.values()].sort((a, b) => String(b.startedAt).localeCompare(String(a.startedAt))) };
        }),
    ],
  ];

  function install(flowId: string) {
    const lib = library();
    let compiled = compileFlow(flowId, lib);
    const target = join(opts.workflowsDir!, compiled.fileName);
    const installed = existsSync(target) ? readFileSync(target, "utf8") : "";
    const flow = lib.get(flowId)!;
    let note = "";
    const sameVersion = installed.includes(`"version": ${flow.version},`) && installed.includes(`const PREFIX = "${workflowName(flowId)}"`);
    if (installed && !installed.includes(`(hash ${compiled.hash})`) && sameVersion) {
      // T3 replays runs by step name; changing a body under the same version would corrupt open runs.
      flow.version += 1;
      writeFlow(flow);
      compiled = compileFlow(flowId, library());
      note = "Raised the version because the flow changed; runs of the old version will show as retired.";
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
        const events = /^\/api\/runs\/([^/]+)\/events$/.exec(url.pathname);
        if (events && req.method === "GET") return streamRun(decodeURIComponent(events[1]), req, res);
        if (url.pathname === "/api/file" && req.method === "GET") return sendOutput(url.searchParams.get("path") ?? "", res);
        const route = routes.find(([method, re]) => method === req.method && re.test(url.pathname));
        if (!route) return send(404, { error: "not found" });
        let body: unknown;
        if (req.method !== "GET") {
          const chunks: Buffer[] = [];
          for await (const c of req) chunks.push(c as Buffer);
          const text = Buffer.concat(chunks).toString();
          if (text.length > 2_000_000) return send(413, { error: "body too large" });
          body = text ? JSON.parse(text) : {};
        }
        return send(200, await route[2](url.pathname.match(route[1])!, body, req, res));
      }
      const file = join(webDist, url.pathname === "/" ? "index.html" : url.pathname);
      if (!file.startsWith(webDist) || !existsSync(file) || statSync(file).isDirectory()) {
        res.writeHead(existsSync(join(webDist, "index.html")) ? 200 : 503, { "content-type": "text/html" });
        return res.end(existsSync(join(webDist, "index.html")) ? readFileSync(join(webDist, "index.html")) : "Run npm run build:web first.");
      }
      res.writeHead(200, { "content-type": MIME[extname(file)] ?? "application/octet-stream" });
      res.end(readFileSync(file));
    } catch (e: any) {
      const status = e instanceof FlowIssues ? 409 : (e.status ?? 500);
      send(status, { error: e.message, issues: e.issues });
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
      prefs().project ?? "",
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
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
    let last = "";
    let busy = false;
    const tick = async () => {
      if (busy) return;
      busy = true;
      try {
        const detail = await getDetail(runId);
        if (detail.source === "t3") logT3(detail);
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
    const timer = setInterval(tick, isSim(runId) ? 400 : 1500);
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

  server.listen(opts.port, "127.0.0.1");
  const sweep = () => {
    try {
      for (const r of sweepWorktrees()) if (r.action !== "kept") console.log(`worktree ${r.action}: ${r.path} (${r.reason})`);
    } catch (e) {
      console.error("worktree sweep:", (e as Error).message);
    }
  };
  setTimeout(sweep, 10_000).unref();
  setInterval(sweep, SWEEP_EVERY_MS).unref();
  return server;
}
