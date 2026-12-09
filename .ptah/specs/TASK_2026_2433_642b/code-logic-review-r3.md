Verdict: REVISE
Review family: codex (fix author: antigravity/gemini)

| r2 finding | Status | Evidence |
| --- | --- | --- |
| 1 | FIXED | `task-card.component.ts:405,1626` disables and guards sibling Restore. `tasks-hygiene-rpc.handlers.ts:134,183` requires an open root. Tests include `Finding 1: disables Restore on a sibling archived card with an accessible reason and never invokes restoreTask` and `tasks:hygieneRestore refuses a sibling worktree path inside the open folder with UNAUTHORIZED_WORKSPACE (Finding 1)`. |
| 2 | PARTIAL | `task-hygiene-batch.service.ts:840` returns the branch, worktree and SHA. `tasks-store.service.ts:2341,2429` deduplicates in-flight and acknowledged restores and reports pending merge. `tasks-store.service.ts:2369,2441` clears the in-flight key after timeout without keeping an operation identity. If the host committed before the response was lost, retry can create another branch. Tests `restoreTask deduplicates concurrent pending calls and repeated clicks before merge (Finding 2)` and `restoreTask surfaces uncertainty on transport timeout rather than claiming rollback (Finding 2)` cover the message and normal dedupe, leaving timeout retry untested. |
| 3 | PARTIAL | `task-hygiene-batch.service.ts:544` and `task-doctor-batch-dialog.component.ts:305` share the corrected admission rule. At `task-doctor-batch-dialog.component.ts:342,356`, the promised terminal-change count still includes deferred rows. With one superseded row, two terminal repairs and cap 1, this batch moves two tasks while the dialog says three. Test `Finding 3: a mix of retired and non-retired terminal rows splits terminal changes, retired rows, runs, and deferrals accurately` asserts that wording. |
| 6 | FIXED | `tasks-namespace.builder.ts:1447` defaults agent inventory to include archived tasks and honours explicit false. Test `includes archived tasks by default to preserve agent inventory semantics and honours explicit showArchived: false (Finding 6)`. |
| 8 | FIXED | `tasks-store.service.ts:2399,2429` retains the branch receipt and attaches a resolved board error to it. Test `restoreTask attaches non-throwing board refresh failure to the receipt with restore context (Finding 8)`. |

## New Blocking or Serious items

- **Serious** — A stale receipt can suppress a legitimate Restore. At `tasks-store.service.ts:2348`, a cached receipt returns success without a host call. At `tasks-store.service.ts:4019`, an archived row keeps the receipt. If the user abandons and deletes the unmerged hygiene branch while the app is open, Restore continues reporting pending merge on the deleted branch and cannot create a replacement in that session.

## Finding 4

**Disagree.** U1 keeps the overlay as the default and requires opt-in for carrier edits (task-description.md:174), while confirmed batches explicitly require `cancelled` for each selected carrier (:157–160), which conflicts with the strong-merged archive-only exception in implementation-plan.md §12 (:553–555).

Reviewed HEAD `25e2353c50` and the cited requirements in parent task `TASK_2026_2412_64ac`. Test evidence is from the commit and fix report. Jest was not rerun.
