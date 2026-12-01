// The Flows runner: T3's workflow primitives, so a generated workflow file runs without a T3 server.
// It journals to .runs/<runId>/ (log.jsonl is the record, run.json a cache in the shape `t3 workflow show --json`
// uses, so the canvas reads both engines alike). One process owns a run through its lock file; agent steps
// share slot files across processes; cancel.json cancels. Agents answer from a script; questions wait for a file.
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { Context, Duration, Effect, Exit, Option, Schedule, Schema } from "effect";

export type SimScript = {
  /** Per agent node id: one entry per visit; the last entry repeats. */
  agents: Record<string, { exit: string; message: string; delayMs?: number }[]>;
  /** Per command node id: canned results instead of running the command. */
  commands?: Record<string, { code: number; output: string }[]>;
};

type Step = {
  name: string;
  kind: "step" | "agent" | "ask" | "wait";
  status: "running" | "completed" | "failed";
  attempts: number;
  detail: string | null;
  threadId: string | null;
  result: unknown;
  startedAt: string;
  endedAt: string | null;
  request?: unknown;
};

export type RunDetail = {
  run: {
    runId: string;
    workflow: string;
    version: number;
    title: string;
    status: "running" | "waiting" | "paused" | "completed" | "stopped" | "cancelled";
    detail: string | null;
    result: unknown;
    parentRunId: string | null;
    parentStep: string | null;
    input?: unknown;
    startedAt: string;
    updatedAt: string;
    endedAt: string | null;
  };
  steps: Step[];
};

class CancelSignal {
  readonly _tag = "CancelSignal";
  readonly reason: string;
  constructor(reason: string) {
    this.reason = reason;
  }
}

class StopSignal {
  readonly _tag = "StopSignal";
  readonly reason: string;
  constructor(reason: string) {
    this.reason = reason;
  }
}

type Definition = { name: string; options: { version: number; payload: unknown; returns?: unknown }; body: (p: unknown) => Effect.Effect<unknown, unknown> };

type RunState = {
  detail: RunDetail;
  dir: string;
  script: SimScript;
  slots: number;
  journal: Map<string, Step>;
  save: () => void;
  log: (event: Record<string, unknown>) => void;
};

const CurrentRun = Context.Service<RunState>("agentflows/SimRun");

const now = () => new Date().toISOString();

const DEFAULT_SLOTS = 3;
const DEFAULT_AGENT_TIMEOUT = "45 minutes";

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
};

/** The pid holding a claim file, or null when the claim is stale (dead pid, or unreadable for over 10 s). */
// When a process started, in ms; a claim from a reused pid names a different start.
const startOf = (pid: number) => {
  if (pid === process.pid) return Date.now() - process.uptime() * 1000;
  try {
    return Date.parse(execFileSync("ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8" }).trim());
  } catch {
    return NaN;
  }
};

export function claimHolder(file: string): number | null {
  try {
    const { pid, start } = JSON.parse(readFileSync(file, "utf8"));
    if (!alive(pid)) return null;
    return start === undefined || !(Math.abs(startOf(pid) - start) > 2000) ? pid : null;
  } catch {
    // A claim is written right after it is created, so an empty one is fresh unless it is old.
    return existsSync(file) && Date.now() - statSync(file).mtimeMs < 10_000 ? -1 : null;
  }
}

/**
 * Claims `file` for this process; a stale claim is taken over. Used for run locks and agent slots.
 * Check, takeover and create happen under `<file>.guard` (mkdir is atomic), so no claimer can remove a claim another just made.
 */
export function claim(file: string): boolean {
  const guard = `${file}.guard`;
  try {
    mkdirSync(guard);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    // A guard is held for microseconds; one this old was left by a process that died holding it.
    if (Date.now() - statSync(guard).mtimeMs > 10_000) rmSync(guard, { recursive: true, force: true });
    return false;
  }
  try {
    if (existsSync(file) && claimHolder(file) !== null) return false;
    writeFileSync(file, JSON.stringify({ pid: process.pid, start: startOf(process.pid), at: now() }));
    return true;
  } finally {
    rmSync(guard, { recursive: true, force: true });
  }
}

