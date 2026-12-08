import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";

// interpreter.ts runs inside T3's loader, so it exports nothing: take render and shQuote out of its text.
const source = readFileSync(new URL("../src/runtime/interpreter.ts", import.meta.url), "utf8");
const body = source.slice(source.indexOf("const render = "), source.indexOf("const exitsOf = "));
const render = new Function(`${body}; return render;`)() as (template: string, ctx: object, message: string) => string;

/** What `sh` sees as the one argument after `printf %s`. */
const shellWord = (rendered: string) => execFileSync("sh", ["-c", `printf %s ${rendered}`]).toString();

test("{{x|sh}} renders any value as one shell word that sh reads back unchanged and never runs", () => {
  for (const value of ["", "a b", "line one\nline two", "\r", "it's", "''", "'; touch pwned; '", "$(touch pwned)", "`touch pwned`", '"$HOME"', "-n", "{{input.other}}", "\\"]) {
    const rendered = render("{{input.x|sh}}", { input: { x: value, other: "OTHER" }, nodes: {} }, "");
    assert.ok(rendered.startsWith("'") && rendered.endsWith("'"), rendered);
    assert.equal(shellWord(rendered), value, JSON.stringify(value));
  }
});

test("render replaces in one pass: a value holding {{ is not expanded again", () => {
  const ctx = { input: { x: "{{input.y}}", y: "SECRET" }, nodes: {} };
  assert.equal(render("{{input.x}}", ctx, ""), "{{input.y}}");
  assert.equal(render("{{ input.x | sh }}", ctx, ""), "'{{input.y}}'");
  assert.equal(render("{{input.missing|sh}}", ctx, ""), "''", "a missing input is an empty word");
  assert.equal(render("{{message|sh}}", ctx, "it's"), `'it'\\''s'`);
});

test("{{x|raw}} renders the value as is, like a bare {{x}}", () => {
  const ctx = { input: { verify: "npm test && echo ok" }, nodes: { plan: { message: "it's" } } };
  assert.equal(render("{{input.verify|raw}}", ctx, ""), "npm test && echo ok");
  assert.equal(render("{{ nodes.plan.message | raw }}", ctx, ""), "it's");
  assert.equal(render("{{message|raw}}", ctx, "$(x)"), "$(x)");
});

// #95: an unknown filter used to stay in the text as `{{x|shh}}`, so a typo reached the shell unquoted.
test("render throws on any filter but sh and raw, and names the template", () => {
  const ctx = { input: { x: "it's" }, nodes: {} };
  for (const template of ["{{input.x|shh}}", "{{ input.x | nope }}", "{{input.x|}}", "{{input.x|sh|raw}}", "{{message|SH}}", "echo {{nodes.a.message|json}}"])
    assert.throws(() => render(template, ctx, ""), /unknown template filter "\|[^"]*" in \{\{.*\}\}: the filters are \|sh and \|raw/, template);
  assert.equal(render("{{ input.x | sh }}", ctx, ""), `'it'\\''s'`);
  assert.equal(render("a | b {{input.x}} | c", ctx, ""), "a | b it's | c", "a pipe outside a template is text");
});
