// T3's workflow primitives for the Flows runner, so a generated workflow file runs without a T3 server.
// Every change is an event appended to runs/<runId>/log.jsonl (the record) and folded into run.json
// (a cache in the shape `t3 workflow show --json` uses, which keeps the canvas identical for T3 and runner runs).
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { Context, Duration, Effect, Exit, Option, Schedule, Schema, Semaphore } from "effect";
import { DEFAULT_RUNTIME_MODE, isRuntimeMode, nodeIdOfStep, RUNTIME_MODES, type ModelSelection } from "../model/flow.ts";
import { APPROVE, APPROVE_FOR_STEP, approves, DENY, offersOnce } from "../model/permission.ts";
import { QUEUED, type AskRequest, type RunDetail, type RunStep } from "../model/run.ts";
import { copiesEnv, ENV_FILES, ensureWorktreesRoot, projectRoot } from "../home.ts";
import { addAttempt, resumePrompt, runSession, type AgentBackend, type DecodeOutput, type PermissionAnswer, type PermissionRequest, type RuntimeMode } from "./agent.ts";

type LogEvent =
  | { at: string; event: "run_started"; run: RunDetail["run"] }
  | { at: string; event: "run_resumed" }
  | { at: string; event: "step_started"; step: string; kind: RunStep["kind"] }
  | { at: string; event: string; step?: string; set: Record<string, unknown> };

class StopSignal {
  readonly _tag = "StopSignal";
  readonly reason: string;
  constructor(reason: string) {
    this.reason = reason;
  }
}

class CancelSignal {
  readonly _tag = "CancelSignal";
  readonly reason: string;
  constructor(reason: string) {
    this.reason = reason;
  }
}

type Definition = { name: string; options: { version: number; payload: unknown; returns?: unknown }; body: (p: unknown) => Effect.Effect<unknown, unknown> };

type RunState = {
  detail: RunDetail;
  dir: string;
  runsDir: string;
  backend: AgentBackend;
  /** For agent nodes with no runtimeMode. */
  runtimeMode: RuntimeMode;
  emit: (event: Record<string, unknown>) => void;
  /** The run's open questions; it is `waiting` while there is one. */
  questions: Set<string>;
};

const CurrentRun = Context.Service<RunState>("agentflows/Run");

const now = () => new Date().toISOString();


const AGENT_TIMEOUT = "45 minutes";
const AGENT_SLOTS = 3;

const AGENT_OPTIONS = ["brief", "project", "thread", "returns", "model", "workspace", "runtimeMode", "interactionMode", "title", "environment", "issue", "timeout", "quiet"];
const NEW_THREAD_ONLY = ["project", "model", "workspace", "runtimeMode", "interactionMode", "title", "environment"];
const ASK_OPTIONS = ["title", "choices", "kind", "data", "links", "timeout"];
const STEP_OPTIONS = ["returns", "retry"];

const checkOptions = (what: string, options: object, allowed: string[]) => {
  const unknown = Object.keys(options).filter((k) => !allowed.includes(k));
  if (unknown.length) throw new Error(`${what} does not take ${unknown.join(", ")}. It takes ${allowed.join(", ")}.`);
};

const decode = (schema: unknown, value: unknown) => Schema.decodeUnknownSync(schema as Schema.ConstraintDecoder<unknown>)(value);

/** A file's JSON, or undefined while it is missing or does not parse yet (a writer may be halfway through). */
const readJson = (file: string) => {
  try {
    return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : undefined;
  } catch {
    return undefined;
  }
};

