// The one table of code hosts: which hosts are Azure DevOps, which are known not to be GitHub, and so which count as GitHub.
// `checks` (repoOf), `init` (trackerOf) and the settings page's host label all read it, so they agree on what a host is.

/** What a host is: github.com, another GitHub (Enterprise Server or `*.ghe.com`), Azure DevOps, or a known non-GitHub host. */
export type HostKind = "github" | "github-enterprise" | "azure" | "other";

const AZURE = /(^|\.)(dev\.azure\.com|visualstudio\.com)$/i;
// shortcut: hosts known not to be GitHub. Any host not listed counts as GitHub Enterprise, which gh reads once `gh auth login --hostname <host>` has run; #154 may confirm it with `gh auth status`.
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
