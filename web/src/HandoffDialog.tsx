import { useEffect, useState } from "react";
import type { HandoffEntry } from "../../src/model/run.ts";
import type { HandoffTarget } from "../../src/handoff.ts";
import { api } from "./api.ts";
import { ErrorNote } from "./ErrorNote.tsx";
import { APP_NAMES, escapeBrief, LAST_TARGET_KEY, preselect, type HandoffPreview } from "./handoff.ts";
import { shown, type ShownError } from "./request-error.ts";


const lastTarget = () => {
  try {
    return localStorage.getItem(LAST_TARGET_KEY);
  } catch {
    return null;
  }
};
const rememberTarget = (target: HandoffTarget) => {
  try {
    localStorage.setItem(LAST_TARGET_KEY, target);
  } catch {}
};

/**
 * "Continue in <App>" (#303): the brief as editable text, the apps (one that can't work here greyed out with why), and
 * what confirming does. Confirming is the approval; serve then opens the app and records the hand-off.
 */
export function HandoffDialog({ runId, onClose, onSent }: { runId: string; onClose: () => void; onSent: (note: string) => void }) {
  const [preview, setPreview] = useState<HandoffPreview>();
  const [target, setTarget] = useState<HandoffTarget | null>(null);
  const [brief, setBrief] = useState("");
  const [error, setError] = useState<ShownError | null>(null);
  const [sending, setSending] = useState(false);
  useEffect(() => {
    api.handoffPreview(runId).then(
      (p) => {
        setPreview(p);
        setBrief(p.brief);
        setTarget(preselect(p.targets, p.startedFrom, lastTarget()));
      },
      (e) => setError(shown(e)),
    );
  }, [runId]);
  const app = target ? APP_NAMES[target] : "another app";
  const tooLong = target === "claude" && !!preview && brief.length > preview.claudeLimit;
  return (
    <div className="dialog-backdrop" onClick={onClose}>
      <div className="dialog" role="dialog" aria-label={`Continue in ${app}`} onClick={(e) => e.stopPropagation()}>
        <h2>Continue in {app}</h2>
        {!preview && !error && <p className="muted small">Reading the run…</p>}
        {preview && (
          <>
            <div className="mode" role="radiogroup" aria-label="App">
              {preview.targets.map((t) => (
                <label key={t.target} title={t.reason}>
                  <input type="radio" checked={target === t.target} disabled={!t.available} onChange={() => setTarget(t.target)} /> {t.app}
                  {!t.available && <span className="muted small"> ({t.reason})</span>}
                </label>
              ))}
            </div>
            {preview.warnings.length > 0 && (
              <ul className="start-warning small" aria-label="Warnings">
                {preview.warnings.map((w) => (
                  <li key={w}>{w}</li>
                ))}
              </ul>
            )}
            <label className="field">
              <span className="field-label">Brief</span>
              {/* Typed or pasted control and text-reordering characters are written out, so the box shows exactly what is sent. */}
              <textarea className="mono" rows={14} value={brief} onChange={(e) => setBrief(escapeBrief(e.target.value))} />
              <span className="field-hint">
                Opens on <code>{preview.project}</code>. {tooLong ? `Claude takes at most ${preview.claudeLimit} characters; this brief has ${brief.length}.` : ""}
              </span>
            </label>
            {target && (
              <p className="small" role="note">
                {preview.disclaimers[target]}
              </p>
            )}
          </>
        )}
        {error && <ErrorNote error={error} />}
        <div className="dialog-buttons">
          <button className="ghost" onClick={onClose}>
            Cancel
          </button>
          <button
            className="primary"
            disabled={!preview || !target || !brief.trim() || tooLong || sending}
            onClick={async () => {
              if (!target) return;
              setSending(true);
              try {
                const sent = await api.handoff(runId, target, brief);
                rememberTarget(target);
                const note = sent.clipboard ? `Opened ${APP_NAMES[target]}. The brief is on the clipboard: paste it into the new conversation and send it.` : `Opened ${APP_NAMES[target]} with the brief drafted in a new conversation; send it there.`;
                const told = sent.notice ? `${note} ${sent.notice}` : note;
                onSent(sent.warning ? `${told} Warning: ${sent.warning}` : told);
              } catch (e) {
                setError(shown(e));
                setSending(false);
              }
            }}
          >
            {sending ? "Opening…" : `Continue in ${app}`}
          </button>
        </div>
      </div>
    </div>
  );
}

/** The run's hand-offs, newest last; a thread id shows when the app reported one. */
export function Handoffs({ handoffs, problem }: { handoffs: HandoffEntry[]; problem?: string | null }) {
  if (!handoffs.length && !problem) return null;
  return (
    <span className="muted small" aria-label="Hand-offs">
      {problem && <span className="start-warning">Hand-offs not listed: {problem}{handoffs.length ? " · " : ""}</span>}
      {handoffs.map((h, i) => (
        <span key={`${h.at}-${i}`} title={h.threadId ? `Thread ${h.threadId}` : "The app reported no thread id"}>
          {i ? " · " : ""}Continued in {APP_NAMES[h.target]} {new Date(h.at).toLocaleString()}
          {h.threadId ? ` (thread ${h.threadId})` : ""}
        </span>
      ))}
    </span>
  );
}
