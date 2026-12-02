// The run-source seam: list, detail, answer and cancel for runs, whoever runs them. The server's routes
// call this module and never ask which kind a run is; each kind is an adapter (sim-runs.ts, t3-runs.ts).
import type { RunDetail, RunSource, RunView } from "../model/run.ts";
import type { ListedRun } from "./server.ts";

/** A top-level run as an adapter lists it, with the input it started with when the adapter knows it. */
export type AdapterListing = { run: ListedRun; input: Record<string, unknown> | undefined };

/** A run as an adapter reads it. `run.input` is filled in when the adapter knows it. */
export type AdapterDetail = RunDetail & Pick<RunView, "children"> & {
  /** PRs the run's agent threads opened, as the adapter's engine linked them. */
  linked?: { step: string; url: string }[];
};

/** One kind of run behind the seam. */
export type RunAdapter = {
  source: RunSource;
  /** How often a watcher (notifications) and an open canvas re-read one of these runs, in ms. */
  poll: { watch: number; canvas: number };
  /** Whether this adapter holds the run. The first adapter that does serves it. */
  has(runId: string): boolean;
  /** Top-level runs only; `childEnded` holds `<parentRunId>/<parentStep>` of each ended child run. */
  list(): Promise<{ runs: AdapterListing[]; childEnded: ReadonlySet<string> }>;
  detail(runId: string): Promise<AdapterDetail>;
  /** Delivers an answer the run source has already checked against the open question. */
  answer(runId: string, step: string, value: { choice: string; reason?: string }): Promise<void>;
  cancel(runId: string, reason: string): Promise<void>;
  /** A canvas showed this state of the run. */
  shown?(detail: RunDetail): void;
};

export type SourcedListing = AdapterListing & { source: RunSource; childEnded: ReadonlySet<string> };
export type SourcedDetail = AdapterDetail & Pick<RunView, "source">;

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
    const { run, steps, children, linked } = await adapter.detail(runId);
    return { run: { ...run, input: run.input ?? null }, steps, source: adapter.source, children, linked };
  };

  return {
    /** Every adapter's top-level runs. */
    list: async (): Promise<SourcedListing[]> =>
      (await Promise.all(adapters.map(async (a) => ({ a, listed: await a.list() })))).flatMap(({ a, listed }) =>
        listed.runs.map((r) => ({ ...r, source: a.source, childEnded: listed.childEnded })),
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
    shown: (detail: SourcedDetail) => adapterFor(detail.source).shown?.(detail),
  };
}
