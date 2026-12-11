# Implementation notes — TASK_2026_2416_66fe (program TASK_2026_2412 phase P1, batches B1–B3)

Worktree: `.claude-worktrees/p1-index-hygiene` (branch `feat/task-index-hygiene`). P1.B4 (renderer) is not
part of this change.

## Files changed

### P1.B1 — claim lift + excluded persistence (0a.5, 0a.6)

- CREATED `libs/backend/persistence-sqlite/src/lib/migrations/0091_task_specs_excluded.ts` — adds
  `task_specs_scan_meta.excluded_json TEXT NOT NULL DEFAULT '[]'`.
- CREATED `libs/backend/persistence-sqlite/src/lib/migrations/0091_task_specs_excluded.spec.ts` — registry
  entry check and column/default/row-preservation check.
- MODIFIED `libs/backend/persistence-sqlite/src/lib/migrations/index.ts` — registers version 91 after 89
  (0090 left free for the peer task, decisions.md row 47).
- MODIFIED `libs/shared/src/lib/types/task-spec.types.ts` — `TaskSpecSummary.claim?: string | Record<string, unknown> | null`.
- MODIFIED `libs/backend/task-specs/src/lib/task-frontmatter.ts` — `parseTaskFile` lifts `claim` (string or
  mapping kept; any other shape → `schema_issue` warning on field `claim`, field dropped, task stays included).
- MODIFIED `libs/backend/task-specs/src/lib/task-frontmatter.spec.ts` — 4 claim-lift cases.
- MODIFIED `libs/backend/task-specs/src/lib/task-index.store.ts` — SQLite store writes/reads `claim`; the
  in-process `excludedRows` map is removed; `replaceWorkspace`, `applyFolderChanges` and `setMeta` write
  `excluded_json`, `getMeta` reads it (malformed or wrongly-shaped JSON → `[]` plus one logger warning, no
  throw). In-memory store deep-clones `claim`; otherwise unchanged.
- MODIFIED `libs/backend/task-specs/src/lib/task-index.store.spec.ts` — DDL now applies 0029+0031+0091; new
  always-running `node:sqlite` suite: full contract, restart (new store instance over the same DB) for
  `replaceWorkspace`, `applyFolderChanges`, `setMeta`; 3 malformed-`excluded_json` vectors; claim after
  insert / applyFolderChanges / replaceWorkspace; claim parity with the in-memory store.
- MODIFIED `libs/backend/task-specs/src/lib/task-index.service.spec.ts` — new describe "restart without a
  full scan": previous session's SQLite meta, fresh store whose first write is skipped, `service.list`
  returns the persisted excluded folders.

### P1.B2 — PR-scan status holder (0a.7 backend)

- CREATED `libs/backend/task-end-hook/src/lib/close-out/pr-reconcile-scan-status.ts` —
  `PrReconcileScanStatusHolder` (`record(root, skipped, at?)`, `get(root)`), keyed by normalized root,
  copies in and out.
- CREATED `libs/backend/task-end-hook/src/lib/close-out/pr-reconcile-scan-status.spec.ts`.
- MODIFIED `libs/backend/task-end-hook/src/lib/di/tokens.ts` — `PR_SCAN_STATUS: Symbol.for('PtahTaskEndPrScanStatus')`.
- MODIFIED `libs/backend/task-end-hook/src/lib/di/register.ts` — singleton registration.
- MODIFIED `libs/backend/task-end-hook/src/index.ts` — exports the holder and `PrReconcileScanStatus`.
- MODIFIED `apps/ptah-electron/src/activation/task-end-hook.activation.ts` — resolves the holder when
  registered and records `summary.skipped` after each `reconcileScanPass` while active.
- MODIFIED `apps/ptah-electron/src/activation/task-end-hook.activation.spec.ts` — holder written; scan
  still runs with the holder unregistered.
- MODIFIED `apps/ptah-electron/src/di/expected-resolvable.ts` — `TASK_END_PR_SCAN_STATUS` in
  `EXPECTED_TASK_END_TOKENS`.

### P1.B3 — `tasks:rows` + `tasks:prScanStatus` RPC

