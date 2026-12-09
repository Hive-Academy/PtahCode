# Batch P4.B3 — harvest guard + close-out suppression for retired tasks (0e.6, X1)

Program: TASK_2026_2412 phase 0 P4 · this batch: TASK_2026_2433
Worktree: `.claude-worktrees/task-retirement-queue` (branch `feat/task-retirement-queue`)

A task is **retired** when its carrier has `status: cancelled` and either a
non-empty `superseded_by` relation or the reserved `archived` label. This batch
stops a retired task from being graded as failed and stops a bulk retirement
from starting close-out runs.

## Files changed

| File | Change |
|---|---|
| `libs/backend/skill-synthesis/src/lib/spec-extractor.ts` | `HarvestedSpec.retired`; exported `ARCHIVED_LABEL` and `retiredMark()` (archived label via `labelKey`, non-empty `supersededBy`, host `archived` flag); `extractSpec` sets it from the parsed carrier. |
| `libs/backend/skill-synthesis/src/lib/spec-extractor.spec.ts` | 6 `retiredMark` unit cases + 3 `extractSpec` cases (marked cancelled, unmarked cancelled, archived done). |
| `libs/backend/skill-synthesis/src/lib/spec-harvester.service.ts` | `SpecHarvestExit` gains `skipped-retired`; `TASK_OUTCOME_BY_EXIT['skipped-retired'] = 'not-completed'`; guard in `harvestCompletedSpec` runs before any verdict/reconcile/grade and writes the marker; `harvest()` counts the reason but neither `harvested` nor `failedTaskIds`. |
| `libs/backend/skill-synthesis/src/lib/spec-harvester.service.spec.ts` | `writeSpec` accepts `frontmatter` lines; 4 cases (skip+marker, unmarked keeps `failed`, restore re-harvests, `harvestTask` → `not-completed`). |
| `libs/backend/task-end-hook/src/lib/persistence/task-end-store.interface.ts` | `TaskEndObservation.retired?: boolean`; journal contract documents the `retired` no-run reason. |
| `libs/backend/task-end-hook/src/lib/persistence/task-end-row.mapper.ts` | `TransitionFields.noRunReason` documented as `baseline \| hook-disabled \| retired` (no type change: it already uses `TaskEndStoredNoRunReason`). |
| `libs/backend/task-end-hook/src/lib/persistence/sqlite-task-end.store.ts` | `journalInTransaction` writes `noRunReason: 'retired'` for a retirement-marked terminal entry, outranking `hook-disabled`; typed as `TaskEndStoredNoRunReason`. |
| `libs/backend/task-end-hook/src/lib/persistence/sqlite-task-end.store.spec.ts` | Harness also runs `migration.run(db)` (skipping 0009) so migration 0094's CHECK widening applies; 3 cases (retired no-run, retired beats hook-disabled, unmarked cancelled still runs). |
| `libs/backend/task-end-hook/src/lib/trigger/task-end-transition-detector.ts` | Exported `isRetiredCarrier(row, status)` (`cancelled` + mark); `journal()` passes `retired` with the raw carrier status. |
| `libs/backend/task-end-hook/src/lib/trigger/task-end-transition-detector.spec.ts` | `summary`/`FakeIndex.set` accept retirement marks; harness runs `run` migrations; 4 cases (retired label, `supersededBy`, archived `done` keeps its run, `isRetiredCarrier` truth table). |

No file outside the batch write set was edited.

## Acceptance → test names

