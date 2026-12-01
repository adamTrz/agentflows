import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Flow, ModelSelection } from "./flow.ts";
import type { Issue } from "./validate.ts";

type OptionDescriptor = { id: string; type?: string; options?: { id: string }[] };
type CachedModel = { slug: string; capabilities?: { optionDescriptors?: OptionDescriptor[] } };
type ProviderCache = { models?: CachedModel[] };

/**
 * Checks each model selection in a flow against T3's provider caches (`<cacheDir>/<instanceId>.json`).
 * Expects a flow that passes `validateFlow`. Reads files, so it runs in the CLI, not in the browser.
 */
export function checkModels(flow: Flow, cacheDir: string): { errors: Issue[]; warnings: Issue[] } {
  const errors: Issue[] = [];
  const warnings: Issue[] = [];
  const check = (selection: ModelSelection, path: string) => {
    const file = join(cacheDir, `${selection.instanceId}.json`);
    let cache: ProviderCache;
    try {
      cache = JSON.parse(readFileSync(file, "utf8"));
    } catch {
      return warnings.push({
        code: "model_cache_missing",
        path,
        message: `Could not read T3's model list for ${selection.instanceId} (${file}), so "${selection.model}" was not checked.`,
      });
    }
    const models = cache.models ?? [];
    const model = models.find((m) => m.slug === selection.model);
    if (!model)
      return errors.push({
        code: "unknown_model",
        path,
        message: `T3 lists no model "${selection.model}" for ${selection.instanceId}. Valid models: ${models.map((m) => m.slug).join(", ") || "none"}.`,
      });
    const descriptors = model.capabilities?.optionDescriptors ?? [];
    selection.options?.forEach((option, j) => {
      const descriptor = descriptors.find((d) => d.id === option.id);
      if (!descriptor)
        return errors.push({
          code: "unknown_option",
          path: `${path}.options[${j}].id`,
          message: `${selection.model} has no "${option.id}" setting. Its settings: ${descriptors.map((d) => d.id).join(", ") || "none"}.`,
        });
      const values = (descriptor.options ?? []).map((o) => o.id);
      if (descriptor.type === "select" && !values.includes(String(option.value)))
        errors.push({
          code: "unknown_option_value",
          path: `${path}.options[${j}].value`,
          message: `"${option.value}" is not a valid ${option.id} for ${selection.model}. Valid values: ${values.join(", ")}.`,
        });
    });
  };
  if (flow.model) check(flow.model, "model");
  // A node that continues a thread runs on that thread's model; readiness flags any model set on it.
  flow.nodes.forEach((node, i) => {
    if (node.kind === "agent" && node.model && !node.continueThreadOf) check(node.model, `nodes[${i}].model`);
  });
  return { errors, warnings };
}
