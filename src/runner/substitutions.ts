// Model substitutions (decision 6): what a flow-file provider and model runs on here, per user and across all flows,
// and the flow's model options mapped by meaning onto the options the target session offers.
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { EFFORT_IDS } from "../model/effort.ts";
import type { ModelSelection } from "../model/flow.ts";
import type { DroppedOption, MappedOption } from "../model/run.ts";
import type { SessionOption } from "./agent.ts";

/** A target: an agent id from the agent config and, optionally, one of its models (none keeps the agent's default). */
export type Target = { agent: string; model?: string };

/** Flow-file `<instanceId>/<model>` to its target. */
export type Substitutions = Record<string, Target>;

export const substitutionsFile = (dataDir: string) => join(dataDir, "substitutions.json");

/** The store and the file it was read from, for messages that say where to map a step. */
export type SubstitutionStore = { file: string; map: Substitutions };
export const NO_SUBSTITUTIONS: SubstitutionStore = { file: "substitutions.json", map: {} };

/** The store in a data folder. */
// shortcut: read from the data folder (decision 11's current root); it moves with the user data folder of the publish-npm thread.
export const substitutionStore = (dataDir: string): SubstitutionStore => ({ file: substitutionsFile(dataDir), map: loadSubstitutions(substitutionsFile(dataDir)) });

/** `"claude/opus"` or `"claude"`; the model is everything after the first slash. */
export const parseTarget = (value: string): Target => {
  const at = value.indexOf("/");
  return at < 0 ? { agent: value } : { agent: value.slice(0, at), model: value.slice(at + 1) };
};
export const targetText = (t: Target) => (t.model ? `${t.agent}/${t.model}` : t.agent);

/**
 * The hand-editable store: `{ "<instanceId>/<model>": "<agent>[/<model>]" }`, for example
 * `{ "acpRegistry_github_copilot/gpt-6.1-terra": "claude/opus" }`. A missing file has none.
 */
// shortcut: edited by hand or through the Start dialog's question only, no screen to list or remove entries; add a Settings screen (roadmap) when people need one.
export function loadSubstitutions(file: string): Substitutions {
  if (!existsSync(file)) return {};
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    throw new Error(`${file}: ${(e as Error).message}; it holds an object such as { "acpRegistry_github_copilot/gpt-6.1-terra": "claude/opus" }`);
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error(`${file}: expected an object such as { "acpRegistry_github_copilot/gpt-6.1-terra": "claude/opus" }`);
  const out: Substitutions = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!/^[^/]+\/.+$/.test(key)) throw new Error(`${file}: "${key}" must be a flow's <instanceId>/<model>, such as acpRegistry_github_copilot/gpt-6.1-terra`);
    if (typeof value !== "string" || !/^[^/]+(\/.+)?$/.test(value)) throw new Error(`${file}: "${key}" must map to "<agent>" or "<agent>/<model>", such as "claude/opus"`);
    out[key] = parseTarget(value);
  }
  return out;
}

/** The line a person adds to the store to map `key`, with an example target. */
export const substitutionHint = (file: string, key: string, example: string) => `map it in ${file}, for example  { "${key}": "${example}" }`;

/** Option ids that mean the same thing on different agents. */
// shortcut: one pair, the only one the shipped flows and the two tested agents need; add pairs when a flow or agent needs one.
const MEANINGS = [EFFORT_IDS];

/**
 * Each of the flow's options onto the session's: by id, else by an id that means the same. One is dropped with the
 * reason when the session does not offer it or its value, when the runner sets that option itself (`reserved`: the
 * model, the mode and permission options), or when an earlier flow option already set it.
 */
export function mapOptions(asked: ModelSelection["options"], offered: SessionOption[], agent: string, reserved: ReadonlySet<string> = new Set()) {
  const set: MappedOption[] = [];
  const dropped: DroppedOption[] = [];
  for (const { id, value } of asked ?? []) {
    const same = MEANINGS.find((m) => m.includes(id)) ?? [id];
    const option = offered.find((o) => o.id === id) ?? offered.find((o) => same.includes(o.id));
    const v = String(value);
    const earlier = option && set.find((m) => m.id === option.id);
    if (!option) dropped.push({ id, value: v, why: `${agent} offers no ${same.join(" or ")} option` });
    else if (reserved.has(option.id)) dropped.push({ id, value: v, why: `the runner sets ${option.id} itself, so a flow option cannot` });
    else if (earlier) dropped.push({ id, value: v, why: `${option.id} is already set to ${earlier.value} from ${earlier.from ?? earlier.id}` });
    else if (!option.values.length) dropped.push({ id, value: v, why: `${agent}'s ${option.id} lists no values to choose from, so ${v} cannot be set` });
    else if (!option.values.includes(v)) dropped.push({ id, value: v, why: `${agent} offers ${option.id} ${option.values.join(", ")}, not ${v}` });
    else set.push({ id: option.id, value: v, ...(option.id !== id ? { from: id } : {}) });
  }
  return { set, dropped };
}

/**
 * Adds `answers` to the store, keeping every entry already there and its order, through a temp file and rename so a
 * reader never sees half a file. A store that does not parse is left alone: the error says to fix it first.
 */
// shortcut: no lock between the read and the rename, so a hand edit made in that moment is lost; lock the file if two servers ever share a data folder.
export function saveSubstitutions(file: string, answers: Substitutions) {
  loadSubstitutions(file);
  if (!Object.keys(answers).length) return;
  const kept = existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Record<string, string>) : {};
  const next = { ...kept, ...Object.fromEntries(Object.entries(answers).map(([k, t]) => [k, targetText(t)])) };
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`);
  renameSync(tmp, file);
}