- MODIFIED `libs/shared/src/lib/types/rpc/rpc-tasks.types.ts` — `TASKS_ROWS_MAX_FOLDERS`, `TasksRowsParams`,
  `TasksRowsResult`, `TASK_PR_SKIP_REASONS`, `TaskPrSkipReason`, `TasksPrScanStatusParams`,
  `TasksPrScanStatusResult`.
- MODIFIED `libs/shared/src/lib/types/rpc.types.ts` — `RpcMethods` entries and runtime allowlist entries.
- MODIFIED `libs/backend/rpc-handlers/src/lib/handlers/tasks-rpc.schema.ts` — `TasksRowsParamsSchema`
  (1..50 `TaskIdRef`), `TasksPrScanStatusParamsSchema`.
- MODIFIED `libs/backend/rpc-handlers/src/lib/handlers/tasks-rpc.handlers.ts` — both methods in `METHODS` and
  `register()`; mirrored `Symbol.for('PtahTaskEndPrScanStatus')` injected `{ isOptional: true }` as the trailing
  constructor parameter (after the P5a visibility parameter).
- MODIFIED `libs/backend/rpc-handlers/src/lib/handlers/tasks-rpc.handlers.spec.ts` — METHODS list (21),
  auth-sweep params, `tasks:rows` (filter + missing + dedupe; 3 invalid-param vectors), `tasks:prScanStatus`
  (unbound, never scanned, zero-fill dropping `close-out-recorded`); SQLite DDL loops now include 91.

## Contract for P1.B4

- `tasks:rows`: params `TasksRowsParams { workspaceRoot?: string; folderNames: string[] }` (1..50, each a
  single folder name) → `TasksRowsResult { rows: TaskSpecSummary[]; missing: string[] }`. Rows come from
  `index.list` (effective status, `carrierStatus` set). Duplicate names are folded. A folder that became
  excluded appears in `missing`; the excluded drawer is not refreshed by this call.
- `tasks:prScanStatus`: params `TasksPrScanStatusParams { workspaceRoot?: string }` →
  `TasksPrScanStatusResult { lastScanAt: number | null; skipped: Record<TaskPrSkipReason, number> | null }`,
  `TaskPrSkipReason = 'no-session-link' | 'no-branch' | 'invalid-frontmatter' | 'ineligible-status'`
  (`TASK_PR_SKIP_REASONS` tuple exported from `@ptah-extension/shared`). Both `null` when the host has no holder
  (VS Code) or no scan has finished since start.

## Decisions / deviations

