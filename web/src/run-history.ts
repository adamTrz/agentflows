// The run view's right pane (#330): the summary card at the top and the History list under it, newest first.
// Plain logic with no React, so the tests read it without a browser.
import { attemptOf, isLaunchStep, isPermissionStep, nodeIdOfStep, type Flow } from "../../src/model/flow.ts";
import { isActiveRun, isOpenRun, type HandoffEntry, type RunStep, type RunView } from "../../src/model/run.ts";
import type { NeedsYouIn } from "../../src/runs/open-runs.ts";
import { APP_NAMES } from "./handoff.ts";

/** A Human step's question that is still open. */
export const isOpenAsk = (s: Pick<RunStep, "kind" | "status">) => s.kind === "ask" && s.status === "running";

/** The History entry a canvas click opens: the ending's for the end node the run ended at, else the step's. */
export const entryKeyOf = (nodeId: string, detail: Pick<RunView, "run">) =>
  (detail.run.result as { ending?: unknown } | null)?.ending === nodeId && !isOpenRun(detail.run.status) ? "end" : stepKey(nodeId);

/** One entry in History. A step's key is its node, so every run of a step that ran more than once shares one entry. */
export type HistoryItem =
  | { kind: "handoff"; key: string; at: string; handoff: HandoffEntry; app: string; newest: boolean }
  | { kind: "end"; key: "end"; at: string; ending: string }
  | { kind: "step"; key: string; at: string; nodeId: string; runs: RunStep[] }
  | { kind: "start"; key: "start"; at: string };

export const stepKey = (nodeId: string) => `step:${nodeId}`;
export const handoffKey = (h: HandoffEntry, i: number) => `handoff:${i}:${h.at}`;

const time = (iso: string | null | undefined) => (iso ? Date.parse(iso) || 0 : 0);

/**
 * History, newest first: the hand-offs, the ending, one entry per step that ran (placed by its latest run), and the
 * start. End nodes are left out of the steps, since the ending entry stands for them. Steps of nodes the flow no longer
 * has, and T3's launch bookkeeping, are left out too.
 */
export function historyItems(flow: Flow, detail: Pick<RunView, "run" | "steps" | "handoffs">): HistoryItem[] {
  const byNode = new Map<string, RunStep[]>();
  for (const s of detail.steps) {
    if (isLaunchStep(s.name)) continue;
    const id = nodeIdOfStep(s.name);
    const node = flow.nodes.find((n) => n.id === id);
    if (!node || node.kind === "end") continue;
    byNode.set(id, [...(byNode.get(id) ?? []), s]);
  }
  const steps: HistoryItem[] = [...byNode].map(([nodeId, runs]) => ({ kind: "step", key: stepKey(nodeId), nodeId, runs, at: runs[runs.length - 1].startedAt }));
  const result = detail.run.result as { ending?: unknown } | null;
  const endingId = typeof result?.ending === "string" ? result.ending : null;
  const ending: HistoryItem[] = endingId && !isOpenRun(detail.run.status)
    ? [{ kind: "end", key: "end", ending: flow.nodes.find((n) => n.id === endingId)?.name ?? endingId, at: detail.run.endedAt ?? detail.run.updatedAt }]
    : [];
  const handoffs = detail.handoffs ?? [];
  const handed: HistoryItem[] = handoffs.map((h, i) => ({ kind: "handoff", key: handoffKey(h, i), at: h.at, handoff: h, app: APP_NAMES[h.target] ?? h.target, newest: i === handoffs.length - 1 }));
  // Newest first; on a tie a hand-off goes above the ending, and the ending above the step that reached it.
  const rank = { handoff: 0, end: 1, step: 2, start: 3 };
  const sorted = [...handed, ...ending, ...steps].map((item, i) => ({ item, i })).sort((a, b) => time(b.item.at) - time(a.item.at) || rank[a.item.kind] - rank[b.item.kind] || b.i - a.i);
  return [...sorted.map((s) => s.item), { kind: "start", key: "start", at: detail.run.startedAt }];
}

