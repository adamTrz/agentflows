// The CLI's copy, export and import (#432): what they print and ask. The writes are share.ts's.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { loadLibrary } from "./compiler/compile.ts";
import { flowLayers, type Home } from "./home.ts";
import type { FlowSource } from "./model/flow.ts";
import { visible } from "./model/trust.ts";
import type { AgentConfig } from "./runner/agents.ts";
import { copySkillsToRepo, copyToProject, exportFlow, importCheck, importFlow, incomingSkills, incomingSteps, readIncoming, skillFolderFor, skillReport, writeSkills } from "./share.ts";

export type ShareDeps = {
  home: Home;
  project: string | null;
  config: AgentConfig;
  userHome: string;
  /** Asks a y/N question; resolves to false with no terminal to ask on. --yes answers yes without asking. */
  confirm: (question: string) => Promise<boolean>;
  log: (line: string) => void;
};

/** Lists the subflows and skills teammates won't have, and copies the personal-only skills into the repo on a yes. */
async function shareSkills(deps: ShareDeps, flowId: string, personalSubflows: string[]) {
  const { home, project, config, userHome, log } = deps;
  const lib = loadLibrary(flowLayers(home, project));
  const report = skillReport(lib, flowId, config, userHome, project);
  if (personalSubflows.length) log(`Subflows only you have, which teammates won't: ${personalSubflows.join(", ")}. Copy them to the project too.`);
  if (report.nowhere.length)
    log(`Skills it declares that are in no skill folder here: ${report.nowhere.join(", ")}. Flows knows no install source for them; commit them to the repo's skill folder so the whole team gets them.`);
  if (!report.personalOnly.length) return;
  log("Skills it declares that are only in your personal skill folders, which teammates won't have:");
  for (const s of report.personalOnly) log(`  ${s.skill}  (${s.from})`);
  if (!project || !report.skillFolder) return log("Copy them into the repo's skill folder and commit them, so the whole team gets them.");
  const { folder, readBy } = report.skillFolder;
  if (!(await deps.confirm(`Copy them into ${folder} in the repo (read by ${readBy.join(", ")})? (y/N)`))) return log("Skills not copied.");
  const { copied, skipped } = copySkillsToRepo(project, folder, report.places, report.personalOnly.map((s) => s.skill));
  for (const dir of copied) log(`copied ${dir}; commit it`);
  if (skipped.length) log(`Left out (a dot-file, a link, not text, or too big): ${skipped.join(", ")}`);
}

/** `copy <flow> --as <id>`: the flow and its sim script into the project, then the skills. */
export async function runCopy(deps: ShareDeps, flowId: string, as: string | undefined) {
  const copied = copyToProject(deps.home, flowId, deps.project, as);
  deps.log(`wrote ${copied.file}`);
  if (copied.simFile) deps.log(`wrote ${copied.simFile}`);
  await shareSkills(deps, copied.id, copied.personalSubflows);
  deps.log("Commit the new files. Before the first run of a project flow, Flows asks you to trust it.");
}

/** `export <flow> [--out file]`: one file with the flow, its sim script and its skills' files. */
export async function runExport(deps: ShareDeps, flowId: string, out: string | undefined, force: boolean) {
  const file = out ?? `${flowId}.agentflows.json`;
  if (existsSync(file) && !force) throw new Error(`${file} exists; pass --force to replace it, or --out another file.`);
  const { data, skippedFiles, personalSubflows } = exportFlow(deps.home, flowId, deps.project, deps.config, deps.userHome);
  writeFileSync(file, JSON.stringify(data, null, 2) + "\n");
  deps.log(`wrote ${file}: the flow${data.sim ? ", its sim script" : ""}${data.skills ? ` and the skills ${Object.keys(data.skills).join(", ")}` : ""}`);
  if (skippedFiles.length) deps.log(`Left out of the export (a dot-file, a link, not text, or too big): ${skippedFiles.join(", ")}`);
  await shareSkills(deps, flowId, personalSubflows);
}

/**
 * `import <file> [--to personal|project] [--as id]`: shows what the flow runs without asking anyone, its sim script and
 * its skills, and writes it only on a yes; then the skills that aren't here, on another yes.
 */
export async function runImport(deps: ShareDeps, path: string, to: FlowSource | undefined, as: string | undefined) {
  const { home, project, config, userHome, log } = deps;
  const target = to ?? (project ? "project" : "personal");
  const incoming = readIncoming(readFileSync(path, "utf8"));
  const steps = incomingSteps(incoming.flow);
  log(`${visible(path)} holds the flow "${visible(incoming.flow.name)}" (${incoming.flow.id})${incoming.sim !== undefined ? ", a sim script" : ""}${Object.keys(incoming.skills).length ? ` and the skills ${Object.keys(incoming.skills).join(", ")}` : ""}.`);
  log("Its command steps run on your machine, even in a simulated run, and agent steps set to full-access, auto or auto-accept-edits approve their own requests without asking:");
  if (!steps.commands.length && !steps.agents.length) log("  (none)");
  for (const c of steps.commands) log(`  command "${visible(c.node)}": ${visible(c.command)}`);
  for (const a of steps.agents) log(`  agent "${visible(a.node)}": ${a.mode}`);
  // The id checks first, so a taken id is refused before the question.
  importCheck(home, incoming, target, project, as);
  if (!(await deps.confirm(`Import it into your ${target === "project" ? "project" : "personal"} flows as ${as ?? incoming.flow.id}? (y/N)`))) throw new Error("Nothing was imported.");
  const done = importFlow(home, incoming, target, project, as);
  log(`wrote ${done.file}`);
  if (done.simFile) log(`wrote ${done.simFile}`);
  if (done.simDropped) log("Its sim script was not imported: only a project flow takes one (.agentflows/sims).");
  const { offered, present } = incomingSkills(incoming, config, userHome, project);
  if (present.length) log(`Skills already here, not replaced: ${present.join(", ")}`);
  if (!offered.length) return;
  const folder = project ? skillFolderFor(new Map([...loadLibrary(flowLayers(home, project)), [done.id, { ...incoming.flow, id: done.id }]]), done.id, config) : null;
  if (!project || !folder) return log(`Its skills ${offered.join(", ")} were not written: there is no repo here to write them into.`);
  log(`Its skills ${offered.join(", ")} are in no skill folder here. Read them in the file before you write them: agents follow them.`);
  if (!(await deps.confirm(`Write them into ${folder.folder} in the repo (read by ${folder.readBy.join(", ")})? (y/N)`))) return log("Skills not written.");
  for (const dir of writeSkills(project, folder.folder, incoming, offered)) log(`wrote ${dir}; commit it`);
}