/** Folds one log event into the run; the same fold serves live runs and rebuilds. */
function apply(detail: RunDetail | undefined, e: LogEvent): RunDetail | undefined {
  if (e.event === "run_started" && "run" in e) return { run: { ...e.run }, steps: [] };
  if (!detail) return detail;
  detail.run.updatedAt = e.at;
  if (e.event === "run_resumed") {
    // Completed steps replay; anything left running is redone. An agent step stays, so a redo keeps its usage and one
    // left running keeps its session id to be resumed.
    detail.steps = detail.steps
      .filter((s) => s.status === "completed" || (s.kind === "agent" && (s.threadId || s.usage || s.session)))
      .map(({ resumeThread: _, ...s }) =>
        s.status === "running" ? { ...s, status: "failed", detail: "the runner stopped during this step", endedAt: e.at, ...(s.threadId ? { resumeThread: s.threadId } : {}) } : s,
      );
    Object.assign(detail.run, { status: "running", detail: null, endedAt: null });
  } else if (e.event === "step_started" && "kind" in e) {
    const step = detail.steps.find((s) => s.name === e.step);
    if (step) Object.assign(step, { status: "running", attempts: step.attempts + 1, endedAt: null });
    else detail.steps.push({ name: e.step, kind: e.kind, status: "running", attempts: 1, detail: null, threadId: null, result: null, startedAt: e.at, endedAt: null });
  } else if ("set" in e) Object.assign((e.step && detail.steps.find((s) => s.name === e.step)) || detail.run, e.set);
  return detail;
}

/** Rebuilds a run from its log; a torn last line (a crash mid-append) is skipped. */
export function rebuild(dir: string): RunDetail | undefined {
  const file = join(dir, "log.jsonl");
  if (!existsSync(file)) return undefined;
  let detail: RunDetail | undefined;
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try {
      detail = apply(detail, JSON.parse(line));
    } catch {}
  }
  return detail;
}

/** The run's state: run.json when it parses, otherwise rebuilt from the log. */
export function readRun(dir: string): RunDetail | undefined {
  try {
    return JSON.parse(readFileSync(join(dir, "run.json"), "utf8"));
  } catch {
    return rebuild(dir);
  }
}

/** Appends to the log, then rewrites run.json through a temp file so readers never see half of it. */
export function openJournal(dir: string) {
  mkdirSync(join(dir, "answers"), { recursive: true });
  const state = { detail: rebuild(dir) };
  const emit = (event: Record<string, unknown>) => {
    const e = { at: now(), ...event } as LogEvent;
    appendFileSync(join(dir, "log.jsonl"), JSON.stringify(e) + "\n");
    state.detail = apply(state.detail, e);
    const tmp = join(dir, `run.json.${process.pid}.tmp`);
    writeFileSync(tmp, JSON.stringify(state.detail, null, 2));
    renameSync(tmp, join(dir, "run.json"));
  };
  return { state, emit };
}

const questionOpened = (run: RunState, name: string) => {
  run.questions.add(name);
  run.emit({ event: "run_waiting", set: { status: "waiting", detail: `question ${name}` } });
};

const questionClosed = (run: RunState, name: string) => {
  if (!run.questions.delete(name)) return;
  const left = [...run.questions].at(-1);
  run.emit(left ? { event: "run_waiting", set: { status: "waiting", detail: `question ${left}` } } : { event: "run_running", set: { status: "running", detail: null } });
};

const answerFile = (dir: string, question: string) => join(dir, "answers", `${question}.json`);

/** A run's own files folder, where its commands keep files its agent steps read without asking (#478). */
export const runFiles = (dir: string) => join(dir, "files");

/**
 * Asks a person about an agent's permission request, as the question `<step>/permission-<n>`, answered like a Human
 * step, with "approve for this step" for the step's later requests of the same kind (#478). Rejects when the signal aborts
 * first.
 */
function askPermission(run: RunState, step: string, request: PermissionRequest, signal: AbortSignal) {
  const n = 1 + run.detail.steps.filter((s) => s.name.startsWith(`${step}/permission-`)).length;
  const name = `${step}/permission-${n}`;
  const file = answerFile(run.dir, name);
  // A runner that died with this question open may have left an answer meant for an earlier attempt.
  rmSync(file, { force: true });
  const ask: AskRequest = { title: `${step} asks permission: ${request.title}`, choices: offersOnce(request.details) ? [APPROVE, APPROVE_FOR_STEP, DENY] : [APPROVE, DENY], data: { message: request.text, ...(request.details ? { permission: request.details } : {}) } };
  run.emit({ event: "step_started", step: name, kind: "ask" });
  run.emit({ event: "step_updated", step: name, set: { request: ask } });
  questionOpened(run, name);
  return new Promise<PermissionAnswer>((resolve, reject) => {
    const end = (set: Record<string, unknown>) => {
      clearInterval(timer);
      signal.removeEventListener("abort", abort);
      run.emit({ event: set.status === "completed" ? "step_completed" : "step_failed", step: name, set: { ...set, endedAt: now() } });
      questionClosed(run, name);
    };
    const abort = () => {
      end({ status: "failed", detail: "cancelled" });
      reject(new Error(`permission question ${name} was not answered: ${signal.reason}`));
    };
    const timer = setInterval(() => {
      const answer = readJson(file) as { choice: string; reason?: string } | undefined;
      if (!answer) return;
      end({ status: "completed", result: answer });
      resolve({ allowed: approves(answer.choice), ...(answer.choice === APPROVE_FOR_STEP && offersOnce(request.details) ? { always: true } : {}) });
    }, 250);
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
  });
}

