// The trust prompt's shape and text (#165), shared by the CLI, the server and the page; no Node imports, so the page can load it.

/** One project file as the trust prompt lists it: where it is (under `.agentflows/`), its hash, and the commands it runs. */
export type TrustFile = { file: string; hash: string; commands: { node: string; command: string }[] };

/** What the user is asked to trust: every flow and sim file of the project, and which of them are new or changed since the last trust. */
export type TrustAsk = { project: string; files: TrustFile[]; changed: string[]; firstTime: boolean };

export const trustHeadline = (ask: TrustAsk) =>
  ask.firstTime
    ? `${ask.project} has flows or sims in .agentflows/ that you have not trusted yet. Their command steps run on your machine, even in a simulated run.`
    : `Flows or sims in ${ask.project}/.agentflows changed since you trusted them (${ask.changed.join(", ")}). Their command steps run on your machine, even in a simulated run.`;

/** The ask as the CLI prints it: each file, marked when new or changed, with its command steps. */
export function trustText(ask: TrustAsk) {
  const lines = [trustHeadline(ask), ""];
  for (const f of ask.files) {
    lines.push(`  .agentflows/${f.file}${ask.changed.includes(f.file) && !ask.firstTime ? " (new or changed)" : ""}`);
    for (const c of f.commands) lines.push(`    command "${c.node}": ${c.command}`);
  }
  return lines.join("\n");
}

/** The hashes an ask showed, as `trustProject` takes them. */
export const hashesOf = (ask: TrustAsk) => Object.fromEntries(ask.files.map((f) => [f.file, f.hash]));
