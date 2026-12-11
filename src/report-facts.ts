// "Report a problem" (#337): what a run tells the report builder (src/report.ts), read from the run's record, and what
// the scrubber takes out. Serve's route and `agentflows report` both call this. It never reads the run's inputs into
// the report (only into the scrubber, to take them out), never a prompt, and never a flow file.
import { closeSync, existsSync, fstatSync, openSync, readdirSync, readFileSync, readSync, realpathSync } from "node:fs";
import { arch, homedir, release, type as osType, userInfo } from "node:os";
import { basename, join } from "node:path";
import { stepSkills, type Flow } from "./model/flow.ts";
import type { RunDetail, RunTags } from "./model/run.ts";
import { packageDir, originOf } from "./home.ts";
import { flowIdOf, type Library } from "./compiler/compile.ts";
import { REPORT_REPO, type ReportFacts, type ScrubContext } from "./report.ts";

/** How much of the end of a log is read: whole lines only, so no secret is split before it is scrubbed. */
const LOG_WINDOW = 256 * 1024;

/** The version in the package's package.json. */
const agentflowsVersion = () => (JSON.parse(readFileSync(join(packageDir, "package.json"), "utf8")) as { version: string }).version;

/** The OS and Node version, e.g. "Darwin 25.6.0 arm64, Node v26.3.0". */
const osLine = () => `${osType()} ${release()} ${arch()}, Node ${process.version}`;

/** The ids of the flows the package ships (its `flows/` folder). */
export function shippedFlowIds(dir = join(packageDir, "flows")): Set<string> {
  if (!existsSync(dir)) return new Set();
  return new Set(readdirSync(dir).filter((f) => f.endsWith(".flow.json")).map((f) => f.slice(0, -".flow.json".length)));
}

/**
 * Whether a run's flow ships with agentflows: its id is one in the package's `flows/` folder, and (when the run's
 * library is known) that id resolves to the built-in layer, not a personal flow of the same id. No flow-format change.
 */
export const isShipped = (flowId: string, shipped: Set<string>, layer?: string) => shipped.has(flowId) && (layer === undefined || layer === "built-in");

const readText = (file: string) => {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return null;
  }
};

/** What a log holds when its last LOG_WINDOW bytes are all one line cut short: no raw bytes of it. */
export const LINE_TOO_LONG = "[log line too long, left out]";

/**
 * The end of a file, at most LOG_WINDOW bytes, starting at a whole line; null when it can't be read. A window that starts
 * mid-file always drops the partial line it starts in (up to and including the first line break), since a secret cut
 * there has lost the prefix the scrubber knows it by. With no break in the window, nothing whole is left: LINE_TOO_LONG.
 */
function readEnd(file: string) {
  let fd: number | undefined;
  try {
    fd = openSync(file, "r");
    const size = fstatSync(fd).size;
    const start = Math.max(0, size - LOG_WINDOW);
    const buf = Buffer.alloc(size - start);
    readSync(fd, buf, 0, buf.length, start);
    const text = buf.toString("utf8");
    if (start === 0) return text;
    const firstBreak = text.indexOf("\n");
    const whole = firstBreak === -1 ? "" : text.slice(firstBreak + 1);
    return whole.trim() ? whole : LINE_TOO_LONG;
  } catch {
    return null;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** The last `n` whole lines of a text, unscrubbed: buildReport scrubs them, then takes its own tail. */
const lastLines = (text: string, n = 200) => text.split("\n").slice(-n - 1).join("\n");

/**
 * log.jsonl as a list of events, keeping only what can't carry an input or a prompt: when, which event, which step and
 * kind, a status, and a failed step's or run's error. A run_started event carries the inputs and an agent step's
 * step_updated carries its prompt, so their other fields are dropped.
 */
export function logEvents(text: string) {
  return text
    .split("\n")
    .filter((l) => l.trim())
    .map((line) => {
      let e: Record<string, any>;
      try {
        e = JSON.parse(line);
      } catch {
        return "(a line that is not JSON)";
      }
      const set = (e.set ?? {}) as Record<string, unknown>;
      const failed = e.event === "step_failed" || (e.event === "run_ended" && set.status !== "completed");
      const bits = [e.at, e.event, e.step, e.kind, typeof set.status === "string" ? set.status : undefined, failed && typeof set.detail === "string" ? set.detail : undefined];
      return bits.filter((b) => typeof b === "string" && b).join(" ");
    })
    .join("\n");
}

/**
 * An agent step's transcript (steps/<step>.jsonl) as the agent's own words and the tools it called, by title: never the
 * prompt sent to it, nor tool inputs and outputs, which can hold file contents.
 */
export function transcriptText(text: string) {
  const out: string[] = [];
  let message = "";
  const flush = () => {
    if (message.trim()) out.push(...message.trim().split("\n"));
    message = "";
  };
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    let u: Record<string, any>;
    try {
      u = JSON.parse(line);
    } catch {
      continue;
    }
    if (u.kind === "agent_message_chunk" && u.content?.type === "text" && typeof u.content.text === "string") message += u.content.text;
    else if (u.kind === "tool_call" && typeof u.title === "string") (flush(), out.push(`[tool] ${u.title}${typeof u.status === "string" ? ` (${u.status})` : ""}`));
    else if (u.kind === "error" || u.kind === "failed") (flush(), out.push(`[error] ${typeof u.message === "string" ? u.message : JSON.stringify(u.error ?? u.detail ?? "")}`));
  }
  flush();
  return out.join("\n");
}

/** The agents a runner run used, with the version each reported when its session opened (steps/<step>.jsonl). */
function agentsOf(detail: RunDetail, folder: string | null, listed: string[]) {
  const versions = new Map<string, string | null>();
  for (const id of listed) if (id && id !== "sim") versions.set(id, null);
  for (const s of detail.steps) {
    const id = s.ran?.agent;
    if (!id) continue;
    if (!versions.has(id)) versions.set(id, null);
    const text = folder ? readText(join(folder, "steps", `${s.name}.jsonl`)) : null;
    for (const line of text?.split("\n") ?? []) {
      if (!line.includes('"agent"')) continue;
      try {
        const u = JSON.parse(line);
        if (u.kind === "agent" && u.info && typeof u.info.version === "string") versions.set(id, `${typeof u.info.name === "string" ? `(${u.info.name}) ` : ""}${u.info.version}`);
      } catch {}
    }
  }
  return [...versions].map(([id, version]) => ({ id, version }));
}

/** A step's failure as a person reads it (shared with the CLI): the error inside the journaled `Cause([Fail(Error: ...)])`. */
export const stepError = (detail: string) => detail.match(/Error: ([\s\S]*?)\)\]\)$/)?.[1] ?? detail;

