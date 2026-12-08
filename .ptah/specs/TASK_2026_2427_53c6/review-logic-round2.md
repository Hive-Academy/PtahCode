# Logic re-review, round 2 — TASK_2026_2427_53c6

**Verdict: APPROVED.** Findings #1, #2, #4, #5 and the split are correct. Read-only; no tests run (the report cites 327 + 89 passing).

## Verification per fix
- **#1 progress filter** (`tasks-store.service.ts` `expectedHygieneTotal` ~L177, `onHygieneProgress` ~L2030): the expected total mirrors the host (`task-hygiene-batch.service.ts` ~L306-330): `rowIds.length − max(0, terminal − queueCap)`, only when `closeOutHookEnabled`. The terminal count uses selected `becomesTerminal` rows, as the host does. The dialog only sends plan row ids without duplicates, so the host's unknown-row and dedupe skips cannot occur. `batchId` is latched on the first matching push, and a different id is then dropped. After the reply the phase leaves `applying`, so late pushes are ignored; `progress` is reset to `null` on the reply. The latch is reset at each apply start.
- **#2** `applyHygiene`: `APPLY_UNCONFIRMED` (with `plan.targetBranch`) is used only for a non-success RPC result and for a thrown error. A typed host `{ok:false}` error passes through unchanged. `hygieneErrorText` handles the new code before the `HYGIENE_ERROR_TEXT` lookup, so the table stays total for host codes.
- **#4** Undo success sets `diff: null, diffError: null` (L1948). Template L421 and L431 hide the diff error and the diff while `undoneCommitSha` is set, so a late diff reply is not shown.
- **#5** html L87: the neutral line shows when `fixRows().length === 0 && rows.length > 0`. The footer's `fixRows().length === 0` branch offers only Close, so Apply is unreachable. The zero-row empty state is kept.
- **Split**: all former members are present in the new component: host keydown, Escape and Tab trap, `focusKey` and `focusFirst`, opener restore, `linkedSignal` selection, `apply()` limited to `fixRows`, `evidenceText`, and the prHref/isPartial/heading computeds. `DIALOG_FOCUSABLE`, `FIX_KINDS`, `DEFECT_LABELS` and the error text moved with it; the focus-trap selector is unchanged. The maintenance dialog's diff is purely additive (import, the `@if (hygiene())` mount, one input, five outputs), so no sweep or drawer behaviour was touched. The `tasks-view` bindings are unchanged and still match those outputs.

## Findings

| # | Sev | Location | Problem | Fix |
|---|-----|----------|---------|-----|
| 1 | Minor | `tasks-store.service.ts` `expectedHygieneTotal` / `onHygieneProgress` | If the host's close-out hook setting flips between plan and apply (the host reads the policy at apply time), the expected total differs from the host's and the bar stays at 0 of N. This is advisory only and the apply result is unaffected. | Accept it. Optionally fall back to the first push's total once the dialog has been `applying` for a while. |
| 2 | Minor | same | A foreign batch with the same total, arriving before the real one, can latch first. It cannot be excluded without a batch token in the contract. | Accept; a host-side client token would close it. |
| 3 | Minor | `task-doctor-batch-dialog.component.ts` L114 | `error.code === 'APPLY_UNCONFIRMED'` is also reached via the `scan`/`undo` paths only if mistyped; none exists today. | None needed. |
| 4 | Minor (carry-over) | `closeHygiene` during apply | A dropped reply remains unreported. This was accepted by design in round 1. | None. |

No Blocking, Serious or Moderate findings remain. Not verified here: `typecheck-templates` for the new `templateUrl` (the report says it was not run), so the coordinator should run it once.
