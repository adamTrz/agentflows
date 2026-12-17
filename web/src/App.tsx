import {
  Background,
  Controls,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  type Connection,
  type EdgeChange,
  type NodeChange,
} from "@xyflow/react";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type Flow, type FlowInput, type FlowNode, type FlowSource, type NodeKind } from "../../src/model/flow.ts";
import { checkReadiness, type Issue } from "../../src/model/validate.ts";
import { hostLabel } from "../../src/model/host.ts";
import { overrideParts, type WarningPart } from "../../src/model/override.ts";
import { type PullRequest, type RunSource, type RunSummary, type RunView, type Ticket } from "../../src/model/run.ts";
import { api, onRefused, watchRun, type FlowLibrary, type ListedRunSummary, type ProjectDefaults, type Settings, type ShownRun, type Usage } from "./api.ts";
import type { RunCost } from "../../src/runs/run-usage.ts";
import { canSaveToProject, defaultTarget, saveNote, sourceBadge, startNote, type SaveTarget } from "./layers.ts";
import { sharedProject } from "./prefill.ts";
import { cleanFlowId, createFlow, createHint } from "./new-flow.ts";
import { issuesByNode, nodeRuns, START_ID, toReactFlow } from "./graph.ts";
import { duration, EditInspector, RunInspector } from "./Inspector.tsx";
import { heavyText, runCostLabel, runCostTitle, tokens } from "./run-cost.ts";
import { defaultMode, rerunPick } from "./engine.ts";
import { SkillNotes, SubstitutionQuestion } from "./RunnerAsk.tsx";
import { firstPicks, substitutionsBody, type Picks, type Question } from "./substitution.ts";
import { AgentPicker } from "./AgentPicker.tsx";
import type { AgentModels } from "../../src/server/agent-models.ts";
import { agentModelText, inputGroups, inputLabel, stepRows, stepsUsing, type AgentPick, type StepRow } from "./run-form.ts";
import { trustHeadline, visible, type TrustAsk } from "../../src/model/trust.ts";
import { trustRefused } from "./trust-refused.ts";
import { autoLayout } from "./layout.ts";
import { useMeasured } from "./useMeasured.ts";
import { DEFAULT_RANGE, DEFAULT_UNIT, inProject, RANGES, totalsOf, UNITS, type UsageRange, type UsageTotals, type UsageUnit } from "../../src/runs/usage-history.ts";
import { bucketLabel, METRIC_LABEL, RANGE_LABEL, tokensText, totalCost, UNIT_LABEL, unpricedHint, type Metric, type Split } from "./usage-history.ts";
import { UsageChart } from "./UsageChart.tsx";
import { ErrorNote } from "./ErrorNote.tsx";
import { shown, type ShownError } from "./request-error.ts";
import { brokenOverrides, noFlowView, noLoad, settleLoad, startLoad, type BrokenOverride, type LatestLoad } from "./missingFlow.ts";
import { canvasCentre, freeSpot, NEW_BLOCK } from "./placement.ts";
import * as undoHistory from "./history.ts";
import { hostStatus, hostTone, kindHint, startModes, usageNotes } from "./hostText.ts";
import { KIND_LABEL, nodeTypes } from "./nodes.tsx";
import { RUNTIME_MODE_HINT } from "./runtime-mode-text.ts";
import { HandoffDialog } from "./HandoffDialog.tsx";
import { DeleteFlowDialog } from "./DeleteFlowDialog.tsx";
import { ImportDialog } from "./ImportDialog.tsx";
import { ShareDialog } from "./ShareDialog.tsx";
import { deleteLabel, withSaved, type DeleteCheck } from "./delete-flow.ts";
import { ReportDialog, ReportEntry } from "./ReportDialog.tsx";
import { runBack, runPage, type RunProblem } from "./run-page.ts";
import { canRerun, runEndActions, type RunEndAction } from "./report-popup.ts";
import type { HandoffNote } from "./handoff.ts";
import { canHandOff } from "./handoff.ts";

type Route = { view: "flow"; id: string } | { view: "run"; id: string } | { view: "home" } | { view: "usage" };

const parseRoute = (): Route => {
  const [, view, id] = location.hash.split("/");
  if (view === "flow" && id) return { view, id: decodeURIComponent(id) };
  if (view === "run" && id) return { view, id: decodeURIComponent(id) };
  if (view === "usage") return { view };
  return { view: "home" };
};

const MOD = /Mac|iPhone|iPad/.test(navigator.userAgent) ? "⌘" : "Ctrl+";

const PALETTE: NodeKind[] = ["agent", "human", "command", "condition", "join", "subflow", "end"];

function newNode(kind: NodeKind, id: string, position: { x: number; y: number }): FlowNode {
  const base = { id, name: KIND_LABEL[kind], position };
  switch (kind) {
    case "agent":
      return { ...base, kind, prompt: "", exits: [{ id: "done", name: "Done" }] };
    case "human":
      return { ...base, kind, name: "Approve?", title: "Approve?", choices: [{ id: "approve", name: "Approve" }, { id: "changes", name: "Request changes", requireReason: true }] };
    case "command":
      return { ...base, kind, command: "npm test" };
    case "condition":
      return { ...base, kind, name: "Attempts", rules: [{ exit: "give-up", name: "From visit 3", fromVisit: 3 }] };
    case "join":
      return { ...base, kind };
    case "subflow":
      return { ...base, kind, flow: "" };
    case "end":
      return { ...base, kind, name: "Done" };
  }
}

export function App() {
  const [route, setRoute] = useState<Route>(parseRoute);
  const [lib, setLib] = useState<FlowLibrary>({ flows: [], sources: {}, invalid: [], overridesBuiltIn: [] });
  const [latest, setLatest] = useState<LatestLoad>(noLoad);
  const flows = lib.flows;
  const [settings, setSettings] = useState<Settings | null>(null);
  // Every view reads the API, so a refused token or stream is said once, over all of them (#130).
  const [refusedBy, setRefusedBy] = useState<string | null>(null);
  useEffect(() => onRefused(setRefusedBy), []);
  // `lib` is the last library that loaded, for the views that show it. `latest` is the outcome of
  // the newest load only, and it alone decides what the editor route says about a flow the library
  // lacks: nothing while it is in flight, so a project switch doesn't call a flow missing, and a
  // failed load says so instead of a blank page or a stale diagnosis (missingFlow.ts).
  const loads = useRef(noLoad);
  const settle = (next: LatestLoad) => ((loads.current = next), setLatest(next));
  const reload = () => {
    const started = startLoad(loads.current);
    settle(started);
    return api.flows().then(
      (l) => {
        if (started.seq !== loads.current.seq) return;
        setLib(l);
        settle(settleLoad(loads.current, started.seq, { invalid: l.invalid }));
      },
      (e: unknown) => settle(settleLoad(loads.current, started.seq, { error: shown(e) })),
    );
  };
  useEffect(() => {
    const onHash = () => (setRoute(parseRoute()), reload());
    addEventListener("hashchange", onHash);
    api.settings().then(setSettings);
    return () => removeEventListener("hashchange", onHash);
  }, []);
  // The library has the active project's flows, so it is read again when the project changes.
  useEffect(() => void reload(), [settings?.project]);
  const library = useMemo(() => new Map(flows.map((f) => [f.id, f])), [flows]);
  const go = (hash: string) => (location.hash = hash);
  // A new flow never takes a built-in's id, so it is never a copy of one.
  const saved = (f: Flow, source: FlowSource, overridesBuiltIn = false) => setLib((l) => withSaved(l, f, source, overridesBuiltIn));
  // Bumped once the library has the built-in back after a go-back, to open the editor afresh on it; a save that moves
  // the flow to another layer keeps the editor, and its undo history, as it is.
  const [reverted, setReverted] = useState(0);

  return (
    <ReactFlowProvider>
      {refusedBy && (
        <div className="error server-refused" role="alert">
          {refusedBy}
        </div>
      )}
      {route.view === "home" && <Home lib={lib} settings={settings} onSettings={setSettings} go={go} onCreated={saved} onDeleted={reload} />}
      {route.view === "usage" && <UsageView settings={settings} onSettings={setSettings} />}
      {route.view === "flow" && !library.get(route.id) && <NoFlow id={route.id} latest={latest} go={go} />}
      {route.view === "flow" && library.get(route.id) && (
        <Editor
          key={`${route.id}:${reverted}`}
          initial={library.get(route.id)!}
          source={lib.sources[route.id]}
          overridesBuiltIn={lib.overridesBuiltIn.includes(route.id)}
          onDeleted={(check) => (check.action === "revert" ? reload().then(() => setReverted((n) => n + 1)) : (reload(), go("#/")))}
          overrides={brokenOverrides(route.id, lib.invalid)}
          library={library}
          ids={lib}
          settings={settings}
          onSettings={setSettings}
          go={go}
          onSaved={saved}
        />
      )}
      {route.view === "run" && <RunView key={route.id} runId={route.id} library={library} sources={lib.sources} settings={settings} go={go} />}
    </ReactFlowProvider>
  );
}

/** A shared warning, with its file paths in the monospace font (CODING_STANDARDS.md, Shared styles). */
function WarningText({ parts }: { parts: WarningPart[] }) {
  return <>{parts.map((p, k) => ("path" in p ? <code key={k}>{p.path}</code> : <span key={k}>{p.text}</span>))}</>;
}