/** The step that failed: the last one with the failed status, by when it ended. */
const failedStep = (steps: RunDetail["steps"]) =>
  steps.filter((s) => s.status === "failed").sort((a, b) => String(a.endedAt ?? "").localeCompare(String(b.endedAt ?? ""))).at(-1) ?? null;

type RunFacts = {
  detail: RunDetail;
  engine: "runner" | "t3";
  /** The run's flow, from its library, for its declared skills; undefined when it couldn't be found. */
  flow?: Flow;
  /** The layer the flow id resolves to in the run's library ("built-in", "personal", "project"), when known. */
  layer?: string;
  /** The agents the run source tags the run with. */
  agents?: string[];
  /** The run's folder (runs/<id>/), for a runner run; null for T3. */
  folder: string | null;
};

/** The report's facts for a run, or for no run (version and OS only). Logs are read only when `logs` is set. */
export function reportFacts(run: RunFacts | null, o: { logs?: boolean; version?: string; os?: string } = {}): ReportFacts {
  const base = { version: o.version ?? agentflowsVersion(), os: o.os ?? osLine() };
  if (!run) return { ...base, run: null, logs: [] };
  const { detail, folder } = run;
  const flowId = flowIdOf(detail.run.workflow);
  const failed = failedStep(detail.steps);
  const runError = detail.run.status === "stopped" && detail.run.detail ? stepError(detail.run.detail) : null;
  const error = failed?.detail ? stepError(failed.detail) : runError;
  const skills = run.flow ? [...new Set([...(run.flow.skills ?? []), ...run.flow.nodes.flatMap((n) => (n.kind === "agent" ? stepSkills(run.flow!, n) : []))])] : [];
  const logs: ReportFacts["logs"] = [];
  if (o.logs) {
    if (failed) {
      const transcript = folder && failed.kind === "agent" ? readEnd(join(folder, "steps", `${failed.name}.jsonl`)) : null;
      const output = (failed.result as { output?: unknown } | null)?.output;
      const text = transcript ? transcriptText(transcript) : typeof output === "string" ? output : failed.detail ?? "";
      if (text.trim()) logs.push({ title: `end of ${failed.name}'s output`, text: lastLines(text) });
    }
    const journal = folder ? readEnd(join(folder, "log.jsonl")) : null;
    if (journal) logs.push({ title: "log.jsonl (events)", text: lastLines(logEvents(journal)) });
    const runner = folder ? readEnd(join(folder, "runner.log")) : null;
    if (runner?.trim()) logs.push({ title: "runner.log", text: lastLines(runner) });
  }
  return {
    ...base,
    run: {
      engine: run.engine,
      agents: agentsOf(detail, folder, run.agents ?? []),
      flow: { id: flowId, version: detail.run.version, shipped: isShipped(flowId, shippedFlowIds(), run.layer) },
      failed: failed ? { step: failed.name, kind: failed.kind } : null,
      error,
      skills,
    },
    logs,
  };
}

/** A path and its real path (macOS: /var and /private/var), each once. */
const withReal = (p: string) => {
  try {
    return [...new Set([p, realpathSync(p)])];
  } catch {
    return [p];
  }
};

