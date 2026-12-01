import type { Flow } from "../../src/model/flow.ts";
import type { Issue } from "../../src/model/validate.ts";

export type StepStatus = "running" | "completed" | "failed";
export type RunStep = {
  name: string;
  kind: string;
  status: StepStatus;
  attempts: number;
  detail: string | null;
  threadId: string | null;
  result: unknown;
  startedAt: string;
  endedAt: string | null;
  request?: { title?: string; choices?: ({ value: string; description?: string; requireReason?: boolean } | string)[]; data?: { message?: string } };
};
export type RunDetail = {
  run: { runId: string; workflow: string; title: string; status: string; detail: string | null; result: unknown; parentRunId: string | null; parentStep: string | null; input?: Record<string, unknown> | null; startedAt: string; endedAt: string | null };
  steps: RunStep[];
  retry?: { childRunId: string; input: Record<string, string>; worktree: string | null } | null;
  retryOf?: string | null;
  retries?: string[];
  source: "sim" | "t3";
  flowId: string;
  children: { runId: string; step: string }[];
  produced?: { target: string; step: string; how: string }[];
};
export type PullRequest = { number: string; url: string | null };
export type Ticket = { id: string; url: string | null };
export type RunSummary = { runId: string; flowId: string; flowName: string; subject: string; project: string | null; pr: PullRequest | null; ticket: Ticket | null; produced: number | null; status: string; outcome: string | null; stuck: boolean; source: "sim" | "t3"; startedAt: string; endedAt: string | null };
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
    agents: { model: string | null; ms: number; context: number | null; window: number | null; turns: number; counted: number; inputTokens: number; outputTokens: number }[];
  }[];
};
export type Tracker = { kind: "none" | "azure" | "github"; url: string };
export type ProjectDefaults = { tickets: Tracker; code: { url: string } };
export type Settings = { workflowsDir: string | null; t3: boolean; t3Detail: string; project: string | null; projects: string[]; defaults: ProjectDefaults };

async function call<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, { method, headers: body ? { "content-type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json();
  if (!res.ok) throw Object.assign(new Error(data.error ?? res.statusText), { issues: data.issues as Issue[] | undefined });
  return data as T;
}

export const api = {
  settings: () => call<Settings>("GET", "/api/settings"),
  setProject: (project: string) => call<{ project: string | null; defaults: ProjectDefaults }>("PUT", "/api/settings", { project }),
  setDefaults: (defaults: ProjectDefaults) => call<ProjectDefaults>("PUT", "/api/settings/defaults", defaults),
  flows: () => call<Flow[]>("GET", "/api/flows"),
  save: (flow: Flow) => call<{ flow: Flow; issues: Issue[] }>("PUT", `/api/flows/${flow.id}`, flow),
  readiness: (flow: Flow) => call<{ issues: Issue[] }>("POST", `/api/flows/${flow.id}/readiness`, flow),
  compiled: (id: string) => call<{ fileName: string; source: string; hash: string }>("GET", `/api/flows/${id}/compiled`),
  install: (id: string) => call<{ path: string; version: number; note: string }>("POST", `/api/flows/${id}/install`),
  start: (id: string, mode: "sim" | "t3", input: Record<string, string>, retryOf?: string) => call<{ runId: string }>("POST", `/api/flows/${id}/runs`, { mode, input, retryOf }),
  runs: () => call<RunSummary[]>("GET", "/api/runs"),
  usage: () => call<Usage>("GET", "/api/usage"),
  run: (id: string) => call<RunDetail>("GET", `/api/runs/${encodeURIComponent(id)}`),
  answer: (id: string, step: string, choice: string, reason?: string) =>
    call<{ ok: true }>("POST", `/api/runs/${encodeURIComponent(id)}/answer`, { step, choice, reason }),
  cancel: (id: string, reason: string) => call<{ ok: true }>("POST", `/api/runs/${encodeURIComponent(id)}/cancel`, { reason }),
};

export function watchRun(id: string, onDetail: (d: RunDetail) => void): () => void {
  const source = new EventSource(`/api/runs/${encodeURIComponent(id)}/events`);
  source.onmessage = (e) => onDetail(JSON.parse(e.data));
  return () => source.close();
}
