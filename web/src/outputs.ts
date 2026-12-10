// Local files a step points to: screenshots, recordings, documents. The server only serves these types from the run's folders.
const OUTPUT = /(?<![\w:/)])\/(?:[^\s`'"()<>[\]*]+\/)*[^\s`'"()<>[\]*]+\.(?:png|jpe?g|gif|webp|mp4|mov|webm|pdf|md|txt)\b/gi;
export const outputsIn = (text: string) => [...new Set(text.replace(/file:\/\//g, "").match(OUTPUT) ?? [])];
/** An agent's "Produced: <path or URL>" line; the item is group 1. Global, so use it with `matchAll`. */
export const PRODUCED_LINE = /^[\s>*-]*Produced:\s*<?([^\s<>]+?)>?[.,;)]?(?=\s|$)/gim;
export const fileUrl = (path: string) => `/api/file?path=${encodeURIComponent(path)}`;
export const decodeSafe = (href: string) => {
  try {
    return decodeURI(href);
  } catch {
    return href;
  }
};

export const PATH = /(?<![\w/.:@~-])(?:(?:~?\/(?:[\w@.-]+\/)*|(?:[\w@.-]+\/)+)[\w@.-]*\.[a-z]\w{0,5}(?::\d+(?:-\d+)?)?|[\w@-][\w@.-]*\.[a-z]\w{0,5}:\d+(?:-\d+)?)(?![\w/])/i;
const VERDICT = /^\s*(?:\*\*)?Verdict:?(?:\*\*)?:?\s*\**([^.\n*]+)\**\.?[ \t]*([^\n]*(?:\n(?!\s*\n)[^\n]*)*)/i;
const toneOf = (v: string) => (/not|fail|drop|block|reject/i.test(v) ? "bad" : /worth|pass|clean|ready|approve|ok\b|fix/i.test(v) ? "good" : "neutral");

export const splitVerdict = (text: string) => {
  const m = text.match(VERDICT);
  return m ? { label: m[1].trim(), tone: toneOf(m[1]), lead: m[2].trim(), rest: text.slice(m[0].length) } : null;
};

/** A produced link's label: a pull request or work item by number on any host, else the link without its scheme. */
export const linkLabel = (url: string) => {
  const pr = /\/pull\/(\d+)/.exec(url)?.[1];
  const item = /_workitems\/edit\/(\d+)/.exec(url)?.[1];
  return pr ? `Pull request #${pr}` : item ? `Work item ${item}` : url.replace(/^https?:\/\//, "");
};
