// The Run dialog's agent and model picker (#525): an agent rail, with "Flow" first, and a searchable list of the picked
// agent's models whose first row is that agent's default. It sends the start route's existing `agent` and `model`.
import { useEffect, useRef, useState } from "react";
import type { Flow } from "../../src/model/flow.ts";
import type { AgentModels } from "../../src/server/agent-models.ts";
import { pickerModels, pickSummary, type AgentPick, type StepRow } from "./run-form.ts";

const SHOWN = 6;

export function AgentPicker({ pick, onPick, agentNames, agents, loading, error, onOpen, rows, flow, library }: { pick: AgentPick; onPick: (p: AgentPick) => void; agentNames: string[]; agents: AgentModels[] | null; loading: boolean; error: string | null; onOpen: () => void; rows: StepRow[]; flow: Flow; library: Map<string, Flow> }) {
  const [open, setOpen] = useState(false);
  const [rail, setRail] = useState(pick.agent);
  const [query, setQuery] = useState("");
  const [more, setMore] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => box.current && !box.current.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === "Escape" && (e.stopPropagation(), setOpen(false));
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc, true);
    return () => (document.removeEventListener("mousedown", away), document.removeEventListener("keydown", esc, true));
  }, [open]);
  const choose = (p: AgentPick) => (onPick(p), setOpen(false));
  const detected = agents?.find((a) => a.id === rail);
  const models = rail ? pickerModels(rail, agents, rows, flow, library, query) : [];
  const shown = more || query ? models : models.slice(0, SHOWN);
  return (
    <div className="agent-picker" ref={box}>
      <button
        type="button"
        className="picker-trigger"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => {
          if (!open) (setRail(pick.agent), setQuery(""), setMore(false), onOpen());
          setOpen(!open);
        }}
      >
        <span>{pickSummary(pick, rows)}</span>
        <span aria-hidden="true">▾</span>
      </button>
      {open && (
        <div className="picker-pop" role="dialog" aria-label="Pick the agent and model">
          <ul className="picker-rail" role="tablist" aria-label="Agent">
            <li>
              <button type="button" role="tab" aria-selected={rail === ""} className={rail === "" ? "active" : ""} onClick={() => setRail("")}>
                Flow
              </button>
            </li>
            {agentNames.map((a) => (
              <li key={a}>
                <button type="button" role="tab" aria-selected={rail === a} className={rail === a ? "active" : ""} onClick={() => (setRail(a), setQuery(""), setMore(false))}>
                  {a}
                </button>
              </li>
            ))}
          </ul>
          <div className="picker-list">
            {rail === "" ? (
              <>
                <button type="button" className={`picker-opt ${!pick.agent ? "active" : ""}`} onClick={() => choose({ agent: "", model: "" })}>
                  <strong>As the flow sets them</strong>
                  <span className="muted small">Each step runs on the agent and model its flow names.</span>
                </button>
              </>
            ) : (
              <>
                <input className="picker-search" placeholder={`Search ${rail}'s models`} value={query} onChange={(e) => setQuery(e.target.value)} autoFocus />
                <button type="button" className={`picker-opt ${pick.agent === rail && !pick.model ? "active" : ""}`} onClick={() => choose({ agent: rail, model: "" })}>
                  <strong>{rail}'s default</strong>
                  <span className="muted small">No model named: every step runs on the model {rail} picks itself.</span>
                </button>
                {shown.map((m) => (
                  <button type="button" key={m.slug} className={`picker-opt ${pick.agent === rail && pick.model === m.slug ? "active" : ""}`} onClick={() => choose({ agent: rail, model: m.slug })}>
                    <span>
                      {m.name} {m.name !== m.slug && <code className="muted small">{m.slug}</code>}
                    </span>
                    {m.steps > 0 && <span className="muted small">used by {m.steps} step{m.steps === 1 ? "" : "s"}</span>}
                  </button>
                ))}
                {!more && !query && models.length > SHOWN && (
                  <button type="button" className="link small" onClick={() => setMore(true)}>
                    Show {models.length - SHOWN} more
                  </button>
                )}
                {loading && <span className="muted small">Asking {rail} for its models…</span>}
                {!loading && error && <span className="muted small">Couldn't ask the agents for their models ({error}), so only the flow's models are listed.</span>}
                {!loading && detected?.problem && <span className="muted small">{rail} can't run here ({detected.problem}), so only the flow's models for it are listed.</span>}
                {!loading && detected && !detected.problem && !detected.models && <span className="muted small">{rail} doesn't list its models, so only the flow's models for it are listed.</span>}
                {!loading && query && !models.length && <span className="muted small">No model matches; pick {rail}'s default, or clear the search.</span>}
              </>
            )}
            <p className="muted small picker-effort">Effort: each step keeps its own.</p>
          </div>
        </div>
      )}
    </div>
  );
}