/** Runs `work` once per run under `name`; a replay returns the journaled result. */
const journaled = <A>(name: string, kind: RunStep["kind"], work: (run: RunState) => Effect.Effect<A, unknown>) =>
  Effect.gen(function* () {
    const run = yield* CurrentRun;
    const done = run.detail.steps.find((s) => s.name === name);
    if (done?.status === "completed") return done.result as A;
    if (done?.status === "running") throw new Error(`step name "${name}" is used twice in one run`);
    run.emit({ event: "step_started", step: name, kind });
    const exit = yield* Effect.exit(
      work(run).pipe(Effect.onInterrupt(() => Effect.sync(() => run.emit({ event: "step_failed", step: name, set: { status: "failed", detail: "cancelled", endedAt: now() } })))),
    );
    if (Exit.isSuccess(exit)) {
      run.emit({ event: "step_completed", step: name, set: { status: "completed", result: exit.value, endedAt: now() } });
      return exit.value;
    }
    run.emit({ event: "step_failed", step: name, set: { status: "failed", detail: String(exit.cause), endedAt: now() } });
    return yield* exit;
  });

export const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
};

/** One of AGENT_SLOTS files under runs/slots, shared by every runner process; a dead holder's slot is free. */
// shortcut: two processes freeing the same dead slot at once can let a fourth step in; fine while runners are few.
const agentSlot = (runsDir: string, onWait: () => void) => {
  const dir = join(runsDir, "slots");
  const token = `${process.pid} ${Math.random()}`;
  const tryTake = () => {
    mkdirSync(dir, { recursive: true });
    for (let i = 0; i < AGENT_SLOTS; i++) {
      const file = join(dir, String(i));
      try {
        writeFileSync(file, token, { flag: "wx" });
        return file;
      } catch {
        try {
          const pid = Number(readFileSync(file, "utf8").split(" ")[0]);
          if (pid && !alive(pid)) unlinkSync(file);
        } catch {}
      }
    }
    return undefined;
  };
  let waited = false;
  return Effect.acquireRelease(
    Effect.repeat(
      Effect.sync(() => {
        const file = tryTake();
        if (!file && !waited) (waited = true), onWait();
        return file;
      }),
      { until: (f) => f !== undefined, schedule: Schedule.spaced(Duration.millis(250)) },
    ),
    (file) =>
      Effect.sync(() => {
        if (existsSync(file!) && readFileSync(file!, "utf8") === token) unlinkSync(file!);
      }),
  );
};

const FETCH_LIMIT_MS = 60_000;

const git = (cwd: string, args: string[], o: { signal?: AbortSignal; timeout?: number } = {}) =>
  new Promise<string>((resolve, reject) =>
    execFile("git", ["-C", cwd, ...args], { encoding: "utf8", env: { ...process.env, GIT_TERMINAL_PROMPT: "0" }, ...o }, (e, out, err) =>
      e ? reject(new Error(String(err || e.message).trim())) : resolve(out.trim()),
    ),
  );
const safe = (part: string) => part.replace(/[^a-z0-9-]/gi, "_");

