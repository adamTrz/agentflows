// The subflow inspector's Inputs rows (#410): one per input the child declares, then any mapped key it doesn't.
import type { Flow, SubflowNode } from "../../src/model/flow.ts";

export type InputMapRow = {
  id: string;
  /** The mapped template, or "" when the input isn't mapped. */
  value: string;
  required: boolean;
  /**
   * What the child gets when the field is blank, so the key is unmapped: this flow's input of that id, else the child's
   * default (the walker reads an absent optional input as its default). A mapped value that renders empty is another case:
   * only a required input's default fills it, as an empty --input (#282).
   */
  placeholder: string;
  /** A mapped key the loaded child doesn't declare: readiness refuses it, so the row is read only, with a remove button. */
  unknown: boolean;
};

export function inputMapRows(node: SubflowNode, child: Flow | undefined, parent: Flow): InputMapRow[] {
  const mapped = node.inputs ?? {};
  const declared = child?.inputs ?? [];
  const rows: InputMapRow[] = declared.map((input) => ({
    id: input.id,
    // Own keys only: an input id such as `toString` must not read Object.prototype's.
    value: Object.hasOwn(mapped, input.id) ? mapped[input.id] : "",
    required: !!input.required,
    placeholder: parent.inputs.some((i) => i.id === input.id)
      ? `{{input.${input.id}}} by name`
      : input.default
        ? `default: ${input.default}`
        : input.required
          ? "needs a value"
          : "empty",
    unknown: false,
  }));
  // With no child loaded, readiness reports subflow_missing instead, so the keys are shown as they are, not as unknown.
  for (const [id, value] of Object.entries(mapped))
    if (!declared.some((i) => i.id === id)) rows.push({ id, value, required: false, placeholder: "", unknown: !!child });
  return rows;
}

/** The node's `inputs` kept for a newly picked child: only the keys it declares, so a switch leaves no unknown rows. */
export function inputsFor(inputs: SubflowNode["inputs"], child: Flow | undefined): SubflowNode["inputs"] {
  const kept = Object.entries(inputs ?? {}).filter(([id]) => child?.inputs.some((i) => i.id === id));
  return kept.length ? Object.fromEntries(kept) : undefined;
}

/** The node's `inputs` with `id` set to `value`; a blank value drops the key, and an empty map drops `inputs`. */
export function withMapped(inputs: SubflowNode["inputs"], id: string, value: string | undefined): SubflowNode["inputs"] {
  const next = { ...inputs };
  if (value) next[id] = value;
  else delete next[id];
  return Object.keys(next).length ? next : undefined;
}
