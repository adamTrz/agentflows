import { fileUrl as rawFileUrl, linkLabel, outputsIn, splitVerdict } from "./outputs.ts";
import { markdown } from "./markdown.ts";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { conversationOf } from "../../src/model/brief.ts";
import { EFFORT_ID, effortOption } from "../../src/model/effort.ts";
import { RUNTIME_MODES, type AgentNode, type Exit, type Flow, type FlowNode, type SubflowNode } from "../../src/model/flow.ts";
import { inputMapRows, inputsFor, withMapped } from "./subflow-inputs.ts";
import type { Issue } from "../../src/model/validate.ts";
import { isActiveRun, isOpenRun, isQueued, NOT_REPORTED, type RunStep, type RunView } from "../../src/model/run.ts";
import { api, withToken, type ShownRun } from "./api.ts";
import { clip, INPUT_SHOWN, permissionView, TARGET_SHOWN } from "./permission-ask.ts";
import type { PermissionDetails } from "../../src/model/permission.ts";
import { ErrorNote } from "./ErrorNote.tsx";
import { shown, type ShownError } from "./request-error.ts";
import { costLabel, resumeCommand, transcriptEntries } from "./transcript.ts";
import { modelRows, ranLine } from "./substitution.ts";
import { agentModelText } from "./run-form.ts";
import type { Transcript } from "../../src/runs/run-source.ts";
import { failedAttemptSteps, retriedSteps, shownExitOfStep } from "./graph.ts";
import { caughtErrorOf, childRunOf, cleanError, isOwnStep, lastLines, lastStep, stepFailure, TAIL_LINES, type Failure } from "./failure.ts";
import { cachedFailureLog, readFailureLog, type FailureLogText } from "./failure-log.ts";
import { entryKeyOf, historyItems, isOpenAsk, lastAttempt, openAtFirst, paneScrollTop, runSummary, visitsOf, when, type HistoryItem } from "./run-history.ts";
import type { HandoffNote } from "./handoff.ts";
import { idHint, kindHint, retriesHint, retryDelayHint, runThreadWord, threadWord, timeoutHint } from "./hostText.ts";
import { MAX_RETRIES, retriesPatch, retryDelayPatch } from "./retry-fields.ts";
import { KIND_LABEL } from "./nodes.tsx";
import { TemplateField } from "./TemplateField.tsx";
import { modelGroups, pickerValue, withSaved } from "./model-picker.ts";
import type { AgentModels } from "../../src/server/agent-models.ts";
import { RUNTIME_MODE_HINT } from "./runtime-mode-text.ts";
import { heavyStep, heavyText, tokens } from "./run-cost.ts";
import { HEAVY, type HeavyStep } from "../../src/runs/run-usage.ts";
import { committedBaseRef, continuedFrom, DEFAULT_BASE_REF, type ModeSettings, runtimeModeDefault, runtimeModePatch, workspaceDefault, workspacePatch, worktreePatch } from "./step-options.ts";
import { cancelWording, topRunId } from "./run-page.ts";
import { Scorecard } from "./Scorecard.tsx";

/** An output file's URL with the API token, since images, videos and links cannot send a header (#130). */
const fileUrl = (path: string) => withToken(rawFileUrl(path));

