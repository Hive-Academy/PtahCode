# TASK_2026_2592_f8f6: flaky git evidence in lane-completion-outcome.spec.ts

## Problem

`lane-completion-outcome.spec.ts` › `persists run evidence separately and marks concurrent writers on
both rows` failed on several unrelated pull requests (CI shard 1): the stored `lane-run-changes`
file held `source: null, paths: null` instead of `source: 'git'` and an array.

## Cause (proven by a repeated run)

Only that test, 10 parallel jest processes, 100 runs: 3 failures. A temporary trace in
`WorktreeChangeTracker` showed the same cause every time. `snapshot()` lists untracked files with
`git ls-files --others` and then reads each one with `lstat`. In the test the evidence store lives
inside the observed repository (`globalStoragePath` = the repository root), so the second run's
`saveChanges` writes `lane-run-changes/<uuid>.tmp` and renames it while the first run takes its end
snapshot. The path was listed, then gone: `lstat` threw `ENOENT`, the whole snapshot became `null`
and `diff()` reported `unknown` (`source: null`, `paths: null`).

## Test or product?

Product. The test only makes the race likely (the store sits in the worktree). In production any
other writer in a lane worktree (a temporary file that is renamed, an editor swap file, a tool
lock file) can remove a listed path between the listing and the read, and the run then loses its
whole change evidence. Raising a timeout or retrying would not change that.

## Change

`libs/backend/lane-outcomes/src/lib/worktree-change-tracker.ts`: a path that Git listed and that is
gone (`ENOENT`) when it is read is a fact, not a failed capture.
- untracked path: left out of the snapshot (it left no change behind);
- path listed by `git diff` as changed: recorded as a deletion (hash `null`, mtime of its directory).
- a path that is not in the base (status `A`, or the new side of a rename) and is gone: left out;
- a snapshot that skipped a gone path is marked `gone`. When that is the START snapshot, `diff()`
  reports `unknown`: a writer was active while the baseline was read, so its next write cannot be
  told from the run's (an independent review found this attribution risk in the first version).
`ENOENT` and `ENOTDIR` count as gone. Every other read error (permission, unsupported entry, indirect path) still gives `null` as before.

Tests (`worktree-change-tracker.spec.ts`, deterministic, `lstat` made to fail for one path): untracked
path gone, tracked path gone, added path gone, path gone at the baseline gives unknown, another error
code still unknown. The first three and the baseline case fail without the fix.

`lane-completion-outcome.spec.ts` now keeps its evidence store outside the observed repository, as the
app does. That removes the self-made race (each run's evidence file appearing in the other run's
capture); the product fix covers the same race for any other writer.

## Proof

Same load (10 parallel processes) with the fix: 200 runs of the failing test, 0 failures.