export const liveLock = (runDir: string) => claimHolder(join(runDir, "lock")) !== null;

/** Holds one of `run.slots` agent slots in .runs/.slots for the duration of `work`; the step shows "queued" while it waits. */
const withSlot = <A>(run: RunState, entry: Step, work: Effect.Effect<A, unknown>) => {
  const dir = join(run.dir, "..", ".slots");
  mkdirSync(dir, { recursive: true });
  const take = Effect.sync(() => Array.from({ length: run.slots }, (_, i) => join(dir, String(i))).find(claim));
  const acquire = Effect.gen(function* () {
    let slot = yield* take;
    if (!slot) {
      entry.detail = "queued";
      run.save();
      slot = yield* Effect.repeat(take, { until: (s) => s !== undefined, schedule: Schedule.spaced(Duration.millis(250)) });
    }
    return slot!;
  });
  return Effect.acquireUseRelease(acquire, () => work, (slot) => Effect.sync(() => rmSync(slot, { force: true })));
};

const AGENT_OPTIONS = ["brief", "project", "thread", "returns", "model", "workspace", "runtimeMode", "interactionMode", "title", "environment", "issue", "timeout", "quiet"];
const NEW_THREAD_ONLY = ["project", "model", "workspace", "runtimeMode", "interactionMode", "title", "environment"];
const ASK_OPTIONS = ["title", "choices", "kind", "data", "links", "timeout"];
const STEP_OPTIONS = ["returns", "retry"];

const checkOptions = (what: string, options: object, allowed: string[]) => {
  const unknown = Object.keys(options).filter((k) => !allowed.includes(k));
  if (unknown.length) throw new Error(`${what} does not take ${unknown.join(", ")}. It takes ${allowed.join(", ")}.`);
};

const decode = (schema: unknown, value: unknown) => Schema.decodeUnknownSync(schema as Schema.ConstraintDecoder<unknown>)(value);

/** Runs `work` once per run under `name`; a replay returns the journaled result. */
const journaled = <A>(name: string, kind: Step["kind"], work: (run: RunState, entry: Step) => Effect.Effect<A, unknown>) =>
  Effect.gen(function* () {
    const run = yield* CurrentRun;
    const done = run.journal.get(name);
    if (done?.status === "completed") return done.result as A;
    if (run.detail.steps.some((s) => s.name === name && s.status === "running"))
      throw new Error(`step name "${name}" is used twice in one run`);
    const entry: Step = done ?? { name, kind, status: "running", attempts: 0, detail: null, threadId: null, result: null, startedAt: now(), endedAt: null };
    entry.status = "running";
    entry.attempts += 1;
    if (!done) run.detail.steps.push(entry);
    run.journal.set(name, entry);
    run.log({ event: "step_started", step: name, kind, entry });
    run.save();
    const exit = yield* Effect.exit(work(run, entry));
    if (Exit.isSuccess(exit)) {
      Object.assign(entry, { status: "completed", result: exit.value, endedAt: now() });
      run.log({ event: "step_completed", step: name, result: exit.value, entry });
      run.save();
      return exit.value;
    }
    Object.assign(entry, { status: "failed", endedAt: now(), detail: String(exit.cause) });
    run.log({ event: "step_failed", step: name, detail: entry.detail, entry });
    run.save();
    return yield* exit;
  });

