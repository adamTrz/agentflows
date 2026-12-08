// The one table of code hosts: which hosts are Azure DevOps, which are known not to be GitHub, and so which count as GitHub.
// `checks` (repoOf), `init` (trackerOf) and the settings page's host label all read it, so they agree on what a host is.

/**
 * What a host is: github.com, Azure DevOps, a host known not to be GitHub, or `github-enterprise` for every other host.
 * That last kind is a guess, not a check: it holds a GHE Server host, a `*.ghe.com` host and a self-hosted GitLab or Gitea alike.
 */
export type HostKind = "github" | "github-enterprise" | "azure" | "other";

const AZURE = /(^|\.)(dev\.azure\.com|visualstudio\.com)$/i;
// shortcut: hosts known not to be GitHub. Any host not listed counts as GitHub Enterprise, unchecked; gh reads it only if it
// really is one and `gh auth login --hostname <host>` has run. `init` confirms it with `gh auth status --hostname` (#154).
const NOT_GITHUB = /(^|\.)(gitlab\.com|bitbucket\.org)$/i;

/** The kind of a bare host name, such as `github.com` or `ghe.example.com`. */
export function hostKind(host: string): HostKind {
  if (/^github\.com$/i.test(host)) return "github";
  if (AZURE.test(host)) return "azure";
  if (NOT_GITHUB.test(host)) return "other";
  return "github-enterprise";
}

/** True for github.com and any GitHub Enterprise host. */
export const isGitHubHost = (host: string) => hostKind(host).startsWith("github");

// GitHub Enterprise Cloud with data residency: every `<sub>.ghe.com` host is GitHub, so it needs no other sign.
const GHE_CLOUD = /\.ghe\.com$/i;

/**
 * The settings page's name for a code host. A host the table only guesses is GitHub Enterprise is named that only when something
 * says it is GitHub: a `*.ghe.com` host, or `trackerIsGitHub`, set when the project's ticket tracker is GitHub Issues. Otherwise
 * it is just the host name.
 */
export function hostLabel(host: string, trackerIsGitHub = false): string {
  const kind = hostKind(host);
  if (kind === "github") return "GitHub";
  if (kind === "azure") return "Azure DevOps";
  if (kind === "github-enterprise" && (GHE_CLOUD.test(host) || trackerIsGitHub)) return `GitHub Enterprise (${host})`;
  return host;
}
