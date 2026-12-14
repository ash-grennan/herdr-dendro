// Unit tests for the Files panel gitignore helpers. Run: NODE_ENV=test node --test
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { checkIgnorePaths, parseCheckIgnoreOutput, filterEntries, ignoredSet, splitIgnored } from "./gitignore.js";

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

test("parseCheckIgnoreOutput reads newline-separated paths and strips the dir slash", () => {
  // Real git (no -z) echoes each ignored path verbatim as passed, one per line.
  assert.deepEqual([...parseCheckIgnoreOutput("/repo/src/\n/repo/a.txt\n")], ["/repo/src", "/repo/a.txt"]);
});

test("parseCheckIgnoreOutput of empty stdout is an empty set (exit code 1 case)", () => {
  assert.equal(parseCheckIgnoreOutput("").size, 0);
  assert.equal(parseCheckIgnoreOutput(null).size, 0);
});

test("parseCheckIgnoreOutput tolerates a missing trailing newline and blank lines", () => {
  assert.deepEqual([...parseCheckIgnoreOutput("/repo/a\n/repo/b")], ["/repo/a", "/repo/b"]);
  assert.deepEqual([...parseCheckIgnoreOutput("\n/repo/a\n\n")], ["/repo/a"]);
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

// Mirrors real `git check-ignore` without -z: echoes ignored inputs verbatim,
// one per line, exit 0 if any and exit 1 with empty stdout if none.
function fakeGit(ignored) {
  const set = new Set(ignored);
  return async (_cmd, args) => {
    const paths = args.slice(args.indexOf("check-ignore") + 1);
    const out = paths.filter(p => set.has(p.replace(/\/$/, "")));
    return out.length
      ? { code: 0, stdout: out.map(p => `${p}\n`).join(""), stderr: "" }
      : { code: 1, stdout: "", stderr: "" };
  };
}

test("ignoredSet batches one read-only check-ignore call per folder", async () => {
  const calls = [];
  const exec = async (cmd, args, opts) => { calls.push({ cmd, args, opts }); return fakeGit(["/repo/node_modules"])(cmd, args); };
  const entries = [entry("node_modules", true), entry("src", true)];
  const set = await ignoredSet(exec, root, null, entries, "");
  assert.equal(calls[0].cmd, "git");
  assert.deepEqual(calls[0].args, ["--no-optional-locks", "-c", "core.fsmonitor=false", "check-ignore", "/repo/node_modules/", "/repo/src/"]);
  assert.equal(calls[0].opts.cwd, root);
  assert.deepEqual([...set], ["/repo/node_modules"]);
});

test("ignoredSet never passes -z (fatal with paths in argv)", async () => {
  let seen = null;
  await ignoredSet(async (_c, args, _o) => { seen = args; return { code: 1, stdout: "", stderr: "" }; }, root, null, [entry("a", false)], "");
  assert.equal(seen.includes("-z"), false);
});

test("ignoredSet treats exit code 1 (nothing ignored) as the empty set", async () => {
  const set = await ignoredSet(fakeGit([]), root, null, [entry("a", false)], "");
  assert.equal(set.size, 0);
});

test("ignoredSet parses the real newline-terminated git output shape", async () => {
  const set = await ignoredSet(fakeGit(["/repo/node_modules", "/repo/secret.txt"]), root, null, [entry("node_modules", true), entry("secret.txt", false), entry("src", true)], "");
  assert.deepEqual([...set].sort(), ["/repo/node_modules", "/repo/secret.txt"]);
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

test("splitIgnored keeps ignored entries in all and drops them from shown", async () => {
  const entries = [entry("node_modules", true), entry("secret.txt", false), entry("src", true)];
  const { all, shown } = await splitIgnored(fakeGit(["/repo/node_modules", "/repo/secret.txt"]), root, null, entries, "");
  assert.deepEqual(names(all), ["node_modules", "secret.txt", "src"]);
  assert.deepEqual(names(shown), ["src"]);
});

test("splitIgnored shows everything when the batch fails (exec rejects, fail open)", async () => {
  const entries = [entry("a", false), entry("b", false)];
  const { all, shown } = await splitIgnored(async () => { throw new Error("program not found"); }, root, null, entries, "");
  assert.deepEqual(names(shown), names(all));
});

test("splitIgnored skips git for an empty folder", async () => {
  let called = 0;
  const exec = async () => { called++; return { code: 0, stdout: "", stderr: "" }; };
  const { all, shown } = await splitIgnored(exec, root, null, [], "");
  assert.deepEqual(all, []);
  assert.deepEqual(shown, []);
  assert.equal(called, 0);
});

// Local stand-in for the host exec (async, ExecResult shape): spawnSync wrapped.
async function realExec(cmd, args, { cwd }) {
  const r = spawnSync(cmd, args, { cwd, encoding: "utf8" });
  if (r.error) throw r.error;
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
}

// Integration guard against mock drift: drives real git in a scratch repo.
test("ignoredSet matches real git check-ignore in a scratch repo", async t => {
  if (spawnSync("git", ["--version"], { encoding: "utf8" }).status !== 0) {
    t.skip("git not available");
    return;
  }
  const repo = mkdtempSync(join(tmpdir(), "herdr-gitignore-"));
  try {
    assert.equal((await realExec("git", ["init", "-q", "."], { cwd: repo })).code, 0);
    writeFileSync(join(repo, ".gitignore"), "node_modules/\nsecret.txt\n");
    mkdirSync(join(repo, "node_modules"));
    writeFileSync(join(repo, "node_modules", "pkg.js"), "");
    writeFileSync(join(repo, "secret.txt"), "");
    writeFileSync(join(repo, "README.md"), "");
    mkdirSync(join(repo, "src"));
    mkdirSync(join(repo, "app", "dist"), { recursive: true });
    writeFileSync(join(repo, "app", ".gitignore"), "dist/\n");
    writeFileSync(join(repo, "app", "main.js"), "");

    const rootEntries = [entry("node_modules", true), entry("secret.txt", false), entry("README.md", false), entry("src", true)];
    const set = await ignoredSet(realExec, repo, null, rootEntries, "");
    assert.notEqual(set, null, "real git must not fail the check");
    assert.deepEqual([...set].sort(), [`${repo}/node_modules`, `${repo}/secret.txt`].sort());
    assert.deepEqual(names(filterEntries(rootEntries, repo, "", set)), ["README.md", "src"]);

    const appEntries = [entry("dist", true), entry("main.js", false)];
    const appSet = await ignoredSet(realExec, repo, null, appEntries, "app");
    assert.notEqual(appSet, null, "real git must not fail the check");
    assert.deepEqual([...appSet], [`${repo}/app/dist`]);
    assert.deepEqual(names(filterEntries(appEntries, repo, "app", appSet)), ["main.js"]);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});
