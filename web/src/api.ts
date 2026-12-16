import type { InvalidFlow } from "../../src/compiler/compile.ts";
import type { Flow, FlowSource, RuntimeMode } from "../../src/model/flow.ts";
import type { SaveTarget } from "./layers.ts";
import type { DeleteCheck } from "./delete-flow.ts";
import type { Copied, Exported, ImportPreview, Imported } from "./share.ts";
import type { PullRequest, RunEngine, RunSource, RunSummary, RunView, Ticket, Usage as StepUsage } from "../../src/model/run.ts";
import type { RunCost } from "../../src/runs/run-usage.ts";
import type { NeedsYouIn } from "../../src/runs/open-runs.ts";
import type { UsageHistory, UsageRange, UsageUnit } from "../../src/runs/usage-history.ts";
import type { Transcript } from "../../src/runs/run-source.ts";
import type { ServedFacts } from "./scorecard.ts";
import type { Issue } from "../../src/model/validate.ts";
import type { Question } from "./substitution.ts";
import type { AgentModels } from "../../src/server/agent-models.ts";
import type { TrustAsk } from "../../src/model/trust.ts";
import { refusal, unreachable, unreadable } from "./request-error.ts";
import type { HandoffPreview, HandoffSent } from "./handoff.ts";
import type { HandoffTarget } from "../../src/handoff.ts";
import type { Report, ReportKind } from "../../src/report.ts";
import { reportPath } from "./report-popup.ts";
import { isNotFound, type RunProblem } from "./run-page.ts";

/** A run as the run list shows it, with its token and cost total (#381). */
export type ListedRunSummary = RunSummary & { cost: RunCost | null };
/** A run as the run page shows it, with its total and heavy steps (#381), and an open question in a child run (#480). */
export type ShownRun = RunView & { cost?: RunCost | null; needsYouIn?: NeedsYouIn | null };

export type Usage = {
  available: boolean;
  /** Whether T3's runs are counted: only while serve talks to a T3 CLI and reads its database. */
  t3: boolean;
  /** Whether T3's database is on this machine, counted or not. */
  t3Found: boolean;
  /** The data folder whose runs are counted; serve counts only its own. */
  dataFolder: string;
  /** The range's totals by day, week or month, by agent and by model (#430). */
  history: UsageHistory;
  /** The range's runs, newest first; `bucket` is the key of the history bucket each falls in. */
  runs: {
    bucket: string;
    runId: string;
    flowId: string;
    flowName: string;
    subject: string;
    project: string | null;
    pr: PullRequest | null;
    ticket: Ticket | null;
    status: string;
    startedAt: string;
    endedAt: string | null;
    engine: RunEngine;
    /** `cost` is only on runner runs, where the agent reports it (docs/guide/running.md). */
    agents: { agent?: string | null; model: string | null; ms: number; context: number | null; window: number | null; turns: number; counted: number; inputTokens: number; outputTokens: number; cost?: StepUsage["cost"] | null }[];
  }[];
};
export type Tracker = { kind: "none" | "azure" | "github"; url: string };
export type ProjectDefaults = { tickets: Tracker; code: { url: string } };
export type Settings = { workflowsDir: string | null; t3: boolean; t3Cli: boolean; t3Detail: string; agents: string[]; agentsError: string | null; /** The mode of agent steps that set none; null when config.json names an unknown one. */ runtimeMode: RuntimeMode | null; /** Whether config.json names that mode, rather than the built-in default. */ runtimeModeSet: boolean; runtimeModeError: string | null; project: string | null; projectFile: string | null; projects: string[]; defaults: ProjectDefaults };
/** `overridesBuiltIn`: the personal flows that are copies of a built-in one, which go back to it instead of being deleted (#393). */
export type FlowLibrary = { flows: Flow[]; sources: Record<string, FlowSource>; invalid: InvalidFlow[]; overridesBuiltIn: string[] };

const TOKEN_KEY = "agentflows-token";
let token: string | null = null;

