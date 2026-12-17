// What a run inherits from serve's environment beyond the agents' allowlist (#511). Agents already get only an allowlist
// (agent-env.ts), but the runner and its command steps inherit serve's whole environment. The Azure DevOps token stays
// only for a run whose project tracks tickets in Azure Boards, as its `.agentflows/project.json` says.
import { projectRoot, readProject } from "../home.ts";

/** The Azure DevOps token a flow's `az` calls read. */
export const AZURE_TOKEN = "AZURE_DEVOPS_EXT_PAT";

/** The run's project folder: its `project` input, when it has one. */
const projectOf = (payload: unknown) => {
  const project = payload && typeof payload === "object" ? (payload as Record<string, unknown>).project : undefined;
  return typeof project === "string" && project.startsWith("/") ? project : null;
};

/**
 * Whether a run with this payload keeps the Azure DevOps token: only when its project's tracker is Azure Boards. Fails
 * safe: no project input, no `project.json`, or one that can't be read drops it.
 */
export function keepsAzureToken(payload: unknown): boolean {
  const project = projectOf(payload);
  if (!project) return false;
  try {
    return readProject(projectRoot(project))?.tickets?.kind === "azure";
  } catch {
    return false;
  }
}

/** Removes the Azure DevOps token from `env` (the runner's own, by default) unless the run keeps it; says whether it removed one. */
export function scopeRunEnv(payload: unknown, env: NodeJS.ProcessEnv = process.env): boolean {
  if (env[AZURE_TOKEN] === undefined || keepsAzureToken(payload)) return false;
  delete env[AZURE_TOKEN];
  return true;
}
