// One run source for every front end (#365): serve's routes and the CLI's answer, handoff, report and compile --out open
// it with the data folder and the T3 CLI settings, so they all check answers alike and see the same run view.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { flowIdOf, type Library } from "../compiler/compile.ts";
import { nodeIdOfStep, type Flow } from "../model/flow.ts";
import { engineOf, isActiveRun, isOpenRun, type Origin, type RunSource, type RunView } from "../model/run.ts";
import { readStart } from "../runner/runner.ts";
import { readOrigin } from "../model/brief.ts";
import { briefFromRun, handoffRefusal, isRecordableRunId, readHandoffs } from "../handoff.ts";
import { originOf } from "../home.ts";
import { projectOf, reportInputs, scrubContext } from "../report-facts.ts";
import { readRunFacts, runFacts, scrubber } from "./run-facts.ts";
import { runJson, type RunFactsJson } from "./facts-format.ts";
import type { OpenRunsCheck } from "../t3-install.ts";
import { runWorktree } from "../server/cleanup.ts";
import { agentRuns } from "./agent-runs.ts";
import { producedIn } from "./produced.ts";
import { createRunSource, type RunAdapter } from "./run-source.ts";
import { simRuns } from "./sim-runs.ts";
import { startedFromOf } from "./started-from.ts";
import { runCost, type RunCost } from "./run-usage.ts";
import { readT3Db, t3Home, t3LinkedPrs, t3RunInputs, t3StepCosts } from "./t3-db.ts";
import { t3Command, t3Runs } from "./t3-runs.ts";

/** How to reach T3: its CLI (null when none is set). Its database, in `T3CODE_HOME` or `~/.t3`, adds what the CLI leaves out. */
export type T3Settings = {
  cli: string[] | null;
  /** Whether the CLI answered; the run list skips T3 while it hasn't. Always, when left out. */
  connected?: () => boolean;
  /**
   * Asks T3 whether it answers now, before a changed install checks its open runs; it must leave `connected` true when
   * it answers, or the list skips T3. Asks the CLI when left out; serve passes its own check, which also updates its status.
   */
  ask?: () => Promise<boolean>;
  /** Hears why T3's database couldn't be read; serve logs it when left out. */
  warn?: (e: Error) => void;
};

/** A project's flow library; null asks for the caller's own (serve's active project, the CLI's current one). */
export type RunLibrary = (projectFolder: string | null) => Pick<Library, "get" | "sourceOf" | "invalid">;

/** A finished parent's Implement chain to restart alone, with the approved plan. */
export type Retry = { childRunId: string; input: Record<string, string>; worktree: string | null };

/** A run as GET /api/runs/<id> serves it, and as `agentflows handoff` and `agentflows report` see it. */
export type FullRunView = RunView &
  Required<Pick<RunView, "flows" | "produced" | "retryOf" | "retries" | "startedFrom" | "brief" | "origin" | "handoffs" | "handoffsProblem">> & {
    retry: Retry | null;
    /** The run's token and cost total, its subflow runs' included (#381); null with no agent step that reported usage. */
    cost: RunCost | null;
    /** The run's folder in the data folder: every Flows runner run has one, simulated or not; null on T3. */
    runFolder: string | null;
    /** An open question in one of the run's child runs, at any depth, while the run is open: where to answer it (#480). */
    needsYouIn: NeedsYouIn | null;
  };

/**
 * An open question (a Human step or a permission question) in a child run: the run it is in, the question's step and its
 * title, and `via`, the run's own child (and its Subflow step) the question is under.
 */
export type NeedsYouIn = { runId: string; step: string; title: string; via: { runId: string; step: string } };

type Asked = { runId: string; run: { status: string }; steps: { name: string; kind?: string; status: string; request?: { title?: unknown } | null }[]; children?: { runId: string; step: string }[] };

/**
 * The first open question in `detail`'s child runs, depth first, reading with `read` only a child whose Subflow step is
 * still running, so an ended child costs no read. A child that can't be read is skipped, and `seen` stops a loop.
 */
