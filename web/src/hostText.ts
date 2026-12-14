// Text that names T3 only when T3 is configured (its CLI is set), so the page reads as a standalone tool without it (#76).
// Runs whose source is "t3" keep their T3 labels: those runs really are on T3.
import type { NodeKind } from "../../src/model/flow.ts";
import type { RunSource } from "../../src/model/run.ts";
import { defaultMode, type EngineSettings } from "./engine.ts";

type HostSettings = EngineSettings & { t3Detail: string };

/** The header's status: T3's state when its CLI is set, else the engine new runs start on. */
export function hostStatus(s: HostSettings | null): string {
  if (!s) return "";
  if (s.t3Cli) return s.t3 ? `T3 workflows: ${s.t3Detail}` : `T3 not connected: ${s.t3Detail}`;
  return defaultMode(s) === "sim" ? "Runs use the simulator" : "Runs use the Flows runner";
}

const ENGINE_TONE: Record<RunSource, "success" | "info"> = { t3: "success", runner: "success", sim: "info" };

/** The colour of the header status chip's dot; the text from hostStatus says the same. T3 set but not answering warns; else the engine new runs start on picks it. */
export function hostTone(s: HostSettings | null): "success" | "warning" | "info" | null {
  if (!s) return null;
  if (s.t3Cli && !s.t3) return "warning";
  return ENGINE_TONE[defaultMode(s)];
}

/** The Start dialog's engine choices, in order. T3 is offered only when its CLI is set, and disabled while it does not answer. */
export function startModes(s: HostSettings | null): { mode: RunSource; label: string; title?: string; disabled: boolean }[] {
  return [
    ...(s?.t3Cli ? [{ mode: "t3" as const, label: `Run in T3${s.t3 ? "" : " (not connected)"}`, title: s.t3Detail, disabled: !s.t3 }] : []),
    { mode: "runner", label: "Run on the Flows runner", title: s?.t3Cli ? "Real agents over ACP, without T3" : "Real agents over ACP", disabled: !!s?.agentsError },
    { mode: "sim", label: "Simulate (scripted agents, real commands)", disabled: false },
  ];
}

export const KIND_HINT: Record<NodeKind, string> = {
  agent: "An agent works in its own session and picks an exit",
  human: "A person approves or decides",
  command: "A shell command; exit code picks pass or fail",
  condition: "Routes by visit count or message text; bounds loops",
  join: "Waits for every incoming branch",
  subflow: "Runs another flow; its endings are the exits",
  end: "A named ending of the flow",
};

/** A block's one-line hint on the palette and in the inspector. */
export const kindHint = (kind: NodeKind, t3Cli: boolean): string => (kind === "agent" && t3Cli ? "An agent works in a T3 thread and picks an exit" : KIND_HINT[kind]);

/** The agent inspector's word for a step's conversation: T3 calls it a thread, the runner's agents a session. */
export type ThreadWord = "thread" | "session";
export const threadWord = (t3Cli: boolean): ThreadWord => (t3Cli ? "thread" : "session");

/** A run's word for a step's conversation, from the run's source: only T3 runs have threads (#104). */
export const runThreadWord = (source: RunSource): ThreadWord => (source === "t3" ? "thread" : "session");

/** The canvas block's word: in the run view it follows the run's source, as the inspector does; the editor, with no run, follows the host (#104). */
export const blockThreadWord = (t3Cli: boolean, source?: RunSource): ThreadWord => (source ? runThreadWord(source) : threadWord(t3Cli));

/** The inspector's hints for a step's id and a command's timeout. */
export const idHint = (t3Cli: boolean) => (t3Cli ? "Step name in T3; renaming rewires edges" : "Step name; renaming rewires edges");
export const timeoutHint = (t3Cli: boolean) => (t3Cli ? 'e.g. "10 minutes"; runner only (T3 stops at 30 minutes); ends in "fail"' : 'e.g. "10 minutes"; ends in "fail"');

/** The agent inspector's hints for a step's retries and retry delay; T3 and the Flows runner both run them (#210). */
export const retriesHint = (max: number) => `More attempts after a failed one, up to ${max}`;
export const retryDelayHint = () => 'Wait between attempts, e.g. "30 seconds"';

/**
 * The Usage page's notes on where usage comes from and what each engine reports. `t3Missing` says why T3's runs aren't
 * counted: with a T3 CLI, its database can't be read; without one, T3 is on this machine (`t3Found`) but serve wasn't
 * started for it. With no T3 here at all, no note names T3.
 */
export function usageNotes(t3Cli: boolean, t3Found = false): { empty: string; about: string; t3Missing: string } {
  if (t3Cli)
    return {
      t3Missing: "T3 runs are missing: serve can't read T3's database, so only runs on the Flows runner are counted.",
      empty: "No usage yet: it comes from T3's own records and from runs on the Flows runner with real agents.",
      about:
        "T3 runs and runs on the Flows runner with real agents (not simulated ones), subflows counted in the run that started them. On T3, Claude reports tokens but not context size and Copilot reports context size but not tokens. On the runner, every agent reports tokens and only Claude reports cost (the others show unknown); context size is not read yet. Tokens in counts every request of a turn, cached ones included.",
    };
  return {
    t3Missing: t3Found ? "T3 runs aren't counted: T3 is on this machine, but serve was started without AGENTFLOWS_T3_CLI. To count them, start serve again with AGENTFLOWS_T3_CLI set to the t3 command." : "",
    empty: "No usage yet: it comes from runs on the Flows runner with real agents.",
    about:
      "Runs on the Flows runner with real agents (not simulated ones), subflows counted in the run that started them. Every agent reports tokens and only Claude reports cost (the others show unknown); context size is not read yet. Tokens in counts every request of a turn, cached ones included.",
  };
}