/** A new worktree for one agent step, named like the walker's flow worktree so the sweep in cleanup.ts finds it. */
export async function newWorktree(project: string, step: string, baseRef: string, fromOrigin: boolean, signal?: AbortSignal) {
  // git would read a leading dash as an option (`--upload-pack=<cmd>` runs a command), with or without the origin/ prefix.
  if (/^(origin\/)?-/.test(baseRef)) throw new Error("a base ref cannot start with -");
  const root = ensureWorktreesRoot();
  const stamp = new Date().toISOString().replace(/\D/g, "").slice(0, 14);
  // The random part keeps two worktrees of one step in the same second apart (a loop, a fast redo, two folders named alike).
  const dir = join(root, `${safe(basename(project))}-${safe(step)}-${stamp}-${process.pid}-${randomBytes(3).toString("hex")}`);
  let base = baseRef;
  if (fromOrigin) {
    // A branch starts from its fetched remote copy. Offline, or for a tag or commit, the ref is taken as the repo has it.
    const branch = baseRef.replace(/^origin\//, "");
    const fetched = await git(project, ["fetch", "-q", "origin", "--", branch], { signal, timeout: FETCH_LIMIT_MS }).then(() => true, () => false);
    signal?.throwIfAborted();
    if (fetched && (await git(project, ["rev-parse", "-q", "--verify", `origin/${branch}^{commit}`]).then(() => true, () => false))) base = `origin/${branch}`;
  }
  await git(project, ["worktree", "add", "-q", "-b", `flows/${basename(dir)}`, "--", dir, base], { signal });
  // Gitignored, so git does not carry them; copied only when the project opts in, so an agent step does not get its secrets by default (#133).
  if (copiesEnv(projectRoot(project))) for (const f of ENV_FILES) if (existsSync(join(project, f))) copyFileSync(join(project, f), join(dir, f));
  return dir;
}

/** The folder a new session works in, from the step's `workspace` option; a `worktree` one is made now. */
function workspaceDir(name: string, project: string, workspace: unknown, folders: boolean) {
  const w = (workspace ?? { type: "root" }) as { type?: unknown; worktreePath?: unknown; baseRef?: unknown; startFromOrigin?: unknown };
  if (w.type === "root") return Effect.succeed(project);
  if (w.type === "existing_worktree" && typeof w.worktreePath === "string") return Effect.succeed(w.worktreePath);
  // A backend whose sessions use no real folder (the sim) gets the project, so a simulation touches no repo.
  if (w.type === "worktree" && typeof w.baseRef === "string" && w.baseRef && !folders) return Effect.succeed(project);
  if (w.type === "worktree" && typeof w.baseRef === "string" && w.baseRef)
    return Effect.tryPromise({
      try: (signal) => newWorktree(project, name, w.baseRef as string, w.startFromOrigin === true, signal),
      catch: (e) => new Error(`agent("${name}") could not create a worktree from ${w.baseRef}: ${e instanceof Error ? e.message : e}`),
    });
  return Effect.fail(new Error(`agent("${name}") has workspace ${JSON.stringify(workspace)}; it takes root, worktree with a baseRef, or existing_worktree with a worktreePath.`));
}

/** One agent process at a time per session: parallel branches that continue one session take turns. Shared by subflow runs, which run in this process. */
const sessionTurns = new Map<string, Semaphore.Semaphore>();
const sessionTurn = (id: string) => {
  let turn = sessionTurns.get(id);
  if (!turn) sessionTurns.set(id, (turn = Semaphore.makeUnsafe(1)));
  return turn;
};

export function makeHost(registry: Definition[]) {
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
      return journaled(name, "agent", (run) =>
        Effect.scoped(
          Effect.gen(function* () {
            const left = run.detail.steps.find((s) => s.name === name);
            const resumeId = left?.resumeThread;
            let usage = left?.usage;
            const continued = typeof options.thread === "string" ? options.thread : undefined;
            const folders = run.backend.folders === true;
            // A continued session keeps the folder, mode and agent of the step that opened it; a redo or resume keeps its own.
            let session = left?.session;
            if (!session && continued) {
              const opener = run.detail.steps.find((s) => s.threadId === continued && s.session) ?? run.detail.steps.find((s) => s.threadId === continued);
              // A run journaled before steps kept their session (sim runs only, since start refused continued steps on agents) works where it is.
              session = opener?.session ?? (opener && !folders ? { cwd: process.cwd(), runtimeMode: run.runtimeMode } : undefined);
              if (!session) throw new Error(`agent("${name}") continues session ${continued}, which no agent step of this run opened.`);
            }
            if (!session) {
              const runtimeMode = options.runtimeMode ?? run.runtimeMode;
              if (!isRuntimeMode(runtimeMode))
                throw new Error(`agent("${name}") has runtimeMode ${JSON.stringify(runtimeMode)}; it takes one of ${RUNTIME_MODES.join(", ")}.`);
              const cwd = yield* workspaceDir(name, String(options.project), options.workspace, folders);
              session = { cwd, runtimeMode, ...(options.model !== undefined ? { model: options.model as ModelSelection } : {}) };
            }
            if (!left?.session) run.emit({ event: "step_updated", step: name, set: { session } });
            const { cwd, runtimeMode } = session;
            if (folders && !existsSync(cwd))
              throw new Error(`agent("${name}") works in ${cwd}, which no longer exists; a worktree idle for 7 days is swept, so start a new run.`);
            // "default": the run's default, from config.json when the run started or else approval-required (#127).
            const runtimeModeFrom = continued ? "continued session" : options.runtimeMode ? "node" : "default";
            const turnOf = continued ?? resumeId;
            const work = Effect.scoped(
              Effect.gen(function* () {
                yield* agentSlot(run.runsDir, () => run.emit({ event: "step_queued", step: name, set: { detail: QUEUED } }));
                run.emit({ event: "step_updated", step: name, set: { detail: String(options.brief).slice(0, 2000) } });
                // The clock starts once the step has a slot; correction prompts count against it.
                const returns = options.returns;
                const decodeOutput: DecodeOutput | undefined = returns
                  ? (output) => {
                      try {
                        return { ok: true, value: decode(returns, output) };
                      } catch (e) {
                        return { ok: false, misfit: e instanceof Error ? e.message : String(e) };
                      }
                    }
                  : undefined;
                const transcript = join(run.dir, "steps", `${name}.jsonl`);
                mkdirSync(dirname(transcript), { recursive: true });
                // shortcut: one synchronous append per update and no size cap; buffer and flush on a timer when chunk updates show up in cancel latency.
                const write = (line: object) => appendFileSync(transcript, JSON.stringify({ at: now(), ...line }) + "\n");
                // Each attempt runs in its own agent process; the step's usage is every attempt's added up.
                const attempt = (resume?: string) => {
                  const before = usage;
                  return runSession(
                    run.backend,
                    {
                      runId: run.detail.run.runId,
                      step: name,
                      nodeId: nodeIdOfStep(name),
                      ...(continued ? { continueThread: continued } : {}),
                      ...(resume ? { resume } : {}),
                      cwd,
                      readable: [runFiles(run.dir)],
                      options: session.model !== undefined ? { ...options, model: session.model } : options,
                      runtimeMode,
                      ...(returns ? { outputSchema: Schema.toJsonSchemaDocument(returns as Schema.Top).schema } : {}),
                      group: { started: RUNNER.groupStarted, ended: RUNNER.groupEnded },
                    },
                    resume ? resumePrompt(!!returns) : String(options.brief),
                    decodeOutput,
                    (options.timeout ?? AGENT_TIMEOUT) as Duration.Input,
                    {
                      opened: (sessionId) => {
                        // A redone step appends to the same file, so each session starts with its id.
                        write({ kind: "session", sessionId, runtimeMode, runtimeModeFrom, ...(resume ? { resumed: true } : {}) });
                        run.emit({ event: "step_updated", step: name, set: { threadId: sessionId } });
                      },
                      update: (u) => {
                        write(u);
                        // The model that ran, any substitution and the dropped options go in the journal too.
                        if (u.kind === "model") {
                          const { kind: _, ...ran } = u;
                          run.emit({ event: "step_updated", step: name, set: { ran } });
                        }
                      },
                      usage: (total) => run.emit({ event: "step_usage", step: name, set: { usage: (usage = addAttempt(before, total)) } }),
                      ask: (request, signal) => askPermission(run, name, request, signal),
                    },
                  );
                };
                if (!resumeId) return yield* attempt();
                // The old agent process group was killed when the run resumed; the session goes on in a new one, or the step is redone.
                // shortcut: any failure of the resumed attempt, a timeout included, redoes the step with a fresh clock; skip the redo on timeout if a slow resume shows up.
                return yield* attempt(resumeId).pipe(
                  Effect.catch((e) =>
                    Effect.suspend(() => {
                      write({ kind: "resume_failed", sessionId: resumeId, error: e instanceof Error ? e.message : String(e) });
                      return attempt();
                    }),
                  ),
                );
              }),
            );
            // Taken before the slot, so a branch waiting its turn on the session holds none.
            return yield* turnOf ? sessionTurn(turnOf).withPermit(work) : work;
          }),
        ),
      );
    });

  const ask = (name: string, options: { title: string; choices: unknown[]; timeout?: Duration.Input }) =>
    Effect.suspend(() => {
      checkOptions(`ask("${name}")`, options, ASK_OPTIONS);
      return journaled(name, "ask", (run) =>
        Effect.gen(function* () {
          run.emit({ event: "step_updated", step: name, set: { request: options } });
          questionOpened(run, name);
          const file = answerFile(run.dir, name);
          const poll = Effect.repeat(
            Effect.sync(() => readJson(file)),
            { until: (a) => a !== undefined, schedule: Schedule.spaced(Duration.millis(250)) },
          );
          const answer = yield* (options.timeout ? Effect.timeoutOption(poll, options.timeout) : Effect.map(poll, Option.some)).pipe(
            Effect.ensuring(Effect.sync(() => questionClosed(run, name))),
          );
          return Option.getOrNull(answer) as { choice: string; reason?: string } | null;
        }),
      ).pipe(Effect.map((a) => Option.fromNullishOr(a)));
    });

  const invoke = (name: string, def: Definition, payload: unknown) =>
    journaled(name, "step", (run) =>
      Effect.gen(function* () {
        const childId = `${run.detail.run.runId}.${name.replace(/[^a-z0-9-]/gi, "_")}`;
        run.emit({ event: "step_updated", step: name, set: { detail: `child ${childId}` } });
        const child = yield* runDefinition(def, payload, { runId: childId, runsDir: run.runsDir, backend: run.backend, runtimeMode: run.runtimeMode, parentRunId: run.detail.run.runId, parentStep: name });
        const { status, result, detail } = child.run;
        return status === "completed" ? { outcome: "completed", value: result } : { outcome: status, reason: detail ?? "" };
      }),
    );

  const title = (text: string) =>
    Effect.gen(function* () {
      const run = yield* CurrentRun;
      run.emit({ event: "run_titled", set: { title: text.slice(0, 200) } });
    });

  const stop = (reason: string) => Effect.fail(new StopSignal(reason));

  return { workflow, step, agent, ask, invoke, title, stop };
}

