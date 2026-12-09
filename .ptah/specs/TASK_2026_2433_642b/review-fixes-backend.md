# Backend Review Fixes — Phase P4 Task Retirement Queue

Status: COMPLETE

Addresses findings 2–8 from `.ptah/specs/TASK_2026_2433_642b/code-logic-review.md` (finding 1 is deferred to the renderer batch; `libs/frontend` untouched).

## Finding Fixes

### Finding 2 (Serious): Re-verify successor and relation at apply time
- **Changes**:
  - `libs/backend/task-specs/src/lib/hygiene/task-hygiene-batch.service.ts:90` — added `supersededRelation?: 'duplicates' | 'relates_to'` to `RetireProposal` (populated during planning at `:417`).
  - `libs/backend/task-specs/src/lib/hygiene/task-hygiene-batch.service.ts:923-937,985-1012` — added `verifySuccessorOnBase()` and invoked it inside `applyRow()` before writing any `superseded_by` cancellation. Reads the successor's `task.md` from the prepared base worktree, parses it, confirms it is readable, non-cancelled, non-archived, later than the candidate, and still carries the planned `duplicates` or `relates_to` relation. On mismatch, skips the row with `reason: 'changed-since-preview'` and `message: 'Evidence changed on the base branch; refresh the preview.'` without modifying the carrier.
- **Tests**:
  - `libs/backend/task-specs/src/lib/hygiene/task-hygiene-batch.service.spec.ts` — `re-verifies successor and qualifying relation on the prepared base before cancelling (Finding 2)` (covers successor missing on prepared base and successor present with qualifying relation removed).
- **Counts**: `libs/backend/task-specs` focused run: 4 suites passed, 363 tests passed.

### Finding 3 (Serious): Pin trailer lookup to prepared base SHA
- **Changes**:
  - `libs/backend/task-specs/src/lib/hygiene/task-hygiene-git.port.ts:138-142,191-197` — updated `TaskHygieneGitPort.latestHygieneTrailer(mainRoot, taskId, baseSha)` and `UnavailableTaskHygieneGitPort.latestHygieneTrailer(_mainRoot, _taskId, _baseSha)` to accept `baseSha: string`.
  - `libs/backend/task-specs/src/lib/hygiene/task-hygiene-batch.service.ts:746` — passed `prepared.baseSha` into `this.git.latestHygieneTrailer(prepared.mainRoot, taskId, prepared.baseSha)`.
  - `apps/ptah-electron/src/di/task-hygiene-git.adapter.ts:266-282` — accepted `baseSha`, validated against `SHA_RE` (returning `null` without calling git on invalid/non-SHA refs), removed `resolveBaseRef(mainRoot)` lookup, and passed `baseSha` directly to `git log`.
- **Tests**:
  - `libs/backend/task-specs/src/lib/hygiene/task-hygiene-batch.service.spec.ts` — asserts `port.latestHygieneTrailer` receives `(OPEN, taskId, prepared.baseSha)` in restore specs.
  - `apps/ptah-electron/src/di/task-hygiene-git.adapter.spec.ts` — `parses the matching retirement trailer from the pinned baseSha without re-resolving base ref`, `returns null without running git for an invalid taskId or non-SHA baseSha`, and temp-repo test `searches past incidental grep hits and honours baseSha pinning, squash suffix, and restore boundaries in a real temp git repo` (verifies a newer restore + second retirement on moving `main` is ignored when pinned to an earlier `baseSha`).
- **Counts**: `apps/ptah-electron` focused run: 2 suites passed, 33 tests passed; `libs/backend/task-specs`: 4 suites passed, 363 tests passed.

### Finding 4 (Moderate): Strict trailer parsing and bounded history scan
- **Changes**:
  - `apps/ptah-electron/src/di/task-hygiene-git.adapter.ts:55-70,119-184` — exported `RETIREMENT_TRAILER_KINDS` (`merged`, `superseded`, `artifacts`); tightened `parseHygieneMessage()` so only genuine trailing git trailer blocks are extracted (rejecting subject-only and prose-mixed/prose-followed blocks) while stripping trailing squash-merge / cherry-pick suffix paragraphs (`Co-authored-by:`, `Signed-off-by:`, `Reviewed-by:`, `Acked-by:`, `Tested-by:`, `Reported-by:`, `Helped-by:`, `Change-Id:`, `(cherry picked from commit <sha>)`); tightened `parseHygieneTrailer()` to accept only well-formed retirement kinds with valid `taskId` and `fromStatus`.
  - `apps/ptah-electron/src/di/task-hygiene-git.adapter.ts:272-322` — replaced `git log -1` with NUL-delimited bounded scan `git log -z -n 50` and removed the arbitrary-body prose fallback; scans past incidental prose grep hits and non-retirement `repair`/`adopt` trailers, stops and returns `null` at a `restore` boundary or malformed trailer for `taskId` in the final trailer block so restore infers `backlog`.
