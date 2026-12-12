import { useEffect, useState } from "react";
import { api } from "./api.ts";
import { deleteDialog, type DeleteCheck } from "./delete-flow.ts";
import { ErrorNote } from "./ErrorNote.tsx";
import { shown, type ShownError } from "./request-error.ts";

/**
 * Deleting a flow, or going back to the built-in one (#393): names the flow and the file it removes, warns about the
 * flows that use it as a subflow, and is refused while open runs use it. Confirming is the approval.
 */
export function DeleteFlowDialog({ id, onClose, onDeleted }: { id: string; onClose: () => void; onDeleted: (check: DeleteCheck) => void }) {
  const [check, setCheck] = useState<DeleteCheck>();
  const [error, setError] = useState<ShownError | null>(null);
  const [deleting, setDeleting] = useState(false);
  useEffect(() => {
    api.deleteCheck(id).then(setCheck, (e) => setError(shown(e)));
  }, [id]);
  const shownCheck = check && deleteDialog(check);
  return (
    <div className="dialog-backdrop" onClick={onClose}>
      <div className="dialog" role="dialog" aria-label={shownCheck?.title ?? "Delete flow"} onClick={(e) => e.stopPropagation()}>
        <h2>{shownCheck?.title ?? "Delete flow"}</h2>
        {!check && !error && <p className="muted small">Checking the flow…</p>}
        {check && shownCheck && (
          <>
            <p>{shownCheck.text}</p>
            <p className="small">
              File: <code>{check.file}</code>
            </p>
            {shownCheck.warning && (
              <p className="start-warning small" role="note">
                {shownCheck.warning}
              </p>
            )}
            {shownCheck.refusal && (
              <p className="error small" role="alert">
                {shownCheck.refusal}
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
            className="danger"
            disabled={!check || !!shownCheck?.refusal || deleting}
            onClick={async () => {
              setDeleting(true);
              try {
                onDeleted(await api.deleteFlow(id));
              } catch (e) {
                setError(shown(e));
                setDeleting(false);
              }
            }}
          >
            {deleting ? "Deleting…" : (shownCheck?.confirm ?? "Delete")}
          </button>
        </div>
      </div>
    </div>
  );
}
