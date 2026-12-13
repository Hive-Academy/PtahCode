# Context

## Problem

The CI `checks` job failed on PR #1800 and PR #1797. `node scripts/check-home-paths.mjs --all`
reported 2 false-positive hits in `.claude/skills/typescript-advanced-types/references/details.md`
at lines 54 and 96. Both hits are the REST route `"/users/:id"` in example code, not a home path.

## Root cause

In `scripts/check-home-paths.mjs`, the macOS pattern (`/Users/<name>`) and the Linux pattern
(`/home/<name>`) used the `gi` (global, case-insensitive) flags. The `i` flag made lowercase
`/users/` match the `Users` literal, so the REST route text matched as a macOS home path.

The file arrived in commit 27c5aafe47. CI had never scanned it before, because
`pull_request.paths-ignore` excludes `.claude/**`. The `--all` scan in the `checks` job started
scanning it on any PR once that path-ignore rule stopped applying to the full-tree scan.

## Fix

Removed the `i` flag from the macOS and Linux patterns only. Real macOS home paths always use
capital `Users`, and real Linux home paths always use lowercase `home`, so exact-case matching
is correct for both and does not miss a real home path. The Windows drive-letter pattern and
the Claude project-folder-name pattern keep the `i` flag, because Windows treats a path without
case.

## Verification

- `node scripts/check-home-paths.mjs --all` now reports 0 hits.
- `node --test scripts/check-home-paths.test.mjs` passes, including new tests for the REST-route
  false positive, a real macOS home path next to that route text, and a lowercase Windows drive
  path (`c:\users\...`) that must still match.
- A temporary file with a real macOS home path (`/Users/<name>/...`) was still flagged with
  exit code 1, then deleted.
- `npx eslint scripts/check-home-paths.mjs scripts/check-home-paths.test.mjs` reports no issues.

## Related history

- 07a20b657d: added the guard.
- 4bdda48a1b: hardened the guard (exit 2 on unknown flag or no files).