/** Moves a token in the address bar's fragment into `token` and sessionStorage, and drops it from the address bar. */
function tokenFromHash() {
  const m = /(^#|[?&])token=([A-Za-z0-9_-]+)&?/.exec(location.hash);
  if (!m) return false;
  token = m[2];
  // Keeps the separator only when something follows: "#token=T&/run/x" becomes "#/run/x", "#/run/x?token=T" "#/run/x".
  const rest = location.hash.slice(0, m.index) + (m[0].endsWith("&") ? m[1] : "") + location.hash.slice(m.index + m[0].length);
  history.replaceState(null, "", location.pathname + location.search + rest);
  try {
    sessionStorage.setItem(TOKEN_KEY, token);
  } catch {}
  return true;
}

/**
 * Takes the API token from the link `agentflows serve` printed (`/#token=…`, or `#/run/<id>?token=…`), else from this
 * tab's sessionStorage. Call once, before the app reads the route. A new link pasted into an open tab changes only
 * the fragment, so that reloads the page with the new token.
 */
export function takeToken() {
  if (!tokenFromHash())
    try {
      token = sessionStorage.getItem(TOKEN_KEY);
    } catch {}
  addEventListener("hashchange", () => tokenFromHash() && location.reload());
}

const refusedListeners = new Set<(message: string) => void>();
/**
 * Calls `listen` with the server's message whenever it refuses the page as a whole: the token is missing or from an
 * earlier serve, or too many run views are open.
 */
export function onRefused(listen: (message: string) => void) {
  refusedListeners.add(listen);
  return () => void refusedListeners.delete(listen);
}
const refused = (message: string) => refusedListeners.forEach((l) => l(message));

/** Adds the token to a GET URL the page cannot send a header with: the event stream, and output files. */
export const withToken = (url: string) => (token ? `${url}${url.includes("?") ? "&" : "?"}token=${token}` : url);

async function call<T>(method: string, url: string, body?: unknown): Promise<T> {
  // The server takes changes only as JSON (refuseForeign in server.ts), and every call only with the token (#130).
  const change = method !== "GET";
  const headers: Record<string, string> = { ...(change ? { "content-type": "application/json" } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) };
  // Every failure leaves as a RequestError in plain words, with any raw browser text as its detail (#259).
  let res: Response;
  try {
    res = await fetch(url, { method, headers, body: change ? JSON.stringify(body ?? {}) : undefined });
  } catch (e) {
    throw unreachable(e);
  }
  let data;
  try {
    data = await res.json();
  } catch (e) {
    throw unreadable(res.status, res.statusText, e);
  }
  if (res.status === 401 && data?.auth === "token") refused(data.error);
  if (!res.ok) throw Object.assign(refusal(res.status, res.statusText, data?.error), { issues: data?.issues as Issue[] | undefined, question: data?.question as Question | undefined, file: data?.file as string | undefined, trust: data?.trust as TrustAsk | undefined });
  return data as T;
}

export const api = {
  settings: () => call<Settings>("GET", "/api/settings"),
  setProject: (project: string) => call<Pick<Settings, "project" | "projectFile" | "defaults">>("PUT", "/api/settings", { project }),
  setDefaults: (defaults: ProjectDefaults) => call<{ defaults: ProjectDefaults; file: string }>("PUT", "/api/settings/defaults", defaults),
  flows: () => call<FlowLibrary>("GET", "/api/flows"),
  agentModels: (fresh = false) => call<{ agents: AgentModels[] }>("GET", `/api/agents/models${fresh ? "?fresh=1" : ""}`),
  /** `create` refuses an id a flow file already has, instead of overwriting it (#206). */
  save: (flow: Flow, to: SaveTarget, opts: { create?: boolean } = {}) =>
    call<{ flow: Flow; source: FlowSource; file: string; issues: Issue[]; overridesBuiltIn: boolean }>("PUT", `/api/flows/${flow.id}?to=${to}${opts.create ? "&new=1" : ""}`, flow),
  runnerNotes: (id: string, body: { mode?: "runner" | "t3"; agent?: string; project?: string }) => call<{ notes: Issue[] }>("POST", `/api/flows/${id}/runner-notes`, body),
  readiness: (flow: Flow) => call<{ issues: Issue[] }>("POST", `/api/flows/${flow.id}/readiness`, flow),
  compiled: (id: string) => call<{ fileName: string; source: string; hash: string }>("GET", `/api/flows/${id}/compiled`),
  /** What deleting the flow would remove, and what stands in the way or depends on it (#393). */
  deleteCheck: (id: string) => call<DeleteCheck>("GET", `/api/flows/${id}/delete-check`),
  deleteFlow: (id: string) => call<DeleteCheck>("DELETE", `/api/flows/${id}`),
  /** Sharing a flow (#432): copy to the project, export, import; skills go into the repo only on a second call. */
  copyToProject: (id: string, as: string) => call<Copied>("POST", `/api/flows/${id}/copy-to-project`, { as }),
  skillsToRepo: (id: string, skills: string[]) => call<{ folder: string; readBy: string[]; copied: string[]; skipped: string[] }>("POST", `/api/flows/${id}/skills-to-repo`, { skills }),
  exportFlow: (id: string) => call<Exported>("GET", `/api/flows/${id}/export`),
  importPreview: (text: string, to: SaveTarget, as?: string) => call<ImportPreview>("POST", "/api/flows/import", { text, to, as, preview: true }),
  importFlow: (text: string, to: SaveTarget, as: string | undefined, skills: string[]) => call<Imported>("POST", "/api/flows/import", { text, to, as, skills, confirm: true }),
  install: (id: string) => call<{ path: string; version: number; note: string }>("POST", `/api/flows/${id}/install`),
  /** Trusts the project's flows and sims as the Start dialog showed them (#165). */
  trust: (ask: TrustAsk) => call<{ ok: true }>("POST", "/api/trust", { project: ask.project, files: Object.fromEntries(ask.files.map((f) => [f.file, f.hash])) }),
  start: (id: string, body: { mode: RunSource; input: Record<string, string>; retryOf?: string; agent?: string; model?: string; substitutions?: Record<string, string> }) => call<{ runId: string }>("POST", `/api/flows/${id}/runs`, body),
  runs: () => call<ListedRunSummary[]>("GET", "/api/runs"),
  usage: (q: { range: UsageRange; by: UsageUnit; project: string | null }) =>
    call<Usage>("GET", `/api/usage?${new URLSearchParams({ range: q.range, by: q.by, ...(q.project ? { project: q.project } : {}) })}`),
  run: (id: string) => call<ShownRun>("GET", `/api/runs/${encodeURIComponent(id)}`),
  answer: (id: string, step: string, choice: string, reason?: string) =>
    call<{ ok: true }>("POST", `/api/runs/${encodeURIComponent(id)}/answer`, { step, choice, reason }),
  /** The run's facts for its scorecard (#438), as `agentflows facts --json` prints a run's. */
  facts: (id: string) => call<ServedFacts>("GET", `/api/runs/${encodeURIComponent(id)}/facts`),
  transcript: (id: string, step: string) => call<Transcript>("GET", `/api/runs/${encodeURIComponent(id)}/transcript/${encodeURIComponent(step)}`),
  cancel: (id: string, reason: string) => call<{ ok: true }>("POST", `/api/runs/${encodeURIComponent(id)}/cancel`, { reason }),
  /** "Continue in <App>" (#303): the brief and each app's state; then serve launches the app with the brief as edited. */
  handoffPreview: (id: string) => call<HandoffPreview>("GET", `/api/runs/${encodeURIComponent(id)}/handoff`),
  handoff: (id: string, target: HandoffTarget, brief: string) => call<HandoffSent>("POST", `/api/runs/${encodeURIComponent(id)}/handoff`, { target, brief }),
  /** "Report a problem": a run's report (#338), or the general one with no run (#339), scrubbed by serve. Every item comes back ticked but the logs, which come back unticked with their scrubbed text (serve asks buildReport for them only with `logs=1`); the pop-up starts from those ticks. */
  // A POST, so a long "what happened" goes in the body, not the URL; it changes nothing.
  report: (id: string | null, q: { kind?: ReportKind; what?: string } = {}) => call<Report>("POST", reportPath(id), q),
};

/** Streams a run's detail; `onProblem` gets why the server can't serve it: no such run, or a read that failed (#378). */
export function watchRun(id: string, onDetail: (d: ShownRun) => void, onProblem: (p: RunProblem) => void): () => void {
  const url = withToken(`/api/runs/${encodeURIComponent(id)}/events`);
  const source = new EventSource(url);
  source.onmessage = (e) => onDetail(JSON.parse(e.data));
  // The stream stays open and says why each read of the run failed.
  source.addEventListener("problem", (e) => {
    const message = String(JSON.parse((e as MessageEvent).data));
    onProblem({ message, notFound: isNotFound(null, message) });
  });
  // EventSource gives up on a refused stream without its body; ask once more to say why (token, the stream cap, or no run).
  source.onerror = async () => {
    if (source.readyState !== EventSource.CLOSED) return;
    try {
      const res = await fetch(url);
      if (res.ok) return void res.body?.cancel();
      const data = await res.json().catch(() => ({}));
      // The app-wide refusal banner says why (token, or the stream cap); the run page keeps loading under it.
      if ((res.status === 401 && data.auth === "token") || res.status === 429) return refused(data.error);
      const message = typeof data.error === "string" && data.error ? data.error : `The server answered ${res.status}.`;
      onProblem({ message, notFound: isNotFound(res.status, message) });
    } catch {
      onProblem({ message: "Flows can't reach its server. Is agentflows serve still running?", notFound: false });
    }
  };
  return () => source.close();
}
