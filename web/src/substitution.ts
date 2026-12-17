// The Start dialog's substitution question (SPEC 6) and what a run shows of the substitutions it used.
import { NOT_REPORTED, type RunStep, type RunView, type StepRan } from "../../src/model/run.ts";
import type { Ask } from "../../src/runner/agents.ts";

/** What the start route answers with (409) when a step cannot run here as written. */
export type Question = { file: string; asks: Ask[]; agents: { id: string; problem: string | null }[] };

/** A person's pick per asked model: an agent id and an optional model; unanswered ones are left out. */
export type Picks = Record<string, { agent: string; model: string }>;

/** The `substitutions` body of the next start: `"<agent>"` or `"<agent>/<model>"` per asked model. */
export const substitutionsBody = (question: Question, picks: Picks): Record<string, string> =>
  Object.fromEntries(
    question.asks.flatMap(({ key }) => {
      const p = picks[key];
      return p?.agent ? [[key, p.model.trim() ? `${p.agent}/${p.model.trim()}` : p.agent]] : [];
    }),
  );

/** Each asked model opens on its saved answer when the store has one, else on the first agent that can run here. */
export const firstPicks = (question: Question): Picks => {
  const ready = question.agents.find((a) => !a.problem)?.id ?? "";
  return Object.fromEntries(
    question.asks.map((a) => {
      const at = a.saved?.indexOf("/") ?? -1;
      return [a.key, a.saved ? { agent: at < 0 ? a.saved : a.saved.slice(0, at), model: at < 0 ? "" : a.saved.slice(at + 1) } : { agent: ready, model: "" }];
    }),
  );
};

/** Each flow model of a run and what it ran on, marked when a substitution put it there (start.json's `by`, or a step's `ran`). */
export function modelRows(models: NonNullable<RunView["models"]>, steps: Pick<RunStep, "ran">[]) {
  const ran = new Map(steps.flatMap((s) => (s.ran?.substitution ? [[s.ran.substitution.from, s.ran.substitution.to] as const] : [])));
  return Object.entries(models).map(([key, r]) => ({ key, agent: r.agent, model: r.model ?? null, substituted: r.by === "substitution" || ran.has(key), fallback: r.fallback ?? null }));
}

/** One line on what an agent step ran on, naming a substitution and any dropped option; null before its session opens. */
export function ranLine(ran: StepRan | undefined): string | null {
  if (!ran) return null;
  const model = ran.reported && ran.reported !== NOT_REPORTED ? ran.reported : (ran.requested ?? "its default model");
  const sub = `${ran.substitution ? `, substituted for ${ran.substitution.from}` : ""}${ran.fallback ? `, fell back from ${ran.fallback}` : ""}`;
  const dropped = ran.dropped?.length ? `; dropped ${ran.dropped.map((d) => `${d.id}=${d.value} (${d.why})`).join(", ")}` : "";
  return `ran on ${ran.agent} (${model})${sub}${dropped}`;
}
