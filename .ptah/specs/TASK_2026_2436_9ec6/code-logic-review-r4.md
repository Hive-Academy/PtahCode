VERDICT: APPROVED WITH FOLLOW-UPS (no Serious findings; R2-1 and R2-2 both FIXED)

## Disposition of r3 items

| Item | Status | Evidence |
| --- | --- | --- |
| R2-1 stale predecessor orphaned by retiring successor | FIXED | `task-hygiene-batch.service.ts:652-664`: after the apply loop, any selected, non-invalid-edge retirement whose direct successor applied but which itself did not apply (skipped OR failed) moves every applied row to `skipped`. Then `:665-668` rolls back with no commit when nothing is left. `carriers`/`appliedRows` are stale after the splice but are never read because the early return fires. Chains are covered: A→B→C with A and B stale and C applied is caught through B (B.supersededBy=C). A→B→C with only B stale and A applied is caught through B. A→B→C with only A stale and B, C applied is caught through A. `taskId` equals `folderName` (`:385`, `:298`), so the Set keys match. The `invalidEdges` exemption is intentional. Test at spec `:1455`, per the r3 fix note. |
| R2-2 ignored files lost on rollback | FIXED | `task-hygiene-git.adapter.ts:592-593` uses `--ignored=matching`. Only the verified managed `node_modules` link is tolerated (`:597-602`). `:606-612` runs `ls-files --others --ignored --exclude-standard -z` right before `git worktree remove`, after the helper unlinks the junction, and refuses on a non-empty result or a non-zero exit. The worktree and branch are kept. Residual race: a write between that check and git's remove is still possible. This is a microsecond window and is not worth blocking the release. Integration test at `:202`. |

## U-P4-1 check
Holds. The deferral never publishes a partial or incorrect retirement. Every confirmed row either becomes cancelled + archived (with `superseded_by` when known) or is left untouched for the next scan. Nothing is deleted (U9). No carrier is written outside the hygiene flow, and the rollback only removes the unpublished worktree and its branch.

## Findings

| # | Severity | Finding | Evidence | Action |
| --- | --- | --- | --- | --- |
| F1 | Moderate (follow-up) | The deferral is broader than needed. If a selected predecessor is skipped or failed while its successor applied, ALL applied rows are dropped, including unrelated retirements and repair/adopt rows. For a stale predecessor this recovers on the next scan, because the preview re-reads the carrier, so there is no livelock. For a persistent predecessor failure (`write-failed`, `invalid-labels`, `not-on-base`), unrelated rows never land while that predecessor stays selected. The user can deselect it, because the unselected predecessor is not in `toApply` and no deferral occurs. That deselect then deliberately orphans the predecessor, which is the user's choice. | `task-hygiene-batch.service.ts:652-664` | Follow-up: defer only the successor (and rows chained through it) and keep unrelated rows. Needs a re-run of the apply loop or a pre-pass, so it is not worth the release risk. |
| F2 | Minor | Every deferred row reports `changed-since-preview`, including unrelated rows and rows whose own carrier is unchanged. The message names the predecessor, so the UI text is accurate, but the reason code is misleading. A `failed` predecessor (`write-failed`) is also demoted to a batch-wide `skipped`, and the failed entry stays in `result.failed`. | `:661-662` | Optional: add a dedicated skip reason. |
| F3 | Minor | The deferral check is written against the direct edge only. An A→B→C scenario where B is skipped and C applied is caught through B, as analyzed above, so I found no uncaught case. | `:653-658` | None. |

## Regressions
None found in the two fixes. The `--ignored=matching` status can refuse a worktree that has some other ignored artifact. This errs on keeping the worktree and branch, which is the safe direction. It leaves a stale hygiene worktree for explicit cleanup.

## Checks run
Source inspection only: `task-hygiene-batch.service.ts` (`apply`, `applyRow`, row construction), `retirementSuccessors` in `rpc-tasks-hygiene.types.ts`, `task-hygiene-git.adapter.ts` `abortPrepared`, and `context.md`/r3/fix notes. No tests, lint or typecheck were run by this lane. I relied on the coordinator's reported results (46/46 and 48/48 passing).