/** The runs of a step entry that count as runs: a permission question or a retried attempt belongs to the run it was part of. */
export function visitsOf(runs: RunStep[]): RunStep[][] {
  const visits = new Map<string, RunStep[]>();
  for (const s of runs) {
    const visit = attemptOf(s.name).step;
    visits.set(visit, [...(visits.get(visit) ?? []), s]);
  }
  return [...visits.values()];
}

/** The entry a step row reads its status, exit and time from: the last attempt, not a permission question journaled after it. */
export const lastAttempt = (runs: RunStep[]): RunStep => runs.findLast((s) => !isPermissionStep(s.name)) ?? runs[runs.length - 1];

/** Which entries start open: on an open run the step that waits on you (or else the one running); on an ended run the newest hand-off. */
export function openAtFirst(items: HistoryItem[], detail: Pick<RunView, "run">): string[] {
  const steps = items.filter((i): i is Extract<HistoryItem, { kind: "step" }> => i.kind === "step");
  if (isOpenRun(detail.run.status)) {
    const waiting = steps.find((i) => i.runs.some(isOpenAsk)) ?? steps.find((i) => i.runs.some((s) => s.status === "running"));
    return waiting ? [waiting.key] : [];
  }
  const handoff = items.find((i) => i.kind === "handoff" && i.newest);
  return handoff ? [handoff.key] : [];
}

export type Summary = { tone: "good" | "wait" | "busy" | "bad" | "neutral"; kicker: string; headline: string };

/**
 * The summary card's tone, its small line (the state) and its big line: the ending, the question, the running step, why it
 * was paused, or why it stopped. A paused run is red: the runner pauses a run only when it fails (the runner died, or the
 * host's agent exited), and it waits for someone to resume it.
 */
export function runSummary(flow: Flow, detail: Pick<RunView, "run" | "steps"> & { needsYouIn?: NeedsYouIn | null }): Summary {
  const { run } = detail;
  const name = (s: RunStep) => flow.nodes.find((n) => n.id === nodeIdOfStep(s.name))?.name ?? s.name;
  const live = detail.steps.filter((s) => s.status === "running" && !isLaunchStep(s.name));
  const ending = (run.result as { ending?: unknown } | null)?.ending;
  if (run.status === "completed" && typeof ending === "string") return { tone: "good", kicker: "Ended", headline: flow.nodes.find((n) => n.id === ending)?.name ?? ending };
  if (run.status === "completed") return { tone: "good", kicker: "Ended", headline: "Completed" };
  const ask = live.find(isOpenAsk);
  if (run.status === "waiting" && ask) return { tone: "wait", kicker: "Needs you", headline: name(ask) };
  // A child run's question leaves this run running (#480).
  const via = detail.needsYouIn?.via;
  if (isActiveRun(run.status) && via) return { tone: "wait", kicker: "Needs you", headline: flow.nodes.find((n) => n.id === nodeIdOfStep(via.step))?.name ?? via.step };
  if (run.status === "running" || run.status === "waiting") return { tone: "busy", kicker: "Running", headline: live.length ? live.map(name).join(", ") : "Starting" };
  if (run.status === "paused") return { tone: "bad", kicker: "Paused", headline: live.length ? live.map(name).join(", ") : "Paused" };
  const kicker = run.status === "cancelled" ? "Cancelled" : "Stopped";
  return { tone: run.status === "cancelled" ? "neutral" : "bad", kicker, headline: run.detail?.split("\n")[0] ?? kicker };
}

/** A time in History: the day and the minute, in the reader's locale. */
export const when = (iso: string) => new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });

/**
 * How far to scroll the pane so an entry sits a third of the way down it. Only the pane scrolls, never the page, so the
 * canvas stays where it was (#330). Takes the pane's and the entry's boxes as the browser measures them.
 */
export const paneScrollTop = (pane: { top: number; scrollTop: number; clientHeight: number }, entryTop: number) => Math.max(0, entryTop - pane.top + pane.scrollTop - pane.clientHeight / 3);