| Decision | Options | Evidence | Reversible |
|---|---|---|---|
| Migration is 0091, registered after 0089 with 0090 unused | 0089 (plan) / 0091 | decisions.md row 47; `origin/main` migrations end at 0089; runner selects pending by set, not max (`migration-runner.ts:90-101`) | yes |
| `claim` is optional on `TaskSpecSummary` (`claim?:`), not required | required (plan text) / optional | required would break every `TaskSpecSummary` literal across backend and renderer specs; optional follows `estimate`/`parent` (absent key when absent) | yes |
| `claim` column stores JSON for both strings and records | string verbatim + record JSON (plan) / always JSON | verbatim strings are ambiguous on read (`'{"a":1}'` string vs record); the column was always `NULL` before, so no legacy rows | yes |
| Invalid `claim` shape uses the existing `schema_issue` code | new code / `schema_issue` | avoids widening the `TaskValidationIssue.code` union that the renderer maps | yes |
| `tasks:rows` cap 50 at the boundary (`TASKS_ROWS_MAX_FOLDERS`) | — | plan Comp 1 "1..50" | yes |
| Fixture update outside the named write set: none needed. The two `[29, 31]` DDL loops in `tasks-rpc.handlers.spec.ts` (in B3's write set) were extended to 91 because the store now writes `excluded_json`. | | | |

## Checks run (focused only; no nx / npm run verify)

| Command | Result |
|---|---|
| `npx jest --config libs/backend/task-specs/jest.config.ts --runInBand --coverage=false --runTestsByPath task-index.store.spec.ts` | 84 passed |
| same config, `task-index.service.spec.ts task-frontmatter.spec.ts` | 148 passed (before the frontmatter claim cases were added) |
| same config, `task-frontmatter.spec.ts` | 52 passed |
| `npx jest --config libs/backend/persistence-sqlite/jest.config.ts ... 0091_task_specs_excluded.spec.ts 0089_lane_outcome_limit_reset.spec.ts` | 3 passed |
| `npx jest --config libs/backend/task-end-hook/jest.config.ts ... pr-reconcile-scan-status.spec.ts` | 3 passed |
| `npx jest --config apps/ptah-electron/jest.config.ts ... task-end-hook.activation.spec.ts` | 15 passed |
| `npx jest --config libs/backend/rpc-handlers/jest.config.ts ... tasks-rpc.handlers.spec.ts` | 307 passed |
| `NODE_OPTIONS=--max-old-space-size=6144 npx jest --config apps/ptah-electron/jest.config.ts ... rpc-surface.spec.ts` | 20 passed |
| same, `container.smoke.spec.ts` | 101 passed (first attempt with both specs in one run hit the default 2 GB heap; rerun singly with 6 GB) |
| `npx tsc --noEmit -p <lib>/tsconfig.lib.json` and `tsconfig.spec.json` for shared, persistence-sqlite, task-specs, task-end-hook, rpc-handlers | 0 errors each |
| `npx tsc --noEmit -p apps/ptah-electron/tsconfig.app.json` / `tsconfig.spec.json` (6 GB heap) | 0 errors each |
| `npx eslint <all changed .ts files>` | 0 errors, 8 warnings (all pre-existing: max-lines, unused `_error`, etc.) |
| `npx ts-node --transpile-only tools/degradation-audit/check-degradation.ts` | 0 unsuppressed sites (after annotating the `excluded_json` catch) |
| `npx ts-node --transpile-only tools/di-lint/check-injects.ts` | OK |

## Not verified here

- Renderer projects (`tasks-ui`, `ptah-extension-webview`) were not typechecked; the shared change is additive
  (one optional field, new types/methods). P1.B4 runs those checks.
- The full Nx test targets and CI gate have not run.
- After the final comment-only edit in `task-index.store.ts`, `task-index.store.spec.ts` and
  `task-index.service.spec.ts` were rerun: 184 passed.

## Out-of-scope observations

- `libs/backend/task-specs/src/lib/task-index.service.ts`: the comments at the `rebuild` doc (≈:866) and the
  `priorMeta` guard (≈:906-908) were updated in this change to say the SQLite store persists the excluded
  rows with the count (`excluded_json`). The guard's logic is unchanged and stays correct. (An earlier
  version of this note said the comments were left stale; the code-logic review found the working tree
  already carries the update.)

## P1.B4 — renderer delta refresh + drawer skip counters (0a.1-0a.4, 0a.7)

### Files

- MODIFIED `libs/frontend/tasks-ui/src/lib/services/tasks-store.service.ts` — `DELTA_REFRESH_MAX = 20`,
  `deltaFolderNames(payload)` (drops non-string/empty names, folds duplicates; `null` = full fetch),
  module `mergeRows`; `handleMessage` passes the names to `refreshActiveFromPush(names)` and, for a cached
  background workspace, to `refreshChanged`; `refreshChanged` picks `refreshRows` (named, ≤20, slice cached,
  no full fetch in flight) or `refreshBoard`; `refreshRows` calls `tasks:rows`, upserts rows into their
  effective-status column (same column keeps its position), removes `missing`, updates the cache slice
  and the visible board (`applySlice`, so the selection is pruned). Failure or throw → one `refreshBoard`.
  Answer dropped when a `tasks:board` fetch was issued after it started; per folder, only the newest delta
  that named it writes (`rowsReqSeq` / `rowsOwner`). Bulk-run guard untouched (push → `missedPush`).
  New `prScanStatus` / `prScanError` signals and `loadPrScanStatus()` (`tasks:prScanStatus`, newest-call
  and active-workspace stamp; reset on workspace switch).
