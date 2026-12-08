import { Marked } from "marked";
import { decodeSafe, fileUrl, outputsIn, PATH, splitVerdict } from "./outputs.ts";
import { useEffect, useMemo, useRef, useState } from "react";
import { EFFORT_ID, effortOption } from "../../src/model/effort.ts";
import { attemptOf, isLaunchStep, nodeIdOfStep, RUNTIME_MODES, type AgentNode, type Exit, type Flow, type FlowNode } from "../../src/model/flow.ts";
import type { Issue } from "../../src/model/validate.ts";
import { isOpenRun, isQueued, type RunStep, type RunView } from "../../src/model/run.ts";
import { api } from "./api.ts";
import { costLabel, resumeCommand, transcriptEntries } from "./transcript.ts";
import { modelRows, ranLine } from "./substitution.ts";
import type { Transcript } from "../../src/server/run-source.ts";
import { exitOfStep, nodeRuns } from "./graph.ts";
import { idHint, kindHint, runThreadWord, threadWord, timeoutHint } from "./hostText.ts";
import { KIND_LABEL } from "./nodes.tsx";
import { TemplateField } from "./TemplateField.tsx";
import { modelGroups, pickerValue, withSaved } from "./model-picker.ts";
import type { AgentModels } from "../../src/server/agent-models.ts";
import { RUNTIME_MODE_HINT } from "./runtime-mode-text.ts";
import { committedBaseRef, continuedFrom, DEFAULT_BASE_REF, type ModeSettings, runtimeModeDefault, runtimeModePatch, workspaceDefault, workspacePatch, worktreePatch } from "./step-options.ts";

// Detection opens a session per agent, so the page asks once and every inspector shares the answer. A failed answer
// isn't kept, so the next inspector asks again.
type Detected = { agents: AgentModels[] } | { error: string };
let detected: Promise<Detected> | undefined;
const detectModels = (fresh = false) => {
  if (fresh || !detected) {
    const mine = api.agentModels(fresh).then(
      (r): Detected => (Array.isArray(r?.agents) ? { agents: r.agents } : { error: "the server's answer had no agents" }),
      (e: Error): Detected => ({ error: e.message }),
    );
    detected = mine;
    mine.then((d) => "error" in d && detected === mine && (detected = undefined));
  }
  return detected;
};

type Props = {
  flow: Flow;
  library: Map<string, Flow>;
  selected: FlowNode | null;
  issues: Issue[];
  onChange: (flow: Flow) => void;
  onRenameNode: (from: string, to: string) => void;
  /** T3's CLI is set; without it the hints don't name T3 (#76). */
  t3Cli: boolean;
  /** The runtime mode a step that sets none runs in, for the inspector's hint. */
  settings: ModeSettings;
};

function Field({ label, children, hint }: { label: string; children: React.ReactNode; hint?: string }) {
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      {children}
      {hint && <span className="field-hint">{hint}</span>}
    </label>
  );
}

function ExitsEditor({ exits, onChange, noun, withReason }: { exits: Exit[]; onChange: (x: Exit[]) => void; noun: string; withReason?: boolean }) {
  const set = (i: number, patch: Partial<Exit>) => onChange(exits.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  return (
    <div className="exits-editor">
      {exits.map((x, i) => (
        <div className="exit-row" key={i}>
          <input value={x.name} placeholder="Name" aria-label={`${noun} name`} onChange={(e) => set(i, { name: e.target.value })} />
          <input value={x.id} placeholder="id" aria-label={`${noun} id`} className="mono small" onChange={(e) => set(i, { id: e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, "-") })} />
          {withReason && (
            <label className="check" title="The person must give a reason">
              <input type="checkbox" checked={!!x.requireReason} onChange={(e) => set(i, { requireReason: e.target.checked || undefined })} />
              reason
            </label>
          )}
          <button className="ghost" aria-label={`Remove ${noun}`} onClick={() => onChange(exits.filter((_, j) => j !== i))}>
            ×
          </button>
        </div>
      ))}
      <button
        className="ghost"
        onClick={() => {
          let n = exits.length + 1;
          while (exits.some((x) => x.id === `${noun}-${n}`)) n++;
          onChange([...exits, { id: `${noun}-${n}`, name: `${noun[0].toUpperCase()}${noun.slice(1)} ${n}` }]);
        }}
      >
        + Add {noun}
      </button>
    </div>
  );
}

