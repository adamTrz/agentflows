// The one check before a run starts, for the CLI's `sim` and `start` and the server's run route (#192): a run that lacks a
// required input would only pause at its first step with a raw SchemaError.
import type { Flow } from "./flow.ts";

/**
 * Why a run of `flow` on `input` can't start: the required inputs it lacks, by id (an empty value counts as missing), or
 * undefined when it has them all. A default does not supply a required input: the run's payload schema marks it required
 * and decodes before the interpreter falls back to the default, so that run would pause with the same SchemaError.
 * `cli` names the flow by id and adds the `--input` flags that supply them.
 */
export function missingInputs(flow: Pick<Flow, "id" | "name" | "inputs">, input: Record<string, string>, as: "cli" | "api" = "api"): string | undefined {
  const missing = flow.inputs.filter((i) => i.required && !input[i.id]).map((i) => i.id);
  if (!missing.length) return undefined;
  const which = `${missing.length > 1 ? "inputs" : "input"} ${missing.map((id) => `"${id}"`).join(", ")}`;
  return as === "cli" ? `${flow.id} needs the ${which} (${missing.map((id) => `--input ${id}=<value>`).join(" ")})` : `${flow.name} needs the ${which}.`;
}