// Command and agent process groups, journaled in the top-level run's log (subflow runs share its runner process).
let groupLog: ((event: Record<string, unknown>) => void) | undefined;
const liveGroups = new Set<number>();
const RUNNER = {
  /** Effect.promise for a command, given the run's own files folder (#478); the compiler swaps it in (src/compiler/compile.ts). */
  shell: <A>(f: (signal: AbortSignal, files: string) => Promise<A>) =>
    Effect.gen(function* () {
      const run = yield* CurrentRun;
      return yield* Effect.promise((signal) => f(signal, runFiles(run.dir)));
    }),
  groupStarted: (pgid: number, tmp?: string) => {
    liveGroups.add(pgid);
    groupLog?.({ event: "group_started", pgid, ...(tmp ? { tmp } : {}) });
  },
  groupEnded: (pgid: number) => {
    if (liveGroups.delete(pgid)) groupLog?.({ event: "group_ended", pgid });
  },
};

/** Kills the command and agent groups a dead runner of this run left behind, so a redone or resumed step never runs next to its old copy, and removes their temp folders. */
// shortcut: the pgid is killed without checking it still belongs to that command or agent; a reused pid (likelier for a long agent step, and after a reboot) would hit an unrelated group. Compare the group's start time through `ps` when that bites.
function killLeftGroups(dir: string, emit: (event: Record<string, unknown>) => void) {
  const open = new Map<number, string | undefined>();
  for (const line of readFileSync(join(dir, "log.jsonl"), "utf8").split("\n")) {
    try {
      const e = JSON.parse(line);
      if (e.event === "group_started") open.set(e.pgid, e.tmp);
      if (e.event === "group_ended") open.delete(e.pgid);
    } catch {}
  }
  for (const [pgid, tmp] of open) {
    try {
      process.kill(-pgid, "SIGKILL");
    } catch {}
    if (tmp) rmSync(tmp, { recursive: true, force: true });
    emit({ event: "group_ended", pgid, killed: true });
  }
}

