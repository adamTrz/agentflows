// One run start for every front end (#367): `agentflows start`, `agentflows sim` and serve's run route hand it a flow,
// the raw inputs and the engine, and it applies the rules before a run starts in one order (readiness, inputs, trust,
// substitutions, the run id), then starts the run or refuses it with a StartRefused. The front ends keep only how they
// ask a person (a terminal or the Start dialog), how they show a refusal, and Ctrl-C or a closed request.
import type { ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { FlowIssues, type Library } from "../compiler/compile.ts";
import { originOf, runtimeModeOf, simScriptFile, type Home } from "../home.ts";
import { BRIEF_SLOT, checkBrief, checkOrigin, framedBrief, takesBrief } from "../model/brief.ts";
import { missingInputs, withDefaults } from "../model/inputs.ts";
import type { Flow } from "../model/flow.ts";
import { checkReadiness, type Issue } from "../model/validate.ts";
import { prNumber } from "../run-about.ts";
import { agentsFile, checkModels, commandProblem, limitAgents, loadAgents, resolveOne, startAgents, stepsByKey, substitutionAsks, type AgentConfig, type Ask, type Pick as AgentPick } from "../runner/agents.ts";
import type { Handoff } from "../runner/runner.ts";
import { NO_SUBSTITUTIONS, parseTarget, saveSubstitutions, substitutionStore, targetText, type SubstitutionStore, type Substitutions } from "../runner/substitutions.ts";
import { startSim } from "../sim/run.ts";
import { trustNeeded, untrusted, type TrustAsk } from "../trust.ts";

/** Where a run's agents come from: a sim script (simulated agents) or the agents on this machine. T3 starts its own runs. */
export type StartEngine = "sim" | "runner";

export type StartRequest = {
  flowId: string;
  /** The inputs as the person gave them: the CLI's `--input` pairs, or the body of serve's run route. */
  input: unknown;
  engine: StartEngine;
  /** The CLI's `--run-id`; otherwise one is made with runIdFor. */
  runId?: string;
  /** Runner only. `pick` names one agent (and model) for every step; `limit` keeps only these agents of the config;
   * `substitutions` answers a needs-substitution refusal, `{ "<instanceId>/<model>": "<agent>[/<model>]" }`. */
  agents?: { pick?: AgentPick; limit?: string[]; substitutions?: unknown };
  /** Aborts the agent check before a runner run (Ctrl-C, or the request closing); its sessions close. */
  signal?: AbortSignal;
  /**
   * A hand-off brief from an agent conversation (#394), as given: checked by checkBrief, then passed to the first step
   * as its incoming message after the fixed header. Left out (undefined or null) for none.
   */
  brief?: unknown;
  /** Where the brief came from, `{ app, sessionId? }`, as given; only with a brief. */
  origin?: unknown;
};

/** The data folder, the flows a run can use, and the active project (serve's chosen one, the CLI's current one). */
export type StartContext = { home: Home; library: Library; project: string | null };

/** What the Start dialog asks when some steps have no agent to run on here. */
export type SubstitutionQuestion = { file: string; asks: Ask[]; agents: { id: string; problem: string | null }[] };

export type Refusal =
  | { kind: "no-flow" }
  | { kind: "not-ready"; issues: Issue[] }
  | { kind: "bad-input" }
  | { kind: "missing-input"; flowId: string; missing: string[] }
  | { kind: "pr-repo" }
  | { kind: "bad-brief" }
  | { kind: "untrusted"; ask: TrustAsk }
  /** `example` is an agent for a sample mapping (the CLI shows one; serve's reply leaves it out): one whose command is
   * here, or, when no agent answers to any asked model at all, the config's first agent, as `start` named before #367.
   * None when every agent here would fail the same way. */
  | { kind: "needs-substitution"; question: SubstitutionQuestion; example?: string }
  | { kind: "bad-agent" };

/**
 * Why a run did not start; nothing was written. `status` is what serve answers with, and `issues`, `trust` and
 * `question` are the fields serve's error reply carries, so the page shows a refusal as it did before (#367).
 */
export class StartRefused extends Error {
  readonly refusal: Refusal;
  readonly status: 400 | 404 | 409;
  readonly issues?: Issue[];
  readonly trust?: TrustAsk;
  readonly question?: SubstitutionQuestion;
  constructor(message: string, status: 400 | 404 | 409, refusal: Refusal) {
    super(message);
    this.refusal = refusal;
    this.status = status;
    if (refusal.kind === "not-ready") this.issues = refusal.issues;
    if (refusal.kind === "untrusted") this.trust = refusal.ask;
    if (refusal.kind === "needs-substitution") this.question = refusal.question;
  }
}

/** The one run id format (#367): `sim-<flow>-<time>` on simulated agents, `run-<flow>-<time>` on real ones. */
export const runIdFor = (engine: StartEngine, flowId: string) => `${engine === "sim" ? "sim" : "run"}-${flowId}-${Date.now().toString(36)}`;

/** An agent or model name from a request: it ends up in an agent's argv, so never a flag, a space or a control character. */
export const NAME = /^[^\s\p{Cc}-][^\s\p{Cc}]*$/u;

// Refuses a PR link from another repo than the project's origin; a bare number or an unknown origin passes.
export function prRepoMismatch(input: Record<string, unknown>, folder: string | undefined) {
  const pr = String(input.pr ?? "").trim();
  const repo = /^(https?:\/\/.+?)\/pull(?:request)?\/\d+/.exec(pr)?.[1];
  const origin = folder ? originOf(folder) : null;
  if (!repo || !origin?.startsWith("https://") || repo.toLowerCase() === origin.toLowerCase()) return null;
  return `PR ${prNumber(pr)} is in ${repo.split("/").pop()}, but the project is ${folder!.split("/").pop()}. Pick that repo's checkout as the project.`;
}

const refuse = (message: string, status: 400 | 404 | 409, refusal: Refusal): never => {
  throw new StartRefused(message, status, refusal);
};
const badAgent = (message: string): never => refuse(message, 400, { kind: "bad-agent" });

/** The inputs as text, with empty values left out; anything else is refused, naming the input. */
function textInputs(raw: unknown): Record<string, string> {
  if (raw != null && (typeof raw !== "object" || Array.isArray(raw))) refuse("The run's input must be an object of input ids to text values.", 400, { kind: "bad-input" });
  // A non-string would slip past withDefaults (false counts as missing) or reach the run's payload schema and pause the
  // run with a raw SchemaError. Name only the value's type: the value itself can be as large as a request body.
  const kind = (v: unknown) => (v === null ? "null" : Array.isArray(v) ? "a list" : typeof v === "object" ? "an object" : `a ${typeof v}`);
  const entries = Object.entries((raw ?? {}) as Record<string, unknown>);
  const nonString = entries.find(([, v]) => typeof v !== "string");
  if (nonString) refuse(`The input "${nonString[0]}" must be text, not ${kind(nonString[1])}.`, 400, { kind: "bad-input" });
  return Object.fromEntries(entries.filter(([, v]) => v !== "")) as Record<string, string>;
}

/** The request's brief and origin, checked: none when it gives no brief. Refuses an origin with no brief. */
function handoffOf(req: Pick<StartRequest, "brief" | "origin">, flow: Flow, input: Record<string, string>): Required<Pick<Handoff, "brief">> & Handoff | undefined {
  const none = (v: unknown) => v === undefined || v === null;
  const bad = (message: string): never => refuse(message, 400, { kind: "bad-brief" });
  if (none(req.brief)) return none(req.origin) ? undefined : bad("An origin goes with a brief; this start has no brief.");
  let brief: string;
  try {
    brief = checkBrief(req.brief);
  } catch (e) {
    return bad((e as Error).message);
  }
  // The brief reaches the first step as `message`, the slot an input named message already fills.
  if (Object.hasOwn(input, BRIEF_SLOT) || !takesBrief(flow.inputs))
    bad(`${flow.id} takes an input named "message", which is where a brief goes, so it can't start with a brief. Put the text in that input instead.`);
  if (none(req.origin)) return { brief };
  try {
    return { brief, origin: checkOrigin(req.origin) };
  } catch (e) {
    return bad((e as Error).message);
  }
}

/**
 * The rules every start shares, in order: the flow exists and is ready, its inputs are text and complete (the flow's own
 * defaults first; the active project and the runs folder's plans stand in only for a `project` or `out` the flow
 * declares with no default), a PR link names the project's repo, and a project flow is trusted. Inputs come before
 * trust, so nobody is asked to trust a flow that would be refused anyway. Writes nothing. Serve's T3 start uses this
 * alone, since T3 makes its own run.
 */
export function checkStart(req: Pick<StartRequest, "flowId" | "input" | "brief" | "origin">, ctx: StartContext): { flow: Flow; input: Record<string, string>; handoff?: Handoff & { brief: string } } {
  const flow = ctx.library.get(req.flowId) ?? refuse("No such flow.", 404, { kind: "no-flow" });
  const issues = checkReadiness(flow, ctx.library);
  if (issues.length) refuse("The flow is not ready to run.", 409, { kind: "not-ready", issues });
  const given = textInputs(req.input);
  const handoff = handoffOf(req, flow, given);
  const input = withDefaults(flow, given);
  const undefaulted = (id: string) => flow.inputs.some((i) => i.id === id && !i.default);
  if (!input.project && ctx.project && undefaulted("project")) input.project = ctx.project;
  if (!input.out && undefaulted("out")) input.out = join(ctx.home.runsDir, "plans");
  const missing = missingInputs(flow, input);
  if (missing) refuse(missing.message, 400, { kind: "missing-input", flowId: flow.id, missing: missing.missing });
  const mismatch = prRepoMismatch(input, input.project);
  if (mismatch) refuse(mismatch, 400, { kind: "pr-repo" });
  const ask = trustNeeded(ctx.home, ctx.project, ctx.library, flow.id);
  if (ask) {
    const e = untrusted(ask);
    refuse(e.message, 409, { kind: "untrusted", ask });
  }
  return { flow, input, ...(handoff ? { handoff } : {}) };
}

export type Started = {
  runId: string;
  input: Record<string, string>;
  /** The detached runner, unref'd: the CLI refs it and waits; serve lets it go. */
  child: ChildProcess;
  /** The substitutions file the run's models were resolved through (runner runs without a named agent). */
  substitutionsFile?: string;
  /** What the check before the run changed: with an agent alone, the steps whose own model it does not offer run on its default (#528). */
  notes?: string[];
};

/** Checks a start as checkStart does, then the agents (runner), and starts the run on a detached runner, or refuses it. */
export async function startRun(req: StartRequest, ctx: StartContext): Promise<Started> {
  const { flow, input, handoff } = checkStart(req, ctx);
  // The brief reaches the run's first step as its incoming message; start.json also keeps it and its origin as a record.
  const payload = handoff ? { ...input, message: framedBrief(handoff.brief, handoff.origin) } : input;
  const runId = req.runId ?? runIdFor(req.engine, flow.id);
  const runtimeMode = runtimeModeOf(ctx.home);
  const { runsDir } = ctx.home;
  if (req.engine === "sim") {
    const scriptFile = simScriptFile(flow.id, ctx.project, ctx.library.sourceOf(flow.id));
    const script = existsSync(scriptFile) ? JSON.parse(readFileSync(scriptFile, "utf8")) : { agents: {} };
    return { runId, input, child: startSim(flow.id, ctx.library, payload, script, runsDir, runId, runtimeMode, handoff) };
  }
  const pick = req.agents?.pick ?? {};
  try {
    const config = limitAgents(loadAgents(agentsFile(ctx.home.dir)), req.agents?.limit);
    const subs = req.agents?.substitutions;
    if (pick.agent && subs !== undefined) badAgent("substitutions answer the question of a start without an agent; with agent, every step runs on it.");
    // Answers are tried in memory and saved to the store once the start's check passes with them, so they apply to
    // every later start of any flow and a model the agent lacks is never saved.
    const saved = pick.agent ? NO_SUBSTITUTIONS : substitutionStore(ctx.home.dir);
    const steps = stepsByKey(flow.id, ctx.library);
    const answers = !pick.agent && subs !== undefined ? answersOf(subs, steps, config) : {};
    await askedFor(flow.id, ctx.library, config, saved, answers, req.signal);
    const store = { ...saved, map: { ...saved.map, ...answers } };
    const ask = (asks: Ask[]): never => {
      const agents = Object.keys(config).map((id) => ({ id, problem: commandProblem(id, config[id]) ?? null }));
      const answersNone = (key: string) => !resolveOne(config, { instanceId: key.slice(0, key.indexOf("/")), model: key.slice(key.indexOf("/") + 1) }, {}, store.map);
      const example = agents.find((a) => !a.problem)?.id ?? (asks.every((a) => answersNone(a.key)) ? agents[0]?.id : undefined);
      return refuse("Some steps need an agent to run on here.", 409, { kind: "needs-substitution", question: { file: store.file, asks, agents }, ...(example ? { example } : {}) });
    };
    if (!pick.agent) {
      const asks = substitutionAsks(flow.id, ctx.library, config, store.map);
      if (asks.length) ask(asks);
    }
    let child: ChildProcess;
    let notes: string[];
    try {
      ({ child, notes } = await startAgents(flow.id, ctx.library, payload, runsDir, runId, runtimeMode, config, pick, req.signal, store, handoff));
    } catch (e) {
      const needs = (e as { needs?: Ask[] }).needs;
      if (!needs) throw e;
      // A saved entry that fails is shown with its value, so it can be fixed; a failed answer is only asked again.
      const kept = (key: string) => (saved.map[key] && !answers[key] ? { saved: targetText(saved.map[key]), why: needs.find((n) => n.key === key)!.why.replace(/^it maps/, `${saved.file} maps it`) } : {});
      return ask(needs.map((n) => ({ ...n, steps: steps.get(n.key) ?? [], ...kept(n.key) })));
    }
    saveSubstitutions(saved.file, answers);
    return { runId, input, child, ...(pick.agent ? {} : { substitutionsFile: store.file }), ...(notes.length ? { notes } : {}) };
  } catch (e) {
    // A config, agent or model problem is the caller's, as is an agent that opens no session within the check's own
    // timeout; a failure writing the run folder (or a run that already exists) is not.
    if (e instanceof StartRefused || e instanceof FlowIssues || (e as NodeJS.ErrnoException).code || (e as { status?: number }).status || existsSync(join(runsDir, runId, "start.json"))) throw e;
    return badAgent((e as Error).message);
  }
}

/** The Start dialog's answers, each for a model this flow uses and an agent in the config. */
function answersOf(raw: unknown, steps: Map<string, string[]>, config: AgentConfig): Substitutions {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) badAgent('substitutions maps a flow model to an agent, such as { "acpRegistry_github_copilot/gpt-6.1-terra": "claude/opus" }.');
  const out: Substitutions = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!steps.has(key) || key === "default") badAgent(`substitutions: no step of this flow uses "${key}".`);
    const target = typeof value === "string" ? parseTarget(value) : undefined;
    if (!target || !Object.hasOwn(config, target.agent)) badAgent(`substitutions: "${key}" must map to an agent in the config (${Object.keys(config).join(", ")}), as "<agent>" or "<agent>/<model>".`);
    const problem = commandProblem(target!.agent, config[target!.agent]);
    if (problem) badAgent(`substitutions: "${key}" maps to ${target!.agent}, which cannot run here: ${problem}`);
    if (target!.model !== undefined && (!NAME.test(target!.model) || target!.model.length > 200)) badAgent(`substitutions: the model for "${key}" is a name such as opus, at most 200 characters, with no spaces, that does not start with "-".`);
    out[key] = target!;
  }
  return out;
}

/**
 * Refuses an answer for a model the start would not ask about: one the store does not map, that resolves to an agent
 * here, and that the agent opens a session on. Only that last case needs a session, opened as the start's check does.
 */
async function askedFor(flowId: string, library: Map<string, Flow>, config: AgentConfig, store: SubstitutionStore, answers: Substitutions, signal?: AbortSignal) {
  const asked = new Set([...substitutionAsks(flowId, library, config, store.map).map((a) => a.key), ...Object.keys(store.map)]);
  const native = Object.keys(answers).filter((k) => !asked.has(k));
  if (!native.length) return;
  const check = Object.fromEntries(
    native.flatMap((k) => {
      const at = k.indexOf("/");
      const resolved = resolveOne(config, { instanceId: k.slice(0, at), model: k.slice(at + 1) }, {}, store.map);
      return resolved ? [[k, resolved]] : [];
    }),
  );
  try {
    await checkModels(config, check, signal, undefined, { ...store, config });
  } catch (e) {
    if ((e as { needs?: Ask[] }).needs?.length) return;
    throw e;
  }
  badAgent(`substitutions: ${native.map((k) => `"${k}"`).join(", ")} already runs here as written, so there is nothing to answer.`);
}
