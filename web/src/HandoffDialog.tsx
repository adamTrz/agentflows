import { useEffect, useState } from "react";
import type { HandoffTarget } from "../../src/handoff.ts";
import { api } from "./api.ts";
import { ErrorNote } from "./ErrorNote.tsx";
import { APP_NAMES, escapeBrief, LAST_TARGET_KEY, preselect, type HandoffNote, type HandoffPreview } from "./handoff.ts";
import { shown, type ShownError } from "./request-error.ts";
import { ORIGIN_NAMES, preferredTargets } from "../../src/model/brief.ts";
import { visible } from "../../src/model/trust.ts";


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
export function HandoffDialog({ runId, onClose, onSent }: { runId: string; onClose: () => void; onSent: (note: HandoffNote) => void }) {
  const [preview, setPreview] = useState<HandoffPreview>();
  const [target, setTarget] = useState<HandoffTarget | null>(null);
  const [brief, setBrief] = useState("");
  const [error, setError] = useState<ShownError | null>(null);
  const [sending, setSending] = useState(false);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    api.handoffPreview(runId).then(
      (p) => {
        setPreview(p);
        setBrief(p.brief);
        setTarget(preselect(p.targets, preferredTargets(p.origin, p.startedFrom), lastTarget()));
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
            {preview.resume && preview.origin && (
              // Only shown and copied: Flows never runs it, and never sends into that conversation (#303). The command is
              // built only from a plain-token session id, and written out again here like any text from a run's files.
              <div className="field" role="group" aria-label="Back to the conversation">
                <span className="field-label">Back to the {ORIGIN_NAMES[preview.origin.app]} conversation</span>
                <div className="resume">
                  <code className="mono small">{visible(preview.resume)}</code>
                  <button
                    className="small"
                    onClick={() => {
                      const failed = () => setError({ message: "Could not copy; select the command instead." });
                      // No clipboard API (a page not served from localhost or https): say so rather than do nothing.
                      if (!navigator.clipboard) return failed();
                      navigator.clipboard.writeText(visible(preview.resume!)).then(() => (setCopied(true), setTimeout(() => setCopied(false), 1500)), failed);
                    }}
                  >
                    {copied ? "Copied" : "Copy"}
                  </button>
                </div>
                <span className="field-hint">The run came from this conversation. Run the command to reopen it, then paste the brief there.</span>
              </div>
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
                onSent({ text: sent.warning ? `${told} Warning: ${sent.warning}` : told, at: sent.handoff?.at ?? null });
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
