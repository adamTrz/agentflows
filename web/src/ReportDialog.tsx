import { useEffect, useRef, useState } from "react";
import type { Report, ReportKind, ReportPart } from "../../src/report.ts";
import { api } from "./api.ts";
import { ErrorNote } from "./ErrorNote.tsx";
import { copyReport, draftOf, draftReport, logsScrubNote, LOGS_PARAPHRASE, LOGS_PRIVATE, NOTHING_SENT, openOnGitHub, OWN_FLOW_NOTE, SEND_WARNING, browserOf, settleDraft, cutNotice, openedNote, CHECK_NAMES, PICK_KIND_AGAIN, WHAT_LIMIT, type ReportDraft } from "./report-popup.ts";
import { shown, type ShownError } from "./request-error.ts";

const browser = browserOf(navigator.clipboard, window, typeof ClipboardItem === "undefined" ? null : ClipboardItem);

/**
 * "Report a problem" (#338): the run's scrubbed report (serve builds it, SPEC.md 7.2), or with no run (`runId` null,
 * #339) the general one, which holds the kind, what happened, version and OS only. A checkbox per item, each shown as it
 * will be sent. Open on GitHub opens the pre-filled issue form in a new tab; nothing is sent from here.
 */
export function ReportDialog({ runId, onClose }: { runId: string | null; onClose: () => void }) {
  const [report, setReport] = useState<Report>();
  const [draft, setDraft] = useState<ReportDraft>();
  const [error, setError] = useState<ShownError | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const scrubbedWhat = useRef<string>("");
  useEffect(() => {
    api.report(runId).then(
      (r) => {
        setReport(r);
        setDraft(draftOf(r));
        scrubbedWhat.current = draftOf(r).what;
      },
      (e) => setError(shown(e)),
    );
  }, [runId]);
  const set = (change: Partial<ReportDraft>) => (setNote(null), setDraft((d) => d && { ...d, ...change }));
  const tick = (id: string, on: boolean) => set({ included: { ...draft!.included, [id]: on } });
  // What happened is the person's own text: serve scrubs it as it does the run's (a path, a token) once they leave the box.
  // Returns the draft with what happened as it will be sent, for the buttons, whose click is also the box's blur; a scrub
  // already on its way for the same text is reused.
  const needsScrub = (d: ReportDraft) => !!d.what.trim() && d.what !== scrubbedWhat.current;
  const pending = useRef<{ what: string; clean: Promise<ReportPart> } | null>(null);
  const scrubWhat = async (d: ReportDraft): Promise<ReportDraft> => {
    if (!needsScrub(d)) return d;
    if (pending.current?.what !== d.what) {
      const clean = api.report(runId, { kind: d.kind, what: d.what }).then((r) => r.parts.find((p) => p.id === "what")!);
      pending.current = { what: d.what, clean };
      clean.catch(() => pending.current?.clean === clean && (pending.current = null));
    }
    // Scrubbing can lengthen the text (a name becomes <project>); serve keeps WHAT_LIMIT characters after it and flags the cut.
    const settled = settleDraft(d, await pending.current!.clean);
    scrubbedWhat.current = settled.what;
    const notice = cutNotice(settled);
    if (notice) setNote(notice);
    setError(null);
    setDraft((now) => (now && now.what === d.what ? { ...now, what: settled.what, whatCut: settled.whatCut, whatScrubbed: settled.whatScrubbed } : now));
    return settled;
  };
  const now = report && draft ? draftReport(report, draft) : null;
  const logs = report?.parts.find((p) => p.id === "logs");
  return (
    <div className="dialog-backdrop" onClick={onClose}>
      <div className="dialog report-dialog" role="dialog" aria-label="Report a problem" onClick={(e) => e.stopPropagation()}>
        <h2>Report a problem</h2>
        {/* Shown from the first moment, while the report loads and when it can't: the person reads them before anything. */}
        <p className="start-warning small" role="alert">
          {SEND_WARNING}
        </p>
        <p className="small">{NOTHING_SENT}</p>
        <p className="small">{CHECK_NAMES}</p>
        {!report && !error && <p className="muted small">{runId ? "Reading the run…" : "Reading the version…"}</p>}
        {report && draft && now && (
          <>
            {report.shipped === false && (
              <p className="small" role="note">
                {OWN_FLOW_NOTE}
              </p>
            )}
            <label className="field">
              <span className="field-label">Kind</span>
              <select value={draft.kind} onChange={(e) => set({ kind: e.target.value as ReportKind })}>
                {report.kinds.map((k) => (
                  <option key={k} value={k}>
                    {k}
                  </option>
                ))}
              </select>
              <span className="field-hint">{PICK_KIND_AGAIN}</span>
            </label>
            <label className="field">
              <span className="field-label">What happened</span>
              <textarea rows={4} value={draft.what} placeholder="What you did, what you expected, and what happened instead" onChange={(e) => set({ what: e.target.value, whatCut: false })} maxLength={WHAT_LIMIT} onBlur={() => draft && scrubWhat(draft).catch((e) => setError(shown(e)))} />
            </label>
            <fieldset className="report-items">
              <legend className="field-label">Sent with the report</legend>
              {report.parts
                .filter((p) => p.id !== "kind" && p.id !== "what" && p.id !== "logs")
                .map((p) => (
                  <label key={p.id} className="report-item">
                    <input type="checkbox" checked={draft.included[p.id] ?? p.included} onChange={(e) => tick(p.id, e.target.checked)} />
                    <span>
                      <span className="small muted">{p.label}</span>
                      <code className="report-text">{p.text}</code>
                    </span>
                  </label>
                ))}
              {logs && (
                <div className="report-logs">
                  <label className="report-item">
                    <input type="checkbox" checked={!!draft.included.logs} onChange={(e) => tick("logs", e.target.checked)} />
                    <span>
                      <span className="small muted">{logs.label}</span>
                      {!draft.included.logs && <span className="small"> {LOGS_PRIVATE}</span>}
                    </span>
                  </label>
                  <p className="small start-warning">{LOGS_PARAPHRASE}</p>
                  {draft.included.logs && (
                    <label className="field">
                      <textarea className="mono" rows={12} aria-label="Logs as they will be sent" value={draft.logs} onChange={(e) => set({ logs: e.target.value })} />
                      <span className="field-hint">Scrubbed: {logsScrubNote(report)}. What you leave in this box is what gets sent.</span>
                    </label>
                  )}
                </div>
              )}
            </fieldset>
            {now.logsLeftOut && <p className="small muted">The logs don't fit in the link: Open on GitHub copies them to your clipboard to paste on GitHub.</p>}
          </>
        )}
        {note && (
          <p className="small" role="status">
            {note}
          </p>
        )}
        {error && <ErrorNote error={error} />}
        <div className="dialog-buttons">
          <button className="ghost" onClick={onClose}>
            Close
          </button>
          <button
            className="ghost"
            disabled={!now}
            onClick={async () => {
              if (!report || !draft) return;
              try {
                setNote(await copyReport(report, draft, browser.copy, needsScrub(draft) ? scrubWhat : undefined));
                setError(null);
              } catch (e) {
                setError(shown(e));
              }
            }}
          >
            Copy report
          </button>
          <button
            className="primary"
            disabled={!now || !draft?.what.trim()}
            title={draft?.what.trim() ? "Opens GitHub's issue form, filled in, in a new tab" : "Say what happened first"}
            onClick={async () => {
              if (!report || !draft) return;
              try {
                // Settle only when what happened still needs scrubbing: a settled draft lets the logs be copied as text, at once.
                const done = await openOnGitHub(report, draft, browser, needsScrub(draft) ? scrubWhat : undefined);
                setNote(openedNote(done));
                setError(null);
              } catch (e) {
                setError(shown(e));
              }
            }}
          >
            Open on GitHub
          </button>
        </div>
      </div>
    </div>
  );
}

/** The general Report a problem entry (#339), for the app's pages other than a run's: the editor, the flow list, usage. */
export function ReportEntry() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button className="ghost" onClick={() => setOpen(true)}>
        Report a problem
      </button>
      {open && <ReportDialog runId={null} onClose={() => setOpen(false)} />}
    </>
  );
}
