// Sharing flows (#432): copy a personal or built-in flow into the project, export a flow to one file, import one, and
// the declared skills that teammates won't have. Each write goes through `saveFlow`, so it keeps the save's file checks;
// a project file written here is new to the project's trust record, so the next run of it asks to trust it (#165).
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { loadLibrary, type Library } from "./compiler/compile.ts";
import { APPROVING_MODES, type Flow, type FlowSource, type RuntimeMode } from "./model/flow.ts";
import { validateFlow } from "./model/validate.ts";
import { flowLayers, projectFolder, projectRoot, simScriptFile, type Home } from "./home.ts";
import type { AgentConfig } from "./runner/agents.ts";
import { saveFlow } from "./save-flow.ts";
import { declaredSkills, skillNeeds } from "./skills.ts";

const refuse = (status: number, message: string) => Object.assign(new Error(message), { status });
/** Whether anything is at `path`, a dangling link included, so a write never goes through a link. */
const taken = (path: string) => {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
};
const ID = /^[a-z][a-z0-9-]*$/;

/** The flows `flowId` reaches as subflows, itself first, each once; ids the library lacks are left out. */
export function reachable(lib: Library | Map<string, Flow>, flowId: string): Flow[] {
  const out: Flow[] = [];
  const visit = (id: string) => {
    const flow = lib.get(id);
    if (!flow || out.includes(flow)) return;
    out.push(flow);
    for (const n of flow.nodes) if (n.kind === "subflow") visit(n.flow);
  };
  visit(flowId);
  return out;
}

/** Where a declared skill is on this machine, for sharing: the skill folders agents.json lists, by whose they are. */
export type SkillPlace = {
  /** The skill name as the flow declares it. */
  skill: string;
  /** Folders of the repo that hold it, relative to the project (`.claude/skills/pr`). */
  repo: string[];
  /** Personal folders that hold it, absolute. Teammates won't have these. */
  personal: string[];
};

/** A folder spec from agents.json resolved: `~/` in the user's home, a relative one in the project. */
const folderOf = (f: string, userHome: string, project: string | null) =>
  f.startsWith("~/") ? { dir: join(userHome, f.slice(2)), personal: true } : isAbsolute(f) ? { dir: f, personal: true } : project ? { dir: resolve(project, f), personal: false } : undefined;

/**
 * Where each skill the flow and its subflows declare is, in every agent's skill folders. A plugin's skill
 * (`plugin:skill`) is left out: it comes with its plugin, which has its own install.
 */
export function skillPlaces(flows: Flow[], config: AgentConfig, userHome: string, project: string | null): SkillPlace[] {
  const root = project && projectRoot(project);
  const specs = [...new Set(Object.values(config).flatMap((e) => e.skills ?? []))];
  return declaredSkills(flows)
    .filter((s) => !s.includes(":"))
    .map((skill) => {
      const place: SkillPlace = { skill, repo: [], personal: [] };
      for (const spec of specs) {
        const at = folderOf(spec, userHome, root);
        if (!at || !existsSync(join(at.dir, skill, "SKILL.md"))) continue;
        if (at.personal) place.personal.push(join(at.dir, skill));
        else place.repo.push(join(spec, skill));
      }
      return place;
    });
}

/** The declared skills found only in personal folders: teammates won't have them (#432). */
export const personalOnly = (places: SkillPlace[]) => places.filter((p) => !p.repo.length && p.personal.length);
/** The declared skills found in no skill folder. Flows never guesses where one comes from. */
export const inNoFolder = (places: SkillPlace[]) => places.filter((p) => !p.repo.length && !p.personal.length);

/**
 * The repo skill folder to copy skills into: the relative folder read by the most agents in `agents` (all configured
 * agents when empty), in agents.json's order on a tie. `.claude/skills` with the defaults: Claude and Copilot read it.
 */
