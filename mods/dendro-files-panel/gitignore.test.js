// Unit tests for the Files panel gitignore helpers. Run: NODE_ENV=test node --test
import { test } from "node:test";
import assert from "node:assert/strict";
import { checkIgnorePaths, parseCheckIgnoreOutput, filterEntries, ignoredSet } from "./gitignore.js";

const root = "/repo";

test("checkIgnorePaths prefixes entries with the root and suffixes dirs with /", () => {
  const entries = [{ name: "src", dir: true }, { name: "a.txt", dir: false }];
  assert.deepEqual(checkIgnorePaths(entries, root, ""), ["/repo/src/", "/repo/a.txt"]);
});

test("checkIgnorePaths joins the open folder onto entry names", () => {
  const entries = [{ name: "dist", dir: true }, { name: "index.js", dir: false }];
  assert.deepEqual(checkIgnorePaths(entries, root, "app"), ["/repo/app/dist/", "/repo/app/index.js"]);
});

test("checkIgnorePaths keeps odd characters verbatim (exec passes argv)", () => {
  const entries = [{ name: "two words\nand tab\t", dir: false }];
  assert.deepEqual(checkIgnorePaths(entries, root, ""), ["/repo/two words\nand tab\t"]);
});

test("parseCheckIgnoreOutput reads NUL-separated paths and strips the dir slash", () => {
  // Recorded shape: git check-ignore -z prints each ignored path, NUL-terminated.
  assert.deepEqual([...parseCheckIgnoreOutput("/repo/src/\0/repo/a.txt\0")], ["/repo/src", "/repo/a.txt"]);
});

test("parseCheckIgnoreOutput of empty stdout is an empty set (exit code 1 case)", () => {
  assert.equal(parseCheckIgnoreOutput("").size, 0);
  assert.equal(parseCheckIgnoreOutput(null).size, 0);
});

test("parseCheckIgnoreOutput tolerates a missing trailing NUL", () => {
  assert.deepEqual([...parseCheckIgnoreOutput("/repo/a\0/repo/b")], ["/repo/a", "/repo/b"]);
});

const entry = (name, dir) => ({ name, dir });
const names = out => out.map(e => e.name);

test("filterEntries drops ignored files and keeps the rest in order", () => {
  const entries = [entry("a.txt", false), entry("b.txt", false), entry("c.js", false)];
  const out = filterEntries(entries, root, "", new Set(["/repo/b.txt"]));
  assert.deepEqual(names(out), ["a.txt", "c.js"]);
});

test("filterEntries drops an ignored directory by its slash-stripped path", () => {
  const entries = [entry("node_modules", true), entry("src", true)];
  const out = filterEntries(entries, root, "", new Set(["/repo/node_modules"]));
  assert.deepEqual(names(out), ["src"]);
});

test("filterEntries matches inside the open folder, not just the root", () => {
  const entries = [entry("dist", true), entry("main.js", false)];
  const out = filterEntries(entries, root, "app", new Set(["/repo/app/dist"]));
  assert.deepEqual(names(out), ["main.js"]);
});

test("filterEntries with an empty ignored set returns all entries", () => {
  const entries = [entry("x", false), entry("y", false)];
  assert.equal(filterEntries(entries, root, "", new Set()).length, 2);
});

// ExecResult shape { code, stdout, stderr } per ~/.config/herdr-app/herdr.d.ts.
test("ignoredSet batches one read-only check-ignore call per folder", async () => {
  const calls = [];
  const exec = async (cmd, args, opts) => { calls.push({ cmd, args, opts }); return { code: 0, stdout: "/repo/node_modules/\0", stderr: "" }; };
  const entries = [entry("node_modules", true), entry("src", true)];
  const set = await ignoredSet(exec, root, null, entries, "");
  assert.equal(calls[0].cmd, "git");
  assert.deepEqual(calls[0].args, ["--no-optional-locks", "-c", "core.fsmonitor=false", "check-ignore", "-z", "/repo/node_modules/", "/repo/src/"]);
  assert.equal(calls[0].opts.cwd, root);
  assert.deepEqual([...set], ["/repo/node_modules"]);
});

test("ignoredSet treats exit code 1 (nothing ignored) as the empty set", async () => {
  const set = await ignoredSet(async () => ({ code: 1, stdout: "", stderr: "" }), root, null, [entry("a", false)], "");
  assert.equal(set.size, 0);
});

test("ignoredSet returns null on a fatal code so the caller shows everything", async () => {
  const r = await ignoredSet(async () => ({ code: 128, stdout: "", stderr: "fatal: bad index" }), root, null, [entry("a", false)], "");
  assert.equal(r, null);
});

test("ignoredSet returns null when git is missing (exec rejects)", async () => {
  const r = await ignoredSet(async () => { throw new Error("program not found"); }, root, null, [entry("a", false)], "");
  assert.equal(r, null);
});

test("ignoredSet skips git for an empty folder", async () => {
  let called = 0;
  const exec = async () => { called++; return { code: 0, stdout: "", stderr: "" }; };
  await ignoredSet(exec, root, null, [], "");
  assert.equal(called, 0);
});

test("ignoredSet passes the remote machine through to exec", async () => {
  let seen = null;
  const exec = async (_c, _a, opts) => { seen = opts; return { code: 1, stdout: "", stderr: "" }; };
  await ignoredSet(exec, root, "workstation", [entry("a", false)], "");
  assert.equal(seen.on, "workstation");
});
