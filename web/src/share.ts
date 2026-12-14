// Sharing a flow from the editor and the home page (#432): what the Share and Import dialogs say. No React here, so the
// tests read it; the writes are serve's (src/share.ts).
import type { FlowSource, RuntimeMode } from "../../src/model/flow.ts";
import { cleanFlowId, takenNote } from "./new-flow.ts";
import type { FlowLibrary } from "./api.ts";

export type SkillFolder = { folder: string; readBy: string[] };
/** What copy and export say about a flow's declared skills: the ones only you have, the ones found nowhere, and where a copy goes. */
export type SkillShare = { personalOnly: { skill: string; from: string }[]; nowhere: string[]; skillFolder: SkillFolder | null };
export type Copied = SkillShare & { id: string; file: string; simFile: string | null; personalSubflows: string[] };
export type Exported = SkillShare & { export: unknown; fileName: string; skippedFiles: string[]; personalSubflows: string[] };
export type ImportPreview = {
  flow: { id: string; name: string };
  steps: { commands: { node: string; command: string }[]; agents: { node: string; mode: RuntimeMode }[] };
  sim: boolean;
  /** The incoming skills: the ones offered, each with its files, and the ones already here. */
  skills: { offered: string[]; present: string[]; files: Record<string, { path: string; bytes: number }[]> };
  skillFolder: SkillFolder | null;
  taken: { source: FlowSource; file: string } | null;
};
export type Imported = { id: string; source: FlowSource; file: string; simFile: string | null; simDropped: boolean; skills: string[]; skillFolder: SkillFolder | null };

type Ids = Pick<FlowLibrary, "sources" | "invalid">;

/** The id a project copy starts with: `<id>-team`, else the first `<id>-team-<n>` no flow file has. A suggestion only; the person edits it. */
export function suggestCopyId(id: string, lib: Ids): string {
  for (let n = 1; ; n++) {
    const next = n === 1 ? `${id}-team` : `${id}-team-${n}`;
    if (!takenNote(next, lib)) return next;
  }
}

/** Why the typed id can't take the copy or import, or null when it can: no id, or a flow file has it already. */
export function shareIdHint(typed: string, lib: Ids): string | null {
  const id = cleanFlowId(typed);
  if (!id || !/^[a-z]/.test(id)) return "An id is lowercase letters, digits and dashes, starting with a letter.";
  return takenNote(id, lib);
}

/** The notes after a copy or export: subflows only you have, and declared skills found nowhere (Flows never guesses their source). */
export function shareNotes(share: SkillShare, personalSubflows: string[]): string[] {
  return [
    ...(personalSubflows.length ? [`Subflows only you have, which teammates won't: ${personalSubflows.join(", ")}. Copy them to the project too.`] : []),
    ...(share.nowhere.length
      ? [`${share.nowhere.join(", ")} ${share.nowhere.length > 1 ? "are" : "is"} declared but in no skill folder here. Flows knows no install source; commit ${share.nowhere.length > 1 ? "them" : "it"} to the repo's skill folder so the whole team gets ${share.nowhere.length > 1 ? "them" : "it"}.`]
      : []),
  ];
}

/** The offer for the personal-only skills, or null when there are none or no repo folder to copy them into. */
export function skillOffer(share: SkillShare): { text: string; button: string } | null {
  if (!share.personalOnly.length) return null;
  const names = share.personalOnly.map((s) => s.skill).join(", ");
  if (!share.skillFolder) return { text: `${names}: only in your personal skill folders, so teammates won't have ${share.personalOnly.length > 1 ? "them" : "it"}. Pick a project to copy ${share.personalOnly.length > 1 ? "them" : "it"} into its repo.`, button: "" };
  const { folder, readBy } = share.skillFolder;
  return {
    text: `${names}: only in your personal skill folders, so teammates won't have ${share.personalOnly.length > 1 ? "them" : "it"}. Copy into ${folder} in the repo (read by ${readBy.join(", ")}), then commit.`,
    button: `Copy ${share.personalOnly.length > 1 ? `${share.personalOnly.length} skills` : "skill"} into ${folder}`,
  };
}

/** Downloads `data` as a JSON file named `fileName`. */
/** A file size for people: bytes under 1 KB, else KB with one decimal. */
export const sizeOf = (bytes: number) => (bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KB`);

export function download(fileName: string, data: unknown) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2) + "\n"], { type: "application/json" }));
  const a = Object.assign(document.createElement("a"), { href: url, download: fileName });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
