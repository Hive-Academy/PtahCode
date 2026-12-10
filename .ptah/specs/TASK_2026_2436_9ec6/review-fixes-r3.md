# Round 3 retirement review fixes

Finding: the worktree already contained both fixes (present in the uncommitted diff when this lane
started); this lane verified them against the two review items and re-ran the focused checks. No
source edits were made by this lane.

## R2-1 · stale predecessor orphaned by a retiring successor
- Root cause: apply published a successor's retirement even when its selected predecessor's
  compare-and-replace write was skipped (stale carrier), losing the predecessor's retirement route.
- Change: `libs/backend/task-specs/src/lib/hygiene/task-hygiene-batch.service.ts:652-664` — after the
  apply loop, if a non-invalid predecessor was not applied while its `supersededBy` successor was,
  all applied retirements move to skipped with `changed-since-preview` and the message
  "Retirement deferred because <pred> could not be updated. Its successor <succ> must remain
  available for the next scan."; with nothing applied, the worktree is rolled back, no commit.
- Test: `task-hygiene-batch.service.spec.ts:1455` "defers a sole successor when the predecessor
  carrier is stale" (both selection orders): body-only edit of the predecessor on the base; asserts
  both skipped, no commit, abortPrepared called, and the next plan still offers
  predecessor → successor.

## R2-2 · ignored files not checked before non-forced worktree remove
- Root cause: git's `worktree remove` status check skips ignored files, so a late ignored file
  would be deleted with the checkout.
- Change: `apps/ptah-electron/src/di/task-hygiene-git.adapter.ts:592-618` — the initial status uses
  `--ignored=matching`, and immediately before `git worktree remove` (after the managed
  node_modules link is unlinked) `git ls-files --others --ignored --exclude-standard -z` must
  be empty; otherwise rollback refuses (worktree and branch kept).
- Test: `task-hygiene-git.adapter.integration.spec.ts:202` "preserves an ignored file created
  after the initial rollback status snapshot" (real git, scratch repo); asserts the file survives.

## Checks (NODE_OPTIONS=--max-old-space-size=6144, focused only)
| Check | Result |
| --- | --- |
| jest task-specs `task-hygiene-batch.service.spec.ts` --runInBand | PASS 46/46 |
| jest electron `task-hygiene-git.adapter.spec.ts` + `.integration.spec.ts` --runInBand | PASS 48/48 |
| tsc `apps/ptah-electron/tsconfig.app.json` | PASS |
| tsc `libs/backend/task-specs/tsconfig.lib.json` | PASS |
| eslint on the 5 changed files | PASS, 0 errors, 2 existing max-lines warnings |
