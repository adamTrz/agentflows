// Project trust (#165, security audit F2): a repo's `.agentflows/flows` and `sims` are code, since their command
// steps run on your machine. A run that uses a project flow waits until the user has read the project's files and
// trusted them; the trusted file hashes go in config.json, and any change to them asks again.
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import type { Library } from "./compiler/compile.ts";
import { projectFolder, projectRoot, readConfig, writeConfig, type Home } from "./home.ts";
import { APPROVING_MODES, type RuntimeMode } from "./model/flow.ts";
import { trustHeadline, type TrustAsk, type TrustFile } from "./model/trust.ts";

export { hashesOf, trustText, type TrustAsk } from "./model/trust.ts";

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

const nodesOf = (text: string): any[] => {
  try {
    const flow = JSON.parse(text);
    return Array.isArray(flow?.nodes) ? flow.nodes : [];
  } catch {
    return [];
  }
};
const stepName = (n: any) => String(n.name ?? n.id ?? "?");

/** A flow file's command steps, and its agent steps whose mode approves their own requests (#288, #290): neither asks a person first. */
const stepsOf = (text: string): Pick<TrustFile, "commands" | "agents"> => {
  const nodes = nodesOf(text);
  return {
    commands: nodes.filter((n) => n?.kind === "command").map((n) => ({ node: stepName(n), command: String(n.command ?? "") })),
    agents: nodes.filter((n) => n?.kind === "agent" && APPROVING_MODES.includes(n.runtimeMode)).map((n) => ({ node: stepName(n), mode: n.runtimeMode as RuntimeMode })),
  };
};

/** Every `*.flow.json` in the project's `.agentflows/flows` and `*.sim.json` in its `sims`, loaded or not. */
export function projectFiles(project: string): TrustFile[] {
  const own = projectFolder(projectRoot(project));
  const files: TrustFile[] = [];
  for (const [sub, ext] of [["flows", ".flow.json"], ["sims", ".sim.json"]] as const) {
    const dir = join(own, sub);
    if (!existsSync(dir)) continue;
    for (const name of readdirSync(dir).filter((f) => f.endsWith(ext)).sort()) {
      const text = readFileSync(join(dir, name), "utf8");
      files.push({ file: `${sub}/${name}`, hash: sha256(text), ...(sub === "flows" ? stepsOf(text) : { commands: [], agents: [] }) });
    }
  }
  return files;
}

const trusted = (home: Home, project: string) => readConfig(home).trustedProjects?.[projectRoot(project)];

/** What to ask before the project's files run, or null when every file is trusted as it is now (or there are none). */
export function trustAsk(home: Home, project: string): TrustAsk | null {
  const files = projectFiles(project);
  const known = trusted(home, project);
  const changed = files.filter((f) => known?.[f.file] !== f.hash).map((f) => f.file);
  if (!changed.length) return null;
  return { project: projectRoot(project), files, changed, firstTime: !known };
}

/** Whether a run of `flowId` uses a project flow: the flow itself or any subflow it reaches. A project sim script only drives a project flow (#129), so this covers sims too. */
export function usesProject(lib: Library, flowId: string) {
  const seen = new Set<string>();
  const visit = (id: string): boolean => {
    if (seen.has(id)) return false;
    seen.add(id);
    if (lib.sourceOf(id) === "project") return true;
    return (lib.get(id)?.nodes ?? []).some((n) => n.kind === "subflow" && visit(n.flow));
  };
  return visit(flowId);
}

/** What to ask before a run of `flowId`, or null when it may run: it uses no project flow, or the project is trusted as it is. */
export function trustNeeded(home: Home, project: string | null, lib: Library, flowId: string): TrustAsk | null {
  return project && usesProject(lib, flowId) ? trustAsk(home, project) : null;
}

/** Records the hashes the user read as trusted. Refused when the files changed since, so a trust covers only what was shown. */
export function trustProject(home: Home, project: string, read: Record<string, string>) {
  const now = Object.fromEntries(projectFiles(project).map((f) => [f.file, f.hash]));
  const same = Object.keys(now).length === Object.keys(read).length && Object.entries(now).every(([f, h]) => read[f] === h);
  if (!same) throw Object.assign(new Error(`The flows or sims in ${projectFolder(projectRoot(project))} changed since you read them, so they are not trusted. Read them again.`), { status: 409, trust: trustAsk(home, project) });
  writeConfig(home, { trustedProjects: { ...readConfig(home).trustedProjects, [projectRoot(project)]: now } });
}

/**
 * Re-records the hash of one project file that Flows itself just rewrote (install's version bump), so its own write does
 * not ask again. Only when `before`, the file's text just before that write, is the text the user trusted: a file that
 * is untrusted, or changed since its trust, stays untrusted.
 */
export function retrustOwnWrite(home: Home, project: string, file: string, before: string) {
  const root = projectRoot(project);
  const own = projectFolder(root);
  const record = readConfig(home).trustedProjects?.[root];
  const key = relative(own, file);
  if (record?.[key] !== sha256(before)) return;
  writeConfig(home, { trustedProjects: { ...readConfig(home).trustedProjects, [root]: { ...record, [key]: sha256(readFileSync(file, "utf8")) } } });
}

/** The refusal a run of an untrusted project flow gets: a 409 that carries the ask, for the page to show. */
export const untrusted = (ask: TrustAsk) =>
  Object.assign(new Error(`${trustHeadline(ask)} Read them and trust the project in the Start dialog, or run the CLI command again with --trust, before its flows run.`), { status: 409, trust: ask });