// Detection opens a session per agent, so the page asks once and every inspector shares the answer. A failed answer
// isn't kept, so the next inspector asks again.
type Detected = { agents: AgentModels[] } | { error: string };
let detected: Promise<Detected> | undefined;
const detectModels = (fresh = false) => {
  if (fresh || !detected) {
    const mine = api.agentModels(fresh).then(
      (r): Detected => (Array.isArray(r?.agents) ? { agents: r.agents } : { error: "The server's answer had no agents." }),
      (e: unknown): Detected => ({ error: shown(e).message }),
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
  const detectionHint = !detection ? "Finding the agents on this machine…" : "error" in detection ? `Couldn't detect the agents, so this is the fixed list. ${detection.error}` : undefined;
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
          <Field label="Retries" hint={retriesHint(MAX_RETRIES)}>
            <input type="number" min={0} max={MAX_RETRIES} step={1} placeholder="0" value={n.retries ?? ""} onChange={(e) => update(retriesPatch(e.target.value))} />
          </Field>
          <Field label="Retry delay" hint={retryDelayHint()}>
            <input value={n.retryDelay ?? ""} placeholder="none" onChange={(e) => update(retryDelayPatch(e.target.value))} />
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
          <Field label="Message" hint="Off: the result replaces the incoming message">
            <label className="check">
              <input type="checkbox" checked={!!n.passMessage} onChange={(e) => update({ passMessage: e.target.checked || undefined })} />
              pass the incoming message on after the result
            </label>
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
          <select value={n.flow} onChange={(e) => update({ flow: e.target.value, inputs: inputsFor(n.inputs, library.get(e.target.value)) })}>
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
      {n.kind === "subflow" && (n.flow || n.inputs) && <SubflowInputs node={n} child={library.get(n.flow)} flow={flow} update={update} />}
      {n.kind === "end" && (
        <Field label="Description">
          <input value={n.description ?? ""} onChange={(e) => update({ description: e.target.value || undefined })} />
        </Field>
      )}
      <IssueList issues={issues.filter((i) => i.path.startsWith(`nodes[${flow.nodes.indexOf(n)}]`))} />
    </div>
  );
}

/** A subflow node's inputs map (#410): a template per child input, rendered in this flow; a blank one passes by name. */
function SubflowInputs({ node, child, flow, update }: { node: SubflowNode; child: Flow | undefined; flow: Flow; update: (patch: Partial<SubflowNode>) => void }) {
  const rows = inputMapRows(node, child, flow);
  if (rows.length === 0) return null;
  const set = (id: string, value: string | undefined) => update({ inputs: withMapped(node.inputs, id, value) });
  return (
    <Field label="Inputs" hint="A template per input, such as {{input.issue}}. Blank passes this flow's input of the same id, else the default; a value that renders empty gets the default only when the input is required">
      <div className="exits-editor">
        {rows.map((row) => (
          <div className="exit-row" key={row.id}>
            <code className={`input-map-id${row.unknown ? " unknown" : ""}`} title={row.unknown ? `${child?.name ?? node.flow} has no input "${row.id}"` : undefined}>
              {row.id}
              {row.required && "*"}
            </code>
            <input className="mono" value={row.value} placeholder={row.placeholder} aria-label={`Input ${row.id}`} readOnly={row.unknown} onChange={(e) => set(row.id, e.target.value)} />
            {row.unknown && (
              <button className="ghost" aria-label={`Remove input ${row.id}`} onClick={() => set(row.id, undefined)}>
                ×
              </button>
            )}
          </div>
        ))}
      </div>
    </Field>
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

/** What a failed step that journaled no result adds under "Why it failed": how long it ran, that the agent gave no answer, and why the run stopped. Its error is already shown. */
function stopContext(s: RunStep, run: RunView["run"]): string | null {
  const ran = s.endedAt ? `It ran ${duration(s.startedAt, s.endedAt)}${s.detail === "cancelled" ? " before it was cancelled" : ""}.` : "";
  const answer = s.kind === "agent" ? "The agent had not returned an answer." : "";
  const why = run.status === "cancelled" ? `The run was cancelled: ${run.detail ?? "no reason was recorded"}.` : "";
  return [ran, answer, why].filter(Boolean).join(" ") || null;
}

// T3 only says "cancelled" or gives a short error; say how long the step ran and why the run stopped.
function stopNote(s: RunStep, run: RunView["run"]): string {
  const what = s.detail === "cancelled" ? "was cancelled" : `failed (${s.detail ? cleanError(s.detail) : "no error was given"})`;
  const answer = s.kind === "agent" ? " The agent had not returned an answer." : "";
  const why = run.status === "cancelled" ? `\n\nThe run was cancelled: ${run.detail ?? "no reason was recorded"}.` : "";
  // The runner's own timeout (SPEC 6) names its limit; T3 has none.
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

/**
 * The run's right pane (#330): the scorecard (#438), a summary card (how the run stands, its outcome, the question that waits on you), what it
 * produced, and History: hand-offs, the ending, each step and the start, newest first, each one opening in place. A click on
 * a step on the canvas opens that step's entry and scrolls only the pane to it.
 */
export function RunInspector({ flow, detail, selected, clicks, onOpenRun, onSelect, handoffNote }: { flow: Flow; detail: ShownRun; selected: FlowNode | null; clicks: number; onOpenRun: (id: string) => void; onSelect: (node: string) => void; handoffNote: HandoffNote | null }) {
  const failedAttempts = failedAttemptSteps(detail.steps);
  const open = detail.steps.filter(isOpenAsk);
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
  const items = historyItems(flow, detail);
  const summary = runSummary(flow, detail);
  const [opened, setOpened] = useState<Set<string>>(() => new Set(openAtFirst(items, detail)));
  const [flash, setFlash] = useState<string | null>(null);
  const pane = useRef<HTMLDivElement>(null);
  // A hand-off made while the page is open opens its entry, and so does the step the run moves on to.
  const firstOpen = openAtFirst(items, detail).join(",");
  useEffect(() => {
    if (firstOpen) setOpened((o) => new Set([...o, ...firstOpen.split(",")]));
  }, [firstOpen]);
  const toggle = (key: string) => setOpened((o) => (o.has(key) ? new Set([...o].filter((k) => k !== key)) : new Set([...o, key])));
  // A step clicked on the canvas: open its entry and scroll the pane, never the page, so the canvas stays put.
  useEffect(() => {
    if (!selected) return;
    const key = entryKeyOf(selected.id, detail);
    setOpened((o) => new Set([...o, key]));
    setFlash(key);
    const frame = requestAnimationFrame(() => {
      const box = pane.current;
      const entry = box?.querySelector(`[data-entry="${CSS.escape(key)}"]`);
      if (!box || !entry) return;
      box.scrollTo({ top: paneScrollTop({ top: box.getBoundingClientRect().top, scrollTop: box.scrollTop, clientHeight: box.clientHeight }, entry.getBoundingClientRect().top), behavior: "smooth" });
    });
    const done = setTimeout(() => setFlash(null), 1500);
    return () => (cancelAnimationFrame(frame), clearTimeout(done));
  }, [selected, clicks]);
  const reportDialog = report && result?.message && <ReportDialog title={`${detail.run.title}: ${endingName}`} text={result.message} onClose={() => setReport(false)} />;
  const notReached = selected && !items.some((i) => i.key === entryKeyOf(selected.id, detail));
  const noteShown = handoffNote && items.some((i) => i.kind === "handoff" && i.newest && i.at === handoffNote.at);
  const tookLine = running ? `running for ${duration(detail.run.startedAt, null)}` : detail.run.endedAt ? `took ${duration(detail.run.startedAt, detail.run.endedAt)}` : "";
  return (
    <div className="inspector" ref={pane}>
      <Scorecard flow={flow} run={detail.run} onSelect={onSelect} />
      <section className={`run-summary tone-${summary.tone}`} aria-label="Run summary">
        <div className="run-summary-kicker">
          {summary.kicker}
          {tookLine && ` · ${tookLine}`}
        </div>
        <div className="run-summary-headline">{summary.headline}</div>
        <div className="run-summary-meta" title={detail.run.title}>
          {detail.run.title}
        </div>
        <div className="muted small">
          {sourceLabel(detail)} · <span className="mono">{detail.run.runId}</span>
        </div>
        {detail.brief && (
          <div className="run-brief">
            <div className="small">Started from {conversationOf(detail.origin)}</div>
            {/* Plain text: the brief is escaped when the run starts, and never rendered as markup. */}
            <details>
              <summary className="small">Hand-off brief</summary>
              <pre className="result">{detail.brief}</pre>
            </details>
          </div>
        )}
        {/* The headline holds the reason's first line; the rest shows below it. */}
        {detail.run.detail && ["stopped", "cancelled", "paused"].includes(detail.run.status) && detail.run.detail.trim() !== summary.headline && <pre className="result">{detail.run.detail}</pre>}
        {open.map((s) => (
          <AskCard key={s.name} runId={detail.run.runId} step={s} />
        ))}
        {!open.length && isActiveRun(detail.run.status) && detail.needsYouIn && (
          <div className="ask" role="status">
            <div className="ask-title">A subflow needs an answer</div>
            <div className="small">{detail.needsYouIn.title}</div>
            <button onClick={() => onOpenRun(detail.needsYouIn!.runId)}>Open the question</button>
          </div>
        )}
        {endingName && <Result title={`${detail.run.title}: ${endingName}`} text={result?.message ?? ""} />}
        {isOpenRun(detail.run.status) && <CancelRun runId={detail.run.runId} subflow={!!detail.run.parentRunId} />}
      </section>
      {reportDialog}
      <h3>Produced by this run</h3>
      {detail.source !== "t3" && <p className="muted small">PRs found in step output</p>}
      {produced.length ? <Produced items={produced} /> : <p className="muted small">{running ? "Nothing yet." : "Nothing. No agent made a file, pull request or work item it reported."}</p>}
      {mentioned.length > 0 && (
        <>
          <h3>Other files mentioned</h3>
          <Outputs paths={mentioned} />
        </>
      )}
      {detail.models && Object.keys(detail.models).length > 0 && <ModelsUsed models={detail.models} steps={detail.steps} />}
      <div className="history-head">
        <h3>History</h3>
        <span className="muted small">newest first</span>
        <span className="spacer" />
        <button className="link small" onClick={() => setOpened(new Set(items.map((i) => i.key)))}>
          Expand all
        </button>
        <button className="link small" onClick={() => setOpened(new Set())}>
          Collapse all
        </button>
      </div>
      {detail.handoffsProblem && <p className="small start-warning">Hand-offs not listed: {detail.handoffsProblem}</p>}
      {handoffNote && !noteShown && (
        <p className="small start-warning" role="status">
          {handoffNote.text}
        </p>
      )}
      {notReached && <p className="small muted">“{selected.name}” has not run yet.</p>}
      <ol className="history" aria-label="History">
        {items.map((item) => {
          const isOpen = opened.has(item.key);
          const entry = (cls: string, what: React.ReactNode, at: string, sub: React.ReactNode, body: () => React.ReactNode) => (
            <li key={item.key} data-entry={item.key} className={`history-entry ${cls}${isOpen ? " open" : ""}${flash === item.key ? " flash" : ""}`}>
              <button className="history-row" aria-expanded={isOpen} aria-describedby={sub ? `${item.key}-sub` : undefined} onClick={() => toggle(item.key)}>
                <span className="chevron" aria-hidden="true">▶</span>
                <span className="history-what">{what}</span>
                <span className="history-when">{at}</span>
              </button>
              {sub && (
                <div className="history-sub" id={`${item.key}-sub`}>
                  {sub}
                </div>
              )}
              {isOpen && <div className="history-body">{body()}</div>}
            </li>
          );
          if (item.kind === "handoff") {
            const h = item.handoff;
            return entry("entry-handoff", `Continued in ${item.app}`, when(h.at), item.newest && noteShown ? handoffNote.text : null, () => (
              <dl className="facts">
                <dt>App</dt>
                <dd>{item.app}</dd>
                <dt>When</dt>
                <dd>{new Date(h.at).toLocaleString()}</dd>
                <dt>Thread</dt>
                <dd>{h.threadId ? <span className="mono">{h.threadId}</span> : <span className="muted">the app reported none</span>}</dd>
              </dl>
            ));
          }
          if (item.kind === "end")
            return entry("entry-end", `Ended at “${item.ending}”`, when(item.at), null, () => <p className="muted small">{result?.message ? "The message is in the summary at the top." : "The ending left no message."}</p>);
          if (item.kind === "start")
            return entry("entry-start", "Started", when(item.at), sourceLabel(detail), () => (
              <dl className="facts">
                <dt>Run</dt>
                <dd className="mono">{detail.run.runId}</dd>
                {Object.entries(detail.run.input ?? {})
                  // A run with a brief carries it, framed, as `message`; the summary shows it already.
                  .filter(([k, v]) => v != null && v !== "" && !(detail.brief && k === "message"))
                  .map(([k, v]) => (
                    <Fragment key={k}>
                      <dt>{k}</dt>
                      <dd>{typeof v === "string" ? v : JSON.stringify(v)}</dd>
                    </Fragment>
                  ))}
              </dl>
            ));
          const node = flow.nodes.find((n) => n.id === item.nodeId)!;
          const visits = visitsOf(item.runs);
          const last = lastAttempt(item.runs);
          const status = item.runs.some(isOpenAsk) ? "waiting" : isQueued(last) ? "queued" : last.status;
          const exit = shownExitOfStep(node, last, failedAttempts);
          const sub = [exit && `→ ${exit}`, visits.length > 1 && `ran ${visits.length} times`].filter(Boolean).join(" · ");
          return entry(
            `entry-step${status === "waiting" ? " entry-waiting" : status === "failed" ? " entry-failed" : status === "running" ? " entry-running" : ""}`,
            <>
              {node.name} <span className="muted small">{KIND_LABEL[node.kind]}</span>
              {status !== "completed" && <span className={`status status-${status}`}>{status}</span>}
            </>,
            last.endedAt ? duration(visits[visits.length - 1][0].startedAt, last.endedAt) : `running for ${duration(last.startedAt, null)}`,
            sub,
            () => <StepEntry flow={flow} node={node} visits={visits} detail={detail} failedAttempts={failedAttempts} onOpenRun={onOpenRun} />,
          );
        })}
      </ol>
    </div>
  );
}

/** An opened step entry: its one run, or for a step that ran more than once, each run as a row of its own, the newest open. */
function StepEntry({ flow, node, visits, detail, failedAttempts, onOpenRun }: { flow: Flow; node: FlowNode; visits: RunStep[][]; detail: ShownRun; failedAttempts: Set<string>; onOpenRun: (id: string) => void }) {
  const [open, setOpen] = useState<Set<number>>(() => new Set([visits.length - 1]));
  // A step that runs again while its entry is open: open the new run, the one being watched.
  const seen = useRef(visits.length);
  useEffect(() => {
    if (visits.length > seen.current) setOpen((o) => new Set([...o, visits.length - 1]));
    seen.current = visits.length;
  }, [visits.length]);
  if (visits.length === 1) return <Visit flow={flow} node={node} steps={visits[0]} detail={detail} failedAttempts={failedAttempts} onOpenRun={onOpenRun} />;
  return (
    <>
      <div className="visits">
        <div className="visits-title">Ran {visits.length} times · newest last</div>
        <div role="list" aria-label={`Runs of ${node.name}`}>
          {visits.map((steps, i) => {
            const last = lastAttempt(steps);
            const exit = shownExitOfStep(node, last, failedAttempts);
            const isOpen = open.has(i);
            return (
              <div key={steps[0].name} role="listitem" className={`visit-row${isOpen ? " open" : ""}`}>
                <button className="history-row" aria-expanded={isOpen} onClick={() => setOpen((o) => (o.has(i) ? new Set([...o].filter((x) => x !== i)) : new Set([...o, i])))}>
                  <span className="chevron" aria-hidden="true">▶</span>
                  <span className="history-what">
                    Run {i + 1} {exit && <span className="muted small">→ {exit}</span>}
                  </span>
                  <span className="history-when">
                    {clock(steps[0].startedAt)} · {last.endedAt ? duration(steps[0].startedAt, last.endedAt) : `running for ${duration(last.startedAt, null)}`}
                  </span>
                </button>
                {isOpen && (
                  <div className="visit-body">
                    <Visit flow={flow} node={node} steps={steps} detail={detail} failedAttempts={failedAttempts} onOpenRun={onOpenRun} />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </>
  );
}

/** One run of a step: each attempt and permission question it journaled, with its result, usage and transcript. */
function Visit({ flow, node, steps, detail, failedAttempts, onOpenRun }: { flow: Flow; node: FlowNode; steps: RunStep[]; detail: ShownRun; failedAttempts: Set<string>; onOpenRun: (id: string) => void }) {
  const retried = useMemo(() => retriedSteps(detail.steps), [detail.steps]);
  // Where the run stopped: the last step it journaled, not merely the last one that failed.
  const stoppedAt = lastStep(detail.steps)?.name;
  return (
    <>
      {steps.map((s) => {
        const exit = shownExitOfStep(node, s, failedAttempts);
        // This visit's own subflow run, so each run of a subflow in a loop opens and explains its own.
        const childRunId = node.kind === "subflow" ? childRunOf(detail.children, s.name) : null;
        // An attempt a retry replaced is not why the step failed; the last one is. Permission questions get no block of their own.
        const failure = isOwnStep(s.name) && !retried.has(s.name) ? stepFailure(flow, node, s, detail.run, s.name === stoppedAt, childRunId, caughtErrorOf(detail.steps, s.name)) : null;
        return (
          <div key={s.name} className="visit">
            {childRunId && (
              <button className="small" onClick={() => onOpenRun(childRunId)}>
                Open subflow run
              </button>
            )}
            <div>
              <code>{s.name}</code> <span className={`status status-${s.kind === "ask" && s.status === "running" ? "waiting" : s.status}`}>{isQueued(s) ? "queued" : s.status}</span>
              {exit && <span className="muted small"> → {exit}</span>}
            </div>
            <div className="muted small">
              started {clock(s.startedAt)} · {s.endedAt ? `took ${duration(s.startedAt, s.endedAt)}` : `running for ${duration(s.startedAt, null)}`}
            </div>
            {failure && <WhyFailed title={`${node.name}: ${s.name}`} failure={failure} detail={detail} step={s} context={s.result == null ? stopContext(s, detail.run) : null} />}
            {s.threadId && <div className="muted small mono">{runThreadWord(detail.source)} {s.threadId}</div>}
            {s.kind === "agent" && detail.source === "runner" && <StepUsage step={s} />}
            {s.kind === "agent" && <HeavyMark heavy={heavyStep(detail.cost, detail.run.runId, s.name)} />}
            {s.kind === "agent" && ranLine(s.ran) && <div className="muted small">{ranLine(s.ran)}</div>}
            {s.kind === "ask" && s.status === "running" ? (
              <p className="muted small">The question is in the summary at the top.</p>
            ) : failure && (s.result == null || failure.log.kind === "output") ? null : s.status === "failed" && s.result == null ? (
              <Result title={`${node.name}: ${s.name}`} text={stopNote(s, detail.run)} />
            ) : (
              <Result title={`${node.name}: ${s.name}`} text={resultText(s)} raw={s.kind !== "agent"} />
            )}
            {s.kind === "agent" && detail.source !== "sim" && !isQueued(s) && <TranscriptPanel runId={detail.run.runId} step={s} t3={detail.source === "t3"} />}
          </div>
        );
      })}
    </>
  );
}

/** A failed step's log as text: a command's output at once; an agent's transcript or a subflow's failing step fetched once per finished attempt, when the step is opened. */
function useFailureLog(failure: Failure, detail: RunView, step: RunStep): FailureLogText | null {
  const log = failure.log;
  const [fetched, setFetched] = useState<{ key: string; log: FailureLogText } | null>(null);
  const childRunId = log.kind === "child" ? log.runId : null;
  const key = [log.kind, detail.source, detail.run.runId, step.name, step.endedAt ?? "", childRunId ?? ""].join("\n");
  useEffect(() => {
    if (log.kind !== "transcript" && log.kind !== "child") return;
    let live = true;
    const kind = log.kind;
    cachedFailureLog(key, !!step.endedAt, () => readFailureLog(kind, detail, step, childRunId, api)).then((x) => live && setFetched({ key, log: x }));
    return () => void (live = false);
    // `key` holds everything the read depends on; detail and step are new objects on every poll.
  }, [key]);
  if (log.kind === "output") return { text: log.text, from: null, note: log.text.trim() ? null : "The command printed nothing." };
  if (log.kind === "none") return { text: "", from: null, note: log.note };
  return fetched?.key === key ? fetched.log : null;
}

/** "Why it failed" (#380): a failed step's error and its last output lines, first, with its full log one click away. */
function WhyFailed({ title, failure, detail, step, context }: { title: string; failure: Failure; detail: RunView; step: RunStep; context: string | null }) {
  const [full, setFull] = useState(false);
  const log = useFailureLog(failure, detail, step);
  const tail = log?.text ? lastLines(log.text) : null;
  return (
    <section className="why-failed" aria-label="Why it failed">
      <div className="why-failed-title">Why it failed</div>
      <pre className="failure-error">{failure.error}</pre>
      {context && <p className="muted small">{context}</p>}
      {!log && <p className="muted small">Reading the log…</p>}
      {tail?.text && (
        <>
          <div className="muted small">
            {tail.cut ? `Last ${TAIL_LINES} lines` : "Output"}
            {log?.from ? ` of the ${log.from}` : ""}
          </div>
          <pre className="result failure-tail">{tail.text}</pre>
          {(tail.cut || failure.log.kind === "output") && (
            <button className="small" onClick={() => setFull(true)}>
              {tail.cut ? "Full log" : "Open in window"}
            </button>
          )}
        </>
      )}
      {log?.note && <p className="muted small">{log.note}</p>}
      {failure.log.kind === "output" && <Outputs paths={outputsIn(failure.log.text)} />}
      {log?.error && <ErrorNote className="muted small" error={log.error} />}
      {full && log && <ReportDialog title={`${title}: full log`} text={log.text} raw onClose={() => setFull(false)} />}
    </section>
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
            {r.fallback && <span className="muted"> · fell back from {r.fallback}, which {r.agent} does not offer</span>}
          </li>
        ))}
      </ul>
    </>
  );
}

/** The mark on a step whose turns use far more tokens than the run's other turns (#381). */
function HeavyMark({ heavy }: { heavy: HeavyStep | undefined }) {
  if (!heavy) return null;
  return (
    <div className="heavy-step small" title={`At least ${HEAVY.times}× the average turn of the run's other agent steps, and at least ${tokens(HEAVY.floor)} tokens a turn`}>
      Heavy step: {heavyText(heavy)}
    </div>
  );
}

function StepUsage({ step }: { step: RunStep }) {
  // "copilot · Sonnet 5.5": the model with the agent that ran it, so a Copilot step on a Claude model doesn't read as Claude.
  const ran = step.ran ? `${agentModelText(step.ran.agent, step.ran.reported && step.ran.reported !== NOT_REPORTED ? step.ran.reported : step.ran.requested)} · ` : "";
  if (!step.usage) return <div className="muted small">{ran}No usage reported yet.</div>;
  return (
    <div className="muted small">
      {ran}tokens {tokens(step.usage.inputTokens)} in / {tokens(step.usage.outputTokens)} out · cost {costLabel(step.usage.cost)}
    </div>
  );
}

const WHO = { prompt: "prompt", agent: "agent", thought: "thinking", tool: "tool", note: "" } as const;

/** "Transcript (Flows)": the step's session as the runner journaled it, with a command to resume it in the agent's CLI. */
function TranscriptPanel({ runId, step, t3 }: { runId: string; step: RunStep; t3?: boolean }) {
  const [open, setOpen] = useState(false);
  const [t, setT] = useState<Transcript | null>(null);
  const [error, setError] = useState<ShownError | null>(null);
  const [copied, setCopied] = useState(false);
  const live = step.status === "running";
  useEffect(() => {
    if (!open) return;
    const load = () => api.transcript(runId, step.name).then((x) => (setT(x), setError(null)), (e) => setError(shown(e)));
    load();
    // A T3 thread is read through the `t3` CLI, so it is read once per opening, not polled.
    if (!live || t3) return;
    const timer = setInterval(load, 2000);
    return () => clearInterval(timer);
  }, [open, runId, step.name, live, t3]);
  const entries = useMemo(() => (t ? transcriptEntries(t.lines) : []), [t]);
  const resume = t && resumeCommand(t.agent, t.sessionIds.at(-1));
  return (
    <div className="transcript">
      <button className="small" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        {open ? "Hide transcript" : t3 ? "Thread (T3)" : "Transcript (Flows)"}
      </button>
      {open && error && <ErrorNote className="muted small" error={error} />}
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
                onClick={() => navigator.clipboard?.writeText(resume).then(() => (setCopied(true), setTimeout(() => setCopied(false), 1500)), () => setError({ message: "Could not copy; select the command instead." }))}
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

// A subflow run's runner is its top-level run's, so its page cancels that whole run (#378).
function CancelRun({ runId, subflow }: { runId: string; subflow: boolean }) {
  const [reason, setReason] = useState("");
  const [error, setError] = useState<ShownError | null>(null);
  const [sent, setSent] = useState(false);
  const wording = cancelWording(subflow);
  return (
    <div className="ask">
      <input placeholder="Why cancel? (kept with the run)" value={reason} onChange={(e) => setReason(e.target.value)} />
      <button
        className="danger"
        disabled={sent}
        onClick={async () => {
          if (!confirm(wording.confirm)) return;
          try {
            setSent(true);
            const top = subflow ? await topRunId(runId, async (id) => (await api.run(id)).run.parentRunId) : runId;
            await api.cancel(top, reason.trim());
          } catch (e) {
            setSent(false);
            setError(shown(e));
          }
        }}
      >
        {sent ? "Cancelling…" : wording.label}
      </button>
      {error && <ErrorNote error={error} />}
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


/** Text the agent wrote, cut at `limit` with a way to see all of it; shown as plain text, never Markdown. */
function Clipped({ text, limit, className }: { text: string; limit: number; className: string }) {
  const [all, setAll] = useState(false);
  const { shown, cut } = clip(text, limit);
  return (
    <>
      <pre className={className}>{all ? text : shown}{cut && !all && "…"}</pre>
      {cut && (
        <button className="ghost small" onClick={() => setAll(!all)}>
          {all ? "Show less" : `Show all ${text.length.toLocaleString()} characters`}
        </button>
      )}
    </>
  );
}

/** An agent step's permission question (#479): what the agent wants to do, on what, and what an answer allows. */
function PermissionAsk({ details }: { details: PermissionDetails }) {
  const v = permissionView(details);
  return (
    <div className="report-body permission-ask">
      <p className="permission-action">
        The agent wants to <strong>{v.action}</strong>.
      </p>
      {v.target && (
        <div className="permission-target">
          <div className="field-label">{v.target.label}</div>
          <Clipped key={v.target.text} text={v.target.text} limit={TARGET_SHOWN} className="permission-target-text" />
        </div>
      )}
      {details.title !== v.target?.text && (
        <p className="muted small">
          Its description: <span className="permission-title">{details.title}</span>
        </p>
      )}
      <p className="small">{v.allows}</p>
      {details.input !== undefined && (
        <details className="permission-details">
          <summary className="small">Details: the whole input</summary>
          <Clipped key={details.input} text={details.input} limit={INPUT_SHOWN} className="result" />
          {details.inputLength !== undefined && <p className="muted small">The question kept the first {details.input.length.toLocaleString()} of {details.inputLength.toLocaleString()} characters; the step's transcript has the whole call.</p>}
        </details>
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
  const [error, setError] = useState<ShownError | null>(null);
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
      {step.request?.data?.permission ? <PermissionAsk details={step.request.data.permission} /> : step.request?.data?.message && <AskMessage text={step.request.data.message} />}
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
                  setError(shown(e));
                }
              }}
            >
              {label(c)}
            </button>
          ))}
        </div>
        {error && <ErrorNote error={error} />}
      </footer>
    </dialog>
  );
}
