import { useEffect, useState } from "react";
import type { Flow } from "../../src/model/flow.ts";
import { isOpenRun, type RunStatus } from "../../src/model/run.ts";
import { api } from "./api.ts";
import { ErrorNote } from "./ErrorNote.tsx";
import { shown, type ShownError } from "./request-error.ts";
import { scorecard, type Fact, type ServedFacts } from "./scorecard.ts";

/**
 * The run's scorecard (#438), at the top of its pane: how it ended, then its loops, failed attempts, correction prompts,
 * rejects, permission questions, time, tokens and models, each linked to its step's node. Read once the run has stopped
 * moving (ended, or paused on a failure) and again only when it stops again, never on each update while it runs.
 */
export function Scorecard({ flow, runId, status, changedAt, onSelect }: { flow: Flow; runId: string; status: RunStatus; changedAt: string; onSelect: (node: string) => void }) {
  // A paused run failed and waits for a resume: its facts are worth reading now; a resume makes it running again.
  const moving = isOpenRun(status) && status !== "paused";
  const [facts, setFacts] = useState<{ key: string; served: ServedFacts } | { key: string; error: ShownError } | null>(null);
  // A resumed run that pauses again keeps its status, so the key also takes when the run last changed; a stopped run
  // doesn't change, so this reads once per stop. `tries` reads again after a failed read.
  const [tries, setTries] = useState(0);
  const key = `${runId}:${status}:${changedAt}:${tries}`;
  useEffect(() => {
    if (moving) return;
    let live = true;
    api.facts(runId).then(
      (served) => live && setFacts({ key, served }),
      (e) => live && setFacts({ key, error: shown(e) }),
    );
    return () => void (live = false);
  }, [key, moving]);

  if (moving)
    return (
      <p className="muted small scorecard-later" aria-label="Scorecard">
        Scorecard appears when the run ends.
      </p>
    );
  const current = facts?.key === key ? facts : null;
  const link = (f: Fact) =>
    f.node ? (
      <button className="link" title="Show this step" onClick={() => onSelect(f.node!)}>
        {f.text}
      </button>
    ) : (
      f.text
    );
  return (
    <section className="scorecard" aria-label="Scorecard">
      <h3>Scorecard</h3>
      {!current && <p className="muted small">Reading the run's facts…</p>}
      {current && "error" in current && (
        <>
          <ErrorNote className="muted small" error={current.error}>
            Can't read this run's facts:
          </ErrorNote>
          <button className="link small" onClick={() => setTries((n) => n + 1)}>
            Try again
          </button>
        </>
      )}
      {current &&
        "served" in current &&
        (() => {
          const card = scorecard(flow, current.served);
          return (
            <>
              <div className={`scorecard-ending tone-${card.ending.tone}`}>{link(card.ending)}</div>
              <div className="small">{card.summary}</div>
              {card.notRecorded && <div className="muted small">{card.notRecorded}</div>}
              <details open className="scorecard-details">
                <summary className="small">Details</summary>
                <dl className="facts">
                  {card.rows.map((r) => (
                    <div key={r.label} className="scorecard-row">
                      <dt>{r.label}</dt>
                      <dd>
                        <ul>
                          {r.facts.map((f, i) => (
                            <li key={i}>{link(f)}</li>
                          ))}
                        </ul>
                      </dd>
                    </div>
                  ))}
                </dl>
              </details>
            </>
          );
        })()}
    </section>
  );
}