export function repoSkillFolder(config: AgentConfig, agents: string[] = []): { folder: string; readBy: string[] } | null {
  const ids = (agents.length ? agents : Object.keys(config)).filter((id) => Object.hasOwn(config, id));
  const count = new Map<string, string[]>();
  for (const id of ids) for (const f of config[id].skills ?? []) if (!f.startsWith("~/") && !isAbsolute(f)) count.set(f, [...(count.get(f) ?? []), id]);
  let best: { folder: string; readBy: string[] } | null = null;
  for (const [folder, readBy] of count) if (!best || readBy.length > best.readBy.length) best = { folder, readBy };
  return best;
}

/** A path under `base` for `rel`, refused when `rel` would leave it. */
function inside(base: string, rel: string) {
  const to = resolve(base, rel);
  if (!to.startsWith(base + sep)) throw refuse(400, `${rel} is not a path inside ${base}.`);
  return to;
}

/**
 * Copies personal skills into the repo's `folder` (`.claude/skills`), each as `<folder>/<skill>`. Refuses (409), copying
 * nothing, when any of them is already there or isn't a personal-only skill of `places`. Copies what an export holds (`skillFiles`): returns the folders written and the files left out.
 */
export function copySkillsToRepo(project: string, folder: string, places: SkillPlace[], skills: string[]): { copied: string[]; skipped: string[] } {
  const root = projectRoot(project);
  const base = inside(root, folder);
  const plan = skills.map((skill) => {
    const place = personalOnly(places).find((p) => p.skill === skill);
    if (!place) throw refuse(409, `${skill} is not a skill found only in your personal skill folders, so Flows won't copy it.`);
    const to = inside(base, skill);
    if (taken(to)) throw refuse(409, `${to} already exists; Flows won't overwrite it.`);
    return { from: place.personal[0], to };
  });
  // The files an export would hold: text only, no links (one inside a skill could reach anywhere on this machine), none too big.
  const read = plan.map((p) => ({ ...p, ...skillFiles(p.from) }));
  for (const { to, files } of read) writeFiles(to, files);
  return { copied: read.map((p) => relative(root, p.to)), skipped: read.flatMap((p) => p.skipped.map((f) => `${basename(p.to)}/${f}`)) };
}

