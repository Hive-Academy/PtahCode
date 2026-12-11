# Batch report — P5b.B1 + P5b.B2 (TASK_2026_2432_0585, program TASK_2026_2412_64ac)

Status: both batches implemented, focused verification green. No git commands run.

## Files changed

| Batch | File | Change |
|---|---|---|
| B1 | `libs/backend/task-specs/src/lib/sibling-task-reader.ts` | NEW `SiblingTaskReader.read(openRoot, openTasks, openExcludedFolders?)` → `{ tasks, siblings }`. Uses `ITaskFolderVisibility.describeWorktrees(openRoot)` (cached, TTL), skips `chore/task-hygiene-` branches (`HYGIENE_BRANCH_PREFIX`, PI-5), reads + `parseTaskFile`s sibling-only carriers with bounded concurrency 8, skips unreadable/unparseable silently (debug log), attaches `siblingCopies` to open rows. Never touches the index. |
| B1 | `libs/backend/task-specs/src/lib/sibling-task-reader.spec.ts` | NEW, 10 tests. |
| B1 | `libs/backend/task-specs/src/lib/di/tokens.ts` | `TASK_SPECS_TOKENS.SIBLING_TASK_READER`. |
| B1 | `libs/backend/task-specs/src/lib/di/register.ts` | `registerSingleton(SIBLING_TASK_READER, SiblingTaskReader)`. |
| B1 | `libs/backend/task-specs/src/index.ts` | export `SiblingTaskReader`, `SiblingBoardView`. |
| B1 | `libs/shared/src/lib/types/task-spec.types.ts` | NEW `TaskWorktreeRef { path; branch: string \| null }`; `TaskSpecSummary.worktree?`, `siblingCopies?`. |
| B1 | `libs/shared/src/lib/types/rpc/rpc-tasks.types.ts` | `TasksBoardResult.siblings?: TaskSpecSummary[]` (see Decisions). |
| B2 | `libs/backend/rpc-handlers/src/lib/handlers/tasks-rpc.handlers.ts` | Trailing optional dep `SIBLING_TASK_READER`. `tasks:board` returns `siblings` and columns from the reader's annotated open rows (reader failure → `siblings: []`, warn). `tasks:updateStatus` / `tasks:updateMetadata` go through `resolveTaskRoot`; sibling scope → `writer.updateMetadata(root, id, …, { deferNotify: true[, expectLabels] })`, no `ensureStarted`, then `describeWorktrees(openRoot, { refresh: true })` and `tasks:changed` broadcast `{ workspaceRoot: openRoot, reason: 'write', folderNames: [] }`; returned task carries `worktree`. Status path maps `INVALID_PARAMS` → `WRITE_FAILED` like `TaskWriterService.updateStatus`. Open scope unchanged. `findSiblingWorktree` now REFUSES a matching hygiene worktree (closes the nested-hygiene gap the plan assigns to P5b). `TaskRootAdmission` gains `branch?`. |
| B2 | `libs/backend/rpc-handlers/src/lib/handlers/tasks-rpc.handlers.spec.ts` | Appended describe block "sibling board rows and writes routed to the owning worktree" (15 tests); `SiblingTaskReader` type import. |

## Acceptance

| Criterion | Test(s) |
|---|---|
| 0f.1 sibling-only row with path + branch | reader: `0f.1: a folder only a sibling holds becomes a row…`; handler: `0f.1/0f.2: returns the reader's sibling rows and the open rows with siblingCopies` |
| 0f.2 one open row + sibling-copy indicator | reader: `0f.2: an id the open root also holds stays one open row with siblingCopies`, `a folder in several siblings is one row owned by the first that parses…`, `a folder the open root holds but could not parse gets no sibling row`; handler: same 0f.1/0f.2 test |
| 0f.3 writes act on the sibling folder | handler: `updateStatus on a sibling writes there with deferNotify, refreshes and broadcasts for the open root`, `updateStatus maps a sibling INVALID_PARAMS to WRITE_FAILED…`, `…passes other sibling write failures through unchanged`, `updateMetadata on a sibling keeps expectLabels…`, `…without expectLabels passes only deferNotify`, `writes for the open root keep the indexed path…`, `refuses a write to a subdirectory of the sibling / an unregistered directory`, `refuses a task-hygiene worktree nested inside the open folder` |
| 0f.4 reflect change within TTL | reader: `0f.4: each read parses the sibling carrier fresh…` (carrier re-read every board load; folder list from port cache, TTL 60 s; writes force `refresh: true`) |
| 0f.5 removed worktree disappears, no errors | reader: `0f.5: a removed worktree, a missing carrier or an unparseable one contributes nothing`, `0f.5: a worktree that disappears from the git list…`, `returns no siblings… when git cannot list worktrees` |
| 0f.6 siblings never in index | handler: `0f.6: sibling rows never reach the index; only the open root is started and listed`; structural: reader has no index dependency, sibling writes use `deferNotify` and skip `ensureStarted` |
| PI-5 hygiene exclusion | reader: `PI-5: worktrees on a chore/task-hygiene- branch contribute no rows and no copies` |
| Concurrency 8 | reader: `reads at most eight sibling carriers at once and keeps the listed order` |

