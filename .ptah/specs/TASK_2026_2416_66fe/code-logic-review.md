# Code-logic review — TASK_2026_2416_66fe (P1 "task index and UI hygiene", uncommitted diff)

- Reviewer: code-logic review lane (read-only), worktree `.claude-worktrees/p1-index-hygiene`, branch `feat/task-index-hygiene`.
- Scope reviewed: the uncommitted working-tree diff only (`git status --short` + `git diff`), per batches B1–B4 in
  `implementation-notes.md`, against plan Components 1–3 and acceptance 0a.1–0a.7 of
  `TASK_2026_2412_64ac/implementation-plan.md` / `task-description.md`.
- Verdict: **APPROVED** (3 minor findings, no blockers, no majors).
- Score: **8.5 / 10**.

## Verification performed (focused checks only, all green)

| Command (jest unless noted) | Result |
|---|---|
| `libs/frontend/tasks-ui` `tasks-store.service.spec.ts` | 163 passed |
| `libs/backend/task-specs` `task-index.store.spec.ts` | 84 passed |
| `libs/backend/task-specs` `task-frontmatter.spec.ts` + `task-index.service.spec.ts` | 152 passed |
| `libs/backend/rpc-handlers` `tasks-rpc.handlers.spec.ts` | 307 passed |
| `libs/backend/persistence-sqlite` `0091_task_specs_excluded.spec.ts` | 2 passed |
| `apps/ptah-electron` `task-end-hook.activation.spec.ts` | 15 passed |
| `libs/backend/task-end-hook` `pr-reconcile-scan-status.spec.ts` | 3 passed |
| `libs/frontend/tasks-ui` `task-maintenance-dialog.component.spec.ts` | 12 passed |

No source files edited. No build/serve/e2e/nx/verify wrappers run.

## What was checked and found sound

- **Migration 0091**: additive `ALTER TABLE ... ADD COLUMN excluded_json TEXT NOT NULL DEFAULT '[]'` (constant
  default, valid for SQLite existing-row backfill); registered once as version 91; the runner selects pending by
  set membership (`migration-runner.ts:101`), so the reserved-but-absent 0090 is safe. Down-level meta rows read
  `'[]'` and the `priorMeta` guard (`task-index.service.ts:909`, `excluded.length === excludedCount`) forces a full
  scan whenever persisted rows do not explain the count — correct for pre-0091 databases.
- **Store persistence**: rows/count/JSON now written in one transaction (`task-index.store.ts:310-314`,
  `346-350`), strictly better than the old post-commit map update. `getMeta`/`parseExcluded` never throw on
  malformed JSON (`[]` + one warn); `isExcludedRow` validates both fields against the exact reason union
  (`task-spec.types.ts:282-291`). `claim` is written always-JSON and read back with shape checks
  (`parseClaim`, undefined/null/string/record round-trip preserved; 84 store tests incl. restart).
- **Frontmatter claim lift**: string kept, mapping kept (array/Date/number/boolean → `schema_issue` warning, field
  dropped, task stays included) — matches the plan's warning-not-exclusion rule (F13) and the file's existing
  convention for `labels`/`estimate`.
- **Holder + DI + activation**: `PrReconcileScanStatusHolder` copies in/out, keys normalized; singleton registered
  in task-end-hook (`register.ts:115`); Electron activation resolves it via `container.isRegistered` and records
  only while active; composition order (phase 2 `registerTaskEndHookComposition` before phase 4 handler
  registration) guarantees the token exists in Electron; rpc-handlers mirrors `Symbol.for('PtahTaskEndPrScanStatus')`
  with `{ isOptional: true }` and a trailing `= null` default, so the VS Code host answers `null/null` — compiles
  with no task-end-hook import.
- **RPC boundary**: `TasksRowsParamsSchema` = `z.array(taskIdRef).min(1).max(TASKS_ROWS_MAX_FOLDERS)` with the
  shared single-path-segment guard; both `RpcMethods` and the runtime allowlist updated; `METHODS` (21) and the
  auth-sweep params updated. Handler dedupes via `new Set`, reports `missing`, uses `resolveRoot` + `ensureStarted`
  per plan; errors sanitized.
- **Renderer delta refresh**: `deltaFolderNames` edges verified (non-array → full; non-string/empty dropped;
  duplicates folded; 0 → full; 21 → full; exactly 20 → delta). Race handling verified by reading
  `refreshRows`/`refreshBoard`/`fetchBoard`: `boardReqSeq` is bumped at fetch start, so a delta whose answer lands
  after a full fetch started is dropped; per-folder `rowsOwner` stamps let the newest overlapping delta win;
  failure/throw falls back to exactly one coalesced full fetch (`refreshBoard` joins `boardInFlight`);
  `mergeRows` + `applySlice` remove `missing` rows and prune the selection; the bulk-run guard short-circuits
  before any fetch (`tasks-store.service.ts:1284-1287`, `missedPush`), and the background-workspace path refreshes
  only the cached slice.