- **Tests**:
  - `apps/ptah-electron/src/di/task-hygiene-git.adapter.spec.ts` — `parses helpers` (squash suffix acceptance, prose rejection, permitted vs rejected kinds), `returns null when no commit matches, trailer is malformed, or text is only in prose`, and real temp-repo test covering squash-merged `Co-authored-by:` suffix, newer incidental prose hit skipped to find older retirement, and `restore` boundary returning `null`.
- **Counts**: `apps/ptah-electron` focused run: 2 suites passed, 33 tests passed.

### Finding 5 (Moderate): Canonical `labelKey` matching for archived label
- **Changes**:
  - `libs/backend/task-specs/src/lib/task-frontmatter.ts:20,86-88` — reused `labelKey` from `@ptah-extension/shared` inside `hasArchivedLabel()` (`labelKey(label) === ARCHIVED_LABEL`), aligning parsing (`parseTaskFile`), index store (`SqliteTaskIndexStore.rowToSummary`), planning (`task.archived`), suppression, and restore with `task-end-transition-detector.ts` and `spec-extractor.ts`.
  - `libs/backend/task-specs/src/lib/hygiene/task-hygiene-batch.service.ts:35,760` — replaced `l.toLowerCase() !== ARCHIVED_LABEL` with `labelKey(l) !== ARCHIVED_LABEL` in `restore()`.
- **Tests**:
  - `libs/backend/task-specs/src/lib/task-frontmatter.spec.ts` — `matches the archive label case- and whitespace-insensitively via labelKey` (`Archived`, `ARCHIVED`, `archived `, `  Archived  `).
  - `libs/backend/task-specs/src/lib/hygiene/task-hygiene-batch.service.spec.ts` — `skips carriers with "archived " or "ARCHIVED" during planning and never duplicates the archive label (Finding 5)` and `recognizes and strips trimmed/upper-case archived labels ("archived ", "ARCHIVED") while keeping other labels`.
- **Counts**: `libs/backend/task-specs` focused run: 4 suites passed, 363 tests passed.