## Verification

| Command | Result |
|---|---|
| `npx jest --config libs/backend/task-specs/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/task-specs/src/lib/sibling-task-reader.spec.ts` | PASS 10/10 (first run 1 fail: test used invalid status `review`; fixed to `in_review`) |
| `npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/handlers/tasks-rpc.handlers.spec.ts` | PASS 322/322 (existing + 15 new) |
| `npx tsc --noEmit --project libs/backend/task-specs/tsconfig.lib.json` | exit 0 |
| `npx tsc --noEmit --project libs/shared/tsconfig.lib.json` | exit 0 |
| `npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.lib.json` | first run OOM (default heap); rerun with `NODE_OPTIONS=--max-old-space-size=6144` exit 0 |
| `npx eslint <9 changed files>` | 0 errors, 1 warning: pre-existing `max-lines` on `tasks-rpc.handlers.ts` (file was already over 700 lines; now 1192 counted) |

## Decisions

| Decision | Options | Evidence | Reversible |
|---|---|---|---|
| `TasksBoardResult.siblings` is optional (`siblings?`); host always sends it | required / optional | Required breaks frontend spec fixtures that build `TasksBoardResult` (`tasks-store.service.spec.ts:70-72`, `task-views.service.spec.ts:76`), outside this write set (P5b.B4); `excludedCount` doc already designs for older-host payloads | yes |
| PI-3: routed status write = `updateMetadata(root,id,{status},{deferNotify:true})` + `INVALID_PARAMS→WRITE_FAILED` | per context.md decision 1 | `task-writer.service.ts:1186-1212` | yes |
| Sibling scope is decided by `resolveTaskRoot` (P5a), no new resolver | reuse / new | plan Comp 16 §"Two resolvers" | yes |
| Nested hygiene worktree is refused (throws `UNAUTHORIZED_WORKSPACE`) in `findSiblingWorktree` instead of skipped | skip (old) / refuse | plan :717-719 "P5b must refuse it explicitly before the fallback", :724-725; also affects the five reads (same refusal the plan states) | yes |
| A sibling-only id held by several worktrees → one row owned by the first worktree (git order) whose carrier parses; the others become that row's `siblingCopies` | one row per worktree / one row + copies | 0f.2 "one row" spirit; avoids duplicate ids in the board | yes |
| Open-root folders that were excluded (unparseable) still count as "present", so no sibling row duplicates them | count / ignore | the open root does hold the folder; exclusions drawer already lists it | yes |
| Folder ids compared case-folded across worktrees | exact / folded | `dedupeTaskIds` rule in `tasks-rpc.handlers.ts` (Windows primary) | yes |
| Sibling write result task carries `worktree: { path, branch }` (`TaskRootAdmission.branch?` added) | bare task / annotated | lets the renderer keep the row's sibling identity until the board refetch | yes |
| Board refresh after a sibling write runs only on success | always / success only | nothing changed on failure | yes |

## Open items

- P5b.B4 (renderer, out of scope): consume `siblings`/`siblingCopies`/`worktree`, pass `workspaceRoot: row.worktree.path` for sibling-row actions, skip sibling rows in bulk actions; frontend fixtures may add `siblings: []` once desired.
- Plan :754 "Store spec (P5b): sibling row status change sends the worktree root" belongs to B4.
- `tasks-rpc.handlers.ts` keeps growing past the 700-line `max-lines` warn ceiling (pre-existing); a split is a separate refactor.
- `tsc` for `rpc-handlers` needs a larger Node heap on this machine.