/** The editor link for a flow the library doesn't have: say which file did not load and why (#257). */
function NoFlow({ id, latest, go }: { id: string; latest: LatestLoad; go: (h: string) => void }) {
  const missing = noFlowView(id, latest);
  if (!missing) return null;
  return (
    <div className="home">
      <section>
        <div className="page-head">
          <button className="ghost" onClick={() => go("#/")}>
            ← Flows
          </button>
          <span className="spacer" />
          <ReportEntry />
        </div>
        {missing.kind === "failed" ? (
          <ErrorNote error={missing.error} alert>
            The list of flows could not be read, so the editor can't open this flow. Reload the page to try again.
          </ErrorNote>
        ) : missing.kind === "invalid" ? (
          <div className="error" role="alert">
            <p>This flow's file has a mistake, so the editor can't open it. Fix the file, then reload this page.</p>
            {missing.files.map((f) => (
              <div key={f.file}>
                <code>{f.file}</code>
                <ul>
                  {f.problems.map((p, k) => (
                    <li key={k}>{p.message}</li>
                  ))}
                </ul>
              </div>
            ))}
            <details>
              <summary>Details</summary>
              <p>
                Flow id <code>{id}</code>
              </p>
              {missing.files.map((f) => (
                <div key={f.file}>
                  {missing.files.length > 1 && <code>{f.file}</code>}
                  <ul>
                    {f.problems.map((p, k) => (
                      <li key={k}>
                        <code>{p.detail}</code>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </details>
          </div>
        ) : (
          <p className="error" role="alert">
            No flow has this link. It may have been renamed or deleted.
          </p>
        )}
      </section>
    </div>
  );
}

function ProjectPicker({ settings, onSettings }: { settings: Settings | null; onSettings: (s: Settings) => void }) {
  const [value, setValue] = useState(settings?.project ?? "");
  const [error, setError] = useState<ShownError | null>(null);
  const [typing, setTyping] = useState(false);
  const [editing, setEditing] = useState(false);
  useEffect(() => setValue(settings?.project ?? ""), [settings?.project]);
  if (!settings) return null;
  const known = settings.project && !settings.projects.includes(settings.project) ? [settings.project, ...settings.projects] : settings.projects;
  const commit = async (value: string) => {
    setTyping(false);
    if (value === (settings.project ?? "")) return;
    try {
      const picked = await api.setProject(value);
      setError(null);
      onSettings({ ...settings, ...picked, projects: settings.projects.includes(value) ? settings.projects : [value, ...settings.projects] });
    } catch (e) {
      setError(shown(e));
    }
  };
  return (
    <>
      <label className="project-picker" title={error?.message || "Every run uses this folder as its project"}>
        <span className="muted small">Project</span>
        {typing ? (
          <input
            autoFocus
            className={`mono${error ? " invalid" : ""}`}
            placeholder="/absolute/path/to/repo"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            onBlur={() => commit(value)}
            onKeyDown={(e) => e.key === "Enter" && commit(value)}
          />
        ) : (
          <select className={error ? "invalid" : ""} value={settings.project ?? ""} onChange={(e) => (e.target.value === "__other__" ? (setValue(""), setTyping(true)) : commit(e.target.value))}>
            {!settings.project && <option value="">Choose a project</option>}
            {known.map((p) => (
              <option key={p} value={p} title={p}>
                {p.split("/").pop()}
              </option>
            ))}
            <option value={"__other__"}>Other folder…</option>
          </select>
        )}
      </label>
      {settings.project && (
        <button className="ghost small" title="Ticket tracker and code host for this project" onClick={() => setEditing(true)}>
          Defaults
        </button>
      )}
      {editing && <DefaultsDialog settings={settings} onClose={() => setEditing(false)} onSaved={(defaults) => onSettings({ ...settings, defaults })} />}
    </>
  );
}

function DefaultsDialog({ settings, onClose, onSaved }: { settings: Settings; onClose: () => void; onSaved: (d: ProjectDefaults) => void }) {
  const [d, setD] = useState(settings.defaults);
  const [error, setError] = useState<ShownError | null>(null);
  const [wrote, setWrote] = useState("");
  const host = /^https:\/\/([^/]+)/.exec(d.code.url)?.[1];
  const ticketsUrl = d.tickets.kind === "github" && !d.tickets.url ? d.code.url : d.tickets.url;
  return (
    <div className="dialog-backdrop" onClick={onClose}>
      <div className="dialog" role="dialog" aria-label="Project defaults" onClick={(e) => e.stopPropagation()}>
        <h2>Defaults for {settings.project!.split("/").pop()}</h2>
        <p className="small">
          Saved in <code>{settings.projectFile}</code>, which you commit so whoever clones the repo gets the same settings.
        </p>
        <label className="field">
          <span className="field-label">Ticket tracker</span>
          <select value={d.tickets.kind} onChange={(e) => setD({ ...d, tickets: { ...d.tickets, kind: e.target.value as ProjectDefaults["tickets"]["kind"] } })}>
            <option value="none">None</option>
            <option value="azure">Azure Boards</option>
            <option value="github">GitHub Issues</option>
          </select>
        </label>
        {d.tickets.kind !== "none" && (
          <label className="field">
            <span className="field-label">{d.tickets.kind === "azure" ? "Azure DevOps organization" : "Issues repo"}</span>
            <input
              className="mono"
              placeholder={d.tickets.kind === "azure" ? "https://dev.azure.com/your-org" : d.code.url || "https://github.com/owner/repo"}
              value={d.tickets.url}
              onChange={(e) => setD({ ...d, tickets: { ...d.tickets, url: e.target.value } })}
            />
            <span className="field-hint">A ticket given as a bare number links here.{d.tickets.kind === "github" ? " Empty uses the code repo." : ""}</span>
          </label>
        )}
        <label className="field">
          <span className="field-label">Code host</span>
          <input className="mono" placeholder="https://github.com/owner/repo" value={d.code.url} onChange={(e) => setD({ ...d, code: { url: e.target.value } })} />
          <span className="field-hint">{host ? `${hostLabel(host, d.tickets.kind === "github")}. ` : ""}Filled in from the folder's origin remote.</span>
        </label>
        {error && <ErrorNote error={error} />}
        {wrote && (
          <p className="small" role="status">
            Wrote <code>{wrote}</code>. Commit it to share these settings.
          </p>
        )}
        <div className="dialog-buttons">
          <button className="ghost" onClick={onClose}>
            {wrote ? "Close" : "Cancel"}
          </button>
          <button
            className="primary"
            onClick={() =>
              api.setDefaults({ ...d, tickets: { ...d.tickets, url: ticketsUrl } }).then(
                (res) => (setWrote(res.file), setError(null), onSaved(res.defaults)),
                (e) => setError(shown(e)),
              )
            }
          >
            Save
          </button>
        </div>
      </div>
    </div>
  );
}

type Theme = "system" | "light" | "dark";
export const savedTheme = (): Theme => {
  try {
    return (localStorage.getItem("theme") as Theme | null) ?? "system";
  } catch {
    return "system";
  }
};
export const applyTheme = (theme: Theme) => (theme === "system" ? delete document.documentElement.dataset.theme : (document.documentElement.dataset.theme = theme));

function ThemePicker() {
  const [theme, setTheme] = useState(savedTheme);
  return (
    <select
      className="theme-picker"
      aria-label="Theme"
      value={theme}
      onChange={(e) => {
        const next = e.target.value as Theme;
        setTheme(next);
        applyTheme(next);
        try {
          localStorage.setItem("theme", next);
        } catch {}
      }}
    >
      <option value="system">System theme</option>
      <option value="light">Light</option>
      <option value="dark">Dark</option>
    </select>
  );
}

function HostChip({ settings }: { settings: Settings | null }) {
  const text = hostStatus(settings);
  const tone = hostTone(settings);
  if (!text || !tone) return null;
  return (
    <span className={`host-chip tone-${tone}`} title={text}>
      <span className="host-chip-dot" aria-hidden="true" />
      <span className="host-chip-text">{text}</span>
    </span>
  );
}

function TopBar({ settings, onSettings, active }: { settings: Settings | null; onSettings: (s: Settings) => void; active: "home" | "usage" }) {
  return (
    <header className="topbar topbar-tabs">
      <strong>Flows</strong>
      <nav className="tabs" aria-label="Pages">
        <a href="#/" className={active === "home" ? "active" : ""} aria-current={active === "home" ? "page" : undefined}>
          Flows and runs
        </a>
        <a href="#/usage" className={active === "usage" ? "active" : ""} aria-current={active === "usage" ? "page" : undefined}>
          Usage
        </a>
      </nav>
      <span className="spacer" />
      <HostChip settings={settings} />
      <ProjectPicker settings={settings} onSettings={onSettings} />
      <ThemePicker />
      <ReportEntry />
    </header>
  );
}


function TicketLink({ ticket }: { ticket: Ticket | null }) {
  if (!ticket) return null;
  if (!ticket.url) return <span>ticket {ticket.id}</span>;
  return (
    <a href={ticket.url} target="_blank" rel="noopener" title={`Open ticket ${ticket.id}`} onClick={(e) => e.stopPropagation()}>
      ticket {ticket.id}
    </a>
  );
}

function PrBadge({ pr }: { pr: PullRequest | null }) {
  if (!pr) return null;
  const icon = (
    <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
      <circle cx="4" cy="3.5" r="1.75" /><circle cx="4" cy="12.5" r="1.75" /><circle cx="12" cy="12.5" r="1.75" />
      <path d="M4 5.25v5.5M12 10.75V6.5a2 2 0 0 0-2-2H7.5m0 0L9.5 2.5m-2 2 2 2" />
    </svg>
  );
  const label = `Pull request ${pr.number}`;
  return pr.url ? (
    <a className="pr-badge" href={pr.url} target="_blank" rel="noopener" title={`Open pull request ${pr.number}`} onClick={(e) => e.stopPropagation()}>
      {icon}
      {pr.number}
    </a>
  ) : (
    <span className="pr-badge" title={label}>
      {icon}
      {pr.number}
    </span>
  );
}

// A finished run's outcome column says how it ended, so the badge stays neutral.
const shownStatus = (status: string) => (status === "completed" ? "ended" : status);
// A run whose child run waits on a question is still `running` itself, so `needsYou` decides it (#480).
const statusLabel = (r: RunSummary) => (r.status === "running" && r.needsYou ? "needs you" : r.status !== "waiting" ? shownStatus(r.status) : r.stuck ? "stuck" : r.needsYou ? "needs you" : "running");
const statusClass = (r: RunSummary) => (r.stuck ? "stuck" : r.needsYou && r.status === "running" ? "waiting" : shownStatus(r.status));

function EngineTag({ run }: { run: Pick<RunSummary, "source" | "agents"> }) {
  if (run.source === "sim") return <span className="tag">simulated</span>;
  if (run.source === "t3") return <span className="tag" title="Runs on T3's Workflows engine">T3</span>;
  return (
    <span className="tag" title="Runs on the Flows runner">
      runner{run.agents.length ? ` · ${run.agents.join(", ")}` : ""}
    </span>
  );
}

/** The run's live token and cost total in the run page's top bar, and how many heavy steps it has (#381). */
function RunTotal({ runId, cost }: { runId: string; cost: RunCost | null | undefined }) {
  if (!cost) return null;
  const heavy = cost.heavy;
  return (
    <span className="run-total small" title={runCostTitle(cost)}>
      {runCostLabel(cost)}
      {heavy.length > 0 && (
        <span className="tag warning" title={heavy.map((h) => `${h.step}${h.runId === runId ? "" : ` in subflow run ${h.runId}`}: ${heavyText(h)}`).join("\n")}>
          {heavy.length === 1 ? "1 heavy step" : `${heavy.length} heavy steps`}
        </span>
      )}
    </span>
  );
}

function SourceBadge({ source, project }: { source: FlowSource | undefined; project: string | null }) {
  const badge = sourceBadge(source, project);
  return badge ? <span className={`tag source-${source}`} title={badge.title}>{badge.label}</span> : null;
}

/** Where a save goes: the project or the personal flows. */
function TargetPicker({ target, onChange, project, label, source }: { target: SaveTarget; onChange: (t: SaveTarget) => void; project: string | null; label: string; source?: FlowSource }) {
  const allowed = canSaveToProject(project, source);
  const name = project?.split("/").pop();
  return (
    <select aria-label={label} className="target-picker" value={target} onChange={(e) => onChange(e.target.value as SaveTarget)}>
      <option value="project" disabled={!allowed}>
        {!project ? "To project (choose one first)" : allowed ? `To project ${name}` : `To project ${name} (needs a new id)`}
      </option>
      <option value="personal">To my flows</option>
    </select>
  );
}

function Home({ lib, settings, onSettings, go, onCreated, onDeleted }: { lib: FlowLibrary; settings: Settings | null; onSettings: (s: Settings) => void; go: (h: string) => void; onCreated: (f: Flow, source: FlowSource) => void; onDeleted: () => void }) {
  const { flows, sources, invalid } = lib;
  const [deleting, setDeleting] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const project = settings?.project ?? null;
  const [runs, setRuns] = useState<ListedRunSummary[]>([]);
  const [newId, setNewId] = useState("");
  const [newTarget, setNewTarget] = useState<SaveTarget | null>(null);
  const target = newTarget ?? defaultTarget(project, undefined);
  const [createError, setCreateError] = useState<{ error: ShownError; file?: string } | null>(null);
  const newCleanId = cleanFlowId(newId);
  const newHint = createHint(newId, lib);
  const [hideSims, setHideSims] = useState(() => {
    try {
      return localStorage.getItem("hideSims") === "1";
    } catch {
      return false;
    }
  });
  const [allProjects, setAllProjects] = useState(false);
  useEffect(() => {
    const load = () => api.runs().then(setRuns).catch(() => {});
    load();
    const t = setInterval(load, 3000);
    return () => clearInterval(t);
  }, []);
  return (
    <div className="home">
      <TopBar settings={settings} onSettings={onSettings} active="home" />
      <section>
        <div className="section-head">
          <h2>Flows</h2>
          <button className="ghost small" onClick={() => setImporting(true)}>
            Import…
          </button>
        </div>
        <div className="cards">
          {flows.map((f) => {
            const del = deleteLabel(sources[f.id], lib.overridesBuiltIn.includes(f.id));
            return (
              <div key={f.id} className="card-wrap">
                <button className="card" onClick={() => go(`#/flow/${f.id}`)}>
                  <strong>{f.name}</strong>
                  <span className="muted small">
                    {f.nodes.length} nodes · v{f.version}
                    <SourceBadge source={sources[f.id]} project={project} />
                  </span>
                  <span className="small">{f.description}</span>
                </button>
                {del && (
                  <button className="ghost small card-delete" aria-label={`${del.replace("…", "")}: ${f.name}`} onClick={() => setDeleting(f.id)}>
                    {del}
                  </button>
                )}
              </div>
            );
          })}
          <form
            className="card new"
            onSubmit={async (e) => {
              e.preventDefault();
              const id = cleanFlowId(newId);
              if (createHint(id, lib)) return;
              setCreateError(null);
              const made = await createFlow(id, target, api.save);
              if (!made.ok) return setCreateError(made);
              onCreated(made.flow, made.source);
              go(`#/flow/${id}`);
            }}
          >
            <input aria-label="New flow id" placeholder="new-flow-id" value={newId} onChange={(e) => (setNewId(e.target.value), setCreateError(null))} />
            {newCleanId && newCleanId !== newId && (
              <span className="small muted">
                Id: <code>{newCleanId}</code>
              </span>
            )}
            <TargetPicker target={target} onChange={setNewTarget} project={project} label="Save the new flow" />
            <button type="submit" disabled={!!newHint} aria-describedby={newHint ? "new-flow-hint" : undefined}>
              + New flow
            </button>
            {newHint && (
              <span id="new-flow-hint" className={`small ${newId.trim() ? "warning" : "muted"}`}>
                {newHint}
              </span>
            )}
            {createError && (
              <ErrorNote className="small error" error={createError.error} alert>
                {createError.file && <code>{createError.file}</code>}
              </ErrorNote>
            )}
          </form>
        </div>
        {invalid.length > 0 && (
          <div className="error" role="alert">
            {invalid.length === 1 ? "One flow or sim file did not load" : `${invalid.length} flow or sim files did not load`}, so they are left out:
            <ul>
              {invalid.map((f) => (
                <li key={f.file}>
                  <code>{f.file}</code>: {f.issues.map((i) => i.message).join(" ")}
                  {f.inEffect && (
                    <>
                      {" "}
                      <WarningText parts={overrideParts(f, f.inEffect)} />
                    </>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}
        {deleting && <DeleteFlowDialog id={deleting} onClose={() => setDeleting(null)} onDeleted={() => (setDeleting(null), onDeleted())} />}
        {importing && <ImportDialog project={project} lib={lib} onClose={() => setImporting(false)} onImported={(id) => (setImporting(false), go(`#/flow/${id}`))} />}
      </section>
      <section>
        <div className="section-head">
          <h2>Runs</h2>
          <label className="small muted">
            <input
              type="checkbox"
              checked={hideSims}
              onChange={(e) => {
                setHideSims(e.target.checked);
                try {
                  localStorage.setItem("hideSims", e.target.checked ? "1" : "0");
                } catch {}
              }}
            />{" "}
            Hide simulated runs
          </label>
          {settings?.project && (
            <label className="small muted">
              <input type="checkbox" checked={allProjects} onChange={(e) => setAllProjects(e.target.checked)} /> All projects
            </label>
          )}
        </div>
        <table className="runs">
          <thead>
            <tr>
              <th>Status</th>
              <th>Flow</th>
              <th>About</th>
              <th>Outcome</th>
              <th>Started</th>
              <th>Took</th>
              <th>Tokens · cost</th>
            </tr>
          </thead>
          <tbody>
            {runs
              .filter((r) => !(hideSims && r.source === "sim"))
              .filter((r) => allProjects || !settings?.project || inProject(r, settings.project))
              .map((r) => (
                <tr key={r.runId} onClick={() => go(`#/run/${r.runId}`)}>
                  <td>
                    <span className={`status status-${statusClass(r)}`}>{statusLabel(r)}</span>
                  </td>
                  <td>
                    {r.flowName}
                    <EngineTag run={r} />
                  </td>
                  <td className="small">
                    <PrBadge pr={r.pr} /> <TicketLink ticket={r.ticket} /> {r.subject}
                  </td>
                  <td>
                    {r.outcome}
                    {r.produced ? <span className="tag" title="Files, pull requests or work items an agent made in this run">{r.produced} produced</span> : null}
                  </td>
                  <td className="muted small">{new Date(r.startedAt).toLocaleString(undefined, { dateStyle: "short", timeStyle: "short" })}</td>
                  <td className="muted small">{duration(r.startedAt, r.endedAt)}</td>
                  <td className="muted small" title={r.cost ? runCostTitle(r.cost) : undefined}>
                    {runCostLabel(r.cost)}
                  </td>
                </tr>
              ))}
            {!runs.length && (
              <tr>
                <td className="muted">No runs yet.</td>
              </tr>
            )}
          </tbody>
        </table>
      </section>
    </div>
  );
}

const hours = (ms: number) => duration(new Date(0).toISOString(), new Date(ms).toISOString());

function totals(runs: Usage["runs"]) {
  const agents = runs.flatMap((r) => r.agents);
  const sum = (f: (a: Usage["runs"][number]["agents"][number]) => number) => agents.reduce((n, a) => n + f(a), 0);
  const peak = agents.reduce<{ context: number; window: number } | null>((p, a) => (a.context && (!p || a.context > p.context) ? { context: a.context, window: a.window ?? 0 } : p), null);
  return {
    agents: agents.length,
    ms: sum((a) => a.ms),
    input: sum((a) => a.inputTokens),
    output: sum((a) => a.outputTokens),
    counted: sum((a) => a.counted),
    turns: sum((a) => a.turns),
    peak,
    // "copilot · Sonnet 5.5": each model with the agent that ran it.
    models: [...new Set(agents.flatMap((a) => (a.model ? [agentModelText(a.agent, a.model)] : [])))].join(", "),
    // By the history's rules: per currency, and runs with no price counted, never estimated.
    cost: totalsOf(runs),
    agentNames: [...new Set(agents.flatMap((a) => (a.agent ? [a.agent] : [])))],
  };
}

/**
 * A cost as `totalCost` words it. Where some runs have no price, a button opens the hint that names the agents' own
 * usage commands, so it's there for keyboard and touch too, not only on hover.
 */
function CostText({ t, agents, empty = "" }: { t: Pick<UsageTotals, "costs" | "unpriced" | "runs">; agents?: string[]; empty?: string }) {
  const [open, setOpen] = useState(false);
  const text = totalCost(t) || empty;
  if (!t.unpriced) return <>{text}</>;
  const hint = unpricedHint(agents);
  return (
    <span className="unpriced">
      {text}
      <button
        type="button"
        className="hint-toggle"
        aria-expanded={open}
        aria-label={`${open ? "Hide" : "Show"} how to check the cost`}
        title={hint}
        // Keeps the click off the run row under it, which opens the run.
        onClick={(e) => (e.stopPropagation(), setOpen(!open))}
        onBlur={() => setOpen(false)}
      >
        ?
      </button>
      {open && (
        <span className="hint-pop small" role="note">
          {hint}
        </span>
      )}
    </span>
  );
}

function UsageCells({ runs }: { runs: Usage["runs"] }) {
  const t = totals(runs);
  return (
    <>
      <td>{t.agents}</td>
      <td>{t.ms ? hours(t.ms) : ""}</td>
      <td title={`${t.counted} of ${t.turns} agent turns reported tokens`}>{t.counted ? `${tokens(t.input)} / ${tokens(t.output)}` : t.turns ? "not reported" : ""}</td>
      <td title="The fullest any one agent's context got">{t.peak ? `${tokens(t.peak.context)}${t.peak.window ? ` of ${tokens(t.peak.window)}` : ""}` : t.turns ? "not reported" : ""}</td>
      <td>
        <CostText t={t.cost} agents={t.agentNames} />
      </td>
      <td className="small">{t.models}</td>
    </>
  );
}

function UsageView({ settings, onSettings }: { settings: Settings | null; onSettings: (s: Settings) => void }) {
  const [usage, setUsage] = useState<Usage>();
  const [error, setError] = useState<ShownError | null>(null);
  const [allProjects, setAllProjects] = useState(false);
  const [range, setRange] = useState<UsageRange>(DEFAULT_RANGE);
  const [unit, setUnit] = useState<UsageUnit>(DEFAULT_UNIT[DEFAULT_RANGE]);
  const [split, setSplit] = useState<Split>("agent");
  const [metric, setMetric] = useState<Metric>("tokens");
  const [picked, setPicked] = useState<string | null>(null);
  const project = allProjects ? null : (settings?.project ?? null);
  const ready = !!settings;
  useEffect(() => {
    let live = true;
    setPicked(null);
    // No old range's numbers under the new range's button while it loads, or if it fails.
    setUsage(undefined);
    setError(null);
    // Wait for settings: without them the project isn't known yet, and the first answer would count every project.
    if (!ready) return;
    api.usage({ range, by: unit, project }).then(
      (u) => live && (setUsage(u), setError(null)),
      (e) => live && setError(shown(e)),
    );
    return () => {
      live = false;
    };
  }, [range, unit, project, ready]);
  const history = usage?.history;
  const bucket = picked ? history?.buckets.find((b) => b.key === picked) : undefined;
  const runs = (usage?.runs ?? []).filter((r) => !picked || r.bucket === picked);
  const notes = usageNotes(!!settings?.t3Cli, !!usage?.t3Found);
  const byFlow = [...Map.groupBy(runs, (r) => r.flowName)];
  const scope = bucket ?? history;
  const rows = scope ? Object.entries(split === "agent" ? scope.byAgent : scope.byModel).sort(([, a], [, b]) => b.inputTokens + b.outputTokens - (a.inputTokens + a.outputTokens)) : [];
  const head = (
    <>
      <th>Agent steps</th>
      <th>Agent time</th>
      <th>Tokens in / out</th>
      <th>Largest context</th>
      <th>Cost</th>
      <th>Models</th>
    </>
  );
  const pickRange = (r: UsageRange) => {
    setRange(r);
    setUnit(DEFAULT_UNIT[r]);
  };
  return (
    <div className="home">
      <TopBar settings={settings} onSettings={onSettings} active="usage" />
      <section>
        <div className="section-head">
          <h2>Usage history</h2>
          {settings?.project && (
            <label className="small muted">
              <input type="checkbox" checked={allProjects} onChange={(e) => setAllProjects(e.target.checked)} /> All projects
            </label>
          )}
        </div>
        <div className="usage-filters">
          <div className="segmented" role="group" aria-label="Range">
            {RANGES.map((r) => (
              <button key={r} className={r === range ? "active" : ""} aria-pressed={r === range} onClick={() => pickRange(r)}>
                {RANGE_LABEL[r]}
              </button>
            ))}
          </div>
          <label className="small">
            By{" "}
            <select value={unit} onChange={(e) => setUnit(e.target.value as UsageUnit)}>
              {UNITS.map((u) => (
                <option key={u} value={u}>
                  {UNIT_LABEL[u].toLowerCase()}
                </option>
              ))}
            </select>
          </label>
          <div className="segmented" role="group" aria-label="Chart">
            {(Object.keys(METRIC_LABEL) as Metric[]).map((m) => (
              <button key={m} className={m === metric ? "active" : ""} aria-pressed={m === metric} onClick={() => setMetric(m)}>
                {METRIC_LABEL[m]}
              </button>
            ))}
          </div>
          <div className="segmented" role="group" aria-label="Split">
            {(["agent", "model"] as Split[]).map((s) => (
              <button key={s} className={s === split ? "active" : ""} aria-pressed={s === split} onClick={() => setSplit(s)}>
                By {s}
              </button>
            ))}
          </div>
        </div>
        {error && <ErrorNote error={error} />}
        {usage && (
          <p className="muted small">
            Counts the runs in this serve's data folder only: <code>{usage.dataFolder}</code>.
            {!usage.t3 && notes.t3Missing && <> {notes.t3Missing}</>}
          </p>
        )}
        {usage && !usage.available && <p className="muted">{notes.empty}</p>}
        {history && (
          <>
            <div className="usage-tiles">
              <div>
                <span className="muted small">Runs</span>
                <strong>{history.runs}</strong>
              </div>
              <div>
                <span className="muted small">Agent time</span>
                <strong>{history.ms ? hours(history.ms) : "–"}</strong>
              </div>
              <div>
                <span className="muted small">Tokens in / out</span>
                <strong>{tokensText(history, tokens)}</strong>
              </div>
              <div>
                <span className="muted small">Cost</span>
                <strong>
                  <CostText t={history} agents={Object.keys(history.byAgent)} empty="–" />
                </strong>
              </div>
            </div>
            <UsageChart history={history} split={split} metric={metric} picked={picked} onPick={setPicked} />
            <div className="section-head">
              <h3>
                By {split}
                {bucket ? `, ${bucketLabel(bucket, history.unit, true)}` : `, ${RANGE_LABEL[history.range].toLowerCase()}`}
              </h3>
              {bucket && (
                <button className="link small" onClick={() => setPicked(null)}>
                  Show the whole range
                </button>
              )}
            </div>
            <table className="runs usage">
              <thead>
                <tr>
                  <th>{split === "agent" ? "Agent" : "Model"}</th>
                  <th>Runs</th>
                  <th>Agent time</th>
                  <th>Tokens in / out</th>
                  <th>Cost</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(([key, t]) => (
                  <tr key={key}>
                    <td>{key}</td>
                    <td>{t.runs}</td>
                    <td>{t.ms ? hours(t.ms) : ""}</td>
                    <td>{tokensText(t, tokens)}</td>
                    <td>
                      <CostText t={t} agents={split === "agent" ? [key] : undefined} />
                    </td>
                  </tr>
                ))}
                {!rows.length && (
                  <tr>
                    <td className="muted">No runs with usage{bucket ? " in this bucket" : " in this range"}.</td>
                  </tr>
                )}
              </tbody>
            </table>
          </>
        )}
        <p className="muted small">{notes.about}</p>
      </section>
      <section>
        <h2>Usage by flow{bucket && history ? `, ${bucketLabel(bucket, history.unit, true)}` : ""}</h2>
        <table className="runs usage">
          <thead>
            <tr>
              <th>Flow</th>
              <th>Runs</th>
              {head}
            </tr>
          </thead>
          <tbody>
            {byFlow.map(([name, rs]) => (
              <tr key={name}>
                <td>{name}</td>
                <td>{rs.length}</td>
                <UsageCells runs={rs} />
              </tr>
            ))}
            {usage && !runs.length && (
              <tr>
                <td className="muted">No runs with usage.</td>
              </tr>
            )}
          </tbody>
        </table>
      </section>
      <section>
        <h2>Usage by run{bucket && history ? `, ${bucketLabel(bucket, history.unit, true)}` : ""}</h2>
        <table className="runs usage">
          <thead>
            <tr>
              <th>Status</th>
              <th>Flow</th>
              <th>About</th>
              <th>Started</th>
              {head}
            </tr>
          </thead>
          <tbody>
            {runs.map((r) => (
              <tr key={r.runId} onClick={() => (location.hash = `#/run/${r.runId}`)}>
                <td>
                  <span className={`status status-${shownStatus(r.status)}`}>{shownStatus(r.status)}</span>
                </td>
                <td>
                  {r.flowName}
                  <EngineTag run={{ source: r.engine, agents: [] }} />
                </td>
                <td className="small">
                  <PrBadge pr={r.pr} /> <TicketLink ticket={r.ticket} /> {r.subject}
                </td>
                <td className="muted small">{new Date(r.startedAt).toLocaleString(undefined, { dateStyle: "short", timeStyle: "short" })}</td>
                <UsageCells runs={[r]} />
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </div>
  );
}

function Editor({ initial, source, overridesBuiltIn, overrides, library, ids, settings, onSettings, go, onSaved, onDeleted }: { initial: Flow; source: FlowSource | undefined; overridesBuiltIn: boolean; overrides: BrokenOverride[]; library: Map<string, Flow>; ids: FlowLibrary; settings: Settings | null; onSettings: (s: Settings) => void; go: (h: string) => void; onSaved: (f: Flow, source: FlowSource, overridesBuiltIn: boolean) => void; onDeleted: (check: DeleteCheck) => void }) {
  const [deleting, setDeleting] = useState(false);
  const [sharing, setSharing] = useState(false);
  const del = deleteLabel(source, overridesBuiltIn);
  const [hist, setHist] = useState(() => undoHistory.start(initial));
  const flow = hist.present;
  // Server answers (save, install) swap the flow in place, without an undo step.
  const setFlow = useCallback((f: Flow | ((f: Flow) => Flow)) => setHist((h) => undoHistory.replace(h, typeof f === "function" ? f(h.present) : f)), []);
  const project = settings?.project ?? null;
  const t3Cli = !!settings?.t3Cli;
  const [picked, setPicked] = useState<SaveTarget | null>(null);
  const target = picked ?? defaultTarget(project, source);
  const note = saveNote(source, target, project);
  const [selected, setSelected] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [toast, setToast] = useState<string>("");
  const [showIssues, setShowIssues] = useState(false);
  const [runDialog, setRunDialog] = useState(false);
  const wrapper = useRef<HTMLDivElement>(null);
  const rf = useReactFlow();
  const lib = useMemo(() => new Map(library).set(flow.id, flow), [library, flow]);

  const change = useCallback((next: Flow, key?: string) => {
    setHist((h) => undoHistory.record(h, next, { key: key ?? undoHistory.editKey(h.present, next), at: Date.now() }));
    setDirty(true);
  }, []);

  // Undo and redo keep the version the server last gave, so a save after an undo isn't stale.
  const undoRedo = useCallback(
    (dir: "undo" | "redo") => {
      const next = dir === "undo" ? undoHistory.undo(hist) : undoHistory.redo(hist);
      if (next === hist) return;
      setHist(undoHistory.replace(next, { ...next.present, version: hist.present.version }));
      setDirty(true);
      if (selected && !next.present.nodes.some((n) => n.id === selected)) setSelected(null);
    },
    [hist, selected],
  );

  useEffect(() => {
    if (runDialog) return;
    const onKey = (e: KeyboardEvent) => {
      const action = undoHistory.historyShortcut(e);
      if (!action) return;
      e.preventDefault();
      undoRedo(action);
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [runDialog, undoRedo]);

  const fitSoon = () => setTimeout(() => rf.fitView({ padding: 0.15, duration: 200, maxZoom: 1 }), 250);

  // Lay out flows that were written by hand (no positions) once, on open. The layout is
  // the starting point, so it is not an undo step. It only fills in positions, so an edit
  // made while it ran stays, and so does its undo step.
  useEffect(() => {
    if (initial.nodes.some((n) => !n.position))
      autoLayout(initial, library).then((laid) => {
        const at = new Map(laid.nodes.map((n) => [n.id, n.position]));
        setHist((h) =>
          undoHistory.replace(h, {
            ...h.present,
            startPosition: h.present.startPosition ?? laid.startPosition,
            nodes: h.present.nodes.map((n) => (n.position || !at.get(n.id) ? n : { ...n, position: at.get(n.id) })),
          }),
        );
        setDirty(true);
        fitSoon();
      });
  }, []);

  const issues: Issue[] = useMemo(() => checkReadiness(flow, lib), [flow, lib]);
  const issueCounts = useMemo(() => issuesByNode(flow, issues), [issues, flow]);
  const graph = useMemo(() => toReactFlow(flow, lib, { issuesByNode: issueCounts, selected, t3Cli }), [flow, lib, issueCounts, selected, t3Cli]);
  const [canvasNodes, keepSizes] = useMeasured(graph.nodes);

  // React Flow removes a node's edges and the node in separate calls; one key for the
  // whole event makes the delete a single undo step.
  const removal = useRef<string | null>(null);
  const removalKey = () => {
    if (!removal.current) {
      removal.current = `remove:${Date.now()}`;
      setTimeout(() => (removal.current = null));
    }
    return removal.current;
  };

  const onNodesChange = useCallback(
    (changes: NodeChange[]) => {
      keepSizes(changes);
      let next = flow;
      for (const c of changes) {
        if (c.type === "position" && c.position) {
          if (c.id === START_ID) next = { ...next, startPosition: c.position };
          else next = { ...next, nodes: next.nodes.map((n) => (n.id === c.id ? { ...n, position: c.position } : n)) };
        } else if (c.type === "select") {
          if (c.selected) setSelected(c.id === START_ID ? null : c.id);
          else if (selected === c.id) setSelected(null);
        } else if (c.type === "remove" && c.id !== START_ID) {
          next = { ...next, nodes: next.nodes.filter((n) => n.id !== c.id), edges: next.edges.filter((e) => e.from !== c.id && e.to !== c.id), start: next.start.filter((s) => s !== c.id) };
        }
      }
      if (next !== flow) change(next, changes.some((c) => c.type === "remove") ? removalKey() : undefined);
    },
    [flow, selected, change, keepSizes],
  );

  const onEdgesChange = useCallback(
    (changes: EdgeChange[]) => {
      const removed = new Set(changes.filter((c) => c.type === "remove").map((c) => c.id));
      if (!removed.size) return;
      change(
        {
          ...flow,
          start: flow.start.filter((to) => !removed.has(`${START_ID}->${to}`)),
          edges: flow.edges.filter((e) => !removed.has(`${e.from}/${e.exit}->${e.to}`)),
        },
        removalKey(),
      );
    },
    [flow, change],
  );

  const onConnect = useCallback(
    (c: Connection) => {
      if (!c.source || !c.target || c.target === START_ID) return;
      if (c.source === START_ID) {
        if (!flow.start.includes(c.target)) change({ ...flow, start: [...flow.start, c.target] });
        return;
      }
      const edge = { from: c.source, exit: c.sourceHandle ?? "", to: c.target };
      if (flow.edges.some((e) => e.from === edge.from && e.exit === edge.exit && e.to === edge.to)) return;
      change({ ...flow, edges: [...flow.edges, edge] });
    },
    [flow, change],
  );

  const addNode = (kind: NodeKind, position: { x: number; y: number }) => {
    let n = 1;
    while (flow.nodes.some((x) => x.id === `${kind}-${n}`)) n++;
    const taken = rf.getNodes().map((x) => ({ ...x.position, width: x.measured?.width ?? NEW_BLOCK.width, height: x.measured?.height ?? NEW_BLOCK.height }));
    const box = wrapper.current?.getBoundingClientRect();
    const corner = box && rf.screenToFlowPosition({ x: box.x, y: box.y });
    const far = box && rf.screenToFlowPosition({ x: box.right, y: box.bottom });
    const visible = corner && far ? { ...corner, width: far.x - corner.x, height: far.y - corner.y } : undefined;
    const node = newNode(kind, `${kind}-${n}`, freeSpot(position, taken, NEW_BLOCK, visible));
    change({ ...flow, nodes: [...flow.nodes, node] });
    setSelected(node.id);
  };

  const renameNode = (from: string, raw: string) => {
    const to = raw.toLowerCase().replace(/[^a-z0-9-]/g, "-");
    if (!to || flow.nodes.some((n) => n.id === to)) return setToast(`Id "${to}" is taken or empty.`);
    change({
      ...flow,
      nodes: flow.nodes.map((n) => {
        const renamed = n.id === from ? { ...n, id: to } : n;
        return renamed.kind === "agent" && renamed.continueThreadOf === from ? { ...renamed, continueThreadOf: to } : renamed;
      }),
      edges: flow.edges.map((e) => ({ ...e, from: e.from === from ? to : e.from, to: e.to === from ? to : e.to })),
      start: flow.start.map((s) => (s === from ? to : s)),
    });
    setSelected(to);
  };

  const save = async () => {
    try {
      const res = await api.save(flow, target);
      setFlow(res.flow);
      onSaved(res.flow, res.source, res.overridesBuiltIn);
      setDirty(false);
      setToast(`Saved to ${res.file}. ${res.issues.length ? `Not ready to run: ${res.issues.length} issue(s).` : "Ready to run."}`);
    } catch (e) {
      setToast(`Not saved: ${shown(e).message}`);
    }
  };

  const install = async () => {
    try {
      if (dirty) await save();
      const res = await api.install(flow.id);
      setFlow((f) => ({ ...f, version: res.version }));
      setToast(`Installed v${res.version} at ${res.path}. ${res.note}`);
    } catch (e) {
      setToast(`Not installed: ${shown(e).message}`);
    }
  };

  const selectedNode = flow.nodes.find((n) => n.id === selected) ?? null;

  return (
    <div className="editor">
      <header className="topbar">
        <button className="ghost" onClick={() => go("#/")}>
          ← Flows
        </button>
        <strong>{flow.name}</strong>
        <SourceBadge source={source} project={project} />
        <span className="muted small">v{flow.version}{dirty ? " · unsaved" : ""}</span>
        <button className={`ready-badge ${issues.length ? "not-ready" : "ready"}`} onClick={() => setShowIssues((s) => !s)}>
          {issues.length ? `Not ready · ${issues.length}` : "Ready"}
        </button>
        <span className="spacer" />
        <button className="ghost" onClick={() => undoRedo("undo")} disabled={!undoHistory.canUndo(hist)} title={`Undo (${MOD}Z)`} aria-label="Undo">
          ↶ Undo
        </button>
        <button className="ghost" onClick={() => undoRedo("redo")} disabled={!undoHistory.canRedo(hist)} title={`Redo (${MOD}⇧Z)`} aria-label="Redo">
          ↷ Redo
        </button>
        <ProjectPicker settings={settings} onSettings={onSettings} />
        <button className="ghost" onClick={() => autoLayout(flow, lib).then((f) => (change(f), fitSoon()))}>
          Auto-arrange
        </button>
        <TargetPicker target={target} onChange={setPicked} project={project} label="Save to" source={source} />
        <button onClick={save} disabled={!dirty}>
          Save
        </button>
        {settings?.t3Cli && (
          <button onClick={install} disabled={!!issues.length || !settings.workflowsDir} title={settings.workflowsDir ? `Writes ${settings.workflowsDir}` : "Set T3CODE_WORKFLOWS to install"}>
            Install in T3
          </button>
        )}
        <button className="primary" disabled={!!issues.length} onClick={() => setRunDialog(true)}>
          Run…
        </button>
        <button className="ghost" disabled={!source} onClick={() => setSharing(true)} title={source ? "Copy to the project, or export to a file" : "Save the flow first to share it"}>
          Share…
        </button>
        {del && (
          <button className="ghost danger" onClick={() => setDeleting(true)}>
            {del}
          </button>
        )}
        <ReportEntry />
      </header>
      {overrides.map((o) => (
        <div key={o.file} className="save-note small warning" role="alert">
          <WarningText parts={o.warning} /> Then reload this page.
          <details>
            <summary>What's wrong</summary>
            <ul>
              {o.problems.map((p, k) => (
                <li key={k}>
                  {p.message} <code>{p.detail}</code>
                </li>
              ))}
            </ul>
          </details>
        </div>
      ))}
      {note && dirty && <div className={`save-note small${note.warning ? " warning" : ""}`} role="note">{note.text}</div>}
      {showIssues && issues.length > 0 && (
        <ul className="issues floating">
          {issues.map((i, k) => {
            const idx = /^nodes\[(\d+)\]/.exec(i.path)?.[1];
            return (
              <li key={k} onClick={() => idx !== undefined && setSelected(flow.nodes[Number(idx)].id)}>
                <code>{i.code}</code> {i.message}
              </li>
            );
          })}
        </ul>
      )}
      <div className="body">
        <aside className="palette" aria-label="Blocks">
          <h3>Blocks</h3>
          {PALETTE.map((kind) => (
            <div
              key={kind}
              className={`palette-item chip-${kind}`}
              draggable
              title={kindHint(kind, t3Cli)}
              onDragStart={(e) => {
                e.dataTransfer.setData("application/agentflows-kind", kind);
                e.dataTransfer.effectAllowed = "move";
              }}
              onDoubleClick={() => wrapper.current && addNode(kind, rf.screenToFlowPosition(canvasCentre(wrapper.current.getBoundingClientRect(), NEW_BLOCK, rf.getZoom())))}
            >
              <strong>{KIND_LABEL[kind]}</strong>
              <span className="small">{kindHint(kind, t3Cli)}</span>
            </div>
          ))}
          <p className="muted small">Drag a block onto the canvas. Drag from an exit to a block to wire it. Select and press Backspace to delete.</p>
        </aside>
        <div
          className="canvas"
          ref={wrapper}
          onDragOver={(e) => {
            e.preventDefault();
            e.dataTransfer.dropEffect = "move";
          }}
          onDrop={(e) => {
            e.preventDefault();
            const kind = e.dataTransfer.getData("application/agentflows-kind") as NodeKind;
            if (!kind) return;
            const at = rf.screenToFlowPosition({ x: e.clientX, y: e.clientY });
            addNode(kind, { x: at.x - NEW_BLOCK.width / 2, y: at.y - NEW_BLOCK.height / 2 });
          }}
        >
          <ReactFlow
            nodes={canvasNodes}
            edges={graph.edges}
            nodeTypes={nodeTypes}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            onConnect={onConnect}
            onNodeClick={(_, n) => setSelected(n.id === START_ID ? null : n.id)}
            onPaneClick={() => setSelected(null)}
            fitView
            minZoom={0.1}
            fitViewOptions={{ padding: 0.15, maxZoom: 1 }}
            deleteKeyCode={["Backspace", "Delete"]}
            defaultEdgeOptions={{ type: "smoothstep" }}
            proOptions={{ hideAttribution: true }}
          >
            <Background gap={20} />
            <Controls />
            <MiniMap pannable zoomable />
          </ReactFlow>
        </div>
        <EditInspector t3Cli={t3Cli} settings={settings} flow={flow} library={lib} selected={selectedNode} issues={issues} onChange={change} onRenameNode={renameNode} />
      </div>
      {deleting && <DeleteFlowDialog id={initial.id} onClose={() => setDeleting(false)} onDeleted={(check) => (setDeleting(false), onDeleted(check))} />}
      {sharing && <ShareDialog id={initial.id} source={source} dirty={dirty} project={project} lib={ids} onClose={() => setSharing(false)} onCopied={(id) => (setSharing(false), go(`#/flow/${id}`))} />}
      {runDialog && <RunDialog flow={flow} source={source} library={lib} settings={settings} onClose={() => setRunDialog(false)} onStarted={(id) => go(`#/run/${id}`)} dirty={dirty} save={save} />}
      {toast && (
        <div className="toast" role="status" onClick={() => setToast("")}>
          {toast}
        </div>
      )}
    </div>
  );
}

function RunDialog({ flow, source, library, settings, prefill, rerunOf, note, retryOf, onClose, onStarted, dirty, save }: { flow: Flow; source: FlowSource | undefined; library: Map<string, Flow>; settings: Settings | null; prefill?: Record<string, string>; rerunOf?: RunView; note?: string; retryOf?: string; onClose: () => void; onStarted: (id: string) => void; dirty: boolean; save: () => Promise<void> }) {
  // A default shows as the field's placeholder; a field left blank takes it at start.
  const [input, setInput] = useState<Record<string, string>>(() => ({ ...Object.fromEntries(flow.inputs.map((i) => [i.id, ""])), ...prefill }));
  const filled = { ...input, ...Object.fromEntries(flow.inputs.map((i) => [i.id, input[i.id] || i.default || ""])) };
  const shared = sharedProject(flow, settings?.project ?? null, prefill);
  const fromProject = startNote(source, settings?.project ?? null);
  const [pick] = useState(() => (rerunOf ? rerunPick(settings, rerunOf) : { mode: defaultMode(settings), agent: "", model: "" }));
  const [mode, setMode] = useState<RunSource>(pick.mode);
  const modes = startModes(settings);
  const [agentPick, setAgentPick] = useState<AgentPick>({ agent: pick.agent, model: pick.agent ? pick.model : "" });
  const { agent, model } = agentPick;
  // The agents' models, asked for when the picker first opens: detection opens a session per agent.
  const [agentModels, setAgentModels] = useState<AgentModels[] | null>(null);
  const [modelsLoading, setModelsLoading] = useState(false);
  const [modelsError, setModelsError] = useState<string | null>(null);
  const loadModels = () => {
    if (agentModels || modelsLoading) return;
    setModelsLoading(true);
    setModelsError(null);
    api.agentModels().then((r) => setAgentModels(r.agents), (e) => setModelsError(shown(e).message)).finally(() => setModelsLoading(false));
  };
  const groups = useMemo(() => inputGroups(flow, library), [flow, library]);
  const rows = useMemo(() => stepRows(flow, library, mode === "runner" ? agentPick : { agent: "", model: "" }, agentModels, settings?.runtimeMode ?? null), [flow, library, mode, agentPick, agentModels, settings?.runtimeMode]);
  const flowRows = useMemo(() => stepRows(flow, library, { agent: "", model: "" }, agentModels, settings?.runtimeMode ?? null), [flow, library, agentModels, settings?.runtimeMode]);
  const [error, setError] = useState<ShownError | null>(null);
  const [starting, setStarting] = useState(false);
  const [question, setQuestion] = useState<Question | null>(null);
  const [picks, setPicks] = useState<Picks>({});
  // The project's flows and sims to trust before this one runs (#165), from the server's refusal.
  const [trust, setTrust] = useState<TrustAsk | null>(null);
  const asking = mode === "runner" && !agent && question;
  const unanswered = !!asking && !Object.keys(substitutionsBody(question, picks)).length;
  // A failed start may have changed what the store maps, so the skill note is read again after each.
  const [tries, setTries] = useState(0);
  // Shown under the runner choice: its agent and model, and the questions and errors that block a start.
  const runnerFields = (
    <>
      {mode === "runner" && (
        <div className="field">
          <span className="field-label">Agent and model</span>
          <AgentPicker pick={agentPick} onPick={setAgentPick} agentNames={settings?.agents ?? []} agents={agentModels} loading={modelsLoading} error={modelsError} onOpen={loadModels} rows={flowRows} flow={flow} library={library} />
          {rerunOf && pick.agent && agent === pick.agent && model === pick.model && <span className="field-hint">As the earlier run.</span>}
        </div>
      )}
      {mode === "runner" && <SkillNotes flowId={flow.id} mode="runner" agent={agent} project={shared ?? filled.project ?? null} refresh={tries} />}
      {asking && <SubstitutionQuestion question={question} picks={picks} onPicks={setPicks} />}
      {unanswered && <span className="field-hint">Pick an agent for at least one model to start.</span>}
      {settings?.agentsError && <div className="error small">The agent config does not load: {settings.agentsError}</div>}
    </>
  );
  return (
    <div className="dialog-backdrop" onClick={onClose}>
      <div className="dialog wide" role="dialog" aria-label="Start a run" onClick={(e) => e.stopPropagation()}>
        <h2>
          Run “{flow.name}” <SourceBadge source={source} project={settings?.project ?? null} />
        </h2>
        {fromProject && (
          <p className="small start-warning" role="note">
            This flow comes from <code>{fromProject.folder}</code>. {fromProject.text}
          </p>
        )}
        {note && <p className="small">{note}</p>}
        <div className="run-cols">
          <div className="run-col">
            <h3 className="col-head">Inputs</h3>
            {shared && (
              <p className="small">
                Project <code>{shared}</code> <span className="muted">(change it at the top of the page)</span>
              </p>
            )}
            {groups.own.filter((i) => !(shared && i.id === "project")).map((i) => (
              <InputField key={i.id} input={i} value={input[i.id] ?? ""} onChange={(v) => setInput({ ...input, [i.id]: v })} flowId={flow.id} library={library} flow={flow} />
            ))}
            {groups.passedOn.inputs.length > 0 && (
              <details className="passed-on">
                <summary>
                  Passed on to {groups.passedOn.subflows.join(", ")} · {groups.passedOn.inputs.length} input{groups.passedOn.inputs.length === 1 ? "" : "s"}
                  {groups.passedOn.inputs.every((i) => !input[i.id] && i.default) ? ", all on their defaults" : ""}
                </summary>
                {groups.passedOn.inputs.map((i) => (
                  <InputField key={i.id} input={i} value={input[i.id] ?? ""} onChange={(v) => setInput({ ...input, [i.id]: v })} flowId={flow.id} library={library} flow={flow} />
                ))}
              </details>
            )}
          </div>
          <div className="run-col">
            <h3 className="col-head">Where it runs</h3>
        <div className="mode">
          {modes.map((m) => (
            <Fragment key={m.mode}>
              <label title={m.title}>
                <input type="radio" checked={mode === m.mode} disabled={m.disabled} onChange={() => setMode(m.mode)} /> {m.label}
              </label>
              {m.mode === "runner" && runnerFields}
              {m.mode === "t3" && mode === "t3" && <SkillNotes flowId={flow.id} mode="t3" agent="" project={shared ?? filled.project ?? null} refresh={tries} />}
            </Fragment>
          ))}
        </div>
        {mode !== "sim" && <StepTable rows={rows} settings={settings} />}
          </div>
        </div>
        {trust && <TrustQuestion ask={trust} />}
        {error && <ErrorNote error={error} />}
        <div className="dialog-buttons">
          <button className="ghost" onClick={onClose}>
            Cancel
          </button>
          <button
            className="primary"
            disabled={starting || unanswered}
            onClick={async () => {
              setStarting(true);
              try {
                if (dirty) await save();
                if (trust) {
                  try {
                    await api.trust(trust);
                  } catch (e) {
                    const refused = trustRefused(e);
                    setTrust(refused.trust);
                    setError(refused.error);
                    setStarting(false);
                    return;
                  }
                  setTrust(null);
                }
                const answers = asking ? { substitutions: substitutionsBody(question, picks) } : {};
                const { runId } = await api.start(flow.id, { mode, input: shared ? { ...filled, project: shared } : filled, retryOf, ...(mode === "runner" && agent ? { agent, ...(model ? { model } : {}) } : {}), ...answers });
                onStarted(runId);
              } catch (e) {
                const asked = (e as { question?: Question }).question;
                const toTrust = (e as { trust?: TrustAsk }).trust ?? null;
                setTrust(toTrust);
                // A new question keeps the picks it still asks for.
                if (asked) {
                  setQuestion(asked);
                  setPicks({ ...firstPicks(asked), ...Object.fromEntries(Object.entries(picks).filter(([k]) => asked.asks.some((a) => a.key === k))) });
                }
                setError(asked || toTrust ? null : shown(e));
                setTries((n) => n + 1);
                setStarting(false);
              }
            }}
          >
            {starting ? "Starting…" : trust ? "Trust and start" : asking ? "Save and start" : "Start"}
          </button>
        </div>
      </div>
    </div>
  );
}

/** The project's flows and sims, with their command steps and the agent steps that approve their own requests (#288), for the user to read before trusting them (#165). */
function TrustQuestion({ ask }: { ask: TrustAsk }) {
  return (
    <div className="start-warning small" role="group" aria-label="Trust this project">
      <p>{trustHeadline(ask)} Read them, then trust the project to start. A change to any of these files asks again.</p>
      <ul>
        {ask.files.map((f) => (
          <li key={f.file}>
            <code>.agentflows/{visible(f.file)}</code>
            {!ask.firstTime && ask.changed.includes(f.file) && <strong> (new or changed)</strong>}
            {(f.commands.length > 0 || f.agents.length > 0) && (
              <ul>
                {f.commands.map((c, i) => (
                  <li key={`c${i}`}>
                    Command step {visible(c.node)}: <code>{visible(c.command)}</code>
                  </li>
                ))}
                {f.agents.map((a, i) => (
                  <li key={`a${i}`}>
                    Agent step {visible(a.node)}: <code>{visible(a.mode)}</code>, so it approves its own requests without asking
                  </li>
                ))}
              </ul>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** One input of the Run dialog: a readable label with its id, whether it's required, what it's for, and its default as the placeholder. */
function InputField({ input: i, value, onChange, flow, flowId, library }: { input: FlowInput; value: string; onChange: (v: string) => void; flow: Flow; flowId: string; library: Map<string, Flow> }) {
  const users = i.description ? [] : stepsUsing(flowId, new Map(library).set(flow.id, flow), i.id);
  const hint = i.description ?? (users.length ? `No description. Used in: ${users.join(", ")}.` : "No description, and no step reads it.");
  return (
    <label className="field">
      <span className="field-label">
        {inputLabel(i.id)} <code className="input-id">{i.id}</code> <span className={i.required ? "req" : "opt"}>{i.required ? "required" : "optional"}</span>
      </span>
      <span className={`field-hint above ${i.description ? "" : "muted"}`}>{hint}</span>
      <input className="mono" value={value} placeholder={i.default ? `${i.default}  (default)` : ""} aria-required={i.required || undefined} onChange={(e) => onChange(e.target.value)} />
    </label>
  );
}

const WHY = { flow: "the flow", picked: "your pick" } as const;

/** Each agent step of this start (#127, #525): the agent, model and effort it runs on, and its runtime mode, so a step that approves its own requests is never a surprise. */
function StepTable({ rows, settings }: { rows: StepRow[]; settings: Settings | null }) {
  if (settings?.runtimeModeError) return <div className="error small">{settings.runtimeModeError}</div>;
  // Until settings say the default mode, a step's mode isn't known, and a guess could hide one that approves its own requests.
  if (!settings?.runtimeMode || !rows.length) return null;
  const from = { node: "set on the step", default: settings?.runtimeModeSet ? "default from config.json" : "built-in default", continued: "continues an earlier step's thread" };
  return (
    <div className="field">
      <span className="field-label">Agent steps</span>
      <div className="step-table-wrap">
        <table className="step-table small">
          <thead>
            <tr>
              <th>Step</th>
              <th>Agent</th>
              <th>Model</th>
              <th>Effort</th>
              <th>Set by</th>
              <th>Mode</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={`${r.flowId}/${r.nodeId}`} className={r.mode === "approval-required" ? "" : "warn-row"}>
                <td>{r.label}</td>
                <td>{r.agent ?? <span className="muted">none</span>}</td>
                <td>{r.model ?? <span className="muted">{r.agent ? `${r.agent}'s default` : "–"}</span>}</td>
                <td>{r.effort ?? <span className="muted">–</span>}</td>
                <td className="muted">{WHY[r.why]}</td>
                <td title={from[r.from]}>
                  <code className={r.mode === "approval-required" ? "" : "warn"}>{r.mode}</code>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <span className="field-hint">{RUNTIME_MODE_HINT} Hover a mode to see where it comes from.</span>
    </div>
  );
}

function RunView({ runId, library: activeLibrary, sources, settings, go }: { runId: string; library: Map<string, Flow>; sources: Record<string, FlowSource>; settings: Settings | null; go: (h: string) => void }) {
  const t3Cli = !!settings?.t3Cli;
  const [detail, setDetail] = useState<ShownRun>();
  const [implementing, setImplementing] = useState(false);
  const [rerunning, setRerunning] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [handingOff, setHandingOff] = useState(false);
  const [reporting, setReporting] = useState(false);
  const [handoffNote, setHandoffNote] = useState<HandoffNote | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  // Counts canvas clicks, so clicking the same step again opens and scrolls to its entry again.
  const [clicks, setClicks] = useState(0);
  const rf = useReactFlow();
  const [problem, setProblem] = useState<RunProblem | null>(null);
  useEffect(() => {
    setProblem(null);
    return watchRun(runId, setDetail, setProblem);
  }, [runId]);
  // The run's own flows, from its project, so a project switch does not lose its canvas.
  const runFlows = JSON.stringify(detail?.flows ?? {});
  const library = useMemo(() => new Map([...activeLibrary, ...Object.entries(JSON.parse(runFlows) as Record<string, Flow>)]), [activeLibrary, runFlows]);
  const flow = detail ? library.get(detail.flowId) : undefined;
  const asSaved = useMemo(() => (flow && detail ? toReactFlow(flow, library, { detail, selected, t3Cli }) : { nodes: [], edges: [] }), [flow, detail, library, selected, t3Cli]);
  const [laidOut, setLaidOut] = useState<Flow>();
  useEffect(() => {
    if (flow && flow.nodes.some((n) => !n.position)) autoLayout(flow, library).then(setLaidOut);
  }, [flow]);
  const shown = useMemo(() => (laidOut && flow && detail ? toReactFlow(laidOut, library, { detail, selected, t3Cli }) : asSaved), [laidOut, asSaved, t3Cli]);
  const [canvasNodes, keepSizes] = useMeasured(shown.nodes);
  const runs = useMemo(() => (flow ? nodeRuns(flow, detail) : new Map()), [flow, detail]);
  const active = [...runs].find(([, r]) => r.status === "waiting")?.[0] ?? [...runs].find(([, r]) => r.status === "running")?.[0];
  const focus = (view: { fitView: typeof rf.fitView }) =>
    view.fitView({ ...(active && { nodes: [{ id: active }] }), padding: 0.15, duration: 200, maxZoom: 1 });
  useEffect(() => {
    setTimeout(() => focus(rf), 250);
  }, [laidOut, flow?.id, active]);
  // Loading, or why the run can't show, with a way back: never "Loading run…" for good (#378).
  const page = runPage(runId, detail, !!flow, problem);
  if (page.kind !== "ready" || !detail || !flow) {
    const back = runBack(runId, detail);
    return (
      <div className="home">
        <div className="page-head">
          {page.kind === "problem" ? (
            <button className="ghost" onClick={() => go(back.href)}>
              ← {back.label}
            </button>
          ) : (
            <span className="muted">Loading run…</span>
          )}
          <span className="spacer" />
          <ReportEntry />
        </div>
        {page.kind === "problem" && (
          <section className="run-problem" role="alert">
            <h2>{page.title}</h2>
            <p>{page.message}</p>
            <p className="muted small mono">{runId}</p>
          </section>
        )}
      </div>
    );
  }
  const result = detail.run.result as { ending?: string; message?: string } | null;
  const chain = library.get("implement-chain");
  const rerun = canRerun(detail.run)
    ? Object.fromEntries(flow.inputs.filter((i) => detail.run.input?.[i.id] != null).map((i) => [i.id, String(detail.run.input![i.id])]))
    : undefined;
  // Every action runEndActions can list needs its click here: the type refuses one left out.
  const endActionClicks: Record<RunEndAction, () => void> = { "Run again": () => setRerunning(true), "Edit flow": () => go(`#/flow/${flow.id}`), "Report a problem": () => setReporting(true) };
  const plan = result?.ending === "planned" ? /\/\S+\/plan\.md/.exec(result.message ?? "")?.[0] : undefined;
  return (
    <div className="editor">
      <header className="topbar">
        <button className="ghost" onClick={() => go(detail.run.parentRunId ? `#/run/${detail.run.parentRunId}` : "#/")}>
          ← {detail.run.parentRunId ? "Parent run" : "Flows"}
        </button>
        <strong className="run-title" title={detail.run.title}>
          {detail.run.title}
        </strong>
        <span className={`status status-${shownStatus(detail.run.status)}`}>{shownStatus(detail.run.status)}</span>
        <span className="muted small">read only · live</span>
        <RunTotal runId={detail.run.runId} cost={detail.cost} />
        <span className="spacer" />
        {plan && chain && (
          <button className="primary" onClick={() => setImplementing(true)}>
            Implement this plan
          </button>
        )}
        {detail.retryOf && (
          <button className="ghost" onClick={() => go(`#/run/${detail.retryOf}`)}>
            Retry of an earlier run
          </button>
        )}
        {detail.retries?.map((id, i) => (
          <button key={id} className="ghost" onClick={() => go(`#/run/${id}`)}>
            Retry {i + 1}
          </button>
        ))}
        {detail.retry && chain && (
          <button className="ghost" onClick={() => setRetrying(true)}>
            Retry build
          </button>
        )}
        {canHandOff(detail) && (
          <button className="ghost" onClick={() => (setHandoffNote(null), setHandingOff(true))}>
            Continue in…
          </button>
        )}
        {runEndActions(detail.run).map((a) => (
          <button key={a} className="ghost" onClick={endActionClicks[a]}>
            {a}
          </button>
        ))}
      </header>
      {reporting && <ReportDialog runId={runId} onClose={() => setReporting(false)} />}
      {handingOff && <HandoffDialog runId={runId} onClose={() => setHandingOff(false)} onSent={(note) => (setHandingOff(false), setHandoffNote(note))} />}
      {rerunning && rerun && (
        <RunDialog flow={flow} source={sources[flow.id]} library={library} settings={settings} prefill={rerun} rerunOf={detail} onClose={() => setRerunning(false)} onStarted={(id) => go(`#/run/${id}`)} dirty={false} save={async () => {}} />
      )}
      {retrying && detail.retry && chain && (
        <RunDialog
          flow={chain}
          source={sources[chain.id]}
          library={library}
          settings={settings}
          prefill={detail.retry.input}
          rerunOf={detail}
          note={`Starts at Build with the plan you approved, ${detail.retry.worktree ? `in the earlier worktree ${detail.retry.worktree}` : "in a fresh worktree (the earlier one is gone)"}.`}
          retryOf={runId}
          onClose={() => setRetrying(false)}
          onStarted={(id) => go(`#/run/${id}`)}
          dirty={false}
          save={async () => {}}
        />
      )}
      {implementing && plan && chain && (
        <RunDialog flow={chain} source={sources[chain.id]} library={library} settings={settings} prefill={{ ticket: plan }} rerunOf={detail} onClose={() => setImplementing(false)} onStarted={(id) => go(`#/run/${id}`)} dirty={false} save={async () => {}} />
      )}
      <div className="body run">
        <div className="canvas">
          <ReactFlow
            nodes={canvasNodes}
            edges={shown.edges}
            nodeTypes={nodeTypes}
            onNodesChange={keepSizes}
            onInit={(instance) => setTimeout(() => focus(instance), 400)}
            nodesDraggable={false}
            nodesConnectable={false}
            onNodeClick={(_, n) => (setSelected(n.id === START_ID ? null : n.id), setClicks((c) => c + 1))}
            onPaneClick={() => setSelected(null)}
            fitView
            minZoom={0.1}
            fitViewOptions={{ padding: 0.1, maxZoom: 1 }}
            defaultEdgeOptions={{ type: "smoothstep" }}
            proOptions={{ hideAttribution: true }}
          >
            <Background gap={20} />
            <Controls showInteractive={false} />
          </ReactFlow>
        </div>
        <RunInspector clicks={clicks} flow={flow} detail={detail} selected={flow.nodes.find((n) => n.id === selected) ?? null} onOpenRun={(id) => go(`#/run/${id}`)} onSelect={(id) => (setSelected(id), setClicks((c) => c + 1))} handoffNote={handoffNote} />
      </div>
    </div>
  );
}