/** A remote link's owner path and repo name, on any host (GitLab's nested groups and Azure's `<org>/<project>/_git/<repo>` too). */
export function ownerName(origin: string): { owner: string; name: string } | null {
  const path = origin.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]+\//i, "").replace(/^[^@\s]+@[^:\s]+:/, "").replace(/\.git\/?$|\/+$/g, "");
  const seg = path.split("/").filter(Boolean);
  if (seg.length < 2) return null;
  // The whole path before the name: GitLab's grp/sub, Azure's org/proj/_git.
  return { owner: seg.slice(0, -1).join("/"), name: seg.at(-1)! };
}

/** Environment variables whose names say they hold a secret. */
const SECRET_NAME = /TOKEN|SECRET|PASSWORD|PASSWD|KEY|PRIVATE|CREDENTIAL|AUTH|_PAT$|^PAT$|COOKIE|SESSION|^DATABASE_URL$|_DSN$|_WEBHOOK_URL$/i;

/** The secret-looking environment values: blanked by exact value wherever they show up. */
export const secretEnvValues = (env: NodeJS.ProcessEnv) =>
  Object.entries(env)
    .filter(([k, v]) => SECRET_NAME.test(k) && typeof v === "string" && v.trim().length >= 8)
    .map(([, v]) => v!.trim());

/** Every string in a run's input, nested ones included. */
const inputStrings = (v: unknown): string[] => (typeof v === "string" ? [v] : v && typeof v === "object" ? Object.values(v).flatMap(inputStrings) : []);

/**
 * What the scrubber takes out of a report on this machine: the home folder, the run's project folder (its `project`
 * input) and its origin's `owner/name`, serve's API token by its exact value, secret-looking environment values, and
 * the run's other input values.
 */
export function scrubContext(o: { run?: RunDetail | null; token?: string | null; env?: NodeJS.ProcessEnv; home?: string; user?: string; origin?: (folder: string) => string | null }): ScrubContext {
  const home = o.home ?? homedir();
  const user = o.user ?? osUser();
  const input = (o.run?.run.input ?? {}) as Record<string, unknown>;
  const project = typeof input.project === "string" && input.project.startsWith("/") ? input.project.replace(/\/+$/, "") : null;
  const origin = project && o.origin ? o.origin(project) : null;
  const found = origin ? ownerName(origin) : null;
  // agentflows' own repo is public and where the report goes: its name stays (the project's path still goes).
  const repo = found && `${found.owner}/${found.name}`.toLowerCase() === REPORT_REPO.toLowerCase() ? null : found;
  const own = !!found && !repo;
  const projects = project ? withReal(project) : [];
  return {
    homes: withReal(home),
    projects,
    repos: repo ? [{ owner: repo.owner, name: repo.name }] : [],
    names: [...new Set([...(project && !own ? [basename(project)] : []), ...(repo ? [repo.name] : [])])],
    users: user ? [user] : [],
    secrets: [...(o.token ? [o.token] : []), ...secretEnvValues(o.env ?? process.env)],
    inputs: inputStrings(input).filter((s) => !projects.includes(s.replace(/\/+$/, ""))),
  };
}

/** The OS user name, or "" when it can't be read. */
function osUser() {
  try {
    return userInfo().username;
  } catch {
    return "";
  }
}

/** The project folder a run's input names, when it is an absolute folder that still exists. */
export const projectOf = (input: unknown) => {
  const folder = (input as Record<string, unknown> | null | undefined)?.project;
  return typeof folder === "string" && folder.startsWith("/") && existsSync(folder) ? folder : null;
};

/**
 * The report's facts and scrub context for a run, as serve's route and `agentflows report` both build them: the flow and
 * its layer from the library of the run's project (`library(null)` when it names none that exists), the run's folder
 * and engine as the run view gives them, and the logs always read (the report decides whether they go in).
 */
export function runReportInputs(o: {
  /** The run as the run source shows it (src/runs/open-runs.ts): its engine, agents and run folder come from there. */
  view: RunDetail & RunTags & { flowId: string; runFolder: string | null };
  library: (project: string | null) => Pick<Library, "get" | "sourceOf">;
  token: string | null;
  env?: NodeJS.ProcessEnv;
  origin?: (folder: string) => string | null;
}) {
  const { view } = o;
  const lib = o.library(projectOf(view.run.input));
  const facts = reportFacts({ detail: view, engine: view.engine, flow: lib.get(view.flowId), layer: lib.sourceOf(view.flowId), agents: view.agents, folder: view.runFolder }, { logs: true });
  return { facts, ctx: scrubContext({ run: view, token: o.token, env: o.env, origin: o.origin ?? originOf }) };
}

/**
 * What `buildReport` takes, for serve's route and `agentflows report` alike: a run's facts and context through
 * `runReportInputs`, or for no run the general report's (version and OS, with the token and home still scrubbed).
 */
export const reportInputs = (run: Omit<Parameters<typeof runReportInputs>[0], "token"> | null, token: string | null) =>
  run ? runReportInputs({ ...run, token }) : { facts: reportFacts(null), ctx: scrubContext({ token }) };
