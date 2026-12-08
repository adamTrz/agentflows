import type { InvalidFlow } from "../../src/compiler/compile.ts";
import type { Flow, FlowSource, RuntimeMode } from "../../src/model/flow.ts";
import type { SaveTarget } from "./layers.ts";
import type { PullRequest, RunEngine, RunSource, RunSummary, RunView, Ticket, Usage as StepUsage } from "../../src/model/run.ts";
import type { Transcript } from "../../src/server/run-source.ts";
import type { Issue } from "../../src/model/validate.ts";
import type { Question } from "./substitution.ts";
import type { AgentModels } from "../../src/server/agent-models.ts";

export type Usage = {
  available: boolean;
  runs: {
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
    /** `cost` is only on runner runs, where the agent reports it (decision 10). */
    agents: { model: string | null; ms: number; context: number | null; window: number | null; turns: number; counted: number; inputTokens: number; outputTokens: number; cost?: StepUsage["cost"] | null }[];
  }[];
};
export type Tracker = { kind: "none" | "azure" | "github"; url: string };
export type ProjectDefaults = { tickets: Tracker; code: { url: string } };
export type Settings = { workflowsDir: string | null; t3: boolean; t3Cli: boolean; t3Detail: string; agents: string[]; agentsError: string | null; /** The mode of agent steps that set none; null when config.json names an unknown one. */ runtimeMode: RuntimeMode | null; /** Whether config.json names that mode, rather than the built-in default. */ runtimeModeSet: boolean; runtimeModeError: string | null; project: string | null; projectFile: string | null; projects: string[]; defaults: ProjectDefaults };
export type FlowLibrary = { flows: Flow[]; sources: Record<string, FlowSource>; invalid: InvalidFlow[] };

async function call<T>(method: string, url: string, body?: unknown): Promise<T> {
  // The server takes changes only as JSON (refuseForeign in server.ts).
  const change = method !== "GET";
  const res = await fetch(url, { method, headers: change ? { "content-type": "application/json" } : {}, body: change ? JSON.stringify(body ?? {}) : undefined });
  const data = await res.json();
  if (!res.ok) throw Object.assign(new Error(data.error ?? res.statusText), { issues: data.issues as Issue[] | undefined, question: data.question as Question | undefined, file: data.file as string | undefined });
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
    call<{ flow: Flow; source: FlowSource; file: string; issues: Issue[] }>("PUT", `/api/flows/${flow.id}?to=${to}${opts.create ? "&new=1" : ""}`, flow),
  runnerNotes: (id: string, body: { agent?: string; project?: string }) => call<{ notes: Issue[] }>("POST", `/api/flows/${id}/runner-notes`, body),
  readiness: (flow: Flow) => call<{ issues: Issue[] }>("POST", `/api/flows/${flow.id}/readiness`, flow),
  compiled: (id: string) => call<{ fileName: string; source: string; hash: string }>("GET", `/api/flows/${id}/compiled`),
  install: (id: string) => call<{ path: string; version: number; note: string }>("POST", `/api/flows/${id}/install`),
  start: (id: string, body: { mode: RunSource; input: Record<string, string>; retryOf?: string; agent?: string; model?: string; substitutions?: Record<string, string> }) => call<{ runId: string }>("POST", `/api/flows/${id}/runs`, body),
  runs: () => call<RunSummary[]>("GET", "/api/runs"),
  usage: () => call<Usage>("GET", "/api/usage"),
  run: (id: string) => call<RunView>("GET", `/api/runs/${encodeURIComponent(id)}`),
  answer: (id: string, step: string, choice: string, reason?: string) =>
    call<{ ok: true }>("POST", `/api/runs/${encodeURIComponent(id)}/answer`, { step, choice, reason }),
  transcript: (id: string, step: string) => call<Transcript>("GET", `/api/runs/${encodeURIComponent(id)}/transcript/${encodeURIComponent(step)}`),
  cancel: (id: string, reason: string) => call<{ ok: true }>("POST", `/api/runs/${encodeURIComponent(id)}/cancel`, { reason }),
};

export function watchRun(id: string, onDetail: (d: RunView) => void): () => void {
  const source = new EventSource(`/api/runs/${encodeURIComponent(id)}/events`);
  source.onmessage = (e) => onDetail(JSON.parse(e.data));
  return () => source.close();
}
