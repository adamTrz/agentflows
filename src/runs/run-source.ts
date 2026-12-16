// The run-source seam: list, detail, answer and cancel for runs, whoever runs them. The server's routes
// call this module and never ask which kind a run is; each kind is an adapter (sim-runs.ts, agent-runs.ts, t3-runs.ts).
import { engineOf, type ListedRun, type RunDetail, type RunSource, type RunTags, type RunView, type Usage } from "../model/run.ts";
import type { StepCost } from "./run-usage.ts";

/** A top-level run as an adapter lists it, with the input it started with and its agents when the adapter knows them. */
export type AdapterListing = { run: ListedRun & { runId: string }; input: Record<string, unknown> | undefined; agents?: string[] };

/** A run as an adapter reads it. `run.input` is filled in when the adapter knows it. */
export type AdapterDetail = RunDetail & Pick<RunView, "children" | "models" | "agent"> & { agents?: string[] };

/** One agent step's session as its transcript tells it: the agent and model that ran, and every line the session journaled. */
export type Transcript = { step: string; agent: string | null; model: string | null; sessionIds: string[]; lines: ({ at: string; kind: string } & Record<string, unknown>)[] };

/**
 * One agent step's usage, for the Usage page, in run `runId` (the run itself or one of its subflow runs). `turns` counts
 * prompts; `counted` is all of them once the step reported any tokens, since the journal keeps one running total per
 * step, not usage per prompt. `ms` runs from the step's start, so it includes time Queued for a slot.
 */
export type UsageAgent = { runId: string; step: string; agent: string | null; model: string | null; ms: number; turns: number; counted: number; inputTokens: number; outputTokens: number; cost: Usage["cost"] | null; context: number | null; window: number | null };

/** A top-level run's agent steps, its subflow runs' included. */
export type UsageRun = { runId: string; workflow: string; status: string; startedAt: string; endedAt: string | null; input: Record<string, unknown>; agents: UsageAgent[] };

/** One kind of run behind the seam. */
export type RunAdapter = {
  source: RunSource;
  /** How often a watcher (notifications) and an open canvas re-read one of these runs, in ms. */
  poll: { watch: number; canvas: number };
  /** Whether this adapter holds the run. The first adapter that does serves it. */
  has(runId: string): boolean;
  /**
   * Top-level runs only; `childEnded` holds `<parentRunId>/<parentStep>` of each ended child run, and `childWaiting` the
   * top-level run ids with an open question in a child run at any depth (#480).
   */
  list(): Promise<{ runs: AdapterListing[]; childEnded: ReadonlySet<string>; childWaiting?: ReadonlySet<string> }>;
  detail(runId: string): Promise<AdapterDetail>;
  /** Delivers an answer the run source has already checked against the open question. */
  answer(runId: string, step: string, value: { choice: string; reason?: string }): Promise<void>;
  cancel(runId: string, reason: string): Promise<void>;
  /** A canvas showed this state of the run. */
  shown?(detail: RunDetail): void;
  /** An agent step's transcript, where the adapter keeps one. */
  transcript?(runId: string, step: string): Promise<Transcript>;
  /** Per top-level run, its agent steps' usage, where the adapter reads it from its own records. */
  usage?(): Promise<UsageRun[]>;
  /**
   * By run id, the agent steps' usage of each of `runIds` and of its subflow runs, where the adapter keeps it; `turns`
   * also counts each step's prompts, which costs a read of its transcript.
   */
  costs?(runIds: string[], o: { turns: boolean }): Promise<Map<string, StepCost[]>>;
};

export type SourcedListing = AdapterListing & RunTags & { source: RunSource; childEnded: ReadonlySet<string>; childWaiting: ReadonlySet<string> };
export type SourcedDetail = Omit<AdapterDetail, "agents"> & RunTags & Pick<RunView, "source">;

const httpError = (status: number, message: string) => Object.assign(new Error(message), { status });

/** One interface over several adapters; a run goes to the first adapter that has it. */
export function createRunSource(adapters: RunAdapter[]) {
  const adapterOf = (runId: string) => {
    const adapter = adapters.find((a) => a.has(runId));
    if (!adapter) throw httpError(404, `No run "${runId}".`);
    return adapter;
  };
  const adapterFor = (source: RunSource) => adapters.find((a) => a.source === source)!;

  const detail = async (runId: string): Promise<SourcedDetail> => {
    const adapter = adapterOf(runId);
    const { run, steps, children, agents, models, agent } = await adapter.detail(runId);
    return { run: { ...run, input: run.input ?? null }, steps, source: adapter.source, engine: engineOf(adapter.source), agents: agents ?? [], children, ...(models ? { models } : {}), ...(agent ? { agent } : {}) };
  };

  return {
    /** Every adapter's top-level runs. */
    list: async (): Promise<SourcedListing[]> =>
      (await Promise.all(adapters.map(async (a) => ({ a, listed: await a.list() })))).flatMap(({ a, listed }) =>
        listed.runs.map((r) => ({ ...r, source: a.source, engine: engineOf(a.source), agents: r.agents ?? [], childEnded: listed.childEnded, childWaiting: listed.childWaiting ?? new Set<string>() })),
      ),
    detail,
    /** Checks the answer against the run's open question, then hands it to the run's adapter. */
    async answer(runId: string, answer: { step: string; choice: string; reason?: string }) {
      const { steps } = await detail(runId);
      const open = steps.find((s) => s.name === answer.step && s.kind === "ask" && s.status === "running");
      if (!open) throw httpError(409, `No open question "${answer.step}".`);
      const choices = (open.request?.choices ?? []).map((c) => (typeof c === "string" ? { value: c } : c));
      const picked = choices.find((c) => c.value === answer.choice);
      if (!picked) throw httpError(400, `"${answer.choice}" is not a choice.`);
      if (picked.requireReason && !answer.reason?.trim()) throw httpError(400, "This choice needs a reason.");
      await adapterOf(runId).answer(runId, answer.step, answer.reason ? { choice: answer.choice, reason: answer.reason } : { choice: answer.choice });
    },
    cancel: (runId: string, reason: string) => adapterOf(runId).cancel(runId, reason),
    /** How often to re-read a run of this source. */
    poll: (source: RunSource) => adapterFor(source).poll,
    sourceOf: (runId: string) => adapterOf(runId).source,
    /** An agent step's transcript; 404 for a run whose adapter keeps none. */
    transcript: async (runId: string, step: string) => {
      const adapter = adapterOf(runId);
      if (!adapter.transcript) throw httpError(404, "Flows keeps no transcript for this run; its engine keeps its own.");
      return adapter.transcript(runId, step);
    },
    /** Every adapter's usage that it reads from its own records. */
    usage: async () => (await Promise.all(adapters.map((a) => a.usage?.() ?? []))).flat(),
    /** By run id, each run's agent steps' usage, its subflow runs' included; a run whose adapter keeps none is left out. */
    costs: async (runs: { runId: string; source: RunSource }[], o: { turns: boolean }): Promise<Map<string, StepCost[]>> => {
      const parts = await Promise.all(
        adapters.map((a) => {
          const ids = runs.filter((r) => r.source === a.source).map((r) => r.runId);
          return ids.length && a.costs ? a.costs(ids, o) : new Map<string, StepCost[]>();
        }),
      );
      return new Map(parts.flatMap((m) => [...m]));
    },
    shown: (detail: SourcedDetail) => adapterFor(detail.source).shown?.(detail),
  };
}