export async function questionInChildren(detail: Asked, read: (runId: string) => Promise<Asked>, seen = new Set<string>([detail.runId])): Promise<NeedsYouIn | null> {
  // T3 lists a child under its launch step `<step>/start`, whose own step carries the status.
  const live = new Set(detail.steps.filter((s) => s.status === "running").map((s) => s.name));
  for (const c of detail.children ?? []) {
    if (seen.has(c.runId) || !(live.has(c.step) || live.has(c.step.replace(/\/start$/, "")))) continue;
    seen.add(c.runId);
    const kid = await read(c.runId).catch(() => null);
    if (!kid || !isActiveRun(kid.run.status)) continue;
    const via = { runId: c.runId, step: c.step };
    const ask = kid.steps.find((s) => s.kind === "ask" && s.status === "running");
    if (ask) return { runId: c.runId, step: ask.name, title: typeof ask.request?.title === "string" ? ask.request.title : ask.name, via };
    const deeper = await questionInChildren(kid, read, seen);
    if (deeper) return { ...deeper, via };
  }
  return null;
}

const conflict = (message: string) => Object.assign(new Error(message), { status: 409 });

/**
 * Opens the run source on a data folder's runs: simulated and real-agent Flows runner runs, and T3's runs through its
 * CLI. `adapters` replaces those three, for tests (test/memory-runs.ts).
 */