### Finding 6 (Moderate, data loss): Preserve unrelated labels and skip malformed raw labels
- **Changes**:
  - `libs/backend/task-specs/src/lib/task-frontmatter.ts:90-136` — added `readRawFrontmatterLabels(raw)` to inspect the raw YAML `labels` field directly without degrading malformed data to `[]`, preserving valid entries verbatim and returning `{ ok: false, reason }` for non-array or non-string entries (keeping `parseTaskFile`'s board-inclusion contract intact).
  - `libs/backend/task-specs/src/lib/hygiene/task-hygiene-batch.service.ts:731-775,914-942` — removed `labels` from `RetireProposal`; both `applyRow()` (retirement) and `restore()` now read raw labels via `readRawFrontmatterLabels()`. Malformed label data causes `applyRow()` to skip the carrier with `reason: 'invalid-labels'` and a visible reason (no rewrite) and causes `restore()` to abort the prepared worktree with a visible `SCAN_FAILED` error (no rewrite). On restore, `labels` is only modified/removed when an archived label was actually present, and is never removed while unrelated labels remain.
- **Tests**:
  - `libs/backend/task-specs/src/lib/task-frontmatter.spec.ts` — `readRawFrontmatterLabels preserves valid labels verbatim and rejects malformed label data`.
  - `libs/backend/task-specs/src/lib/hygiene/task-hygiene-batch.service.spec.ts` — `skips retirement with a visible reason when raw labels contain non-string entries instead of erasing them (Finding 6)`, `refuses to rewrite a carrier with malformed labels during restore and aborts the worktree`, and `preserves unrelated labels on restore when only superseded_by was set`.
- **Counts**: `libs/backend/task-specs` focused run: 4 suites passed, 363 tests passed.

### Finding 7 (Moderate): Path-scoped hygiene git commit
- **Changes**:
  - `apps/ptah-electron/src/di/task-hygiene-git.adapter.ts:373-378` — changed `git commit -m <message>` to `git commit --only -m <message> -- ...paths`, scoping the commit strictly to the intended `.ptah/specs/` carrier paths so unrelated staged files in the worktree index are never included.
- **Tests**:
  - `apps/ptah-electron/src/di/task-hygiene-git.adapter.spec.ts` — updated commit args assertion to `['commit', '--only', '-m', 'msg', '--', '.ptah/specs/TASK_2026_1/task.md']`.
  - `apps/ptah-electron/src/di/task-hygiene-git.adapter.integration.spec.ts` — `commits only the requested carrier paths even when an unrelated file is staged in the worktree (Finding 7)` (stages `unrelated.txt`, modifies one carrier and adopts a new carrier, verifies `diff-tree` contains only the two carriers and `unrelated.txt` remains staged).
- **Counts**: `apps/ptah-electron` focused run: 2 suites passed, 33 tests passed.

### Finding 8 (Minor): Atomic `PRAGMA user_version = 94` inside migration transaction
- **Changes**:
  - `libs/backend/persistence-sqlite/src/lib/migrations/0094_task_end_retired_reason.ts:100` — added `db.exec('PRAGMA user_version = 94');` inside the `BEGIN IMMEDIATE` transaction right after the `schema_migrations` insert and before `COMMIT`. `migration-runner.ts` left unchanged.
- **Tests**:
  - `libs/backend/persistence-sqlite/src/lib/migrations/0094_task_end_retired_reason.spec.ts` — asserts `PRAGMA user_version` equals `94` immediately after `run(asSqlite(db))` completes, and stays `93` after mid-body rollback.
  - Verified against `migration-runner.spec.ts` (including `FakeSqliteDatabase`) and `sqlite-connection.service.spec.ts`.
- **Counts**: `libs/backend/persistence-sqlite` focused run: 3 suites passed, 81 tests passed.

## Verification

All checks run with `NODE_OPTIONS=--max-old-space-size=6144`, one heavy check at a time, inside `C:\projects\PtahCode\.claude-worktrees\task-retirement-queue`:

1. **Jest — `libs/backend/task-specs`** (`task-frontmatter.spec.ts`, `task-hygiene-batch.service.spec.ts`, `task-index.store.spec.ts`, `contract.guard.spec.ts`):
   - **PASS** — 4 suites passed, 363 tests passed.
2. **Jest — `apps/ptah-electron`** (`task-hygiene-git.adapter.spec.ts`, `task-hygiene-git.adapter.integration.spec.ts`):
   - **PASS** — 2 suites passed, 33 tests passed.
3. **Jest — `libs/backend/persistence-sqlite`** (`0094_task_end_retired_reason.spec.ts`, `migration-runner.spec.ts`, `sqlite-connection.service.spec.ts`):
   - **PASS** — 3 suites passed, 81 tests passed.
4. **TypeScript (`tsc --noEmit`)**:
   - `libs/backend/task-specs/tsconfig.lib.json` — **PASS** (0 errors).
   - `libs/backend/task-specs/tsconfig.spec.json` — **PASS** (0 errors).
   - `libs/backend/persistence-sqlite/tsconfig.lib.json` — **PASS** (0 errors).
   - `apps/ptah-electron/tsconfig.app.json` — **PASS** (0 errors).
5. **ESLint** (`npx eslint` across all 10 changed files):
   - **PASS** — 0 errors, 2 pre-existing warnings (`max-lines` on `task-hygiene-batch.service.ts` [1020]; `no-useless-assignment` on `task-frontmatter.ts:701`).
6. **`ptah_get_diagnostics`** (10 changed files):
   - Returned `unavailable` (exceeded 1024 MB cap across the 3 projects); covered by the 4 `tsc --noEmit` runs above.

## Decisions

| Decision | Options | Evidence | Reversible |
| --- | --- | --- | --- |
| Keep `parseTaskFile` board-inclusion contract (`labels: []` + `invalid_labels` warning) and add `readRawFrontmatterLabels()` for mutating paths | Mutate `parseTaskFile` to return mixed/raw labels vs. keep `parseTaskFile` typed `string[]` and add a raw reader | `contract.guard.spec.ts:863` explicitly asserts `task.labels === []` on malformed labels; `readRawFrontmatterLabels()` protects both `applyRow` and `restore` from data loss without breaking board parsing. | yes |
| Use existing `changed-since-preview` skip reason with explicit message `"Evidence changed on the base branch; refresh the preview."` for Finding 2 | Add new `DoctorBatchSkipReason` in `libs/shared` vs. reuse `changed-since-preview` | `libs/shared` is outside the write set; `DoctorBatchItemOutcome.reason` is `string`, and `task-doctor-batch-dialog.component.html:308` renders `item.message ?? item.reason`. | yes |
| Stop `latestHygieneTrailer` at a `restore` trailer boundary (returning `null`), while scanning past incidental prose hits and `repair`/`adopt` trailers | Return `restore` trailer / skip `restore` to older retirement / stop at `restore` and return `null` | `batch-report-p4-b2.md:74` documents that a prior `restore` ends the previous retirement episode so a subsequent un-trailered cancellation must infer `backlog` rather than reusing an older episode's status. | yes |
| Use `git commit --only -m <message> -- <paths>` after `git add -- <paths>` | `git commit -- <paths>` vs. `git commit --only -m <message> -- <paths>` vs. temporary `GIT_INDEX_FILE` | `--only` explicitly enforces path-scoped commit semantics (preventing unrelated staged files from being committed), supports both modified and newly added carriers after `git add`, preserves git hooks, and is verified by the temp-repo integration test. | yes |

## Open Items

- **Finding 1 (Blocking, renderer)**: `libs/frontend/tasks-ui/src/lib/components/task-doctor-batch-dialog.component.ts:334` — intentionally untouched per task scope; handled by the later renderer batch.
- **Pre-existing lint warnings**: `max-lines` on `task-hygiene-batch.service.ts` (1020 lines vs 700 limit) and `no-useless-assignment` on `task-frontmatter.ts:701` (pre-existing).
- **Note on `task-end-hook` / `skill-synthesis`**: Neither project imports `hasArchivedLabel` from `task-specs` — both already use `labelKey` from `@ptah-extension/shared`, so no changes or re-runs were needed there.
