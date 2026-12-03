import type { Flow } from "../../src/model/flow.ts";

/** The active project the Start dialog fills in for a flow's `project` input, or null when the dialog asks for it. */
export const sharedProject = (flow: Flow, project: string | null, prefill?: Record<string, string>) =>
  !prefill?.project && project && flow.inputs.some((i) => i.id === "project") ? project : null;
