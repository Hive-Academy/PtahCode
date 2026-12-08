# Logic review — TASK_2026_2427_53c6 (tasks-ui: merged badge + doctor batch dialog)

**Verdict: APPROVED** (no Blocking/Serious findings; two Moderate items worth a follow-up).

Scope read: `task-maintenance-dialog.component.ts` (doctor dialog), `tasks-store.service.ts` (hygiene methods),
`tasks-changed-feed.service.ts`, `tasks-view.component.ts` bindings, badge + card wiring, contract
`rpc-tasks-hygiene.types.ts`. Prose-read only; no tests run.

## Five-question summary
- RPC params match the contract: Plan `{workspaceRoot?}`, Apply `{planId,rowIds,workspaceRoot?}`, Undo/Diff `{batchId,workspaceRoot?}` (strict schemas satisfied).
- Selection: `apply()` emits only ids from `fixRows` (repair/adopt) that are selected, so retirement kinds are never applied. `linkedSignal` resets on a new plan reference only; progress pushes keep the plan reference, so the selection survives them.
- Stale replies: `hygieneSession` is bumped on plan/close; every reply goes through the session check (`planHygiene` final guard, `patchHygiene`). Busy flags (`undoing`, `diffLoading`) are reset in the same patch on success, failure and throw.
- Progress: ignored unless `phase==='applying'`; payload validated and clamped.
- Badge: hidden when `mergedEvidence` is null/undefined; title uses `sha.slice(0,7)`.

## Findings

| # | Sev | Location | Problem | Fix |
|---|-----|----------|---------|-----|
| 1 | Moderate | `tasks-store.service.ts` `onHygieneProgress` (~L1980) | `batchId` of the push is never checked. A progress push from another window/workspace (or an earlier batch still running after the user closed and reopened the dialog and applied again) updates this dialog's bar. The store cannot know its batchId before the reply, so it can't filter exactly. | Cheap mitigation: ignore events whose `total !== state.progress.total` set at apply start (rowIds.length) — or have the host return/accept a client batch token. Otherwise document as advisory. |
| 2 | Moderate | `tasks-store.service.ts` `applyHygiene` (HYGIENE_TIMEOUT_MS 120 s) | An RPC timeout (or transport drop) maps to phase `error` / `COMMIT_FAILED` ("Could not commit"), but the host batch may still finish and leave a committed hygiene branch + worktree. "Scan again" then plans against a base that has an unpublished batch; user has no Undo handle (batchId unknown). | For a transport error in apply, use wording like "Apply did not report back; the batch may have completed — check branch `chore/task-hygiene-*`", or use `plan.targetBranch` in the message. Optionally raise the timeout. |
| 3 | Minor | `closeHygiene` while `applying` | Result of an in-flight apply is dropped; user never learns the branch/commit, nor can Undo (the dialog copy says "the batch keeps going" but gives no way to find the outcome). | Acceptable per design; consider a toast on completion for a dropped session, or keep the plan's `targetBranch` visible in the "applying" text (already shown). |
| 4 | Minor | `undoHygiene` success | Clears `diff` but not `diffError`; an in-flight `hygieneDiff` that resolves after Undo repopulates `diff` (the "View changes" button is gone, but the stale diff panel renders under "Undid this batch"). | In `undoHygiene` success set `diffError: null`; in the template hide `state().diff` when `undoneCommitSha` is set. |
| 5 | Minor | `task-maintenance-dialog.component.ts` L440-446 | If a plan contains only retirement rows (P4 host), empty-state copy says "no task file needs fixing" while rows exist but are not rendered; Apply unreachable. P3 host never emits them. | Gate on `plan.rows.length === 0` or render a neutral message when rows exist but none are fixable. |
| 6 | Minor | `parseHygieneProgress` | `done`/`total` accepted as non-integer; `total === 0` yields 0 % bar. Harmless. | — |

## Checked, no defect
- Double apply/undo/diff: guarded by phase and `undoing`/`diffLoading` checked synchronously before the first `await`.
- Escape/backdrop/Close in every phase → `closeHygiene()` clears state; no stuck store (session bump makes late replies no-ops).
- Subscriptions: progress listener is unsubscribed through `destroyRef.onDestroy`; feed iterates a copy of the listener set.
- Focus: `focusKey` only changes on phase or undo transitions, so checkbox toggles/progress never move focus; opener focus is restored on destroy; trap includes checkboxes/summary and skips collapsed `<details>` content.
- Error mapping: `HYGIENE_ERROR_TEXT` is a total `Record<TasksHygieneErrorCode,…>`; transport failures are typed with fixed codes; `DISCARD_REFUSED` appends the guard.
- PR link only for http(s) URLs with `rel="noopener noreferrer"`.
- Pre-existing (not in diff): duplicated `<!-- Label chips.` text at `task-card.component.ts:446`.
