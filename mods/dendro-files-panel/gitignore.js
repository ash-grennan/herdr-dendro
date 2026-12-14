// Gitignore helpers for the Files panel: build `git check-ignore` argv,
// parse its line-separated output, and drop ignored entries from a folder listing.
// Pure (no herdr imports) so it is unit-testable with node --test.

// Join the folder being listed onto the root; "" folder means the root itself.
function basePath(root, folder) {
  return folder ? `${root}/${folder}/` : `${root}/`;
}

// Absolute paths for git check-ignore; dirs get a trailing / so dir-only
// patterns (build/) match. Paths go in argv: exec has no stdin, so no --stdin/-z.
export function checkIgnorePaths(entries, root, folder) {
  const base = basePath(root, folder);
  return entries.map(e => base + e.name + (e.dir ? "/" : ""));
}

// One ignored path per line, echoed verbatim as passed; strip the dir slash.
// Embedded newlines in a path can't be delimited (git constraint without -z);
// worst case such an entry stays shown, which is fail-open. Empty stdout
// (exit code 1) means nothing ignored, which is not an error.
export function parseCheckIgnoreOutput(stdout) {
  return new Set((stdout ?? "").split("\n").filter(Boolean).map(p => p.replace(/\/$/, "")));
}

// Keep the entries whose path is not in the ignored set.
export function filterEntries(entries, root, folder, ignored) {
  const base = basePath(root, folder);
  return entries.filter(e => !ignored.has(base + e.name));
}

// One batch per folder. No --no-index: a tracked file is never ignored, as in
// git itself and Quick open. Exit 1 = nothing ignored; any other failure
// (128, reject) returns null so the caller shows everything (fail open).
export async function ignoredSet(exec, cwd, on, entries, folder) {
  if (!entries.length) return new Set();
  const paths = checkIgnorePaths(entries, cwd, folder);
  const args = ["--no-optional-locks", "-c", "core.fsmonitor=false", "check-ignore", ...paths];
  const r = await exec("git", args, { cwd, on }).catch(() => null);
  if (!r || (r.code !== 0 && r.code !== 1)) return null;
  return parseCheckIgnoreOutput(r.stdout);
}

// The full listing plus what to show: shown drops ignored entries; a null set (any git failure) shows all.
export async function splitIgnored(exec, cwd, on, entries, folder) {
  const ignored = await ignoredSet(exec, cwd, on, entries, folder);
  return { all: entries, shown: ignored ? filterEntries(entries, cwd, folder, ignored) : entries };
}
