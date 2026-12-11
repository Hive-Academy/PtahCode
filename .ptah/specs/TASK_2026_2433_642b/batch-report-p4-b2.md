# Batch P4.B2 report (carrier model + doctor retirement rows + restore backend)

Status: COMPLETE

## Files changed

### Already done (prior lane, retained and re-verified)
- `libs/backend/task-specs/src/lib/task-frontmatter.ts` — added `superseded_by: z.string().nullish()` to `TaskFrontmatterSchema`, `ARCHIVED_LABEL` + `hasArchivedLabel`, and `parseTaskFile` lifting/validation (`invalid_relation` for non-segment, `dangling_relation` for self-reference or missing folder, derived `archived` boolean).
- `libs/backend/task-specs/src/lib/task-frontmatter.spec.ts` — tests for `superseded_by` lift/validation, case-insensitive `archived` label, absent keys on non-retired tasks, and `updateFrontmatter` add/remove preserving body.
- `libs/backend/task-specs/src/lib/task-index.store.ts` — wired `superseded_by` column (migration `0093`) into `RawTaskRow`, upsert statement, and `rowToSummary` (with derived `archived` from `labels`).
- `libs/backend/task-specs/src/lib/task-index.store.spec.ts` — added migration `93` to DDL and round-trip + restore-clear tests for `supersededBy` and `archived`.
- `libs/backend/task-specs/src/lib/task-doctor.service.ts` — added `supersededByWarnings` (`dangling_relation` for missing target or self-reference) and restricted `planCarrierRepairs` to `TASK_*` folders (#1698 review follow-up).

### Completed in this continuation lane
- `libs/shared/src/lib/types/rpc/rpc-tasks-hygiene.types.ts` — additive-only extension to `DoctorBatchEvidence` (coordinator-approved Option A) adding the three P4 retirement variants (`merged`, `superseded`, `artifacts`); no existing members changed.
- `libs/backend/task-specs/src/lib/task-doctor.service.spec.ts` — kept prior lane's `TASK_2026_706` / `TASK_*`-only tests and added 0e.5 (`dangling_relation` for missing/self `superseded_by`) and 0e.8/0e.10 (relations targeting an archived task raise no `dangling_*` finding) tests (coordinator-approved).
- `libs/backend/task-specs/src/lib/hygiene/task-hygiene-git.port.ts` — added `HygieneTrailerRecord` and `latestHygieneTrailer(mainRoot, taskId)` to `TaskHygieneGitPort` and `UnavailableTaskHygieneGitPort` (throws `HYGIENE_UNAVAILABLE`).
- `libs/backend/task-specs/src/lib/hygiene/task-hygiene-batch.service.ts` — added:
  - Retirement row planning in `plan()` from 0b `GitMergedEvidenceService` (strong `merged` on any non-terminal carrier → archive-only, `becomesTerminal: false`, status untouched; weak `merged` → cancel + archive, `becomesTerminal: true`), explicit later successor via `duplicates`/`relates_to` (`superseded`), and doctor `status_contradicted_by_artifacts` (`artifacts`), typed directly against `DoctorBatchEvidence` with no casts. Populates `commitsRead`, sets `defaultSelected: false` and `proposedText: null` on all retirement rows, orders by `ageDays` (age never retires), and skips already-archived/terminal/repaired tasks.
  - Retirement row application in `applyRow()` using `updateFrontmatter` + `writer.replaceCarrier(..., { notify: false })` (byte-preserving body, only `status`/`labels`/`superseded_by`/`updated` change, `changed-since-preview` guard, `Ptah-Hygiene: <taskId> <kind> from=<status>` trailers, `queueCap` enforced for `becomesTerminal` rows only).
  - `restore(workspaceRoot, taskId)` one-row hygiene branch batch: removes `archived` label (removing `labels` key when empty), clears `superseded_by`, rewrites `status` only when currently `cancelled` (using `git.latestHygieneTrailer`, falling back to `backlog` with `statusInferred: true` + `status_inferred: true` when null/invalid/cancelled), leaves non-`cancelled` status untouched, and commits with `Ptah-Hygiene: <taskId> restore from=<status>`.
- `libs/backend/task-specs/src/lib/hygiene/task-hygiene-batch.service.spec.ts` — added retirement planning/apply/queue-cap tests and `restore` tests.
- `libs/backend/rpc-handlers/src/lib/handlers/tasks-hygiene-rpc.handlers.ts` — added `'tasks:hygieneRestore'` to `METHODS` and registered handler with `TasksHygieneRestoreParamsSchema`, open-root authorization, and `hygiene.restore` wire mapping.
- `libs/backend/rpc-handlers/src/lib/handlers/tasks-hygiene-rpc.handlers.spec.ts` — updated method count check to 5 and added `tasks:hygieneRestore` success, typed failure, invalid-params, and unauthorized-root tests.
- `apps/ptah-electron/src/di/task-hygiene-git.adapter.ts` — added `parseHygieneTrailer` and `latestHygieneTrailer(mainRoot, taskId)` using `git log -1 --fixed-strings --grep=Ptah-Hygiene: <taskId>  --format=%H%n%B <baseSha>` (argument array, validates `taskId`, parses trailer paragraph with squash-merge fallback, returns `null` on no match).
- `apps/ptah-electron/src/di/task-hygiene-git.adapter.spec.ts` — added `parseHygieneTrailer` unit test, mocked `latestHygieneTrailer` tests (match, no match, prose-only, invalid `taskId`), and a real temporary git repository test under `os.tmpdir()`.

## Acceptance → test names

| Acceptance | Coverage / Test names |
|---|---|
| 0e.1 (candidates from 0b merged, `status_contradicted_by_artifacts`, explicit later successor; age orders only) | `task-hygiene-batch.service.spec.ts`: `plans strong-merged in_review as archive-only, weak-merged/superseded/artifacts as cancel+archive, all defaultSelected: false` |
| 0e.2 (reason, evidence, proposed `superseded_by` target) | `task-hygiene-batch.service.spec.ts`: `plans strong-merged in_review as archive-only, weak-merged/superseded/artifacts as cancel+archive, all defaultSelected: false` |
| 0e.3 (no carrier changes without confirmation; per-batch with per-item deselection) | `task-hygiene-batch.service.spec.ts`: `plans strong-merged in_review as archive-only, weak-merged/superseded/artifacts as cancel+archive, all defaultSelected: false` |
| 0e.4 (`status: cancelled`, optional `superseded_by`, `archived` label; only `updated` + changed keys modified; body untouched) | `task-frontmatter.spec.ts`: `0e.4/0e.7: a retired carrier is a task (never excluded) with supersededBy and archived`, `updateFrontmatter can add and later remove superseded_by without touching the body`; `task-hygiene-batch.service.spec.ts`: `plans strong-merged in_review as archive-only...` |
| 0e.5 (missing/self `superseded_by` → `dangling_relation`) | `task-frontmatter.spec.ts`: `0e.5: superseded_by naming a missing folder is dangling_relation and is kept`, `a self-reference is dangling_relation even without a directory view`; `task-doctor.service.spec.ts`: `0e.5: reports dangling_relation when superseded_by targets a missing task or itself` |
| 0e.7 (archived stays in `.ptah/specs/<ID>/`, never excluded) | `task-frontmatter.spec.ts`: `0e.4/0e.7: a retired carrier is a task (never excluded) with supersededBy and archived`; `task-index.store.spec.ts`: `round-trips superseded_by and the derived archived flag (0e, migration 0093)` |
| 0e.8 (relations targeting archived tasks stay non-dangling) | `task-doctor.service.spec.ts`: `0e.8/0e.10: relations pointing at an archived task never raise any dangling_* finding` |
| 0e.9 (per-task restore: removes `archived`, clears `superseded_by`, restores `cancelled` from trailer else `backlog` inferred, leaves non-`cancelled` unchanged) | `task-hygiene-batch.service.spec.ts`: `cancelled + valid trailer restores prior status, removes archived and clears superseded_by`, `cancelled without trailer (or with invalid fromStatus) restores to backlog with statusInferred: true`, `non-cancelled archived carrier (e.g. in_review) removes archived label and leaves status unchanged`, `aborts the prepared worktree when task is missing or not retired`; `tasks-hygiene-rpc.handlers.spec.ts`: `tasks:hygieneRestore forwards taskId and maps success and typed failure (0e.9)`; `task-hygiene-git.adapter.spec.ts`: `parses the matching task trailer from git log output`, `returns null when no commit matches or the matched text is not a trailer`, `returns null without running git for an invalid taskId`, `reads the newest matching trailer from a real temp git repository` |
| 0e.10 (no folder deleted or moved) | `task-hygiene-batch.service.spec.ts`: asserts `fs.delete` and `fs.rename` are never called and open checkout snapshot is unchanged; `task-doctor.service.spec.ts`: `0e.8/0e.10: relations pointing at an archived task never raise any dangling_* finding` |
| 0e.11 (opt-in retirement rows; strong-merged archive-only; `defaultSelected: false`; `queueCap` / X1.2) | `task-hygiene-batch.service.spec.ts`: `plans strong-merged in_review as archive-only...`, `caps terminal retirements under queueCap while allowing archive-only strong-merged rows through (X1.2, R1)` |

## Verification (command + counts)

All commands run in `C:\projects\PtahCode\.claude-worktrees\task-retirement-queue` with `NODE_OPTIONS=--max-old-space-size=6144`:

1. `npx jest --config libs/backend/task-specs/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/task-specs/src/lib/task-frontmatter.spec.ts libs/backend/task-specs/src/lib/task-index.store.spec.ts libs/backend/task-specs/src/lib/task-doctor.service.spec.ts libs/backend/task-specs/src/lib/hygiene/task-hygiene-batch.service.spec.ts`
   - Result: **PASS** — 4 passed / 4 suites, **220 passed / 220 tests**.
2. `npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/handlers/tasks-hygiene-rpc.handlers.spec.ts`
   - Result: **PASS** — 1 passed / 1 suite, **9 passed / 9 tests**.
3. `npx jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/di/task-hygiene-git.adapter.spec.ts`
   - Result: **PASS** — 1 passed / 1 suite, **28 passed / 28 tests** (includes real temp git repo test).
   - Note: checked `libs/shared` via `ptah_search_files` (`libs/shared/**/*hygiene*`); no Jest spec exists for `rpc-tasks-hygiene.types.ts`.
4. `npx tsc --noEmit --project libs/shared/tsconfig.lib.json`
   - Result: **PASS** (exit 0, 0 errors).
5. `npx tsc --noEmit --project libs/backend/task-specs/tsconfig.lib.json`
   - Result: **PASS** (exit 0, 0 errors).
6. `npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.lib.json`
   - Result: **PASS** (exit 0, 0 errors).
7. `npx tsc --noEmit --project apps/ptah-electron/tsconfig.app.json`
   - Result: **PASS** (exit 0, 0 errors).
8. `npx eslint <all 14 P4.B2 changed files including rpc-tasks-hygiene.types.ts>`
   - Result: **PASS** — 0 errors, 3 warnings (`max-lines` on `task-hygiene-batch.service.ts` [958] and `task-doctor.service.ts` [903]; pre-existing `no-useless-assignment` on `task-frontmatter.ts:652`).
   - Note: `ptah_get_diagnostics` returned unavailable (exceeded 1024 MB cap across the projects), so full project `tsc --noEmit` was run for all 4 projects instead.

## Decisions

| Decision | Options | Evidence | Reversible |
|---|---|---|---|
| Widen `DoctorBatchEvidence` additively in `libs/shared/src/lib/types/rpc/rpc-tasks-hygiene.types.ts` with `merged`, `superseded`, and `artifacts` variants (Option A) | Local cast / additive edit to `rpc-tasks-hygiene.types.ts` | Coordinator approved Option A via message `00b14d43-5e97-4b7d-aff1-73751abc4985`; P4.B1 had left only `'carrier-defects' \| 'adoption'`. No existing members changed; `libs/frontend` intentionally untouched (narrowing deferred to P4.B4). | yes |
| Add 0e.5 (`dangling_relation` on `superseded_by`) and 0e.8/0e.10 (relations to archived tasks not dangling) unit tests to `task-doctor.service.spec.ts` | Leave untested at doctor layer / add doctor tests | Coordinator approved adding both tests via message `00b14d43-5e97-4b7d-aff1-73751abc4985` to pin `supersededByWarnings` and archived target reachability in `TaskDoctorService.plan()`. | yes |
| Write retirement and restore mutations via `updateFrontmatter` + `writer.replaceCarrier(..., { notify: false })` | Edit `TaskWriterService.updateMetadata` / use `updateFrontmatter` + `replaceCarrier` | `task-writer.service.ts` is outside P4.B2 write set; `replaceCarrier` already enforces byte-identical `expectedRaw` conflict detection (`TASK_CONFLICT`), `parseTaskFile` validation, mutation serialization, and `{ notify: false }`; `task-frontmatter.spec.ts` already pinned `updateFrontmatter` with `superseded_by`. | yes |
| Inject `GitMergedEvidenceService` optionally via `TASK_SPECS_TOKENS.GIT_MERGED_EVIDENCE` (`isOptional: true`, default `null`) | Required constructor param / optional injected param | `GIT_MERGED_EVIDENCE` is already registered in `libs/backend/task-specs/src/lib/di/register.ts:154`; making it optional preserves direct test constructors and degrades cleanly with a logged warning if git history read fails. | yes |
| Write `Ptah-Hygiene: <taskId> restore from=<status>` on restore commits and treat `fromStatus === 'cancelled'` as unusable in `restore()` | No trailer on restore / `restore` trailer + skip `'cancelled'` as target | Allows `verifyBatch` (`undo`/`diff`) to recognize restore branches as host-made hygiene commits while preventing a prior `restore from=cancelled` trailer from restoring a re-cancelled task back to `'cancelled'`. | yes |
| Match `latestHygieneTrailer` with `--fixed-strings --grep=Ptah-Hygiene: <taskId> ` (trailing space) and parse trailers with squash-merge fallback | Regex `--grep` / `--fixed-strings` with trailing space | Prevents prefix collision (`TASK_2026_1` vs `TASK_2026_10`), avoids regex injection, and still finds trailers even when a squash-merged commit appends another paragraph after the trailer block. | yes |

## knownFolders check

Verified `libs/backend/task-specs/src/lib/task-scanner.service.ts:112-118` (`scanFolders`) and `:173-185,304` (`scan` / `scanFolder`):
- `knownFolders` is collected from all non-dot directories under `.ptah/specs/` before parsing and passed to `parseTaskFile(folderName, raw, { knownFolders })`.
- `parseTaskFile` (`libs/backend/task-specs/src/lib/task-frontmatter.ts:524-550`) already validates `superseded_by` with `isSinglePathSegment` (same guard as `parent`/`depends_on`/`duplicates`/`relates_to`) and against `knownFolders`.
- Archived tasks remain in place under `.ptah/specs/<ID>/` with a valid carrier (0e.7, 0e.10), so they stay in `knownFolders` and in the scanned `tasks` list passed to `mergeCrossFileIssues`.
- **Result**: Plan assumption confirmed — `task-scanner.service.ts` (`knownFolders` and `TaskIdRef`/segment guard) needs **no change**.

## Open items

1. **Frontend narrowing for P4.B4 (`libs/frontend/tasks-ui/src/lib/components/task-doctor-batch-dialog.component.ts:334`)**: `evidenceText()` currently assumes any `row.evidence` whose `kind !== 'carrier-defects'` is `'adoption'` and reads `evidence.inferredStatus` / `evidence.inferredFrom`. Now that `DoctorBatchEvidence` includes `'merged'`, `'superseded'`, and `'artifacts'`, P4.B4 must narrow on `evidence.kind === 'adoption'` and render the three retirement evidence variants there (intentionally not edited in P4.B2 per coordinator directive).
2. **`max-lines` lint warning**: `task-hygiene-batch.service.ts` is 958 lines (pre-existing file was 660 lines; ESLint `max-lines` warning at 700, 0 errors). Extracting retirement candidate helpers into a sibling helper file under `libs/backend/task-specs/src/lib/hygiene/` is a clean optional follow-up once file-creation scope allows it.
