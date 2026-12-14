import { useState } from "react";
import type { FlowSource } from "../../src/model/flow.ts";
import { api, type FlowLibrary } from "./api.ts";
import { ErrorNote } from "./ErrorNote.tsx";
import { cleanFlowId } from "./new-flow.ts";
import { shown, type ShownError } from "./request-error.ts";
import { download, shareIdHint, shareNotes, skillOffer, suggestCopyId, type SkillShare } from "./share.ts";

/** The personal-only skills of a copy or export, and the button that copies them into the repo: the yes (#432). */
function SkillsOffer({ flowId, share, personalSubflows, onBusy }: { flowId: string; share: SkillShare; personalSubflows: string[]; onBusy: (busy: boolean) => void }) {
  const offer = skillOffer(share);
  const [copied, setCopied] = useState<{ copied: string[]; skipped: string[] } | null>(null);
  const [error, setError] = useState<ShownError | null>(null);
  const [busy, setBusy] = useState(false);
  const pending = (on: boolean) => (setBusy(on), onBusy(on));
  return (
    <>
      {shareNotes(share, personalSubflows).map((n) => (
        <p key={n} className="start-warning small" role="note">
          {n}
        </p>
      ))}
      {offer && (
        <div className="small" role="note">
          <p>{offer.text}</p>
          {copied ? (
            <p>
              Copied {copied.copied.map((c) => <code key={c}>{c}</code>)}; commit {copied.copied.length > 1 ? "them" : "it"}.
              {copied.skipped.length > 0 && ` Left out (a dot-file, a link, not text, or too big): ${copied.skipped.join(", ")}.`}
            </p>
          ) : (
            offer.button && (
              <button
                disabled={busy}
                onClick={() => {
                  pending(true);
                  api
                    .skillsToRepo(flowId, share.personalOnly.map((s) => s.skill))
                    .then(setCopied, (e) => setError(shown(e)))
                    .finally(() => pending(false));
                }}
              >
                {offer.button}
              </button>
            )
          )}
        </div>
      )}
      {error && <ErrorNote error={error} />}
    </>
  );
}

/**
 * Share a flow (#432): copy it into the picked project under a new id, with its sim script, or export it to one file.
 * Both list the declared skills only you have, and copy them into the repo's skill folder on a click.
 */
export function ShareDialog({ id, source, dirty, project, lib, onClose, onCopied }: { id: string; source: FlowSource | undefined; dirty: boolean; project: string | null; lib: FlowLibrary; onClose: () => void; onCopied: (id: string) => void }) {
  const [as, setAs] = useState(() => suggestCopyId(id, lib));
  const [copied, setCopied] = useState<Awaited<ReturnType<typeof api.copyToProject>> | null>(null);
  const [exported, setExported] = useState<Awaited<ReturnType<typeof api.exportFlow>> | null>(null);
  const [error, setError] = useState<ShownError | null>(null);
  const [busy, setBusy] = useState(false);
  // Requests in flight (a copy, an export, a skills copy): the backdrop doesn't close the dialog meanwhile.
  const [inFlight, setInFlight] = useState(0);
  const track = (on: boolean) => setInFlight((n) => n + (on ? 1 : -1));
  const hint = shareIdHint(as, lib);
  const name = project?.split("/").pop();
  const canCopy = !!project && source !== "project";
  return (
    <div className="dialog-backdrop" onClick={busy || inFlight ? undefined : onClose}>
      <div className="dialog" role="dialog" aria-label="Share flow" onClick={(e) => e.stopPropagation()}>
        <h2>Share flow</h2>
        {dirty && <p className="start-warning small">This shares the saved flow. Save first to share your changes.</p>}
        <h3>Copy to project</h3>
        {!project ? (
          <p className="muted small">Pick a project first.</p>
        ) : source === "project" ? (
          <p className="muted small">It is a project flow already: commit it to share it.</p>
        ) : copied ? (
          <>
            <p className="small">
              Wrote <code>{copied.file}</code>
              {copied.simFile && (
                <>
                  {" "}
                  and <code>{copied.simFile}</code>
                </>
              )}
              . Commit {copied.simFile ? "them" : "it"}. Before the first run, Flows asks you to trust the project's new files.
            </p>
            <SkillsOffer flowId={copied.id} share={copied} personalSubflows={copied.personalSubflows} onBusy={track} />
            <div className="dialog-buttons">
              <button onClick={() => onCopied(copied.id)}>Open the project copy</button>
            </div>
          </>
        ) : (
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (hint) return;
              setBusy(true);
              setError(null);
              try {
                setCopied(await api.copyToProject(id, cleanFlowId(as)));
              } catch (e) {
                setError(shown(e));
              } finally {
                setBusy(false);
              }
            }}
          >
            <p className="small">
              Copies the flow, and its sim script when it has one, into <code>.agentflows/</code> of {name}. A project flow can't take a built-in or personal id, so the copy gets a new one.
            </p>
            <label className="small">
              Id in the project <input aria-label="Id in the project" value={as} onChange={(e) => setAs(e.target.value)} />
            </label>
            {hint && <span className="small warning"> {hint}</span>}
            <div className="dialog-buttons">
              <button type="submit" disabled={!canCopy || !!hint || busy}>
                {busy ? "Copying…" : `Copy to ${name}`}
              </button>
            </div>
          </form>
        )}
        <h3>Export to a file</h3>
        <p className="small">One file with the flow, its sim script and the skills it declares that are in a skill folder here. Import it from the flow list.</p>
        {exported && (
          <>
            <p className="small">
              Downloaded <code>{exported.fileName}</code>.{exported.skippedFiles.length ? ` Left out (a dot-file, a link, not text, or too big): ${exported.skippedFiles.join(", ")}.` : ""}
            </p>
            <SkillsOffer flowId={id} share={exported} personalSubflows={exported.personalSubflows} onBusy={track} />
          </>
        )}
        <div className="dialog-buttons">
          <button
            disabled={inFlight > 0}
            onClick={async () => {
              setError(null);
              track(true);
              try {
                const res = await api.exportFlow(id);
                download(res.fileName, res.export);
                setExported(res);
              } catch (e) {
                setError(shown(e));
              } finally {
                track(false);
              }
            }}
          >
            Export…
          </button>
        </div>
        {error && <ErrorNote error={error} />}
        <div className="dialog-buttons">
          <button className="ghost" disabled={busy || inFlight > 0} onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