export function openRuns(data: { runsDir: string }, t3: T3Settings, o: { library: RunLibrary; adapters?: RunAdapter[] }) {
  const { runsDir } = data;
  const t3Db = <T>(read: Parameters<typeof readT3Db<T>>[1], fallback: T): T =>
    t3.cli ? readT3Db(t3Home(), read, fallback, t3.warn ?? ((e) => console.error("reading T3's database:", e.message))) : fallback;
  const runInputs = () => t3Db((db) => t3RunInputs(db), new Map<string, Record<string, unknown>>());
  const linkedPrs = (steps: { name: string; threadId?: string | null }[]) =>
    steps.some((s) => s.threadId) ? t3Db((db) => t3LinkedPrs(db, steps), [] as { step: string; url: string }[]) : [];
  const stepCosts = (runIds: string[]) => t3Db((db) => t3StepCosts(db, runIds), new Map());
  const t3All = t3Runs({ cli: t3Command(t3.cli), connected: t3.connected ?? (() => true), runInputs, logDir: join(runsDir, "t3"), stepCosts });
  // With no T3 CLI, T3 has no runs: an id no other adapter has is then "No run", not a CLI error (#378).
  const t3Adapter: RunAdapter = { ...t3All, has: (runId) => !!t3.cli && t3All.has(runId) };
  const adapters = o.adapters ?? [simRuns(runsDir), agentRuns(runsDir), t3Adapter];
  const sourced = createRunSource(adapters);
  // An id that can't name a run folder (`../x`) is no run, refused before any adapter joins it into a path.
  const known = (runId: string) => {
    if (!isRecordableRunId(runId)) throw Object.assign(new Error(`No run "${runId}".`), { status: 404 });
  };
  const source = {
    ...sourced,
    detail: async (runId: string) => (known(runId), sourced.detail(runId)),
    answer: async (runId: string, answer: Parameters<typeof sourced.answer>[1]) => (known(runId), sourced.answer(runId, answer)),
    cancel: async (runId: string, reason: string) => (known(runId), sourced.cancel(runId, reason)),
    sourceOf: (runId: string) => (known(runId), sourced.sourceOf(runId)),
    transcript: async (runId: string, step: string) => (known(runId), sourced.transcript(runId, step)),
  };

  const retriesFile = join(runsDir, "retries.json");
  const readRetries = (): Record<string, string> => (existsSync(retriesFile) ? JSON.parse(readFileSync(retriesFile, "utf8")) : {});

  // A finished parent whose Implement chain did not reach "Approved to ship" can restart that chain alone, with the approved plan.
  const retryOf = async (detail: { run: { status: string; parentRunId: string | null }; children?: { runId: string; step: string }[]; flowId: string }, lib: ReturnType<RunLibrary>): Promise<Retry | null> => {
    if (detail.run.parentRunId || isOpenRun(detail.run.status)) return null;
    const parent = lib.get(detail.flowId);
    const child = [...(detail.children ?? [])].reverse().find((c) => parent?.nodes.some((n) => n.kind === "subflow" && n.flow === "implement-chain" && n.id === nodeIdOfStep(c.step)));
    if (!child) return null;
    const kid = await source.detail(child.runId).catch(() => null);
    if (!kid || isOpenRun(kid.run.status) || (kid.run.result as { ending?: string } | null)?.ending === "ship-approved") return null;
    const input = { ...((kid.run.input ?? {}) as Record<string, unknown>) };
    const worktree = (input.worktree as string | undefined) ?? runWorktree(kid.steps);
    delete input.worktree;
    const exists = !!worktree && existsSync(worktree);
    const strings = Object.fromEntries(Object.entries(input).filter(([, v]) => v != null).map(([k, v]) => [k, String(v)]));
    return { childRunId: child.runId, input: exists ? { ...strings, worktree: worktree! } : strings, worktree: exists ? worktree : null };
  };

  /** The run's hand-offs, and why handoffs.json couldn't be read when it couldn't. */
  const handoffsOf = (runId: string) => {
    const { records, problem } = readHandoffs(runsDir, runId);
    return { handoffs: records.map(({ target, threadId, at }) => ({ target, threadId, at })), handoffsProblem: problem };
  };

  /** The hand-off brief and origin a runner run's start.json records (#394); none for a T3 run or a run without one. */
  const briefOf = (runId: string, engine: string): { brief: string | null; origin: Origin | null } => {
    if (engine !== "runner" || !existsSync(join(runsDir, runId, "start.json"))) return { brief: null, origin: null };
    try {
      const start = readStart(runsDir, runId);
      return { brief: typeof start.brief === "string" ? start.brief : null, origin: readOrigin(start.origin) };
    } catch {
      return { brief: null, origin: null };
    }
  };

  /** The run as its adapter reads it, plus its flows, what it produced, its retries, its start and its hand-offs. */
  const view = async (runId: string): Promise<FullRunView> => {
    const detail = await source.detail(runId);
    const retries = readRetries();
    const flowId = flowIdOf(detail.run.workflow);
    // The run's flow comes from its own project, which may not be the caller's any more.
    const lib = o.library(projectOf(detail.run.input));
    const flows: Record<string, Flow> = {};
    const add = (id: string) => {
      const f = lib.get(id);
      if (!f || flows[id]) return;
      flows[id] = f;
      for (const n of f.nodes) if (n.kind === "subflow") add(n.flow);
    };
    add(flowId);
    const folder = join(runsDir, runId);
    return {
      ...detail,
      flowId,
      flows,
      produced: producedIn(detail.steps, detail.run.startedAt, detail.source === "t3" ? linkedPrs(detail.steps) : []),
      retry: await retryOf({ ...detail, flowId }, lib),
      retryOf: retries[runId] ?? null,
      retries: Object.keys(retries).filter((k) => retries[k] === runId),
      startedFrom: startedFromOf(runsDir, runId, detail.source),
      ...briefOf(runId, detail.engine),
      ...handoffsOf(runId),
      cost: runCost((await source.costs([{ runId, source: detail.source }], { turns: true })).get(runId) ?? []),
      runFolder: detail.engine === "runner" && existsSync(folder) ? folder : null,
      needsYouIn: isActiveRun(detail.run.status) ? await questionInChildren({ ...detail, runId }, async (id) => ({ ...(await source.detail(id)), runId: id })) : null,
    };
  };

  /** The run to hand off and its project folder, or a 409 saying why it can't be; launching needs no more than this. */
  const handoffTarget = async (runId: string) => {
    const shown = await view(runId);
    const refusal = handoffRefusal(shown.run);
    if (refusal) throw conflict(refusal);
    const folder = (shown.run.input as Record<string, unknown> | null | undefined)?.project;
    const cannot = (why: string) => conflict(`${why}, so there is no project to open the app on.`);
    if (typeof folder !== "string" || !folder.trim()) throw cannot(`Run ${runId} names no project folder`);
    // Absolute, so it can't read as an option to `t3`, `open` or `copilot`, nor resolve against the caller's own folder.
    if (folder.startsWith("-")) throw cannot(`Run ${runId}'s project ${JSON.stringify(folder)} starts with "-" and would read as an option`);
    if (!isAbsolute(folder)) throw cannot(`Run ${runId}'s project ${JSON.stringify(folder)} is a relative path, not an absolute folder`);
    if (!existsSync(folder)) throw cannot(`The run's project folder ${folder} no longer exists`);
    return { view: shown, folder };
  };

  return {
    ...source,
    view,
    handoffTarget,
    /**
     * The run to hand off, its project folder and the brief drafted from it with its warnings, or a 409 saying why it
     * can't be handed off.
     */
    async handoff(runId: string) {
      const { view: shown, folder } = await handoffTarget(runId);
      const lib = o.library(folder);
      const flow = lib.get(shown.flowId);
      // With no flow for this id the brief shows the run's raw ids; when a file for it did not load, say which and why.
      const flowWarnings = flow
        ? []
        : lib.invalid.filter((f) => f.id === shown.flowId).map((f) => `${f.file} did not load, so the brief shows the run's ids instead of its names: ${f.issues.map((i) => i.message).join("; ")}`);
      const built = briefFromRun(shown, { flow, produced: shown.produced, repo: originOf(folder), runFolder: shown.runFolder });
      return { view: shown, folder, brief: built.brief, warnings: [...flowWarnings, ...built.warnings] };
    },
    /**
     * The run's facts (#438), as `agentflows facts --json` prints a run's: a Flows runner run's from its folder (its
     * journal and transcripts too), a T3 run's from its record alone. `recorded` says which: without the journal and
     * transcripts, correction prompts, auto-answered permissions, queue time, tokens and models aren't known.
     */
    async facts(runId: string): Promise<{ run: RunFactsJson; source: RunSource; recorded: { journal: boolean; transcripts: boolean } }> {
      const from = source.sourceOf(runId);
      const folder = join(runsDir, runId);
      const fromFolder = engineOf(from) === "runner" && existsSync(folder) ? readRunFacts(folder) : undefined;
      const detail = fromFolder ? null : await source.detail(runId);
      const facts = fromFolder ?? runFacts(detail!, {}, [], scrubber(scrubContext({ run: detail, origin: originOf })));
      return { run: runJson(facts), source: from, recorded: { journal: !!fromFolder, transcripts: !!fromFolder } };
    },
    /** What a problem report about the run is built from, or the general report's with no run; scrubbed of `token`. */
    async reportInputs(runId: string | null, token: string | null) {
      return reportInputs(runId ? { view: await view(runId), library: o.library } : null, token);
    },
    /** Where a changed install looks for the flow's open T3 runs: `reachable` asks the T3 CLI, when one is set. */
    openT3Runs(): OpenRunsCheck {
      const cli = t3Command(t3.cli);
      // Listed by the same rule as `reachable`: with a T3 CLI set, a caller's adapters that leave T3 out still list it.
      const t3Listed = adapters.find((a) => a.source === "t3") ?? (t3.cli ? t3Adapter : undefined);
      return {
        reachable: t3.cli ? (t3.ask ?? (() => cli(["workflow", "list", "--json"]).then(() => true, () => false))) : undefined,
        list: async () => (t3Listed ? (await t3Listed.list()).runs.map((r) => ({ ...r, source: "t3" as const })) : []),
      };
    },
    /** Notes that `runId` retries `of`, for the run views of both. */
    noteRetry(runId: string, of: string) {
      // Only the new run's id is checked: `of` is stored as a value, never joined into a path, as serve always stored it.
      known(runId);
      writeFileSync(retriesFile, JSON.stringify({ ...readRetries(), [runId]: of }, null, 2));
    },
  };
}

export type Runs = ReturnType<typeof openRuns>;
