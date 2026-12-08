import { Marked } from "marked";
import { decodeSafe, fileUrl, outputsIn, PATH } from "./outputs.ts";

const escapeHtml = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const REMOTE = /^(https?:|mailto:)/i;

// Agent output is untrusted: raw HTML is shown as text and only web links and output files survive.
// A remote image becomes a link, so opening a step never sends a request off this machine (#136).
export const markdown = new Marked({
  renderer: {
    html: ({ text }) => escapeHtml(text),
    image: ({ href, text }) => (REMOTE.test(href) ? `<a href="${escapeHtml(href)}">${escapeHtml(text || href)}</a>` : false),
  },
  extensions: [
    {
      name: "path",
      level: "inline",
      start: (src) => src.match(PATH)?.index,
      tokenizer: (src) => {
        const m = src.match(PATH);
        return m?.index === 0 ? { type: "path", raw: m[0] } : undefined;
      },
      renderer: (t) => `<code class="path">${escapeHtml(t.raw)}</code>`,
    },
  ],
  walkTokens: (t) => {
    if (t.type !== "link" && t.type !== "image") return;
    const local = outputsIn(decodeSafe(t.href))[0];
    t.href = REMOTE.test(t.href) ? t.href : local ? fileUrl(local) : "#";
  },
});
