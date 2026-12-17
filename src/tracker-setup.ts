// What each ticket tracker needs before runs can use it (#511): `init` prints what is still missing, doctor fails on it.
import { execFileSync } from "node:child_process";
import type { Tracker } from "./run-about.ts";
import { which } from "./which.ts";

/** One thing the tracker still lacks, and the command or step that supplies it; `unsure` when a probe couldn't tell. */
export type Need = { missing: string; fix: string; unsure?: true };

/** How the needs are checked: the environment serve and its runs get, and whether gh holds a sign-in for a host. Tests pass stubs. */
export type SetupProbes = { env?: NodeJS.ProcessEnv; ghSignedIn?: (host: string) => GhSignIn; has?: (cmd: string) => boolean };

/** The tracker's name as a person knows it. */
export const TRACKER_NAMES: Record<Tracker["kind"], string> = { github: "GitHub Issues", azure: "Azure Boards", none: "no ticket tracker" };

/** What each tracker needs, as init's question says it. */
export const TRACKER_NEEDS: Record<Exclude<Tracker["kind"], "none">, string> = {
  github: "gh signed in to the repo's host (gh auth login)",
  azure: "AZURE_DEVOPS_EXT_PAT in the shell that starts serve, and the Azure DevOps org and project link",
};

/**
 * Whether gh holds a sign-in for `host`: `gh auth token` reads gh's own store (or GH_TOKEN) without a network call, so
 * doctor stays quick and offline. It shows that a sign-in exists, not that it is still valid. "no gh" when gh is not on
 * PATH; "old gh" when gh has no `auth token`; "unknown" when gh failed for another reason (a timeout, a keychain error).
 */
export const ghSignedIn = (host: string, env: NodeJS.ProcessEnv = process.env): GhSignIn => {
  if (!which("gh", env.PATH)) return "no gh";
  try {
    execFileSync("gh", ["auth", "token", "--hostname", host], { stdio: ["ignore", "ignore", "pipe"], encoding: "utf8", timeout: 10_000, env });
    return true;
  } catch (e) {
    const stderr = String((e as { stderr?: unknown }).stderr ?? "");
    if (/no oauth token found/i.test(stderr)) return false;
    return /unknown command "token"/i.test(stderr) ? "old gh" : "unknown";
  }
};

/** What ghSignedIn found. */
export type GhSignIn = boolean | "no gh" | "old gh" | "unknown";

/** The lower-cased host of an http or https link, or "" when it isn't one; user info and port left out. */
export const hostOf = (url: string) => {
  if (!/^https?:\/\//i.test(url)) return "";
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
};

/**
 * What `tracker` still needs here, in the order to fix it; empty when its setup is complete. `root` names the project in
 * a fix that runs init. A GitHub tracker with no link isn't asked about gh: the host is unknown until the link is set.
 * A gh sign-in that can't be read is an `unsure` need.
 */
export function trackerNeeds(tracker: Tracker, { env = process.env, ghSignedIn: signedIn = (host) => ghSignedIn(host, env) }: SetupProbes = {}, root?: string): Need[] {
  if (tracker.kind === "none") return [];
  const needs: Need[] = [];
  if (!tracker.url)
    needs.push({ missing: `no ${tracker.kind === "azure" ? "Azure DevOps project" : "GitHub repo"} link for tickets`, fix: `run agentflows init --tickets ${tracker.kind}=<url>${root ? ` in ${root}` : ""}` });
  if (tracker.kind === "azure") {
    if (!env.AZURE_DEVOPS_EXT_PAT) needs.push({ missing: "AZURE_DEVOPS_EXT_PAT is not set", fix: "export AZURE_DEVOPS_EXT_PAT=<a personal access token with Work Items read & write> in the shell that starts serve" });
    return needs;
  }
  if (!tracker.url) return needs;
  const host = hostOf(tracker.url);
  // A hand-edited link with no http(s) host, which init wouldn't write: gh isn't asked about some other host.
  if (!host) return [...needs, { missing: `the GitHub repo link for tickets (${tracker.url}) names no host`, fix: `run agentflows init --tickets github=https://<host>/<owner>/<repo>${root ? ` in ${root}` : ""}` }];
  const signed = signedIn(host);
  if (signed === "no gh") needs.push({ missing: "gh is not installed", fix: `install the GitHub CLI (https://cli.github.com), then gh auth login --hostname ${host}` });
  else if (signed === "old gh") needs.push({ missing: "gh is too old to have gh auth token", fix: `upgrade the GitHub CLI (https://cli.github.com), then gh auth login --hostname ${host} if it isn't signed in` });
  else if (signed === false) needs.push({ missing: `gh is not signed in to ${host}`, fix: `gh auth login --hostname ${host}` });
  else if (signed === "unknown") needs.push({ missing: `gh auth token --hostname ${host} failed, so it's unclear whether gh is signed in`, fix: `run gh auth token --hostname ${host} to see why, or gh auth login --hostname ${host}`, unsure: true });
  return needs;
}
