// `node --test` cannot import .tsx, so logic a test needs lives in plain .ts modules like this one, not in components.
import type { ModelSelection } from "../../src/model/flow.ts";

const cap = (w: string) => w.charAt(0).toUpperCase() + w.slice(1);

export const modelName = (slug: string) => {
  const claude = slug.match(/^claude-([a-z]+)-(\d+(?:-\d+)?)$/);
  if (claude) return `${cap(claude[1])} ${claude[2].replace("-", ".")}`;
  const gpt = slug.match(/^gpt-([\d.]+)-([a-z]+)$/);
  if (gpt) return `GPT-${gpt[1]} ${cap(gpt[2])}`;
  return slug.split("/").pop()!;
};

export const effortOf = (model: ModelSelection) => {
  const v = model.options?.find((o) => o.id === "effort" || o.id === "reasoning_effort")?.value;
  return typeof v === "string" ? cap(v) : null;
};
