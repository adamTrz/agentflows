import { useRef, useState } from "react";
import { visible } from "../../src/model/trust.ts";
import { api, type FlowLibrary } from "./api.ts";
import { ErrorNote } from "./ErrorNote.tsx";
import type { SaveTarget } from "./layers.ts";
import { cleanFlowId } from "./new-flow.ts";
import { shown, type ShownError } from "./request-error.ts";
import { shareIdHint, sizeOf, type ImportPreview } from "./share.ts";

/**
 * Import a flow (#432) from an export file or a flow JSON: reads it, shows what it runs without asking anyone, and
 * writes it on Import. Its skills that no skill folder here has are written into the repo only when ticked.
 */
export function ImportDialog({ project, lib, onClose, onImported }: { project: string | null; lib: FlowLibrary; onClose: () => void; onImported: (id: string) => void }) {
  const [text, setText] = useState<string | null>(null);
  const [to, setTo] = useState<SaveTarget>(project ? "project" : "personal");
  const [as, setAs] = useState("");
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [skills, setSkills] = useState<string[]>([]);
  const [error, setError] = useState<ShownError | null>(null);
  const [busy, setBusy] = useState(false);
  const hint = preview ? shareIdHint(as, lib) : null;
  // Only the newest file's preview counts: an older, slower answer would show another file than the one imported.
  const latest = useRef(0);
  const read = async (body: string, target: SaveTarget) => {
    const asked = ++latest.current;
    setError(null);
    setPreview(null);
    try {
      const p = await api.importPreview(body, target);
      if (asked !== latest.current) return;
      setPreview(p);
      setAs((old) => old || p.flow.id);
    } catch (e) {
      if (asked === latest.current) setError(shown(e));
    }
  };
  return (
    <div className="dialog-backdrop" onClick={busy ? undefined : onClose}>
      <div className="dialog" role="dialog" aria-label="Import flow" onClick={(e) => e.stopPropagation()}>
        <h2>Import flow</h2>
        <p className="small">An export file (.agentflows.json) or a flow file (.flow.json).</p>
        <input
          type="file"
          accept=".json,application/json"
          aria-label="File to import"
          onChange={async (e) => {
            const file = e.target.files?.[0];
            if (!file) return;
            // Cleared, so picking the same file again (after editing it) reads it again.
            e.target.value = "";
            const body = await file.text();
            setText(body);
            setAs("");
            setSkills([]);
            read(body, to);
          }}
        />
        <label className="small">
          Into{" "}
          <select aria-label="Import into" value={to} onChange={(e) => {
              const next = e.target.value as SaveTarget;
              setTo(next);
              // Skills go into the repo; a personal import starts with none ticked.
              if (next === "personal") setSkills([]);
            }}>
            <option value="project" disabled={!project}>
              {project ? `Project ${project.split("/").pop()}` : "Project (choose one first)"}
            </option>
            <option value="personal">My flows</option>
          </select>
        </label>
        {preview && (
          <>
            <p className="small">
              <strong>{visible(preview.flow.name)}</strong> ({preview.flow.id}){preview.sim ? (to === "project" ? ", with its sim script" : "; its sim script is left out, since only a project flow takes one") : ""}.
            </p>
            <p className="small">Its command steps run on your machine, even in a simulated run, and agent steps set to full-access, auto or auto-accept-edits approve their own requests without asking:</p>
            <ul className="small">
              {!preview.steps.commands.length && !preview.steps.agents.length && <li>none</li>}
              {preview.steps.commands.map((c, i) => (
                <li key={`c${i}`}>
                  command "{visible(c.node)}": <code>{visible(c.command)}</code>
                </li>
              ))}
              {preview.steps.agents.map((a, i) => (
                <li key={`a${i}`}>
                  agent "{visible(a.node)}": {a.mode}
                </li>
              ))}
            </ul>
            {to === "project" && <p className="small muted">A project flow asks to be trusted before its first run, as any project flow does.</p>}
            <label className="small">
              Id <input aria-label="Id of the imported flow" value={as} onChange={(e) => setAs(e.target.value)} />
            </label>
            {hint && <span className="small warning"> {hint}</span>}
            {preview.skills.present.length > 0 && <p className="small muted">Skills already here, not replaced: {preview.skills.present.join(", ")}.</p>}
            {preview.skills.offered.length > 0 &&
              (preview.skillFolder ? (
                <fieldset className="small">
                  <legend>
                    Write its skills into {preview.skillFolder.folder} in the repo (read by {preview.skillFolder.readBy.join(", ")})? Agents follow them, so read them in the file first.
                  </legend>
                  {preview.skills.offered.map((s) => (
                    <div key={s}>
                      <label>
                        <input type="checkbox" checked={skills.includes(s)} onChange={(e) => setSkills((old) => (e.target.checked ? [...old, s] : old.filter((x) => x !== s)))} /> {s}
                      </label>
                      <ul className="muted">
                        {(preview.skills.files[s] ?? []).map((f) => (
                          <li key={f.path}>
                            <code>{visible(f.path)}</code> ({sizeOf(f.bytes)})
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </fieldset>
              ) : (
                <p className="small muted">Its skills {preview.skills.offered.join(", ")} aren't written: pick a project to write them into its repo.</p>
              ))}
          </>
        )}
        {error && <ErrorNote error={error} />}
        <div className="dialog-buttons">
          <button className="ghost" disabled={busy} onClick={onClose}>
            Close
          </button>
          <button
            className="primary"
            disabled={!text || !preview || !!hint || busy}
            onClick={async () => {
              setBusy(true);
              setError(null);
              try {
                const done = await api.importFlow(text!, to, cleanFlowId(as), skills);
                onImported(done.id);
              } catch (e) {
                setError(shown(e));
                setBusy(false);
              }
            }}
          >
            {busy ? "Importing…" : "Import"}
          </button>
        </div>
      </div>
    </div>
  );
}