export function makeFakeT3(registry: Definition[]) {
  const workflow = (name: string, options: Definition["options"], body: Definition["body"]) => {
    checkOptions(`workflow("${name}")`, options, ["version", "payload", "returns", "triggers", "resumeAfter", "asks", "concurrency", "onEnd"]);
    const def = { name, options, body };
    registry.push(def);
    return def;
  };

  const step = (name: string, options: { returns: unknown }, effect: Effect.Effect<unknown, unknown>) => {
    checkOptions(`step("${name}")`, options, STEP_OPTIONS);
    return journaled(name, "step", () => Effect.map(effect, (value) => decode(options.returns, value)));
  };

  const agent = (name: string, options: Record<string, unknown>) =>
    Effect.suspend(() => {
      checkOptions(`agent("${name}")`, options, AGENT_OPTIONS);
      if (options.thread !== undefined && NEW_THREAD_ONLY.some((k) => k in options))
        throw new Error(`agent("${name}") continues a thread, so it does not take ${NEW_THREAD_ONLY.filter((k) => k in options).join(", ")}.`);
      if (options.thread === undefined && typeof options.project !== "string") throw new Error(`agent("${name}") needs project or thread.`);
      const timeout = String(options.timeout ?? DEFAULT_AGENT_TIMEOUT);
      return journaled(name, "agent", (run, entry) =>
        withSlot(run, entry, Effect.gen(function* () {
          const nodeId = name.split(/[@#]/)[0];
          // Counted per script, not per run, so a subflow's second run gets the next answer.
          const counts = (run.script as SimScript & { visits?: Map<string, number> }).visits ??= new Map();
          const visits = (counts.get(nodeId) ?? 0) + 1;
          counts.set(nodeId, visits);
          const answers = run.script.agents[nodeId];
          if (!answers?.length) return yield* Effect.fail(new Error(`sim script has no answer for agent "${nodeId}"`));
          const answer = answers[Math.min(visits, answers.length) - 1];
          entry.threadId = typeof options.thread === "string" ? options.thread : `sim-thread-${run.detail.run.runId}-${name}`;
          entry.detail = String(options.brief).slice(0, 2000);
          run.save();
          yield* Effect.sleep(Duration.millis(answer.delayMs ?? 1200));
          const value = options.returns ? decode(options.returns, { exit: answer.exit, message: answer.message }) : answer.message;
          return { value, thread: entry.threadId };
        }).pipe(Effect.timeoutOrElse({ duration: Duration.fromInputUnsafe(timeout as Duration.Input), orElse: () => Effect.fail(new Error(`timed out after ${timeout}`)) }))),
      );
    });

  const ask = (name: string, options: { title: string; choices: unknown[]; timeout?: string }) =>
    Effect.suspend(() => {
      checkOptions(`ask("${name}")`, options, ASK_OPTIONS);
      return journaled(name, "ask", (run, entry) =>
        Effect.gen(function* () {
          entry.request = options;
          run.detail.run.status = "waiting";
          run.detail.run.detail = `question ${name}`;
          run.save();
          const file = join(run.dir, "answers", `${name}.json`);
          const poll = Effect.repeat(
            Effect.sync(() => (existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : undefined)),
            { until: (a) => a !== undefined, schedule: Schedule.spaced(Duration.millis(250)) },
          );
          // A timed-out question journals null, so a replay takes the timeout exit again.
          const answer = options.timeout
            ? yield* poll.pipe(Effect.timeoutOrElse({ duration: Duration.fromInputUnsafe(options.timeout as Duration.Input), orElse: () => Effect.succeed(null) }))
            : yield* poll;
          run.detail.run.status = "running";
          run.detail.run.detail = null;
          return answer as { choice: string; reason?: string } | null;
        }),
      ).pipe(Effect.map((a) => (a === null ? Option.none() : Option.some(a))));
    });

  const invoke = (name: string, def: Definition, payload: unknown) =>
    journaled(name, "step", (run, entry) =>
      Effect.gen(function* () {
        const childId = `${run.detail.run.runId}.${name.replace(/[^a-z0-9-]/gi, "_")}`;
        entry.detail = `child ${childId}`;
        run.save();
        const child = yield* Effect.promise((signal) =>
          runDefinition(def, payload, {
            runId: childId, runsDir: join(run.dir, ".."), script: run.script, slots: run.slots, signal,
            parentRunId: run.detail.run.runId, parentStep: name,
          }),
        );
        const { status, result, detail } = child.run;
        return status === "completed" ? { outcome: "completed", value: result } : { outcome: status, reason: detail ?? "" };
      }),
    );

  const title = (text: string) =>
    Effect.gen(function* () {
      const run = yield* CurrentRun;
      run.detail.run.title = text.slice(0, 200);
      run.log({ event: "title", title: run.detail.run.title });
      run.save();
    });

  const stop = (reason: string) => Effect.fail(new StopSignal(reason));

  return { workflow, step, agent, ask, invoke, title, stop };
}

let loading = Promise.resolve();

/** Imports a generated file against these primitives. Serialized: the file reads its globals while it loads. */
export function loadWorkflowFile(file: string): Promise<Definition[]> {
  const registry: Definition[] = [];
  const load = loading.then(async () => {
    Object.assign(globalThis, { T3: makeFakeT3(registry), Effect, Schema, Option, Duration, Schedule });
    await import(`${pathToFileURL(file).href}?load=${Date.now()}${Math.random()}`);
    return registry;
  });
  loading = load.then(() => undefined, () => undefined);
  return load;
}

const readLog = (dir: string) =>
  existsSync(join(dir, "log.jsonl"))
    ? readFileSync(join(dir, "log.jsonl"), "utf8").split("\n").flatMap((line) => {
        try {
          return [JSON.parse(line)];
        } catch {
          return [];
        }
      })
    : [];

/** run.json, or the run rebuilt from log.jsonl (the record) when run.json is missing or torn. */
export function readRun(dir: string): RunDetail | undefined {
  let saved: RunDetail | undefined;
  try {
    saved = JSON.parse(readFileSync(join(dir, "run.json"), "utf8"));
  } catch {}
  if (saved) {
    // Each step is logged before run.json is saved, so a crash in between leaves the log ahead.
    for (const e of readLog(dir)) {
      if (!e.entry || !(e.at > saved.run.updatedAt)) continue;
      const i = saved.steps.findIndex((s) => s.name === e.step);
      if (i < 0) saved.steps.push(e.entry);
      else saved.steps[i] = e.entry;
    }
    return saved;
  }
  const events = readLog(dir);
  const started = events.find((e) => e.event === "run_started" && e.run);
  if (!started) return undefined;
  const run = { ...started.run };
  const steps = new Map<string, Step>();
  for (const e of events) {
    if (e.entry) steps.set(e.step, e.entry);
    if (e.event === "title") run.title = e.title;
    if (e.event === "run_resumed") Object.assign(run, { status: "running", detail: null, endedAt: null });
    if (e.event === "run_ended") Object.assign(run, { status: e.status, detail: e.detail, result: e.result, endedAt: e.status === "paused" ? null : e.at });
    run.updatedAt = e.at;
  }
  return { run, steps: [...steps.values()] };
}

export async function runDefinition(
  def: Definition,
  payload: unknown,
  opts: {
    runId: string; runsDir: string; script: SimScript; parentRunId?: string; parentStep?: string;
    /** Agent steps allowed at once across every run in runsDir. */
    slots?: number;
    /** A parent run's cancel. */
    signal?: AbortSignal;
  },
): Promise<RunDetail> {
  const dir = join(opts.runsDir, opts.runId);
  mkdirSync(join(dir, "answers"), { recursive: true });
  const lock = join(dir, "lock");
  if (!claim(lock)) throw new Error(`run ${opts.runId} is owned by another runner (pid ${claimHolder(lock)})`);
  try {
    return await runLocked(def, payload, opts, dir);
  } finally {
    rmSync(lock, { force: true });
  }
}

async function runLocked(def: Definition, payload: unknown, opts: Parameters<typeof runDefinition>[2], dir: string): Promise<RunDetail> {
  const file = join(dir, "run.json");
  const previous = readRun(dir);
  const detail: RunDetail = previous ?? {
    run: {
      runId: opts.runId,
      workflow: def.name,
      version: def.options.version,
      title: def.name,
      status: "running",
      detail: null,
      result: null,
      parentRunId: opts.parentRunId ?? null,
      parentStep: opts.parentStep ?? null,
      input: payload,
      startedAt: now(),
      updatedAt: now(),
      endedAt: null,
    },
    steps: [],
  };
  // A replay keeps completed steps; anything left running is retried.
  detail.steps = detail.steps.filter((s) => s.status === "completed");
  detail.run.status = "running";
  const state: RunState = {
    detail,
    dir,
    script: opts.script,
    slots: opts.slots ?? DEFAULT_SLOTS,
    journal: new Map(detail.steps.map((s) => [s.name, s])),
    save: () => {
      detail.run.updatedAt = now();
      writeFileSync(`${file}.tmp`, JSON.stringify(detail, null, 2));
      renameSync(`${file}.tmp`, file);
    },
    log: (event) => appendFileSync(join(dir, "log.jsonl"), JSON.stringify({ at: now(), ...event }) + "\n"),
  };
  state.save();
  state.log(previous ? { event: "run_resumed", workflow: def.name, payload } : { event: "run_started", workflow: def.name, payload, run: detail.run });

  const cancelFile = join(dir, "cancel.json");
  const cancelRequest = () =>
    existsSync(cancelFile) ? (JSON.parse(readFileSync(cancelFile, "utf8")) as { reason: string }) : opts.signal?.aborted ? { reason: "the parent run was cancelled" } : undefined;
  const cancelled = Effect.repeat(Effect.sync(cancelRequest), { until: (c) => c !== undefined, schedule: Schedule.spaced(Duration.millis(250)) }).pipe(
    Effect.flatMap((c) => Effect.fail(new CancelSignal(c!.reason))),
  );
  // A resume runs on the input the run started with, not on what the resumer passed.
  const body = Effect.suspend(() => Effect.provideService(def.body(decode(def.options.payload, detail.run.input ?? payload)), CurrentRun, state));
  const exit = cancelRequest() ? Exit.fail(new CancelSignal(cancelRequest()!.reason)) : await Effect.runPromiseExit(Effect.raceFirst(body, cancelled));
  const failure = Exit.isFailure(exit) ? exit.cause.reasons.map((r) => (r._tag === "Fail" ? r.error : undefined)).find((e) => e instanceof StopSignal || e instanceof CancelSignal) : undefined;
  if (Exit.isSuccess(exit)) {
    Object.assign(detail.run, { status: "completed", result: exit.value, detail: null, endedAt: now() });
  } else if (failure instanceof CancelSignal) {
    Object.assign(detail.run, { status: "cancelled", detail: failure.reason, endedAt: now() });
    // T3's shape for a step a cancel cut short.
    for (const s of detail.steps) if (s.status === "running") Object.assign(s, { status: "failed", detail: "cancelled", endedAt: now() });
  } else {
    Object.assign(detail.run, failure ? { status: "stopped", detail: failure.reason, endedAt: now() } : { status: "paused", detail: String(exit.cause), endedAt: null });
  }
  state.save();
  state.log({ event: "run_ended", status: detail.run.status, detail: detail.run.detail, result: detail.run.result });
  return detail;
}

export function cancelRun(runsDir: string, runId: string, reason: string) {
  const file = join(runsDir, runId, "cancel.json");
  writeFileSync(`${file}.tmp`, JSON.stringify({ reason }));
  renameSync(`${file}.tmp`, file);
}

export function answerQuestion(runsDir: string, runId: string, step: string, choice: string, reason?: string) {
  const dir = join(runsDir, runId, "answers");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${step}.json`), JSON.stringify(reason ? { choice, reason } : { choice }));
}
