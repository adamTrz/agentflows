import { Marked } from "marked";
import { withToken } from "./api.ts";
import { decodeSafe, fileUrl, outputsIn, PATH } from "./outputs.ts";

const escapeHtml = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const REMOTE = /^(https?:|mailto:)/i;

// The only hrefs that reach the page: web and mail links as written, a run's output file through the file route, or "#".
// Any other scheme (javascript:, data:, vbscript:…) ends up as "#", or as the file route when it names an output file.
const safeHref = (href: string) => {
  if (REMOTE.test(href)) return { remote: true, href };
  const local = outputsIn(decodeSafe(href))[0];
  return { remote: false, href: local ? withToken(fileUrl(local)) : "#" };
};
const attr = (name: string, value: string | null | undefined) => (value ? ` ${name}="${escapeHtml(value)}"` : "");

// Agent output is untrusted: raw HTML is shown as text and only web links and output files survive.
// A remote image becomes a link, so opening a step never sends a request off this machine (#136).
export const markdown = new Marked({
  renderer: {
    html: ({ text }) => escapeHtml(text),
    link({ href, title, tokens }) {
      return `<a href="${escapeHtml(safeHref(href).href)}"${attr("title", title)}>${this.parser.parseInline(tokens)}</a>`;
    },
    image: ({ href, title, text }) => {
      const safe = safeHref(href);
      return safe.remote
        ? `<a href="${escapeHtml(safe.href)}"${attr("title", title)}>${escapeHtml(text || href)}</a>`
        : `<img src="${escapeHtml(safe.href)}" alt="${escapeHtml(text)}"${attr("title", title)}>`;
    },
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
});
