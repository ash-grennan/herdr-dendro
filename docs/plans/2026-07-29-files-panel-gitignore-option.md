# Files panel: hide gitignored files option

> Status: executing

> Review: Strict Review completed 2026-07-29. Decisions: option defaults OFF; git-tracked files that match .gitignore stay SHOWN (git semantics, no `--no-index`); all filter failures fail OPEN (show everything). Approach A (`git check-ignore -z <paths…>` batched per folder) chosen over ls-files-subtraction and a standalone parser.

## Problem summary

Add a user setting, in **Settings › Layout** (alongside "Terminal position"), that makes the Files panel hide directories and files matched by `.gitignore`.

## Requirements (from user, inline)

- New option in Settings → Layout, same area as Terminal position.
- When on, the Files panel respects `.gitignore` (hides ignored dirs/files).
- Work happens on branch `feat/files-panel-gitignore`.

## Scope boundaries

- **In:** the layout option declaration; filtering in `mods/dendro-files-panel` when the option is on; a small pure matcher helper + test.
- **Out:** Changes/diff panel, quick-open (already ignore-aware via `git ls-files --exclude-standard`), editor tabs, global/info excludes beyond what git provides, UI changes to the app settings frame (it auto-renders declared options).

## Context

### Key findings
- Settings in this project are **declarative layout options** in `layouts/*.json` (root `options` map), rendered automatically by the app-owned settings frame under the Layout group. Supported kinds: `"switch"` (bool) and `"choice"`. Values persist in `~/.config/herdr-app/settings.json` under `layouts.dendro.<key>`; mods read them **live** via `layoutOptions()` from the `herdr` module — no events, no reload needed (see `mods/dendro-tab-bar/main.js:3,110` for the pattern).
- Files panel listing primitive: `directory()` (`mods/dendro-files-panel/main.js:31-58`) — `sh`/PowerShell script via `exec`, emits `kind\0name\0`, already skips `.git`. Single consumer: `loadFolder()` (`:233-240`), called from `refresh()` (`:242-276`, re-loads root + open folders on 10s timer / watchFolder / render) and `toggle()` (`:280-297`, opens a folder).
- Files panel `refresh()` already resolves the repo root via `git rev-parse --show-toplevel` and runs read-only git with `--no-optional-locks -c core.fsmonitor=false` (repo convention so `watchFolder` isn't re-triggered).
- Quick-open (`mods/dendro-quick-open/main.js:30`) already uses `git ls-files --cached --others --exclude-standard` — no gitignore matcher exists in the repo.
- Host APIs available: `exec(cmd, args, {cwd, on, timeout})`, `readTextFile`, `watchFolder`, `layoutOptions()`; full typings at `~/.config/herdr-app/herdr.d.ts`.

### Conventions to follow
- Read-only git calls use `--no-optional-locks -c core.fsmonitor=false`.
- Comments short, one-line.
- Mods can't import across folders; helper stays inside `mods/dendro-files-panel/`.
- Tests (none exist yet in repo) run with `NODE_ENV=test`.

## Implementation units

### Unit 1: Declare the layout option
- **File:** `layouts/dendro.json` (modify)
- Add to root `options`:
  ```json
  "files_hide_ignored": {
    "kind": "switch",
    "label": "Hide ignored files",
    "description": "Hide files and folders matched by .gitignore in the Files panel.",
    "default": false
  }
  ```
- Settings frame auto-renders switches in the Layout group — no frame changes.
- **Verify:** `node -e` parses the JSON and asserts the option shape.

### Unit 2: Gitignore matcher helper + tests
- **Files:** `mods/dendro-files-panel/gitignore.js` (create), `mods/dendro-files-panel/gitignore.test.js` (create)
- Pure helpers with **no herdr imports** so they are unit-testable under plain node:
  - `ignoredCheckArgs(paths, entries)` → the argv for `git check-ignore -z`: each entry's absolute path, dirs with a trailing `/` (so dir-only patterns like `build/` match). Paths go in **argv — `exec` has no stdin**, verified against `~/.config/herdr-app/herdr.d.ts:14`.
  - `parseCheckIgnoreOutput(stdout)` → `Set` of ignored absolute paths from the NUL-separated output (strip trailing `/`). Empty stdout / exit code 1 = nothing ignored, not an error.
  - `filterEntries(entries, pathOf, ignored)` → entries kept, applied **before** the PER_FOLDER/TOTAL slice.
- **TDD:** write failing tests first (`NODE_ENV=test node --test`), then implement. Cover: NUL output parsing, trailing-slash round-trip, exit-1/empty case, dirs vs files, non-matches kept.
- **Verify:** `NODE_ENV=test node --test mods/dendro-files-panel/gitignore.test.js` green.

### Unit 3: Wire filtering into the Files panel
- **File:** `mods/dendro-files-panel/main.js` (modify)
- Import `layoutOptions` from `"herdr"` and the local helper.
- Move the existing `git rev-parse --show-toplevel` call in `refresh()` (`main.js:261`) to **before** the load loop (keep `git status` after it, so the tree still paints first). Read `layoutOptions()?.files_hide_ignored` per refresh; filtering is active only when on **and** the repo root resolved.
- One batch per folder inside `loadFolder()`: `exec("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", "check-ignore", "-z", ...paths], { cwd, on })` — absolute paths in argv (no stdin available), dirs suffixed `/`. **No `--no-index`**: index lookup is what keeps tracked-but-ignored-pattern files shown (review decision P2).
  - Exit codes: 0 = some ignored; 1 = none ignored (empty set, normal); anything else (128, reject) = fail open, show everything for that folder.
- Apply the filter in `loadFolder()` (the single listing chokepoint) so both `refresh()` and `toggle()` paths are covered; filter **before** the PER_FOLDER/TOTAL slice counts toward caps.
- Live toggle: cache the last-read option value; when `render()` sees it flip, trigger a `refresh(cx)` so the change appears without waiting for the 10s timer (mirrors tab-bar's live-follow approach).
- Degrade gracefully: option on + not a git repo, or remote folder (`on` set) or any git failure → show everything (current behavior), never blank the panel.
- **Verify:** manual matrix (see Verification) + no crash when option on outside a repo.

## Verification strategy

- Unit tests: `NODE_ENV=test node --test mods/dendro-files-panel/` green.
- JSON validity: `node -e "JSON.parse(require('fs').readFileSync('layouts/dendro.json','utf8'))"`.
- Repo has no build/lint config; final step: `node --check` on changed JS files.
- Manual (user-driven, in herdr):
  1. Toggle **Settings › Layout › Hide ignored files** on → `node_modules/`, `.venv` etc. disappear from Files within one refresh; toggle off → they return.
  2. Nested `.gitignore` respected; dir-pattern with trailing slash respected.
  3. Non-git folder + option on → panel unchanged (fail open).
  4. `.git` never shown either way.

## Failure policy (from Strict Review)

Every filter-path failure (git missing, non-repo, remote exec failure, check-ignore fatal) fails **open**: entries are shown exactly as today. The panel must never blank out because of this feature. `directory()`'s existing `.git` skip is untouched; New File/Folder flows are unaffected.