let loading: Promise<unknown> = Promise.resolve();

/** Serialized: the global T3 is set before the import is awaited, so two loads at once would cross. */
export function loadWorkflowFile(file: string): Promise<Definition[]> {
  const load = loading.then(async () => {
    const registry: Definition[] = [];
    Object.assign(globalThis, { T3: makeHost(registry), RUNNER, Effect, Schema, Option, Duration, Schedule });
    await import(`${pathToFileURL(file).href}?load=${Date.now()}${Math.random()}`);
    return registry;
  });
  loading = load.catch(() => {});
  return load;
}

const cancelRequest = (dir: string) =>
  Effect.repeat(Effect.sync(() => readJson(join(dir, "cancel.json"))), { until: (c) => c !== undefined, schedule: Schedule.spaced(Duration.millis(250)) }).pipe(
    Effect.flatMap((c: { reason: string }) => Effect.fail(new CancelSignal(c.reason))),
  );

/** Starts or resumes one run; a top-level run also ends when cancel.json appears. Ended runs are returned as they are. */
export function runDefinition(
  def: Definition,
  payload: unknown,
  opts: { runId: string; runsDir: string; backend: AgentBackend; runtimeMode?: RuntimeMode; parentRunId?: string; parentStep?: string },
): Effect.Effect<RunDetail> {
  return Effect.suspend(() => {
    const dir = join(opts.runsDir, opts.runId);
    const { state, emit } = openJournal(dir);
    if (state.detail?.run.endedAt) return Effect.succeed(state.detail);
    if (!opts.parentRunId) groupLog = emit;
    if (state.detail) {
      emit({ event: "run_resumed" });
      if (!opts.parentRunId) killLeftGroups(dir, emit);
    }
    else
      emit({
        event: "run_started",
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
          engine: "runner",
          startedAt: now(),
          updatedAt: now(),
          endedAt: null,
        },
      });
    const run: RunState = {
      get detail() {
        return state.detail!;
      },
      dir,
      runsDir: opts.runsDir,
      backend: opts.backend,
      runtimeMode: opts.runtimeMode ?? DEFAULT_RUNTIME_MODE,
      emit,
      questions: new Set(),
    };
    const body = Effect.suspend(() => def.body(decode(def.options.payload, payload)));
    const cancellable = opts.parentRunId ? body : Effect.raceFirst(body, cancelRequest(dir));
    return Effect.exit(Effect.provideService(cancellable, CurrentRun, run)).pipe(
      Effect.map((exit) => {
        if (Exit.isSuccess(exit)) emit({ event: "run_ended", set: { status: "completed", result: exit.value, detail: null, endedAt: now() } });
        else {
          const signal = exit.cause.reasons.map((r) => (r._tag === "Fail" ? r.error : undefined)).find((e) => e instanceof StopSignal || e instanceof CancelSignal);
          emit({
            event: "run_ended",
            set: signal
              ? { status: signal instanceof CancelSignal ? "cancelled" : "stopped", detail: signal.reason, endedAt: now() }
              : { status: "paused", detail: String(exit.cause), endedAt: null },
          });
        }
        return state.detail!;
      }),
      Effect.onInterrupt(() => Effect.sync(() => emit({ event: "run_ended", set: { status: "cancelled", detail: "the parent run was cancelled", endedAt: now() } }))),
    );
  });
}

export function answerQuestion(runsDir: string, runId: string, step: string, choice: string, reason?: string) {
  // A permission question's name holds a slash, so its answer sits one folder down.
  const file = answerFile(join(runsDir, runId), step);
  mkdirSync(dirname(file), { recursive: true });
  // Through a temp file, so a runner polling for the answer never reads half of it.
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(reason ? { choice, reason } : { choice }));
  renameSync(tmp, file);
}
