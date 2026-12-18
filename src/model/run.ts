// Run shapes shared by the runner, the server and the canvas. A run's record (run.json) uses the shape
// `t3 workflow show --json` uses, so the canvas reads runner runs and T3 runs the same way.

import type { PermissionDetails } from "./permission.ts";
import type { Flow, ModelSelection, RuntimeMode } from "./flow.ts";
import type { HandoffTarget } from "../handoff.ts";

/** Who runs it: the Flows runner on simulated agents (`sim`) or real ones (`runner`), or T3's Workflows engine. */
export type RunSource = "sim" | "runner" | "t3";

/** The engine a run is on (ADR-0001). */
export type RunEngine = "runner" | "t3";
export const engineOf = (source: RunSource): RunEngine => (source === "t3" ? "t3" : "runner");

/** What a run is tagged with: its engine, and the agents its steps run on ("sim" for simulated ones; empty where unknown, as on T3). */
export type RunTags = { engine: RunEngine; agents: string[] };

export type RunStatus = "running" | "waiting" | "paused" | "completed" | "stopped" | "cancelled";
export type StepStatus = "running" | "completed" | "failed";

/** What a Human step asks; T3 sends choices as plain values, the server folds in their descriptions. */
export type AskRequest = {
  title?: string;
  choices?: ({ value: string; description?: string; requireReason?: boolean } | string)[];
  /** `permission` is set on an agent step's permission question (#479); `message` carries its input as text too, for older readers. */
  data?: { message?: string; permission?: PermissionDetails };
};

/** Tokens of one turn or a whole step. `cost` is the session's running total, only where the agent reports it. */
export type Usage = {
  inputTokens: number;
  outputTokens: number;
  cachedReadTokens?: number;
  cachedWriteTokens?: number;
  totalTokens: number;
  cost?: { amount: number; currency: string };
};

export type RunStep = {
  name: string;
  kind: "step" | "agent" | "ask" | "wait";
  status: StepStatus;
  attempts: number;
  detail: string | null;
  threadId: string | null;
  result: unknown;
  startedAt: string;
  endedAt: string | null;
  request?: AskRequest;
  /** An agent step's tokens over all its prompts, on the runner. */
  usage?: Usage;
  /** On the runner, the session of an agent step a dead runner left running, for the resumed runner to continue. */
  resumeThread?: string;
  /** On the runner, where an agent step's session works and in which mode, so a step that continues it opens it the same way. */
  session?: { cwd: string; runtimeMode: RuntimeMode; model?: ModelSelection };
  /** On the runner, what an agent step's latest session ran on: the agent, the model asked for and reported, any substitution and the options set or dropped. */
  ran?: StepRan;
};

export type MappedOption = { id: string; value: string; from?: string };
export type DroppedOption = { id: string; value: string; why: string };
export type Substituted = { from: string; to: string };

/** `StepRan.reported` when the agent does not say which model answered. */
export const NOT_REPORTED = "not reported by the agent";

export type StepRan = {
  agent: string;
  requested: string | null;
  via: string;
  reported: string;
  substitution?: Substituted;
  /** With one agent for every step, the step's own model that agent does not offer, so it ran on its default (#528). */
  fallback?: string;
  options?: MappedOption[];
  dropped?: DroppedOption[];
};

export type RunDetail = {
  run: {
    runId: string;
    workflow: string;
    version: number;
    title: string;
    status: RunStatus;
    detail: string | null;
    result: unknown;
    parentRunId: string | null;
    parentStep: string | null;
    input?: Record<string, unknown> | null;
    engine?: "runner";
    startedAt: string;
    updatedAt: string;
    endedAt: string | null;
  };
  steps: RunStep[];
};

/**
 * The app a run was started from, for the run view's "Continue in <App>" dialog (#303): "copilot" when the Copilot
 * extension started it, "t3" for every run on T3's engine. A start from the browser or the CLI has none.
 */
export type StartedFrom = "copilot" | "t3";
/** What a start request may name as its origin; a T3 run is tagged by its engine, not by the request. */
export const STARTS_FROM_REQUEST: readonly StartedFrom[] = ["copilot"];

/** The agent app a hand-off brief was written in (#390, decision 7). */
export const ORIGIN_APPS = ["claude-code", "claude-desktop", "copilot-cli", "copilot-app"] as const;
export type OriginApp = (typeof ORIGIN_APPS)[number];
/**
 * The conversation a run with a hand-off brief was started from (#394): its app, and the app's session id when the app
 * reports one (the CLIs do; the desktop apps don't). Recorded only as where the run came from; Flows never writes to it.
 */
export type Origin = { app: OriginApp; sessionId?: string };

/** One hand-off of a run, as the run view lists it (src/handoff.ts keeps them in handoffs.json). */
export type HandoffEntry = { target: HandoffTarget; threadId: string | null; at: string };

/** A file, PR or work item an agent made during a run. */
export type Produced = { target: string; step: string; how: string };

/** A run as `GET /api/runs/<id>` serves it to the canvas: the record plus where it came from and what it led to. */
export type RunView = RunDetail & RunTags & {
  source: RunSource;
  flowId: string;
  /** The run's flow and its subflows, from the run's own project. */
  flows?: Record<string, Flow>;
  children: { runId: string; step: string }[];
  /** On the runner with real agents: each flow model (`<instanceId>/<model>`, or "default") and the agent and model it ran on. */
  models?: Record<string, { agent: string; model?: string; by?: "substitution"; fallback?: string }>;
  /** On the runner, the agent every step was put on at start, when one was picked. */
  agent?: string;
  produced?: Produced[];
  retry?: { childRunId: string; input: Record<string, string>; worktree: string | null } | null;
  retryOf?: string | null;
  retries?: string[];
  /** Where the run was started from (#303); null for a browser or CLI start. */
  startedFrom?: StartedFrom | null;
  /** The hand-off brief the run was started with (#394), escaped, without its header; null when it had none. */
  brief?: string | null;
  /** The conversation the brief came from, when the start named it (#394). */
  origin?: Origin | null;
  /** The run's hand-offs to another app, oldest first. */
  handoffs?: HandoffEntry[];
  /** Why the run's handoffs.json couldn't be read, when it couldn't; its hand-offs are then not listed. */
  handoffsProblem?: string | null;
};

export type PullRequest = { number: string; url: string | null };
export type Ticket = { id: string; url: string | null };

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

/** A run as `GET /api/runs` lists it. `needsYou` is true while a Human step or a permission question waits for an answer, in the run or in one of its child runs (#480). */
export type RunSummary = RunTags & {
  runId: string;
  flowId: string;
  flowName: string;
  subject: string;
  project: string | null;
  pr: PullRequest | null;
  ticket: Ticket | null;
  produced: number | null;
  status: string;
  outcome: string | null;
  needsYou: boolean;
  stuck: boolean;
  source: RunSource;
  startedAt: string;
  endedAt: string | null;
};

/** An agent step's detail while it waits for an agent slot on the runner. */
export const QUEUED = "Queued";
export const isQueued = (s: Pick<RunStep, "status" | "detail">) => s.status === "running" && s.detail === QUEUED;

/** Running or waiting on a person: the run is still being worked on. */
export const isActiveRun = (status: string) => status === "running" || status === "waiting";

/** Not ended yet: active, or paused and able to resume. */
export const isOpenRun = (status: string) => isActiveRun(status) || status === "paused";
