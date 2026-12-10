// The Start dialog's parts for a run on the Flows runner, the substitution question, and the skill notes (runner and T3).
import { useEffect, useState } from "react";
import type { Issue } from "../../src/model/validate.ts";
import { api } from "./api.ts";
import type { Picks, Question } from "./substitution.ts";

/** One row per flow model this machine cannot run as written: which agent, and optionally which model, to run it on. */
export function SubstitutionQuestion({ question, picks, onPicks }: { question: Question; picks: Picks; onPicks: (p: Picks) => void }) {
  return (
    <div role="group" aria-label="Run these steps on">
      <p className="small">
        Some steps cannot run here as written. Pick what to run them on; the answer is saved in <code>{question.file}</code> and used for every flow.
      </p>
      {question.asks.map((a) => {
        const pick = picks[a.key] ?? { agent: "", model: "" };
        return (
          <div className="field" key={a.key}>
            <span className="field-label">
              <code>{a.key}</code>
              {a.steps.length ? ` (${a.steps.join(", ")})` : ""}
            </span>
            <span className="field-hint">Because {a.why}.</span>
            <div className="pair">
              <select aria-label={`Agent for ${a.key}`} value={pick.agent} onChange={(e) => onPicks({ ...picks, [a.key]: { ...pick, agent: e.target.value } })}>
                <option value="">Choose an agent</option>
                {question.agents.map((g) => (
                  <option key={g.id} value={g.id} disabled={!!g.problem} title={g.problem ?? undefined}>
                    {g.id}
                    {g.problem ? " (not available here)" : ""}
                  </option>
                ))}
              </select>
              <input
                className="mono"
                aria-label={`Model for ${a.key}`}
                placeholder="its default model"
                value={pick.model}
                onChange={(e) => onPicks({ ...picks, [a.key]: { ...pick, model: e.target.value } })}
              />
            </div>
          </div>
        );
      })}
    </div>
  );
}

/**
 * Non-blocking notes for a start: each declared skill a step's agent lacks (#45), and on the runner a prompt naming a
 * skill the step's agent lacks (decision 9).
 */
export function SkillNotes({ flowId, mode, agent, project, refresh }: { flowId: string; mode: "runner" | "t3"; agent: string; project: string | null; refresh: unknown }) {
  const [notes, setNotes] = useState<Issue[]>([]);
  useEffect(() => {
    let live = true;
    // Waits for typing in the project field to stop.
    const timer = setTimeout(
      () =>
        api.runnerNotes(flowId, { mode, ...(agent ? { agent } : {}), ...(project ? { project } : {}) }).then(
          (r) => live && setNotes(r.notes),
          () => live && setNotes([]),
        ),
      300,
    );
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [flowId, mode, agent, project, refresh]);
  if (!notes.length) return null;
  return (
    <ul className="issues notes small" aria-label="Readiness notes">
      {notes.map((n) => (
        <li key={`${n.path} ${n.message}`}>{n.message}</li>
      ))}
    </ul>
  );
}