- **Drawer**: copy record is exhaustive over `TASK_PR_SKIP_REASONS`; error state kept apart from "never scanned";
  zeros shown; `HH:mm` + relative time; new inputs bound in `tasks-view.component.ts` per the recorded deviation.

## Findings

| # | Severity | Location | Issue | Evidence | Suggested fix |
|---|---|---|---|---|---|
| 1 | Minor | `tasks-view.component.ts:551-554`, `task-maintenance-dialog.component.ts:314-320`, `tasks-store.service.ts:2679-2681` | The drawer renders "The pull-request check has not run since the app started" whenever the status is `null`, with no pending state. While the first `loadPrScanStatus()` is in flight that copy is false (a scan may have run); and if the drawer stays open across a workspace switch, `onWorkspaceSwitch` clears the signals without re-triggering the load, so the new workspace's block sits on the stale "never scanned" copy until the drawer is closed and reopened. `openExclusions()` is the only caller of `loadPrScanStatus()`. | Read of `openExclusions` (sole trigger), dialog template branch (no loading variant; inputs `prSkipCounts`/`prLastScanAt`/`prScanError` at :426-432), and `onWorkspaceSwitch` which bumps `prScanSeq` and nulls the signals. | Add a pending signal in the store (set at the start of `loadPrScanStatus`, cleared on answer) and render a neutral "Loading…" branch in the dialog; optionally re-call `loadPrScanStatus` when the workspace switches while the drawer is open (or close the drawer on switch). |
| 2 | Minor | `tasks-store.service.ts:179-181` | `mergeRows` appends new or status-moved rows at the end of their column, deviating from the host's canonical column order (`orderSummaries`, `task-index.store.ts:120-132`: newest-first by `created`, null-created last, folder-name tiebreak) until the next full `tasks:board` fetch. Same-column position preservation is deliberate and spec-pinned; only new/moved placement diverges. | `mergeRows` second loop (`next[row.status] = [...next[row.status], row]`) vs `listByWorkspace` → `orderSummaries` used by every full fetch (`toSlice` copies `data.columns`). | Either insert unplaced rows at the position implied by the same comparator, or document append-at-end as the accepted delta semantics (self-heals on the next full fetch). |
| 3 | Minor | `tasks-store.service.ts:1384-1386` | In `refreshRows`, the failure fallback `if (data === null) return this.refreshBoard(key, root)` runs before the staleness check (`boardReqSeq`) and the ownership check (`owned.size === 0`). A failed delta that no longer owns any folder (a newer overlapping delta owns them all) still triggers a full board fetch, and that fetch bumps `boardReqSeq`, discarding the newer delta's answer. The outcome is correct (the full fetch is at least as fresh) but pays an avoidable board scan in a rare path. | Read of `refreshRows`: order of the three checks; `fetchBoard` bumps `boardReqSeq` at :2714-2715. | Move the `data === null` branch after the `boardReqSeq` and `owned.size === 0` checks, or gate it on `owned.size > 0`. |

## Observations (verified, not defects)

- `TasksRowsResult.missing` is never read by the renderer — removal is derived from `owned − returned rows`
  (`mergeRows` keys off `owned`). The field is contract-redundant but harmless and pinned by the handler spec.
- `implementation-notes.md` "Out-of-scope observations" states `task-index.service.ts` comments were left
  untouched; the working tree in fact carries the correct 3-line comment update (:866, :906-908). The notes are
  stale, not the code.
- A malformed `claim` (or any warning-level field issue) sets `frontmatterValid: false` per the existing
  `issues.length === 0` convention, so such tasks count under `invalid-frontmatter` in the 0a.7 counters. This is
  the pre-existing semantics for all warning types and matches plan F13; noted so the counters are read correctly.
- `parseClaim` drops malformed values silently (per-row; degradation-audit annotated) while `parseExcluded` warns
  once per read — a deliberate asymmetry, acceptable at these volumes.

## Acceptance mapping

| Criterion | Status | Basis |
|---|---|---|
| 0a.1 delta-only refresh on named push | Met | `refreshChanged`/`refreshRows`; spec "answers a named push with tasks:rows only" |
| 0a.2 fallback above threshold / no names | Met | `DELTA_REFRESH_MAX = 20`; absent/empty/21 → board; RPC cap 50 |
| 0a.3 missing removed / new added | Met | `mergeRows` + `applySlice`/`pruneSelection`; spec cases |
| 0a.4 bulk-run regression guard | Met | `handleMessage:1284-1287` short-circuit; spec "fetches nothing … during a bulk run" |
| 0a.5 claim survives update/reindex/restart | Met | JSON column round-trip; store spec (insert/applyFolderChanges/replaceWorkspace/restart) |
| 0a.6 excluded survives restart | Met | `excluded_json` + `priorMeta` guard; service restart spec |
| 0a.7 skip counters + last scan time in UI | Met | holder + activation + RPC + drawer; unbound holder → "not run" copy |
