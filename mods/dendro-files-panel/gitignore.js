// Gitignore helpers for the Files panel: build `git check-ignore -z` argv,
// parse its NUL-separated output, and drop ignored entries from a folder listing.
// Pure (no herdr imports) so it is unit-testable with node --test.

// Absolute paths for git check-ignore; dirs get a trailing / so dir-only
// patterns (build/) match. Paths go in argv: exec has no stdin.
export function checkIgnorePaths(entries, root, folder) {
  const base = folder ? `${root}/${folder}/` : `${root}/`;
  return entries.map(e => base + e.name + (e.dir ? "/" : ""));
}

// One ignored path per NUL-terminated record; strip the dir slash. Empty
// stdout (exit code 1) means nothing ignored, which is not an error.
export function parseCheckIgnoreOutput(stdout) {
  return new Set((stdout ?? "").split("\0").filter(Boolean).map(p => p.replace(/\/$/, "")));
}

// Keep the entries whose path is not in the ignored set.
export function filterEntries(entries, root, folder, ignored) {
  const base = folder ? `${root}/${folder}/` : `${root}/`;
  return entries.filter(e => !ignored.has(base + e.name));
}

// One batch per folder. No --no-index: a tracked file is never ignored, as in
// git itself and Quick open. Exit 1 = nothing ignored; any other failure
// (128, reject) returns null so the caller shows everything (fail open).
export async function ignoredSet(exec, cwd, on, entries, folder) {
  if (!entries.length) return new Set();
  const paths = checkIgnorePaths(entries, cwd, folder);
  const args = ["--no-optional-locks", "-c", "core.fsmonitor=false", "check-ignore", "-z", ...paths];
  const r = await exec("git", args, { cwd, on }).catch(() => null);
  if (!r || (r.code !== 0 && r.code !== 1)) return null;
  return parseCheckIgnoreOutput(r.stdout);
}
