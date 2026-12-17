// The subflow inspector's Inputs rows (#410): one per input the child declares, then any mapped key it doesn't.
import type { Flow, SubflowNode } from "../../src/model/flow.ts";

export type InputMapRow = {
  id: string;
  /** The mapped template, or "" when the input isn't mapped. */
  value: string;
  required: boolean;
  /** What the child gets when the field is blank. */
  placeholder: string;
  /** A mapped key the child doesn't declare: readiness refuses it, so the row offers a remove button. */
  unknown: boolean;
};

export function inputMapRows(node: SubflowNode, child: Flow | undefined, parent: Flow): InputMapRow[] {
  const mapped = node.inputs ?? {};
  const declared = child?.inputs ?? [];
  const rows: InputMapRow[] = declared.map((input) => ({
    id: input.id,
    value: mapped[input.id] ?? "",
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
  for (const [id, value] of Object.entries(mapped))
    if (!declared.some((i) => i.id === id)) rows.push({ id, value, required: false, placeholder: "", unknown: true });
  return rows;
}

/** The node's `inputs` with `id` set to `value`; a blank value drops the key, and an empty map drops `inputs`. */
export function withMapped(inputs: SubflowNode["inputs"], id: string, value: string | undefined): SubflowNode["inputs"] {
  const next = { ...inputs };
  if (value) next[id] = value;
  else delete next[id];
  return Object.keys(next).length ? next : undefined;
}
