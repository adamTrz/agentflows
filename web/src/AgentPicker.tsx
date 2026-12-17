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
  const trigger = useRef<HTMLButtonElement>(null);
  // Closing by a pick or Escape puts focus back on the button; a click elsewhere leaves it where the click put it.
  const close = () => (setOpen(false), trigger.current?.focus());
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => box.current && !box.current.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === "Escape" && (e.stopPropagation(), close());
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc, true);
    return () => (document.removeEventListener("mousedown", away), document.removeEventListener("keydown", esc, true));
  }, [open]);
  const choose = (p: AgentPick) => (onPick(p), close());
  const summary = pickSummary(pick, rows);
  const current = (p: AgentPick) => (pick.agent === p.agent && pick.model === p.model ? ("true" as const) : undefined);
  const detected = agents?.find((a) => a.id === rail);
  const models = rail ? pickerModels(rail, agents, rows, flow, library, query) : [];
  const shown = more || query ? models : models.slice(0, SHOWN);
  return (
    <div className="agent-picker" ref={box}>
      <button
        type="button"
        ref={trigger}
        className="picker-trigger"
        aria-label={`Agent and model: ${summary}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => {
          if (!open) (setRail(pick.agent), setQuery(""), setMore(false), onOpen());
          setOpen(!open);
        }}
      >
        <span>{summary}</span>
        <span aria-hidden="true">▾</span>
      </button>
      {open && (
        <div className="picker-pop" role="dialog" aria-label="Pick the agent and model">
          <div className="picker-rail" role="tablist" aria-label="Agent" aria-orientation="vertical">
            {["", ...agentNames].map((a) => (
              <button key={a || "flow"} type="button" role="tab" aria-selected={rail === a} aria-controls="picker-models" className={rail === a ? "active" : ""} onClick={() => (setRail(a), setQuery(""), setMore(false))}>
                {a || "Flow"}
              </button>
            ))}
          </div>
          <div className="picker-list" id="picker-models" role="tabpanel" aria-label={rail ? `${rail}'s models` : "As the flow sets them"}>
            {rail === "" ? (
              <>
                <button type="button" className={`picker-opt ${!pick.agent ? "active" : ""}`} aria-current={current({ agent: "", model: "" })} onClick={() => choose({ agent: "", model: "" })}>
                  <strong>As the flow sets them</strong>
                  <span className="muted small">Each step runs on the agent and model its flow names.</span>
                </button>
              </>
            ) : (
              <>
                <input className="picker-search" aria-label={`Search ${rail}'s models`} placeholder={`Search ${rail}'s models`} value={query} onChange={(e) => setQuery(e.target.value)} autoFocus />
                <button type="button" className={`picker-opt ${pick.agent === rail && !pick.model ? "active" : ""}`} aria-current={current({ agent: rail, model: "" })} onClick={() => choose({ agent: rail, model: "" })}>
                  <strong>{rail}'s default</strong>
                  <span className="muted small">No model named: every step runs on the model {rail} picks itself.</span>
                </button>
                {shown.map((m) => (
                  <button type="button" key={m.slug} className={`picker-opt ${pick.agent === rail && pick.model === m.slug ? "active" : ""}`} aria-current={current({ agent: rail, model: m.slug })} onClick={() => choose({ agent: rail, model: m.slug })}>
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
