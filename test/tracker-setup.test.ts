import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { ghSignedIn, hostOf } from "../src/tracker-setup.ts";

/** A PATH holding only a fake `gh` that runs `body` (sh), with `$*` its arguments. */
const fakeGh = (body: string) => {
  const bin = realpathSync(mkdtempSync(join(tmpdir(), "flows-gh-")));
  writeFileSync(join(bin, "gh"), `#!/bin/sh\n${body}\n`);
  chmodSync(join(bin, "gh"), 0o755);
  return { PATH: `${bin}:/usr/bin:/bin` };
};

test("ghSignedIn reads gh auth token: a token is signed in, gh's no-token message is not, an old gh and other failures are told apart (#511)", () => {
  const args = join(realpathSync(mkdtempSync(join(tmpdir(), "flows-gh-args-"))), "args");
  assert.equal(ghSignedIn("ghe.example.com", fakeGh(`echo "$*" > ${args}; echo gho_secret`)), true);
  assert.equal(readFileSync(args, "utf8").trim(), "auth token --hostname ghe.example.com");
  assert.equal(ghSignedIn("github.com", fakeGh('echo "no oauth token found for github.com" >&2; exit 1')), false);
  assert.equal(ghSignedIn("github.com", fakeGh('echo \'unknown command "token" for "gh auth"\' >&2; exit 1')), "old gh");
  assert.equal(ghSignedIn("github.com", fakeGh("echo 'keychain locked' >&2; exit 1")), "unknown");
  assert.equal(ghSignedIn("github.com", { PATH: realpathSync(mkdtempSync(join(tmpdir(), "flows-nogh-"))) }), "no gh");
});

test("hostOf: the host of an http or https link, without user info or port; anything else is empty", () => {
  assert.equal(hostOf("https://someone@GitHub.com:443/o/r"), "github.com");
  assert.equal(hostOf("https://ghe.corp"), "ghe.corp");
  assert.equal(hostOf("http://ghe.corp/o/r"), "ghe.corp");
  assert.equal(hostOf("git@ghe.corp:o/r.git"), "");
  assert.equal(hostOf("not a link"), "");
});