export function EditInspector({ flow, library, selected, issues, onChange, onRenameNode, t3Cli, settings }: Props) {
  const update = (patch: Partial<FlowNode>) =>
    onChange({ ...flow, nodes: flow.nodes.map((n) => (n.id === selected!.id ? ({ ...n, ...patch } as FlowNode) : n)) });
  // undefined while the agents are being detected. Only the latest request's answer is kept.
  const [detection, setDetection] = useState<Detected | undefined>(undefined);
  const request = useRef(0);
  const detect = (fresh: boolean) => {
    const mine = ++request.current;
    setDetection(undefined);
    detectModels(fresh).then((d) => mine === request.current && setDetection(d));
  };
  useEffect(() => {
    detect(false);
    return () => void request.current++;
  }, []);
  const agents = detection && "agents" in detection ? detection.agents : null;

  if (!selected) {
    return (
      <div className="inspector">
        <h2>Flow</h2>
        <Field label="Name">
          <input value={flow.name} onChange={(e) => onChange({ ...flow, name: e.target.value })} />
        </Field>
        <Field label="Description">
          <textarea rows={3} value={flow.description ?? ""} onChange={(e) => onChange({ ...flow, description: e.target.value })} />
        </Field>
        <Field label="Project" hint="Folder agents work in; {{input.project}} uses a run input">
          <input className="mono" value={flow.project ?? ""} onChange={(e) => onChange({ ...flow, project: e.target.value })} />
        </Field>
        <Field label="Inputs" hint="Values asked for when a run starts">
          <div className="exits-editor">
            {flow.inputs.map((input, i) => (
              <div className="exit-row" key={i}>
                <input className="mono small" value={input.id} aria-label="Input id" onChange={(e) => onChange({ ...flow, inputs: flow.inputs.map((x, j) => (j === i ? { ...x, id: e.target.value } : x)) })} />
                <input value={input.default ?? ""} placeholder="default" aria-label="Default" onChange={(e) => onChange({ ...flow, inputs: flow.inputs.map((x, j) => (j === i ? { ...x, default: e.target.value } : x)) })} />
                <label className="check">
                  <input type="checkbox" checked={!!input.required} onChange={(e) => onChange({ ...flow, inputs: flow.inputs.map((x, j) => (j === i ? { ...x, required: e.target.checked } : x)) })} />
                  req
                </label>
                <button className="ghost" aria-label="Remove input" onClick={() => onChange({ ...flow, inputs: flow.inputs.filter((_, j) => j !== i) })}>
                  ×
                </button>
              </div>
            ))}
            <button className="ghost" onClick={() => onChange({ ...flow, inputs: [...flow.inputs, { id: `input${flow.inputs.length + 1}` }] })}>
              + Add input
            </button>
          </div>
        </Field>
        <p className="muted">Version {flow.version}. Installing a changed flow raises it.</p>
        <IssueList issues={issues} />
      </div>
    );
  }

  const n = selected;
  const effort = n.kind === "agent" && effortOption(n.model?.options)?.value;
  const current = n.kind === "agent" && n.model ? pickerValue(agents, n.model.instanceId, n.model.model, typeof effort === "string" ? effort : undefined) : "";
  const picker = withSaved(modelGroups(agents), agents, current);
  const detectionHint = !detection ? "Finding the agents on this machine…" : "error" in detection ? `Couldn't detect the agents (${detection.error}), so this is the fixed list.` : undefined;
  return (
    <div className="inspector">
      <h2>
        {KIND_LABEL[n.kind]} <span className="muted small">{kindHint(n.kind, t3Cli)}</span>
      </h2>
      <Field label="Name">
        <input value={n.name} onChange={(e) => update({ name: e.target.value })} />
      </Field>
      <Field label="Id" hint={idHint(t3Cli)}>
        <input className="mono" defaultValue={n.id} key={n.id} onBlur={(e) => e.target.value !== n.id && onRenameNode(n.id, e.target.value)} />
      </Field>
      {n.kind === "agent" && (
        <>
          <Field label="Prompt" hint="{{input.x}}, {{message}} and {{nodes.<id>.message}} are filled in; type {{ for a list">
            <TemplateField multiline rows={9} aria-label="Prompt" flow={flow} nodeId={n.id} value={n.prompt} onChange={(prompt) => update({ prompt })} />
          </Field>
          <Field label="Model" hint={[detectionHint, picker.hint].filter(Boolean).join(" ") || undefined}>
            <select
              value={current}
              onChange={(e) => {
                const [instanceId, model, effort] = e.target.value.split("|");
                update({ model: instanceId ? { instanceId, model, ...(effort && { options: [{ id: EFFORT_ID, value: effort }] }) } : undefined });
              }}
            >
              <option value="">Flow default</option>
              {picker.groups.map((g) => (
                <optgroup key={g.label} label={g.label}>
                  {g.choices.map((m) => (
                    <option key={m.value} value={m.value}>
                      {m.label}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
            <button className="ghost small" disabled={!detection} onClick={(e) => (e.preventDefault(), detect(true))}>
              Detect agents again
            </button>
          </Field>
          <Field label="Mode">
            <select value={n.interactionMode ?? "default"} onChange={(e) => update({ interactionMode: e.target.value === "plan" ? "plan" : undefined })}>
              <option value="default">Default</option>
              <option value="plan">Plan mode</option>
            </select>
          </Field>
          <StepOptions node={n} flow={flow} settings={settings} update={update} />
          <Field label={`Continue ${threadWord(t3Cli)} of`} hint={`Reuse an agent node's ${threadWord(t3Cli)} (itself: keep context on loops)`}>
            <select value={n.continueThreadOf ?? ""} onChange={(e) => update({ continueThreadOf: e.target.value || undefined })}>
              <option value="">New {threadWord(t3Cli)}</option>
              {flow.nodes
                .filter((x) => x.kind === "agent")
                .map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name}
                  </option>
                ))}
            </select>
          </Field>
          <Field label="Exits" hint="The agent picks one when it finishes">
            <ExitsEditor noun="exit" exits={n.exits} onChange={(exits) => update({ exits })} />
          </Field>
        </>
      )}
      {n.kind === "human" && (
        <>
          <Field label="Question">
            <TemplateField aria-label="Question" flow={flow} nodeId={n.id} value={n.title} onChange={(title) => update({ title })} />
          </Field>
          <Field label="Choices">
            <ExitsEditor noun="choice" withReason exits={n.choices} onChange={(choices) => update({ choices })} />
          </Field>
          <Field label="Timeout" hint='e.g. "2 days"; wire a "timeout" exit or the run stops'>
            <input value={n.timeout ?? ""} onChange={(e) => update({ timeout: e.target.value || undefined })} />
          </Field>
        </>
      )}
      {n.kind === "command" && (
        <>
          <Field label="Command" hint="Runs in the project folder; exit code 0 = pass">
            <TemplateField filter="sh" aria-label="Command" className="mono" flow={flow} nodeId={n.id} value={n.command} onChange={(command) => update({ command })} />
          </Field>
          <Field label="Working folder">
            <TemplateField filter="raw" aria-label="Working folder" className="mono" flow={flow} nodeId={n.id} value={n.cwd ?? ""} placeholder="flow project" onChange={(cwd) => update({ cwd: cwd || undefined })} />
          </Field>
          <Field label="Timeout" hint={timeoutHint(t3Cli)}>
            <input value={n.timeout ?? ""} placeholder="30 minutes" onChange={(e) => update({ timeout: e.target.value || undefined })} />
          </Field>
        </>
      )}
      {n.kind === "condition" && (
        <Field label="Rules" hint="First match wins; otherwise is always last">
          <div className="exits-editor">
            {n.rules.map((r, i) => (
              <div className="exit-row" key={i}>
                <input value={r.name} aria-label="Rule name" onChange={(e) => update({ rules: n.rules.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)) })} />
                <input
                  type="number"
                  min={1}
                  className="small"
                  title="From visit"
                  aria-label="From visit"
                  value={r.fromVisit ?? ""}
                  onChange={(e) => update({ rules: n.rules.map((x, j) => (j === i ? { ...x, fromVisit: e.target.value ? Number(e.target.value) : undefined } : x)) })}
                />
                <input className="mono small" placeholder="regex" aria-label="Matches" value={r.matches ?? ""} onChange={(e) => update({ rules: n.rules.map((x, j) => (j === i ? { ...x, matches: e.target.value || undefined } : x)) })} />
                <button className="ghost" aria-label="Remove rule" onClick={() => update({ rules: n.rules.filter((_, j) => j !== i) })}>
                  ×
                </button>
              </div>
            ))}
            <button className="ghost" onClick={() => update({ rules: [...n.rules, { exit: `rule-${n.rules.length + 1}`, name: `From visit 3`, fromVisit: 3 }] })}>
              + Add rule
            </button>
          </div>
        </Field>
      )}
      {n.kind === "subflow" && (
        <Field label="Flow" hint="Its end nodes become this node's exits">
          <select value={n.flow} onChange={(e) => update({ flow: e.target.value })}>
            <option value="">Choose a flow</option>
            {[...library.values()]
              .filter((f) => f.id !== flow.id)
              .map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
          </select>
        </Field>
      )}
      {n.kind === "end" && (
        <Field label="Description">
          <input value={n.description ?? ""} onChange={(e) => update({ description: e.target.value || undefined })} />
        </Field>
      )}
      <IssueList issues={issues.filter((i) => i.path.startsWith(`nodes[${flow.nodes.indexOf(n)}]`))} />
    </div>
  );
}

/** An agent step's runtime mode and workspace. A step that continues another one's thread keeps that one's, so an unset
 * field is shown as kept; a set one stays editable, so the conflict it raises can be cleared. */
function StepOptions({ node: n, flow, settings, update }: { node: AgentNode; flow: Flow; settings: Props["settings"]; update: (patch: Partial<AgentNode>) => void }) {
  const keptFrom = continuedFrom(n, flow);
  const kept = keptFrom && `Kept from ${keptFrom}`;
  const keptHint = kept && `${kept}, whose thread this step continues`;
  const ws = n.workspace;
  return (
    <>
      <Field label="Runtime mode" hint={keptHint || RUNTIME_MODE_HINT}>
        <select value={n.runtimeMode ?? ""} disabled={!!kept && !n.runtimeMode} onChange={(e) => update(runtimeModePatch(e.target.value))}>
          <option value="">{kept || runtimeModeDefault(settings)}</option>
          {RUNTIME_MODES.map((m) => (
            <option key={m} value={m}>
              {m}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Workspace" hint={keptHint || (ws?.type === "worktree" ? "A new git worktree of the project from this base, made when the step starts" : undefined)}>
        <select value={ws?.type ?? ""} disabled={!!kept && !ws} onChange={(e) => update(workspacePatch(e.target.value, ws))}>
          <option value="">{kept || workspaceDefault(flow)}</option>
          <option value="root">The project folder</option>
          <option value="worktree">A new worktree</option>
        </select>
        {ws?.type === "worktree" && (
          <>
            <input
              className="mono"
              value={ws.baseRef}
              placeholder={DEFAULT_BASE_REF}
              aria-label="Worktree base"
              onChange={(e) => update(worktreePatch(ws, { baseRef: e.target.value }))}
              onBlur={() => committedBaseRef(ws.baseRef) !== ws.baseRef && update(worktreePatch(ws, { baseRef: committedBaseRef(ws.baseRef) }))}
            />
            <label className="check">
              <input type="checkbox" checked={!!ws.startFromOrigin} onChange={(e) => update(worktreePatch(ws, { startFromOrigin: e.target.checked }))} />
              start from origin (fetch the branch first)
            </label>
          </>
        )}
      </Field>
    </>
  );
}

function IssueList({ issues }: { issues: Issue[] }) {
  if (!issues.length) return null;
  return (
    <ul className="issues">
      {issues.map((i, k) => (
        <li key={k}>
          <code>{i.code}</code> {i.message}
        </li>
      ))}
    </ul>
  );
}

function resultText(step: RunStep): string {
  const r = step.result as any;
  if (r == null) return step.detail ?? "";
  if (typeof r === "string") return r;
  if (r.value?.message) return r.value.message;
  if (typeof r.message === "string") return r.message;
  if (r.choice) return `${r.choice}${r.reason ? `: ${r.reason}` : ""}`;
  if (typeof r.output === "string") return `exit code ${r.code}\n${r.output}`;
  return JSON.stringify(r, null, 2);
}

const escapeHtml = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
// Agent output is untrusted: raw HTML is shown as text and only web links and output files survive.
const markdown = new Marked({
  renderer: { html: ({ text }) => escapeHtml(text) },
  extensions: [
    {
      name: "path",
      level: "inline",
      start: (src) => src.match(PATH)?.index,
      tokenizer: (src) => {
        const m = src.match(PATH);
        return m?.index === 0 ? { type: "path", raw: m[0] } : undefined;
      },
      renderer: (t) => `<code class="path">${escapeHtml(t.raw)}</code>`,
    },
  ],
  walkTokens: (t) => {
    if (t.type !== "link" && t.type !== "image") return;
    const local = outputsIn(decodeSafe(t.href))[0];
    t.href = /^(https?:|mailto:)/i.test(t.href) ? t.href : local ? fileUrl(local) : "#";
  },
});

function Markdown({ text, className }: { text: string; className: string }) {
  const html = useMemo(() => markdown.parse(text, { async: false }), [text]);
  return (
    <div
      className={className}
      dangerouslySetInnerHTML={{ __html: html }}
      onClick={(e) => {
        const a = (e.target as HTMLElement).closest("a");
        if (a && a.getAttribute("href") !== "#") e.preventDefault(), window.open(a.href, "_blank", "noopener");
      }}
    />
  );
}

export const duration = (from: string, to: string | null) => {
  const min = Math.round(((to ? Date.parse(to) : Date.now()) - Date.parse(from)) / 60000);
  return min < 1 ? "<1 min" : min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${min % 60} min`;
};

const clock = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });

// T3 only says "cancelled" or gives a short error; say how long the step ran and why the run stopped.
function stopNote(s: RunStep, run: RunView["run"]): string {
  const what = s.detail === "cancelled" ? "was cancelled" : `failed (${s.detail ?? "no error was given"})`;
  const answer = s.kind === "agent" ? " The agent had not returned an answer." : "";
  const why = run.status === "cancelled" ? `\n\nThe run was cancelled: ${run.detail ?? "no reason was recorded"}.` : "";
  // The runner's own timeout (decision 8) names its limit; T3 has none.
  const limit = /\btimed out after ([^)\]]+)/.exec(s.detail ?? "")?.[1];
  if (limit) return `Timed out after ${limit}.${answer}${why}`;
  return `This step ${what} after running ${duration(s.startedAt, s.endedAt)}.${answer}${why}`;
}

function ReportDialog({ title, text, raw, onClose }: { title: string; text: string; raw?: boolean; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => ref.current?.showModal(), []);
  return (
    <dialog ref={ref} className="report" onClose={onClose} onClick={(e) => e.target === ref.current && ref.current.close()}>
      <header>
        <h2>{title}</h2>
        <button onClick={() => ref.current?.close()}>Close</button>
      </header>
      {raw ? <pre className="report-body raw">{text}</pre> : <Markdown className="report-body" text={text} />}
    </dialog>
  );
}

function Result({ title, text, raw }: { title: string; text: string; raw?: boolean }) {
  const [open, setOpen] = useState(false);
  if (!text) return null;
  return (
    <>
      {raw ? <pre className="result">{text}</pre> : <Markdown className="result report-body" text={text} />}
      <button className="small" onClick={() => setOpen(true)}>Open in window</button>
      {open && <ReportDialog title={title} text={text} raw={raw} onClose={() => setOpen(false)} />}
      <Outputs paths={outputsIn(text)} />
    </>
  );
}

const linkLabel = (url: string) => {
  const pr = /\/pull\/(\d+)/.exec(url)?.[1];
  const item = /_workitems\/edit\/(\d+)/.exec(url)?.[1];
  return pr ? `Pull request #${pr}` : item ? `Work item ${item}` : url.replace(/^https?:\/\//, "");
};

function Produced({ items }: { items: { target: string; step: string; how: string }[] }) {
  const files = items.filter((i) => i.target.startsWith("/"));
  const links = items.filter((i) => /^https?:\/\//.test(i.target));
  return (
    <>
      {links.length > 0 && (
        <ul className="produced">
          {links.map((l) => (
            <li key={l.target}>
              <a href={l.target} target="_blank" rel="noopener">
                {linkLabel(l.target)}
              </a>{" "}
              <span className="muted small">
                {l.step}, {l.how}
              </span>
            </li>
          ))}
        </ul>
      )}
      <Outputs paths={files.map((f) => f.target)} />
    </>
  );
}

function Outputs({ paths }: { paths: string[] }) {
  const [doc, setDoc] = useState<{ path: string; text: string } | null>(null);
  const [missing, setMissing] = useState<string[]>([]);
  if (!paths.length) return null;
  const name = (p: string) => p.split("/").pop()!;
  const openDoc = async (path: string) => {
    const res = await fetch(fileUrl(path));
    setDoc({ path, text: res.ok ? await res.text() : `Could not open ${path}: ${await res.text()}` });
  };
  return (
    <div className="outputs">
      {paths.map((p) => {
        const ext = p.split(".").pop()!.toLowerCase();
        if (missing.includes(p)) return <div key={p} className="output muted small" title={p}>{name(p)}: not found or not allowed</div>;
        if (["png", "jpg", "jpeg", "gif", "webp"].includes(ext))
          return (
            <a key={p} className="output" href={fileUrl(p)} target="_blank" rel="noopener" title={p}>
              <img src={fileUrl(p)} alt={name(p)} loading="lazy" onError={() => setMissing((m) => [...m, p])} />
            </a>
          );
        if (["mp4", "mov", "webm"].includes(ext)) return <video key={p} className="output" src={fileUrl(p)} controls preload="metadata" title={p} onError={() => setMissing((m) => [...m, p])} />;
        if (ext === "pdf")
          return (
            <a key={p} className="output small" href={fileUrl(p)} target="_blank" rel="noopener" title={p}>
              {name(p)}
            </a>
          );
        return (
          <button key={p} className="small output" title={p} onClick={() => openDoc(p)}>
            {name(p)}
          </button>
        );
      })}
      {doc && <ReportDialog title={name(doc.path)} text={doc.text} raw={!doc.path.endsWith(".md")} onClose={() => setDoc(null)} />}
    </div>
  );
}

export function RunInspector({ flow, detail, selected, onOpenRun }: { flow: Flow; detail: RunView; selected: FlowNode | null; onOpenRun: (id: string) => void }) {
  const runs = nodeRuns(flow, detail);
  const open = detail.steps.filter((s) => s.kind === "ask" && s.status === "running");
  const result = detail.run.result as { ending?: string; message?: string } | null;
  const endingName = result?.ending && (flow.nodes.find((n) => n.id === result.ending)?.name ?? result.ending);
  const [report, setReport] = useState(false);
  const wasEnded = useRef(Boolean(endingName));
  useEffect(() => {
    if (endingName && !wasEnded.current && result?.message) setReport(true);
    wasEnded.current = Boolean(endingName);
  }, [endingName]);
  const produced = detail.produced ?? [];
  const mentioned = [...new Set(detail.steps.flatMap((s) => outputsIn(resultText(s))))].filter((p) => !produced.some((x) => x.target === p));
  const running = isOpenRun(detail.run.status);
  const reportDialog = report && result?.message && <ReportDialog title={`${detail.run.title}: ${endingName}`} text={result.message} onClose={() => setReport(false)} />;
  if (!selected) {
    return (
      <div className="inspector">
        <h2>{detail.run.title}</h2>
        <p>
          <span className={`status status-${detail.run.status}`}>{detail.run.status}</span> <span className="muted small">{sourceLabel(detail)} · {detail.run.runId}</span>
        </p>
        {detail.run.detail && <pre className="result">{detail.run.detail}</pre>}
        {isOpenRun(detail.run.status) && <CancelRun runId={detail.run.runId} />}
        {open.map((s) => (
          <AskCard key={s.name} runId={detail.run.runId} step={s} />
        ))}
        {endingName && (
          <>
            <h3>Ended at “{endingName}”</h3>
            <Result title={`${detail.run.title}: ${endingName}`} text={result?.message ?? ""} />
          </>
        )}
        {reportDialog}
        {detail.models && Object.keys(detail.models).length > 0 && <ModelsUsed models={detail.models} steps={detail.steps} />}
        <h3>Produced by this run</h3>
        {detail.source !== "t3" && <p className="muted small">PRs found in step output</p>}
        {produced.length ? (
          <Produced items={produced} />
        ) : (
          <p className="muted small">{running ? "Nothing yet." : "Nothing. No agent made a file, pull request or work item it reported."}</p>
        )}
        {mentioned.length > 0 && (
          <>
            <h3>Other files mentioned</h3>
            <Outputs paths={mentioned} />
          </>
        )}
        <h3>Steps</h3>
        <ol className="timeline">
          {detail.steps.filter((s) => !isLaunchStep(s.name)).map((s) => {
            const node = flow.nodes.find((n) => n.id === nodeIdOfStep(s.name));
            const { step: retried, attempt } = attemptOf(s.name);
            const visit = retried.match(/#(\d+)$/)?.[1];
            const exit = node && exitOfStep(node, s);
            return (
              <li key={s.name}>
                {node?.name ?? s.name}
                {visit && ` (run ${visit})`}
                {attempt > 1 && ` (attempt ${attempt})`} <span className="muted small">{node ? KIND_LABEL[node.kind] : s.kind}</span>{" "}
                <span className={`status status-${s.status}`}>{isQueued(s) ? "queued" : s.status}</span>
                <span className="muted small">
                  {exit && ` → ${exit}`} · {s.endedAt ? `took ${duration(s.startedAt, s.endedAt)}` : `running for ${duration(s.startedAt, null)}`}
                </span>
              </li>
            );
          })}
        </ol>
      </div>
    );
  }
  const run = runs.get(selected.id);
  const child = detail.children.find((c) => nodeIdOfStep(c.step) === selected.id);
  return (
    <div className="inspector">
      <h2>
        {selected.name} <span className="muted small">{KIND_LABEL[selected.kind]}</span>
      </h2>
      {!run && <p className="muted">Not reached yet.</p>}
      {selected.kind === "subflow" && child && (
        <button onClick={() => onOpenRun(child.runId)}>Open subflow run</button>
      )}
      {run?.steps.map((s) => (
        <div key={s.name} className="visit">
          <div>
            <code>{s.name}</code> <span className={`status status-${s.kind === "ask" && s.status === "running" ? "waiting" : s.status}`}>{isQueued(s) ? "queued" : s.status}</span>
            {exitOfStep(selected, s) && <span className="muted small"> → {exitOfStep(selected, s)}</span>}
          </div>
          <div className="muted small">
            started {clock(s.startedAt)} · {s.endedAt ? `took ${duration(s.startedAt, s.endedAt)}` : `running for ${duration(s.startedAt, null)}`}
          </div>
          {s.threadId && <div className="muted small mono">{runThreadWord(detail.source)} {s.threadId}</div>}
          {s.kind === "agent" && detail.source === "runner" && <StepUsage step={s} />}
          {s.kind === "agent" && ranLine(s.ran) && <div className="muted small">{ranLine(s.ran)}</div>}
          {s.kind === "ask" && s.status === "running" ? (
            <AskCard runId={detail.run.runId} step={s} />
          ) : s.status === "failed" && s.result == null ? (
            <Result title={`${selected.name}: ${s.name}`} text={stopNote(s, detail.run)} />
          ) : (
            <Result title={`${selected.name}: ${s.name}`} text={resultText(s)} raw={s.kind !== "agent"} />
          )}
          {s.kind === "agent" && detail.source === "runner" && !isQueued(s) && <TranscriptPanel runId={detail.run.runId} step={s} />}
        </div>
      ))}
      {reportDialog}
    </div>
  );
}

function sourceLabel(detail: RunView) {
  if (detail.source === "t3") return "T3 workflow run";
  if (detail.source === "sim") return "simulated run";
  return `Flows runner run${detail.agents.length ? ` on ${detail.agents.join(", ")}` : ""}`;
}

/** What each of the flow's models was put on at start, and which of those a substitution chose; the model that answered is in each step's transcript. */
function ModelsUsed({ models, steps }: { models: NonNullable<RunView["models"]>; steps: RunStep[] }) {
  return (
    <>
      <h3>Models this run asked for</h3>
      <ul className="small">
        {modelRows(models, steps).map((r) => (
          <li key={r.key}>
            <code>{r.key === "default" ? "flow default" : r.key}</code> on <strong>{r.agent}</strong>
            {r.model ? ` (${r.model})` : " (its default model)"}
            {r.substituted && <span className="muted"> · substituted (substitutions.json)</span>}
          </li>
        ))}
      </ul>
    </>
  );
}

export const tokens = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n));

function StepUsage({ step }: { step: RunStep }) {
  if (!step.usage) return <div className="muted small">No usage reported yet.</div>;
  return (
    <div className="muted small">
      tokens {tokens(step.usage.inputTokens)} in / {tokens(step.usage.outputTokens)} out · cost {costLabel(step.usage.cost)}
    </div>
  );
}

const WHO = { prompt: "prompt", agent: "agent", thought: "thinking", tool: "tool", note: "" } as const;

/** "Transcript (Flows)": the step's session as the runner journaled it, with a command to resume it in the agent's CLI. */
function TranscriptPanel({ runId, step }: { runId: string; step: RunStep }) {
  const [open, setOpen] = useState(false);
  const [t, setT] = useState<Transcript | null>(null);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const live = step.status === "running";
  useEffect(() => {
    if (!open) return;
    const load = () => api.transcript(runId, step.name).then((x) => (setT(x), setError("")), (e) => setError((e as Error).message));
    load();
    if (!live) return;
    const timer = setInterval(load, 2000);
    return () => clearInterval(timer);
  }, [open, runId, step.name, live]);
  const entries = useMemo(() => (t ? transcriptEntries(t.lines) : []), [t]);
  const resume = t && resumeCommand(t.agent, t.sessionIds.at(-1));
  return (
    <div className="transcript">
      <button className="small" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        {open ? "Hide transcript" : "Transcript (Flows)"}
      </button>
      {open && error && <div className="muted small">{error}</div>}
      {open && t && (
        <>
          <div className="muted small">
            {t.agent ?? "agent unknown"}
            {t.model ? ` · ${t.model}` : ""}
          </div>
          {resume && (
            <div className="resume">
              <code className="mono small">{resume}</code>
              <button
                className="small"
                onClick={() => navigator.clipboard?.writeText(resume).then(() => (setCopied(true), setTimeout(() => setCopied(false), 1500)), () => setError("Could not copy; select the command instead."))}
              >
                {copied ? "Copied" : "Copy"}
              </button>
              <span className="muted small">
                Run it in {step.session?.cwd ? <code className="mono">{step.session.cwd}</code> : "the step's project folder"}.
              </span>
            </div>
          )}
          <ol className="transcript-lines">
            {entries.map((e, i) => (
              <li key={i} className={`t-${e.who}`}>
                <span className="muted small">{clock(e.at)} {WHO[e.who]}</span>
                <pre>{e.text}</pre>
              </li>
            ))}
            {!entries.length && <li className="muted small">Nothing journaled yet.</li>}
          </ol>
        </>
      )}
    </div>
  );
}

function CancelRun({ runId }: { runId: string }) {
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [sent, setSent] = useState(false);
  return (
    <div className="ask">
      <input placeholder="Why cancel? (kept with the run)" value={reason} onChange={(e) => setReason(e.target.value)} />
      <button
        className="danger"
        disabled={sent}
        onClick={async () => {
          if (!confirm("Cancel this run? Running agent steps stop and the run cannot be resumed.")) return;
          try {
            setSent(true);
            await api.cancel(runId, reason.trim());
          } catch (e) {
            setSent(false);
            setError(String((e as Error).message));
          }
        }}
      >
        {sent ? "Cancelling…" : "Cancel run"}
      </button>
      {error && <div className="error">{error}</div>}
    </div>
  );
}

// Questions the user closed or answered, so switching nodes does not pop them up again.
const dismissedAsks = new Set<string>();

function AskCard({ runId, step }: { runId: string; step: RunStep }) {
  const key = `${runId}/${step.name}`;
  const [open, setOpen] = useState(!dismissedAsks.has(key));
  const title = step.request?.title ?? step.name;
  return (
    <div className="ask">
      <div className="ask-title">{title}</div>
      <button onClick={() => setOpen(true)}>Open the question</button>
      {open && (
        <AskDialog
          runId={runId}
          step={step}
          title={title}
          onClose={() => {
            dismissedAsks.add(key);
            setOpen(false);
          }}
        />
      )}
    </div>
  );
}


function AskMessage({ text }: { text: string }) {
  const v = splitVerdict(text);
  if (!v) return <Markdown className="report-body" text={text} />;
  return (
    <div className="report-body ask-body">
      <div className={`verdict verdict-${v.tone}`}>
        <span className="verdict-label">{v.label}</span>
        {v.lead && <Markdown className="verdict-text" text={v.lead} />}
      </div>
      <Markdown className="" text={v.rest} />
    </div>
  );
}

function AskDialog({ runId, step, title, onClose }: { runId: string; step: RunStep; title: string; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => ref.current?.showModal(), []);
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [sent, setSent] = useState(false);
  const choices = (step.request?.choices ?? []).map((c) => (typeof c === "string" ? { value: c } : c));
  const label = (c: (typeof choices)[number]) => c.description?.split(":")[0] ?? c.value;
  const needText = choices.filter((c) => c.requireReason).map(label);
  return (
    <dialog ref={ref} className="report ask-dialog" onClose={onClose} onClick={(e) => e.target === ref.current && ref.current.close()}>
      <header>
        <h2>{title}</h2>
        <button onClick={() => ref.current?.close()}>Later</button>
      </header>
      {step.request?.data?.message && <AskMessage text={step.request.data.message} />}
      <footer>
        <textarea rows={3} autoFocus placeholder="Your answer or a note" value={reason} onChange={(e) => setReason(e.target.value)} />
        {needText.length > 0 && !reason.trim() && <div className="muted small">{needText.join(", ")} needs text in the box first.</div>}
        <div className="ask-buttons">
          {choices.map((c) => (
            <button
              key={c.value}
              className={c === choices[0] ? "primary" : undefined}
              disabled={sent || (c.requireReason && !reason.trim())}
              title={c.description}
              onClick={async () => {
                try {
                  setSent(true);
                  await api.answer(runId, step.name, c.value, reason.trim() || undefined);
                  ref.current?.close();
                } catch (e) {
                  setSent(false);
                  setError(String((e as Error).message));
                }
              }}
            >
              {label(c)}
            </button>
          ))}
        </div>
        {error && <div className="error">{error}</div>}
      </footer>
    </dialog>
  );
}
