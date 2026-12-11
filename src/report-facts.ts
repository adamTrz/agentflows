// "Report a problem" (#337): what a run tells the report builder (src/report.ts), read from the run's record, and what
// the scrubber takes out. Serve's route and `agentflows report` both call this. It never reads the run's inputs into
// the report (only into the scrubber, to take them out), never a prompt, and never a flow file.
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { arch, homedir, release, type as osType } from "node:os";
import { basename, join } from "node:path";
import { stepSkills, type Flow } from "./model/flow.ts";
import type { RunDetail } from "./model/run.ts";
import { packageDir } from "./home.ts";
import type { ReportFacts, ScrubContext } from "./report.ts";

/** About this many lines from the end of each log. */
export const LOG_TAIL = 50;
/** A log line longer than this is cut, so one huge line can't fill the report. */
const LINE_LIMIT = 400;

/** The version in the package's package.json. */
export const agentflowsVersion = () => (JSON.parse(readFileSync(join(packageDir, "package.json"), "utf8")) as { version: string }).version;

/** The OS and Node version, e.g. "Darwin 25.6.0 arm64, Node v26.3.0". */
export const osLine = () => `${osType()} ${release()} ${arch()}, Node ${process.version}`;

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

const tail = (text: string, n = LOG_TAIL) =>
  text
    .split("\n")
    .filter((l, i, all) => l.trim() || i < all.length - 1)
    .slice(-n)
    .map((l) => (l.length > LINE_LIMIT ? `${l.slice(0, LINE_LIMIT)} [cut]` : l))
    .join("\n");

const readText = (file: string) => {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return null;
  }
};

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

/** A step's failure as a person reads it: the error inside the journaled `Cause([Fail(Error: ...)])`. */
export const stepError = (detail: string) => detail.match(/Error: ([\s\S]*?)\)\]\)$/)?.[1] ?? detail;

/** The step that failed: the last one with the failed status, by when it ended. */
export const failedStep = (steps: RunDetail["steps"]) =>
  steps.filter((s) => s.status === "failed").sort((a, b) => String(a.endedAt ?? "").localeCompare(String(b.endedAt ?? ""))).at(-1) ?? null;

export type RunFacts = {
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
export function reportFacts(run: RunFacts | null, o: { logs?: boolean; shipped?: Set<string>; version?: string; os?: string } = {}): ReportFacts {
  const base = { version: o.version ?? agentflowsVersion(), os: o.os ?? osLine() };
  if (!run) return { ...base, run: null, logs: [] };
  const { detail, folder } = run;
  const flowId = detail.run.workflow.replace(/^flow-/, "").split("--").pop()!;
  const failed = failedStep(detail.steps);
  const runError = detail.run.status === "stopped" && detail.run.detail ? stepError(detail.run.detail) : null;
  const error = failed?.detail ? stepError(failed.detail) : runError;
  const skills = run.flow ? [...new Set([...(run.flow.skills ?? []), ...run.flow.nodes.flatMap((n) => (n.kind === "agent" ? stepSkills(run.flow!, n) : []))])] : [];
  const logs: ReportFacts["logs"] = [];
  if (o.logs) {
    if (failed) {
      const transcript = folder && failed.kind === "agent" ? readText(join(folder, "steps", `${failed.name}.jsonl`)) : null;
      const output = (failed.result as { output?: unknown } | null)?.output;
      const text = transcript ? transcriptText(transcript) : typeof output === "string" ? output : failed.detail ?? "";
      if (text.trim()) logs.push({ title: `end of ${failed.name}'s output`, text: tail(text) });
    }
    const journal = folder ? readText(join(folder, "log.jsonl")) : null;
    if (journal) logs.push({ title: "log.jsonl (events)", text: tail(logEvents(journal)) });
    const runner = folder ? readText(join(folder, "runner.log")) : null;
    if (runner?.trim()) logs.push({ title: "runner.log", text: tail(runner) });
  }
  return {
    ...base,
    run: {
      engine: run.engine,
      agents: agentsOf(detail, folder, run.agents ?? []),
      flow: { id: flowId, version: detail.run.version, shipped: isShipped(flowId, o.shipped ?? shippedFlowIds(), run.layer) },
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

/** A remote link's owner and repo name, on any host (Azure's `.../<project>/_git/<repo>` too). */
export function ownerName(origin: string): { owner: string; name: string } | null {
  const path = origin.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]+\//i, "").replace(/^[^@\s]+@[^:\s]+:/, "").replace(/\.git\/?$|\/+$/g, "");
  const seg = path.split("/").filter(Boolean);
  if (seg.length < 2) return null;
  const name = seg.at(-1)!;
  const owner = seg.at(-2) === "_git" ? seg.at(-3) : seg.at(-2);
  return owner ? { owner, name } : null;
}

/** Environment variables whose names say they hold a secret. */
const SECRET_NAME = /TOKEN|SECRET|PASSWORD|PASSWD|API_?KEY|ACCESS_?KEY|PRIVATE|CREDENTIAL|AUTH|_PAT\b|^PAT$|COOKIE|SESSION/i;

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
export function scrubContext(o: { run?: RunDetail | null; token?: string | null; env?: NodeJS.ProcessEnv; home?: string; origin?: (folder: string) => string | null }): ScrubContext {
  const home = o.home ?? homedir();
  const input = (o.run?.run.input ?? {}) as Record<string, unknown>;
  const project = typeof input.project === "string" && input.project.startsWith("/") ? input.project.replace(/\/+$/, "") : null;
  const origin = project && o.origin ? o.origin(project) : null;
  const repo = origin ? ownerName(origin) : null;
  const projects = project ? withReal(project) : [];
  return {
    homes: withReal(home),
    projects,
    repos: repo ? [{ owner: repo.owner, name: repo.name }] : [],
    names: [...new Set([...(project ? [basename(project)] : []), ...(repo ? [repo.name] : [])])],
    secrets: [...(o.token ? [o.token] : []), ...secretEnvValues(o.env ?? process.env)],
    inputs: inputStrings(input).filter((s) => !projects.includes(s.replace(/\/+$/, ""))),
  };
}