/** Writes `files` (path inside `dir` to text) into `dir`. */
function writeFiles(dir: string, files: Record<string, string>) {
  for (const [path, text] of Object.entries(files)) {
    const file = inside(dir, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
}

/** The flows a shared flow calls that live only in your personal folder, which teammates won't have. */
const personalSubflows = (lib: Library, flowId: string) =>
  reachable(lib, flowId)
    .slice(1)
    .filter((f) => lib.sourceOf(f.id) === "personal")
    .map((f) => f.id);

export type CopyResult = { id: string; file: string; simFile: string | null; personalSubflows: string[] };

/**
 * Copies flow `flowId` into the project's `.agentflows/flows` as `as` (default: its own id), with its sim script into
 * `.agentflows/sims` when it has one. A project flow can't take a built-in or personal id (#129), so a personal or
 * built-in flow copies under a new id; refused (409) when the id is taken, and before anything is written.
 */
export function copyToProject(home: Home, flowId: string, project: string | null, as?: string): CopyResult {
  if (!project) throw refuse(400, "Choose a project first; there is no project to copy the flow into.");
  const lib = loadLibrary(flowLayers(home, project));
  const flow = lib.get(flowId);
  const source = lib.sourceOf(flowId);
  if (!flow || !source) throw refuse(404, `No flow "${flowId}".`);
  if (source === "project") throw refuse(409, `${flow.name} is already a project flow.`);
  const id = as ?? flowId;
  if (!ID.test(id)) throw refuse(400, `"${id}" is not a flow id: lowercase letters, digits and dashes, starting with a letter.`);
  const holder = lib.holderOf(id);
  if (holder)
    throw refuse(
      409,
      id === flowId
        ? `A project flow can't take the ${source} id "${id}": copy it under a new id.`
        : `A ${holder.source} flow already uses the id "${id}" (${holder.file}). Pick another id.`,
    );
  const sim = simScriptFile(flowId, project, source);
  const simTo = join(projectFolder(projectRoot(project)), "sims", `${id}.sim.json`);
  const hasSim = existsSync(sim);
  if (hasSim && taken(simTo)) throw refuse(409, `${simTo} already exists; Flows won't overwrite it.`);
  const file = saveFlow(home, { ...flow, id }, "project", project);
  if (hasSim) {
    mkdirSync(dirname(simTo), { recursive: true });
    writeFileSync(simTo, readFileSync(sim, "utf8"));
  }
  return { id, file, simFile: hasSim ? simTo : null, personalSubflows: personalSubflows(lib, flowId) };
}

/** The export file's format tag. */
export const EXPORT_FORMAT = "agentflows/flow-export";

/** One exported flow: the flow, its sim script, and the files of the skills it declares that were found here. */
export type FlowExport = {
  format: typeof EXPORT_FORMAT;
  version: 1;
  flow: Flow;
  sim?: unknown;
  /** Skill name to its files: path inside the skill folder to UTF-8 text. */
  skills?: Record<string, Record<string, string>>;
};

/** A name in a skill's file path, as export writes and import reads it: no `.` or `..`. */
const SEGMENT = /^(?!\.{1,2}$)[\w.-]+$/;
const SKILL_PATH = { test: (path: string) => path.split("/").every((s) => SEGMENT.test(s)) };

/** A skill file bigger than this is left out of an export. */
const MAX_SKILL_FILE = 256 * 1024;
const MAX_SKILL_FILES = 200;

/** A skill folder's text files, path to text; links, binary files and big files are left out and listed. */
function skillFiles(dir: string): { files: Record<string, string>; skipped: string[] } {
  const files: Record<string, string> = {};
  const skipped: string[] = [];
  const walk = (sub: string) => {
    for (const name of readdirSync(join(dir, sub)).sort()) {
      const rel = sub ? `${sub}/${name}` : name;
      const stat = lstatSync(join(dir, rel));
      // A name an import would refuse is left out, so an export always imports.
      if (!SEGMENT.test(name)) skipped.push(rel);
      else if (stat.isDirectory()) walk(rel);
      else if (!stat.isFile() || stat.size > MAX_SKILL_FILE || Object.keys(files).length >= MAX_SKILL_FILES) skipped.push(rel);
      else {
        const bytes = readFileSync(join(dir, rel));
        const text = bytes.toString("utf8");
        if (bytes.includes(0) || !Buffer.from(text, "utf8").equals(bytes)) skipped.push(rel);
        else files[rel] = text;
      }
    }
  };
  walk("");
  return { files, skipped };
}

export type ExportResult = { data: FlowExport; places: SkillPlace[]; skippedFiles: string[]; personalSubflows: string[] };

/**
 * Exports `flowId`: the flow, its sim script when it has one, and the files of each declared skill found in a skill
 * folder here (the repo's first, else a personal one). Subflows aren't bundled; the ones only you have are listed.
 */
export function exportFlow(home: Home, flowId: string, project: string | null, config: AgentConfig, userHome: string): ExportResult {
  const lib = loadLibrary(flowLayers(home, project));
  const flow = lib.get(flowId);
  const source = lib.sourceOf(flowId);
  if (!flow || !source) throw refuse(404, `No flow "${flowId}".`);
  const places = skillPlaces(reachable(lib, flowId), config, userHome, project);
  const sim = simScriptFile(flowId, project, source);
  const data: FlowExport = { format: EXPORT_FORMAT, version: 1, flow };
  if (existsSync(sim))
    try {
      data.sim = JSON.parse(readFileSync(sim, "utf8"));
    } catch (e) {
      throw refuse(409, `${sim} isn't valid JSON, so the flow can't be exported with it: ${(e as Error).message}`);
    }
  const skippedFiles: string[] = [];
  const root = project && projectRoot(project);
  for (const p of places) {
    const dir = p.repo.length && root ? join(root, p.repo[0]) : p.personal[0];
    if (!dir) continue;
    const { files, skipped } = skillFiles(dir);
    (data.skills ??= {})[p.skill] = files;
    skippedFiles.push(...skipped.map((f) => `${p.skill}/${f}`));
  }
  return { data, places, skippedFiles, personalSubflows: personalSubflows(lib, flowId) };
}

/** What an import reads from a file: an export, or a bare flow JSON. */
export type Incoming = { flow: Flow; sim?: unknown; skills: Record<string, Record<string, string>> };

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);


/** Reads an export file or a flow JSON file; refuses (400) anything else, or a skill path that would leave its folder. */
export function readIncoming(text: string): Incoming {
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch (e) {
    throw refuse(400, `Not JSON: ${(e as Error).message}`);
  }
  const pack = isObj(doc) && doc.format === EXPORT_FORMAT ? doc : undefined;
  if (pack && pack.version !== 1) throw refuse(400, `This export is version ${String(pack.version)}; this Flows reads version 1. Update agentflows.`);
  const flow = pack ? pack.flow : doc;
  const issues = validateFlow(flow);
  if (issues.length) throw Object.assign(refuse(400, `Not a flow Flows can read: ${issues.map((i) => `${i.path || "flow"}: ${i.message}`).join("; ")}`), { issues });
  const skills: Incoming["skills"] = {};
  const raw = pack?.skills;
  if (raw !== undefined && !isObj(raw)) throw refuse(400, "skills in the export is not an object.");
  for (const [name, files] of Object.entries(raw ?? {})) {
    if (!/^[a-z0-9][a-z0-9-]*$/.test(name)) throw refuse(400, `"${name}" is not a skill name.`);
    if (!isObj(files) || !Object.values(files).every((v) => typeof v === "string")) throw refuse(400, `The files of skill ${name} are not text.`);
    for (const path of Object.keys(files)) if (!SKILL_PATH.test(path)) throw refuse(400, `Skill ${name} has a file path Flows won't write: ${JSON.stringify(path)}.`);
    if (!Object.hasOwn(files, "SKILL.md")) throw refuse(400, `Skill ${name} has no SKILL.md.`);
    const paths = Object.keys(files);
    const clash = paths.find((p) => paths.some((q) => q.startsWith(`${p}/`)));
    if (clash) throw refuse(400, `Skill ${name} has ${clash} both as a file and as a folder.`);
    skills[name] = files as Record<string, string>;
  }
  if (pack?.sim !== undefined && !isObj(pack.sim)) throw refuse(400, "sim in the export is not a sim script.");
  return { flow: flow as Flow, ...(pack?.sim !== undefined ? { sim: pack.sim } : {}), skills };
}

/** What an incoming flow can do without asking anyone: its command steps, and its agent steps whose mode approves their own requests (#288). */
export function incomingSteps(flow: Flow): { commands: { node: string; command: string }[]; agents: { node: string; mode: RuntimeMode }[] } {
  return {
    commands: flow.nodes.flatMap((n) => (n.kind === "command" ? [{ node: n.name, command: n.command }] : [])),
    agents: flow.nodes.flatMap((n) => (n.kind === "agent" && n.runtimeMode && APPROVING_MODES.includes(n.runtimeMode) ? [{ node: n.name, mode: n.runtimeMode }] : [])),
  };
}

export type ImportResult = { id: string; source: FlowSource; file: string; simFile: string | null; simDropped: boolean };

/** The checks of `importFlow`, which write nothing: refuses (an Error with `status`) as the import would. */
export function importCheck(home: Home, incoming: Incoming, to: FlowSource, project: string | null, as?: string) {
  if (to !== "personal" && to !== "project") throw refuse(400, "Import into personal or project.");
  if (to === "project" && !project) throw refuse(400, "Choose a project first; there is no project to import the flow into.");
  const id = as ?? incoming.flow.id;
  if (!ID.test(id)) throw refuse(400, `"${id}" is not a flow id: lowercase letters, digits and dashes, starting with a letter.`);
  const lib = loadLibrary(flowLayers(home, to === "project" ? project : null));
  const holder = lib.holderOf(id) ?? (to === "personal" && project ? loadLibrary(flowLayers(home, project)).holderOf(id) : undefined);
  if (holder) throw refuse(409, `A ${holder.source} flow already uses the id "${id}" (${holder.file}). Import it under another id.`);
  const simTo = to === "project" ? join(projectFolder(projectRoot(project!)), "sims", `${id}.sim.json`) : null;
  const sim = incoming.sim !== undefined && !!simTo;
  if (sim && simTo && taken(simTo)) throw refuse(409, `${simTo} already exists; Flows won't overwrite it.`);
  return { id, simTo, sim };
}

/**
 * Writes an incoming flow into `to` as `as` (default: its own id), with its sim script into the project's
 * `.agentflows/sims` for a project import. The id checks of a new flow's save: an id any flow file already has is refused
 * (409), so an import never overwrites a flow, and a project flow never takes a built-in or personal id. A personal flow
 * has no sims folder, so its sim script is dropped (`simDropped`). Skills are written separately, on a yes (`writeSkills`).
 */
export function importFlow(home: Home, incoming: Incoming, to: FlowSource, project: string | null, as?: string): ImportResult {
  const { id, simTo, sim } = importCheck(home, incoming, to, project, as);
  const file = saveFlow(home, { ...incoming.flow, id }, to, project);
  if (sim && simTo) {
    mkdirSync(dirname(simTo), { recursive: true });
    writeFileSync(simTo, JSON.stringify(incoming.sim, null, 2) + "\n");
  }
  return { id, source: to, file, simFile: sim ? simTo : null, simDropped: incoming.sim !== undefined && !sim };
}

/**
 * The incoming skills to offer: each one not already in a skill folder here (repo or personal), with its files. The
 * ones already here are listed in `present` and never overwritten.
 */
export function incomingSkills(incoming: Incoming, config: AgentConfig, userHome: string, project: string | null) {
  const places = skillPlaces([{ ...incoming.flow, skills: [...new Set([...(incoming.flow.skills ?? []), ...Object.keys(incoming.skills)])] }], config, userHome, project);
  const present = new Set(places.filter((p) => p.repo.length || p.personal.length).map((p) => p.skill));
  return { offered: Object.keys(incoming.skills).filter((s) => !present.has(s)), present: Object.keys(incoming.skills).filter((s) => present.has(s)) };
}

/** Writes incoming skills into the repo's `folder`, each as `<folder>/<skill>`; refuses (409) before writing when one is there already. */
export function writeSkills(project: string, folder: string, incoming: Incoming, skills: string[]): string[] {
  const root = projectRoot(project);
  const plan = skillsPlan(project, folder, incoming, skills);
  for (const { to, files } of plan) writeFiles(to, files);
  return plan.map((p) => relative(root, p.to));
}

/** Where `writeSkills` would write each skill; refuses (an Error with `status`) as it would, writing nothing. */
export function skillsPlan(project: string, folder: string, incoming: Incoming, skills: string[]) {
  const base = inside(projectRoot(project), folder);
  return skills.map((skill) => {
    const files = incoming.skills[skill];
    if (!files) throw refuse(400, `The import has no skill ${skill}.`);
    const to = inside(base, skill);
    if (taken(to)) throw refuse(409, `${to} already exists; Flows won't overwrite it.`);
    return { to, files };
  });
}

/** The repo folder to copy a flow's skills into: the one the most agents its steps run on read (`repoSkillFolder`). */
export function skillFolderFor(lib: Map<string, Flow>, flowId: string, config: AgentConfig) {
  return repoSkillFolder(config, [...skillNeeds([flowId], lib, config).keys()]);
}

/** What copy and export say about the skills a flow declares: the ones only you have, the ones found nowhere, and where a copy goes. */
export function skillReport(lib: Map<string, Flow>, flowId: string, config: AgentConfig, userHome: string, project: string | null) {
  const places = skillPlaces(reachable(lib, flowId), config, userHome, project);
  return {
    places,
    personalOnly: personalOnly(places).map((p) => ({ skill: p.skill, from: p.personal[0] })),
    nowhere: inNoFolder(places).map((p) => p.skill),
    skillFolder: project ? skillFolderFor(lib, flowId, config) : null,
  };
}