- MODIFIED `libs/frontend/tasks-ui/src/lib/services/tasks-store.service.spec.ts` — 13 delta cases (named
  push → only `tasks:rows`; same-column position; missing removed + new added; selection pruned; 21 names
  → `tasks:board`; exactly 20 → delta; absent / empty → board; rows error and throw → one board; later
  board fetch wins; newer overlapping delta wins; open task re-read; named push during a bulk run → no
  rows/board fetch until the run's one reload) and 3 scan-status cases.
- MODIFIED `libs/frontend/tasks-ui/src/lib/components/task-maintenance-dialog.component.ts` — drawer
  "Pull-request check" section (design §3.2) between header and folder list: inputs `prSkipCounts`,
  `prLastScanAt`, `prScanError`; never-scanned copy; "Every open task was checked" when all zero; summary
  with `HH:mm` and `ptah-relative-time`; `dl` grid (`grid-cols-1 sm:grid-cols-2`) of all four reasons in
  `TASK_PR_SKIP_REASONS` order with label, count (zeros shown), sentence and reason key.
- MODIFIED `libs/frontend/tasks-ui/src/lib/components/task-maintenance-dialog.component.spec.ts` — fake
  `PTAH_CLOCK`; never scanned, counts with zeros and labels, all-zero copy, read failure.
- MODIFIED `libs/frontend/tasks-ui/src/lib/task-presentation.ts` — `TASK_PR_SKIP_REASON_COPY`,
  `taskPrSkipReasonLabel`, `taskPrSkipReasonSentence`.
- MODIFIED `libs/frontend/tasks-ui/src/lib/components/tasks-view.component.ts` (outside the batch write set,
  see deviations) — binds the three new drawer inputs from the store; `openExclusions()` calls
  `store.loadPrScanStatus()`.

### Decisions / deviations

| Decision | Options | Evidence | Reversible |
|---|---|---|---|
| Wire the drawer inputs in `tasks-view.component.ts` (4 lines) | leave unwired (feature invisible) / dialog injects the store / bind in the container | plan Comp 3 specifies dialog *inputs*; the container is the only place that binds them (`tasks-view.component.ts` already binds every other drawer input) | yes |
| Extra `prScanError` input and store signal | map failure to "never scanned" / show the failure | a failed read is not "no scan"; showing "has not run" would be false | yes |
| `invalid-frontmatter` sentence is "`task.md` has no valid frontmatter, so its status cannot be read." (via `CARRIER_FILE`) instead of "... Fix it in Review stale tasks." | design copy / neutral copy | the Review stale tasks dialog ships in P3; pointing at a missing surface is misleading. Swap the copy when P3 lands. | yes |
| Delta joins an in-flight full fetch instead of racing it; delta needs a cached slice | — | a full fetch issued before the change could land after the delta; same coalescing the full-refresh path already uses | yes |
| Selected-task re-read after a push kept unconditional | re-read only when named / unchanged | plan: "selected task re-open logic unchanged" | yes |
| Workspace-switch reset of the scan status | keep / reset | the status is per root | yes |

### Checks (focused only)

| Command | Result |
|---|---|
| `npx jest --config libs/frontend/tasks-ui/jest.config.ts --runInBand --coverage=false --runTestsByPath <tasks-store.service.spec.ts> <task-maintenance-dialog.component.spec.ts> <tasks-view.component.spec.ts>` | 3 suites, 247 passed |
| `npx tsc --noEmit --project libs/frontend/tasks-ui/tsconfig.lib.json` | exit 0 |
| `npx tsc --noEmit --project libs/frontend/tasks-ui/tsconfig.spec.json` | 12 errors, all pre-existing at HEAD (BigInt target in shared, `TasksBoardResult.excluded` missing in `makeBoard` fixtures incl. `tasks-store.service.spec.ts:78`, task-card/task-list specs); none in added code |
| `npx eslint <6 changed files>` | 0 errors; 1 warning `max-lines` on `tasks-store.service.ts` (pre-existing: 1170 lines at HEAD, now 1318) |
| `npx prettier --check <changed files>` | clean after `--write` |
| `npx ts-node --transpile-only tools/ui-class-audit/check-ui-classes.ts` | exit 0, no count over baseline |
| `typecheck-templates` | not run (coordinator) — templates changed in `task-maintenance-dialog.component.ts` and `tasks-view.component.ts` |

Out of scope: `tasks-store.service.ts` keeps growing past `max-lines`; `deltaFolderNames` / `mergeRows` could
move to a sibling file (e.g. `tasks-delta.ts`) the way `tab-persistence.ts` was split out.

## Review fixes (code-logic-review.md)

| Finding | Change | Spec |
|---|---|---|
| 1 — drawer shows "has not run since the app started" while the status is in flight, and stays stale after a workspace switch with the drawer open | `tasks-store.service.ts`: `prScanPending` signal (set at the start of `loadPrScanStatus`, cleared when the newest call answers or fails, and on workspace switch); `prScanWatched` flag set by `loadPrScanStatus`; new `releasePrScanStatus()` clears it, bumps the stamp and clears pending; `onWorkspaceSwitch` re-calls `loadPrScanStatus()` while watched. `task-maintenance-dialog.component.ts`: new `prScanPending` input, a neutral `role="status"` line "Reading the pull-request check status…" ahead of the error/never/clean/summary branches, and no skip rows while pending. `tasks-view.component.ts`: binds `[prScanPending]`; `closeExclusions()` calls `store.releasePrScanStatus()`. | `tasks-store.service.spec.ts`: "is pending until the newest call answers", "clears pending on a failed answer", "clears pending and drops the late answer when released", "re-asks for the PR scan status on switch while it is watched", "does not re-ask for the PR scan status on switch once released". `task-maintenance-dialog.component.spec.ts`: "shows a neutral loading line while the status is pending". |
| 2 — `mergeRows` appends new/moved rows at the column end | No behaviour change. Comment at the append loop in `mergeRows` states the deviation from `orderSummaries` and that the next full `tasks:board` fetch restores canonical order. | none (comment only) |
| 3 — a failed delta that owns no folder still triggers a full board fetch | `refreshRows`: the `boardReqSeq` staleness check and the `owned.size === 0` check now run before the `data === null` fallback; doc comment updated. | `tasks-store.service.spec.ts`: "does not fall back to tasks:board when a failed delta owns no folder". |
| Observation — stale note on `task-index.service.ts` comments | "Out-of-scope observations" above corrected. | — |

Decision: the store, not the view, re-asks on a switch, so it needs to know whether the status is shown.
Options were a watched flag released by the drawer close (chosen) or moving the drawer-open state into the
store. The flag keeps the drawer-open state in `tasks-view.component.ts`, where it already lives. Reversible.

### Checks (focused only)

| Command | Result |
|---|---|
| `npx jest --config libs/frontend/tasks-ui/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/tasks-ui/src/lib/services/tasks-store.service.spec.ts` | 169 passed |
| same, `task-maintenance-dialog.component.spec.ts` | 13 passed |
| same, `tasks-view.component.spec.ts` | 72 passed |
| `npx prettier --check <5 changed files>` | clean |
| `npx tsc --noEmit --project libs/frontend/tasks-ui/tsconfig.lib.json` | exit 0 |
| `npx eslint <5 changed files>` | 0 errors; 1 pre-existing `max-lines` warning on `tasks-store.service.ts` |
| `typecheck-templates` | not run (coordinator) — templates changed in `task-maintenance-dialog.component.ts` and `tasks-view.component.ts` |

## Coordinator verification (2026-12-07)

- `npm run verify -- --related` for the seven P1 projects: 16 of 17 passed. `task-end-hook:test`
  fails with 17 tests that are local-environment failures, not P1: 15 also fail on the
  P5a branch with no task-end-hook change (`task-end-run.reader.spec.ts`,
  `task-end-transition-detector.spec.ts`), and 2 are Windows `EPERM` on `fs.symlinkSync`
  (`index-request.step.spec.ts`, `dispose-evaluate.step.spec.ts`). P1 only adds DI wiring
  there; its new `pr-reconcile-scan-status.spec.ts` passes.
- `npm run verify -- -t lint,typecheck` for the seven P1 projects (6 GB): 14 of 14 passed.
- After the review fixes: `lint,typecheck -p tasks-ui` 2 of 2 passed;
  `typecheck-templates -p ptah-extension-webview` passed.
- Review: Kimi code-logic review APPROVED (`code-logic-review.md`), 3 minors fixed above.