| Acceptance | Test(s) |
|---|---|
| 0e.6 — a marked carrier is not reconciled with `succeeded: false` and gets no `failed` grade; an unmarked cancellation keeps today's behaviour. | `skips reconcile and grade for a retired cancelled carrier but writes the marker (0e.6)`; `keeps today's failed verdict for a cancelled carrier without the mark (0e.6)`; `re-harvests a retired carrier normally once the mark is withdrawn (0e.6)`; `reports not-completed for a retired cancelled carrier and writes the marker (0e.6)` (skill-synthesis) |
| 0e.6 — the retirement mark is read from the carrier (label and relation). | `retiredMark` suite (6 cases) + `flags a cancelled carrier carrying the archived label as retired (0e.6)`; `keeps a cancelled carrier without the mark un-retired (0e.6)`; `flags an archived done carrier with the mark but never treats it as cancelled` (spec-extractor) |
| X1.2 — a bulk retirement starts no close-out run; the suppression is recorded as `noRunReason`. | `records retired on a retired terminal entry and creates no run (0e.6, X1)`; `outranks hook-disabled for a retired entry even when the hook is off`; `still starts a run for a cancelled entry without the retirement mark` (store) |
| X1.2 / 0e.6 — the detector journals a retired cancellation with `no_run_reason = retired` and creates no run; an archived `done` task keeps the run its work earned. | `a retired cancellation journals no_run_reason retired and creates no run (0e.6, X1)`; `suppresses a cancelled carrier superseded by a successor (0e.6)`; `keeps the run of an archived done carrier: its work completed (0e.6)`; `isRetiredCarrier requires both cancelled status and the mark (0e.6)` (detector) |

## Verification (command + counts)

All commands ran in the batch worktree; no `nx` or `npm run verify`.

| Check | Command | Result |
|---|---|---|
| skill-synthesis specs | `npx jest --config libs/backend/skill-synthesis/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/skill-synthesis/src/lib/spec-extractor.spec.ts libs/backend/skill-synthesis/src/lib/spec-harvester.service.spec.ts` | **2/2 suites passed, 149 passed, 1 skipped, 150 total** |
| store spec | `npx jest --config libs/backend/task-end-hook/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/task-end-hook/src/lib/persistence/sqlite-task-end.store.spec.ts` | **1/1 suite passed, 39 passed, 39 total** |
| detector spec | `npx jest --config libs/backend/task-end-hook/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/task-end-hook/src/lib/trigger/task-end-transition-detector.spec.ts` | **21 passed, 9 failed, 30 total** — all 4 new cases pass; the 9 failures are pre-existing (see below) |
| skill-synthesis typecheck | `npx tsc --noEmit --project libs/backend/skill-synthesis/tsconfig.lib.json` and `…tsconfig.spec.json` | **exit 0 / exit 0** |
| task-end-hook typecheck | `node node_modules/typescript/bin/tsc --noEmit --project libs/backend/task-end-hook/tsconfig.lib.json` and `…tsconfig.spec.json` | **exit 0 / exit 0** |
| eslint | `npx eslint` on the 10 changed files | **0 errors, 3 warnings** — all pre-existing: two `@typescript-eslint/no-non-null-assertion` at `spec-extractor.spec.ts:152` (unchanged lines) and one `max-lines` on `sqlite-task-end.store.ts` (already over 700 lines before this batch) |

**The 9 detector failures are pre-existing.** The same 9 test names fail on the
unmodified primary checkout (`C:\projects\PtahCode`, base commit `a37ca0c`,
clean except `.gitignore`): 26 total, 17 passed, 9 failed. The worktree adds 4
cases and passes all of them (30 total, 21 passed). The failures are
environmental — git worktree/main-root resolution and the held-notifier timing
(`main_root` reported as the worktree path, `cachedRepoId` null,
`no held notification`), not the retirement code. Failure names: held writer;
settle re-check; bulk path; writer's own watcher echo; watcher then write;
worktree root then main root; worktree-only startup; dubious-ownership root;
run notifications.

> Environment note: at 15:48 local the shared `node_modules` (the junction
> target `C:\projects\PtahCode\node_modules`) was emptied by an external
> process, mid-verification. It was restored with `npm ci` in the primary
> checkout (exit 0) and **all four jest runs plus both typechecks were re-run
> afterwards with identical results**; the table above reflects the restored
> state.

## Decisions

| # | Decision | Why |
|---|---|---|
| 1 | `HarvestedSpec.retired` is the **mark**; the harvester suppresses only when `retired && taskStatus === 'cancelled'`. | The mark alone must not suppress: an archived `done` task completed its work and must keep the run and grade its evidence earned. Only a cancellation *because of* retirement is not a failure. |
| 2 | The mark is derived defensively: `archived === true`, `labelKey(label) === 'archived'`, or a non-blank `supersededBy`. | `parseTaskFile` in this worktree does not yet populate `supersededBy` and does not set `archived` (the concurrent task-specs lane adds them). `labelKey` (shared, `task-graph.ts:112`) makes `Archived`/`archived ` one label, so the harvester and detector agree today and after that lane lands. |
| 3 | `ARCHIVED_LABEL` is a local constant in both libs instead of importing `task-specs`' `ARCHIVED_LABEL`. | `task-specs` does not re-export it (`src/index.ts`), and the batch write set excludes that lib. Two documented constants beat editing another lane's public API. |
| 4 | The harvester guard runs **before** `taskVerdict`/`reconcileTaskEvents` and writes the marker with the reconciled count. | Prevent the `succeeded: false` reconcile and the failed grade at the source. The marker still snapshots the artifact digest, so withdrawing the mark (restore) changes `task.md`'s digest and re-harvests normally (test 3). |
| 5 | `skipped-retired` maps to outcome `not-completed`; the bulk run counts it only in `reasons`. | Retirement is not a verdict on the work. It must not inflate `harvested`, `failedTaskIds` or `pending`; `pending` stays for tasks whose completion is still unresolved. |
| 6 | `retired` outranks `hook-disabled` in the store. | Both create no run, but `retired` explains the suppression even when the hook is enabled; X1 asks for the mechanism to be recorded as `noRunReason`. Migration 0094 widens the CHECK. |
| 7 | `TaskEndObservation.retired` is optional. | Keeps every other `journalObservation` caller (close-out, RPC, startup baselines) compiling unchanged; `undefined` is the old behaviour. |
| 8 | Spec harnesses now execute `migration.run?.(db)` (skipping 0009). | The store/detector specs applied only `migration.sql`, so migration 0094's imperative CHECK rebuild was invisible; without it the `retired` insert would have failed the harness. 0009 (auto_vacuum) needs a file-backed DB and is unrelated. |

## Open items

- **Out-of-write-set exhaustive code:** none found. `TaskEndNoRunReason` /
  `TaskEndStoredNoRunReason` / `TASK_END_NO_RUN_REASONS` are referenced only in
  `libs/shared/src/lib/types/task-end-hook.types.ts` (the union and the
  `TASK_END_REASON_MESSAGES` map, which the shared lane already extended with
  `'retired'` at `:525-526`), `task-end-row.mapper.ts`, and
  `task-end-store.interface.ts`. No frontend map or switch keys off the stored
  reasons (`rg` over `apps/ptah-extension-webview/src` and `libs/frontend` found
  no `noRunReason`/`hook-disabled` reference).
- **Pre-existing detector failures:** the 9 environmental failures above belong
  to the detector suite independently of this batch and should be fixed (or
  quarantined) separately; CI on a normal Linux runner may not reproduce the
  git-worktree ones.
- **Cross-lane dependency:** the mark currently relies on label/relation
  derivation because `parseTaskFile` does not yet emit `archived`/
  `supersededBy`. Once the task-specs lane lands, the label check and the flag
  remain consistent (the check is an OR), so no follow-up flip is required.
- **Bulk preview count (X1.1)** calls `ITaskEndStore`/a preview API owned by the
  retirement-queue lane; this batch only implements the suppression it relies
  on. Not modified here.
