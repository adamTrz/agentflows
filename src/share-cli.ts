// The CLI's copy, export and import (#432): what they print and ask. The writes are share.ts's.
import { existsSync, lstatSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { loadLibrary } from "./compiler/compile.ts";
import { flowLayers, type Home } from "./home.ts";
import type { Flow, FlowSource } from "./model/flow.ts";
import { visible } from "./model/trust.ts";
import type { AgentConfig } from "./runner/agents.ts";
import {
  copyCheck,
  copySkillsUndoable,
  copyWithSkills,
  exportFlow,
  exportText,
  importCheck,
  importWithSkills,
  incomingSkills,
  incomingSteps,
  readIncoming,
  skillFolderFor,
  skillReport,
  type SkillPlace,
} from "./share.ts";

export type ShareDeps = {
  home: Home;
  project: string | null;
  config: AgentConfig;
  userHome: string;
  /** Asks a y/N question; resolves to false with no terminal to ask on. --yes answers yes without asking. */
  confirm: (question: string) => Promise<boolean>;
  log: (line: string) => void;
};

/**
 * The share commands' y/N question: `--yes` answers yes, to every question; it's asked (on stderr) only when stdin and
 * stdout are both a terminal and CI isn't set, and otherwise answered no, saying so.
 */
export function terminalConfirm(o: { yes: boolean; stdinTTY: boolean; stdoutTTY: boolean; ci: boolean; ask: (question: string) => Promise<string>; say: (line: string) => void }) {
  return async (question: string) => {
    if (o.yes) return true;
    if (!o.stdinTTY || !o.stdoutTTY || o.ci) {
      o.say(`${question} No terminal to ask on, so no; pass --yes to answer yes.`);
      return false;
    }
    return /^y(es)?$/i.test(await o.ask(question));
  };
}

type SkillOffer = { folder: string | null; places: SkillPlace[]; skills: string[] };

/**
 * Lists the subflows and skills teammates won't have, and asks whether to copy the personal-only skills into the repo.
 * Writes nothing: returns the skills to copy, so the caller checks everything before its first write.
 */
async function askSkills(deps: ShareDeps, lib: Map<string, Flow>, flowId: string, personalSubflows: string[]): Promise<SkillOffer> {
  const { project, config, userHome, log } = deps;
  const report = skillReport(lib, flowId, config, userHome, project);
  const none = { folder: null, places: report.places, skills: [] };
  if (personalSubflows.length) log(`Subflows only you have, which teammates won't: ${personalSubflows.join(", ")}. Copy them to the project too.`);
  if (report.nowhere.length)
    log(`Skills it declares that are in no skill folder here: ${report.nowhere.join(", ")}. Flows knows no install source for them; commit them to the repo's skill folder so the whole team gets them.`);
  if (!report.personalOnly.length) return none;
  log("Skills it declares that are only in your personal skill folders, which teammates won't have:");
  for (const s of report.personalOnly) log(`  ${s.skill}  (${s.from})`);
  if (!project) return (log("Copy them into the repo's skill folder and commit them, so the whole team gets them."), none);
  if (!report.skillFolder) return (log("No agent in agents.json reads a skill folder in the repo; copy them into the one your agents read and commit them."), none);
  const { folder, readBy } = report.skillFolder;
  if (!(await deps.confirm(`Copy them into ${folder} in the repo (read by ${readBy.join(", ")})? (y/N)`))) return (log("Skills not copied."), none);
  return { folder, places: report.places, skills: report.personalOnly.map((s) => s.skill) };
}

function logSkills(log: (line: string) => void, copied: string[], skipped: string[]) {
  for (const dir of copied) log(`copied ${dir}; commit it`);
  if (skipped.length) log(`Left out (a dot-file, a link, not text, or too big): ${skipped.join(", ")}`);
}

/** `copy <flow> --as <id>`: every check and the skills question first, then the skills, the flow and its sim script into the project. */
export async function runCopy(deps: ShareDeps, flowId: string, as: string | undefined) {
  const { home, project, log } = deps;
  const check = copyCheck(home, flowId, project, as);
  const offer = await askSkills(deps, loadLibrary(flowLayers(home, project)), flowId, check.subflows);
  const done = copyWithSkills(home, flowId, project, as, offer.folder, offer.places, offer.skills);
  log(`wrote ${done.file}`);
  if (done.simFile) log(`wrote ${done.simFile}`);
  logSkills(log, done.copied, done.skipped);
  log("Commit the new files. Before the first run of a project flow, Flows asks you to trust it.");
}

/** Refuses an `--out` that export can't write as asked: a link, a file without `--force`, not a file, or a missing folder. */
function outCheck(file: string, force: boolean) {
  let at: ReturnType<typeof lstatSync> | undefined;
  try {
    at = lstatSync(file);
  } catch {
    at = undefined;
  }
  if (at?.isSymbolicLink()) throw new Error(`${file} is a link; Flows won't write through a link. --out another file.`);
  if (at && !force) throw new Error(`${file} exists; pass --force to replace it, or --out another file.`);
  if (at && !at.isFile()) throw new Error(`${file} is not a file; --out another file.`);
  if (!existsSync(dirname(resolve(file)))) throw new Error(`The folder ${dirname(file)} doesn't exist; create it first, or --out a file in a folder that does.`);
}

/** `export <flow> [--out file]`: one file with the flow, its sim script and its skills' files; then the skills, on a yes. */
export async function runExport(deps: ShareDeps, flowId: string, out: string | undefined, force: boolean) {
  const { home, project, config, userHome, log } = deps;
  const file = out ?? `${flowId}.agentflows.json`;
  outCheck(file, force);
  const { data, skippedFiles, personalSubflows } = exportFlow(home, flowId, project, config, userHome);
  const offer = await askSkills(deps, loadLibrary(flowLayers(home, project)), flowId, personalSubflows);
  const skills = offer.skills.length ? copySkillsUndoable(project!, offer.folder!, offer.places, offer.skills) : { copied: [], skipped: [], undo: () => {} };
  try {
    // `wx` never replaces a file, and refuses a link that appeared since the check; `--force` replaces only a real file.
    writeFileSync(file, exportText(data), { flag: force ? "w" : "wx" });
  } catch (e) {
    skills.undo();
    throw e;
  }
  log(`wrote ${file}: the flow${data.sim ? ", its sim script" : ""}${data.skills ? ` and the skills ${Object.keys(data.skills).join(", ")}` : ""}`);
  if (skippedFiles.length) log(`Left out of the export (a dot-file, a link, not text, or too big): ${skippedFiles.join(", ")}`);
  logSkills(log, skills.copied, skills.skipped);
}

/**
 * `import <file> [--to personal|project] [--as id]`: shows what the flow runs without asking anyone, its sim script and
 * its skills, and asks; then, for a project import, asks about the skills that aren't here. Every check and both
 * questions come before the first write, so a refused or failed import leaves nothing behind.
 */
export async function runImport(deps: ShareDeps, path: string, to: FlowSource | undefined, as: string | undefined) {
  const { home, project, config, userHome, log } = deps;
  const target = to ?? (project ? "project" : "personal");
  const incoming = readIncoming(readFileSync(path, "utf8"));
  const steps = incomingSteps(incoming.flow);
  const subflows = incoming.flow.nodes.flatMap((n) => (n.kind === "subflow" ? [{ node: n.name, flow: n.flow }] : []));
  log(`${visible(path)} holds the flow "${visible(incoming.flow.name)}" (${incoming.flow.id})${incoming.sim !== undefined ? ", a sim script" : ""}${Object.keys(incoming.skills).length ? ` and the skills ${Object.keys(incoming.skills).join(", ")}` : ""}.`);
  log("Its command steps run on your machine, even in a simulated run, and agent steps set to full-access, auto or auto-accept-edits approve their own requests without asking:");
  if (!steps.commands.length && !steps.agents.length && !subflows.length) log("  (none)");
  for (const c of steps.commands) log(`  command "${visible(c.node)}": ${visible(c.command)}`);
  for (const a of steps.agents) log(`  agent "${visible(a.node)}": ${a.mode}`);
  if (subflows.length)
    log(`It also runs the subflows ${subflows.map((s) => visible(s.flow)).join(", ")}, which aren't in the file: each resolves to the flow with that id already in your library, and runs whatever steps that flow has.`);
  // The id checks first, so a taken id is refused before the question.
  const { id } = importCheck(home, incoming, target, project, as);
  if (!(await deps.confirm(`Import it into your ${target === "project" ? "project" : "personal"} flows as ${id}? (y/N)`))) throw new Error("Nothing was imported.");
  const { offered, present } = incomingSkills(incoming, config, userHome, project);
  if (present.length) log(`Skills already in a skill folder here, not replaced: ${present.join(", ")}`);
  let folder: string | null = null;
  let skills: string[] = [];
  if (offered.length && target === "personal")
    log(`Its skills ${offered.join(", ")} were not written: a personal import writes nothing into a repo. Copy them from the file into your personal skill folder yourself if you want them.`);
  else if (offered.length) {
    const lib = new Map([...loadLibrary(flowLayers(home, project)), [id, { ...incoming.flow, id }]]);
    const repoFolder = skillFolderFor(lib, id, config);
    if (!repoFolder) log(`Its skills ${offered.join(", ")} were not written: no agent in agents.json reads a skill folder in the repo. Copy them into the one your agents read yourself.`);
    else {
      log(`Its skills ${offered.join(", ")} are in no skill folder here. Read them in the file before you write them: agents follow them.`);
      if (await deps.confirm(`Write them into ${repoFolder.folder} in the repo (read by ${repoFolder.readBy.join(", ")})? (y/N)`)) [folder, skills] = [repoFolder.folder, offered];
      else log("Skills not written.");
    }
  }
  const done = importWithSkills(home, incoming, target, project, as, folder, skills);
  log(`wrote ${done.file}`);
  if (done.simFile) log(`wrote ${done.simFile}`);
  if (done.simDropped) log("Its sim script was not imported: only a project flow takes one (.agentflows/sims).");
  for (const dir of done.skills) log(`wrote ${dir}; commit it`);
}
