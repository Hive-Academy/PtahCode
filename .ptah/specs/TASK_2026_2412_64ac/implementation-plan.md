# Implementation Plan - TASK_2026_2412_64ac

Phase 0 of the task-sources roadmap, split into P1-P5 (P6/K1 is done in PR #1692 and is excluded).
Contract level: types, ports, tokens, RPC methods, data flow, tests and acceptance mapping. The team-leader
owns batches. All paths are relative to the worktree root
`C:\projects\PtahCode\.claude-worktrees\task-staleness-phase0`.

## Revision 1 changelog (Gate 2 REVISE, `implementation-plan-review.md`)

Each finding was re-checked against source in this worktree; verdicts are in `decisions.md` rows 19-38.

| Finding | Verdict | Change in this plan |
|---|---|---|
| F1 `session:list` missed | CONFIRMED | New shared `TaskLinkResolver` (task-specs) used by `session-rpc.handlers.ts` `findMissingTaskIds` AND `session-organization-rpc.handlers.ts` `withMissingTasks` (Comp 18, D16). |
| F2 D10 over-broad, `ensureStarted` leak | CONFIRMED | `resolveRoot` kept for workspace/bulk/destructive methods; new `resolveTaskRoot` only for 7 per-task methods; sibling scope is index-free (no `ensureStarted`, writer `notify:false`, overlay probe guarded — moved to a single gate in `notifyStatusOverlayChanged` in Revision 2, N1) (Comp 16, D17, D18). |
| F3 `no_run_reason` CHECK + FK | CONFIRMED | Migration `0091` mandatory, `run()` path, 12-step rebuild with FK off (Comp 13, D19). |
| F4 `discard` guards + contract split | CONFIRMED | Port split into `abortPrepared` / `discardCommitted`; full guard list; removal via `removeManagedWorktree(force:false)`; branch deleted by compare-and-delete `update-ref -d` (Comp 7, D6 revised). |
| F5 registration sites | PARTIAL | `RPC_HANDLER_MANIFEST` + both `rpc.types.ts` sites added to every PR that adds a method. `host-source-registry.baseline.ts` rejected: its contract spec only checks host-source-shaped names and the file requires a TASK_2026_610 Gate 2 exception to change (D20). |
| F6 reversion storm + overlay storm | CONFIRMED | Journal raw carrier (D4 kept); reversion suppressed for close-out-merged tasks; new index change reason `'overlay'` with task IDs, ignored by the detector (Comp 5, D4 revised, D21). |
| F7 ID case | CONFIRMED | `byTask` keyed upper-case, read only through `evidenceForTask()`; mixed-case vector (Comp 4). |
| F8 sweep reads effective status | CONFIRMED | `task-sweep.service.ts` required in P2: skip rows with `mergedEvidence` (Comp 5). |
| F9 merged in_progress/in_review + restore | CONFIRMED | Archive-only opt-in rows for `in_progress`/`in_review`; restore never rewrites a non-`cancelled` status (Comp 12). |
| F10 filter fast path | CONFIRMED | `isTaskFilterActive` + `filterTasks` rules specified (Comp 14). |
| F11 `DoctorAction` exhaustiveness | CONFIRMED | `normalizeCarrier` is a hygiene-plan type, NOT a `DoctorAction`; `toWireAction`/`TasksDoctorAction` untouched (Comp 8, D22). |
| F12 "View changes" | CONFIRMED | Port `showCommit` + RPC `tasks:hygieneDiff`, inline diff in the dialog (Comp 7, 9, 10, D23). |
| F13 claim lift; D15 `code` + session id | CONFIRMED | `task-frontmatter.ts` added to Comp 2; `ReadyResult.code` forwarded; caller id via `resolveCallerLiveSessionId()` (Comp 2, 17). |
| F14 `addManagedWorktree` start point | CONFIRMED | Optional `startPoint` option added to the helper (Comp 7). |
| F15 `TASK_OUTCOME_BY_EXIT` | CONFIRMED | Map entry `skipped-retired → not-completed` (Comp 13). |
| F16 path, restart undo, X1 count | CONFIRMED | Path fixed; `batchId` = stamp with git re-verification after restart; `plannedCloseOutRuns` rule stated (Comp 3, 9). |
| F17 overlap table | PARTIAL | Table rebuilt; baseline file excluded per F5 (D20). |

PR order changed: P5 is split into **P5a (S1, ships first)** and **P5b** (D24).

## Revision 2 changelog (Gate 2 re-review round 1, `implementation-plan-review-r1.md`)

Each finding was re-checked against source in this worktree; verdicts are in `decisions.md` rows 39-42.

| Finding | Verdict | Change in this plan |
|---|---|---|
| N1 `'overlay'` re-opens sibling `ensureStarted` leak; subscriber storms | CONFIRMED (Serious) | Single choke point: `TaskIndexService.notifyStatusOverlayChanged` returns early unless `isStarted(root)` (P5a, Comp 16; replaces the overlay-factory-only guard, so `task-end-hook/di/register.ts` leaves P5a). P2 Comp 5: `task-end-hook.activation.ts:187` and `session-auto-link.service.ts:332` explicitly ignore `reason === 'overlay'`; the Revision 1 "unknown reason is generic" assumption is removed; both specs added; both files in the overlap table. Comp 4 notes the gate. |
| N2 `TaskLinkResolver` map keyed by `taskId` only | CONFIRMED (Moderate) | Resolver returns a `TaskLinkLookup` function `(taskId, sessionWorktreePath) => ...` (type in `libs/shared` so session-organization needs no task-specs import); `toSessionOrganizationSummary`'s 3rd arg becomes optional `TaskLinkLookup` (Comp 18; `session-organization.service.ts:886` omits it). |
| N3 `0091` `run(db)` lacks peer-race check and general ROLLBACK | CONFIRMED (Moderate) | Comp 13 steps: in-lock `schema_migrations` version check with early `COMMIT` + return; `DROP TABLE IF EXISTS task_end_transitions_new`; `try { ... COMMIT } catch { ROLLBACK; rethrow } finally { PRAGMA foreign_keys = ON }`; spec vectors added. |
| N4 contract gaps | CONFIRMED (Minor) | `describeBatch` returns `subject` + `trailers`; new port method `latestHygieneTrailer` for `tasks:hygieneRestore` (Comp 7, 9, 12); `resolveTaskRoot` returns `{ root, scope, openRoot }` (Comp 16); `libs/shared/src/lib/types/task-end-hook.types.ts` (`TASK_END_NO_RUN_REASONS`, `:65-73`) added to Comp 13. |

## Inputs and constraints

- Requirements used: `context.md` (U1-U10), `task-description.md` (0a-0f, 0f-S1, X1, split P1-P6),
  `decisions.md` (rows 8, 13, 14, 15, 16), research `TASK_2026_2411_9a3b/research-report.md` (Gap-fills a/b,
  Local consequences, R1-R7) and `research-stale-audit.md` §1.3, §2.1, §4.
- Corrections applied: `decisions.md` row 15 supersedes the task-description decision "Host-UI maintenance
  actions edit the open root and leave changes uncommitted" and 0c.4's "revertible through the doctor
  journal": batch writes land in a hygiene worktree as a commit; undo discards that commit (see Decisions D6, D7).
- Design handoff used: `design-spec.md` §3, §9 (DoctorBatchPlan row/plan/result fields, card fields, inspector
  `resolvedFrom` fields). Component names from §9 used verbatim (`TaskDoctorBatchDialogComponent`,
  `doctorBatch*` inputs/outputs, `taskPrSkipReasonLabel`).
- Skill: `ddd-architecture` loaded. Warrant score 1 (lifecycle only); no aggregates or bounded-context
  modelling — plain services and ports, as the repository already does.
- Missing decision-critical input: none.

## Codebase evidence

| Evidence | Location | Architectural implication |
|---|---|---|
| Overlay is a sync port `mergedTaskIds(root)`; `effectiveTaskStatus` maps only `in_progress`/`in_review` | `libs/backend/task-specs/src/lib/task-status-overlay.ts:4-12` | Git evidence must be served synchronously from a cache; mapping widens only for strong git evidence |
| Overlay bound in task-end-hook; unknown root resolves async then calls `notifyStatusOverlayChanged` | `libs/backend/task-end-hook/src/lib/di/register.ts:54-87` | Reuse the same "return empty, refresh async, notify" pattern for git evidence |
| Merged set = SQLite rows per repoId (per machine) | `libs/backend/task-end-hook/src/lib/persistence/sqlite-task-end.store.ts:279-283` | Union, not replace, with git evidence |
| `list()` projects effective status and keeps `carrierStatus` | `libs/backend/task-specs/src/lib/task-index.service.ts:411-415`; `libs/shared/src/lib/types/task-spec.types.ts:148-149` | Detector can read the raw status without a new read path |
| Detector journals `row.status` (effective) from `taskIndex.list` | `libs/backend/task-end-hook/src/lib/trigger/task-end-transition-detector.ts:433-442,492-497` | Widening the overlay would create terminal entries for ~90 tasks (R1) unless the detector uses `carrierStatus` |
| Run admission cap `queueCap` (default 50), `hook-disabled` noRunReason | `libs/backend/task-end-hook/src/lib/config/task-end-hook-config.ts:21,46,62`; `sqlite-task-end.store.ts:735-756,843` | X1 bound and a precedent for a new `noRunReason` |
| `getDetail` and digest use `isTaskMerged` + `withEffectiveTaskStatus(task, merged: boolean)` | `task-index.service.ts:461,498-504`; `libs/backend/task-specs/src/lib/task-digest/task-digest.service.ts:226,311` | Signature change has three callers |
| Harvest verdict: `cancelled` without merged+succeeded → `failed` | `libs/backend/skill-synthesis/src/lib/spec-harvester.service.ts:362-373`; `spec-extractor.ts:309` | 0e.6 guard goes here |
| Harvest completion = close-out record OR raw terminal | `libs/backend/skill-synthesis/src/lib/completion/resolve-completion.ts:17-39` | 0d.7 decision point |
| Reconcile scan eligibility and skip reasons; summary only logged | `libs/backend/task-end-hook/src/lib/close-out/task-pr-reconcile-scan.ts:91-127`; `apps/ptah-electron/src/activation/task-end-hook.activation.ts:142-145` | 0a.7 holds the last summary per root |
| `claim` column exists but is written as `null` | `libs/backend/task-specs/src/lib/task-index.store.ts:215,364,382,423` | 0a.5 is a projection fix, no new column |
| Excluded rows kept only in memory (`excludedRows` map) | `task-index.store.ts:340-357` | 0a.6 needs persisted excluded rows (migration) |
| `tasks:changed` carries optional `folderNames` | `libs/shared/src/lib/types/rpc/rpc-tasks.types.ts:736-740` | 0a.1 delta refresh is renderer + one read RPC |
| Push refresh always refetches the board | `libs/frontend/tasks-ui/src/lib/services/tasks-store.service.ts:2622-2645` | Replace with delta path below a threshold |
| Every `tasks:*` root passes `resolveRoot` → `isAuthorizedWorkspace` (inside an open folder) | `libs/backend/rpc-handlers/src/lib/handlers/tasks-rpc.handlers.ts:1466-1481`; `libs/backend/rpc-handlers/src/lib/utils/workspace-authorization.ts:44-53` | Worktrees outside the open folder need an explicit, repository-scoped admission |
| Namespace already admits "workspace root or a registered git worktree of this repository" | `libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/tasks-namespace.builder.ts:921-1007` | Same rule reused for RPC roots (D10) |
| `ready()` falls back to open root when `worktreePath` is absent | `tasks-namespace.builder.ts:922-926,1189`; `getCallerSessionId` in `mcp-core/mcp-request-context.ts:89` | D15 guard hooks into `ready()` |
| Visibility: `git worktree list --porcelain`, per-root 60 s cache, never throws, names only | `libs/backend/task-specs/src/lib/git-task-folder-visibility.service.ts:60,232-239,267-364,430-471` | Extend to return per-worktree path/branch/folders from the same scan |
| Porcelain parser with `branch`, `isMain` | `libs/shared/src/lib/utils/git.utils.ts:32-97` | No second parser |
| task-specs binds `execGit` via `VISIBILITY_EXEC_GIT_TOKEN`; Electron spawner via optional `SdkProcessSpawner` | `libs/backend/task-specs/src/lib/di/register.ts:115-132`; `git-task-folder-visibility.service.ts:103-123,247-265` | Git evidence reader reuses both seams (no new vscode-core import) |
| `withMissingTasks` computes `missing` from the session workspace's index only | `libs/backend/rpc-handlers/src/lib/handlers/session-organization-rpc.handlers.ts:376-410` (callers `:211`, `:317`) | S1 root cause |
| Inspector reads pass the link's `workspaceRoot` (tab workspace) | `libs/frontend/chat/src/lib/components/organisms/session-inspector/session-task-reader.ts:164-183,287,319-357,419-423,480-486` | Reader switches to the host-resolved root |
| Session summary has `worktreePath`/`branch`; task link has only `missing` | `libs/shared/src/lib/types/session-organization.types.ts:102-110,126-131` | Add a resolution object to the link |
| Frontmatter schema (no `superseded_by`; `labels`, `relates_to`, `status_inferred` exist) | `libs/backend/task-specs/src/lib/task-frontmatter.ts:34-69` | `superseded_by` added; archive = reserved label |
| Writer patch stamps `updated`, refuses on conflict, notifies index | `libs/backend/task-specs/src/lib/task-writer.service.ts:1222-1248,1323-1326` | Hygiene writes need a no-notify mode |
| Doctor: journal model, warning codes `dangling_relation`, `status_contradicted_by_artifacts`; wire projection is exhaustive | `libs/backend/task-specs/src/lib/task-doctor.service.ts:71,135-140,189-205,294,368,467-511`; `tasks-rpc.handlers.ts:156-182` | New action kind must extend `toWireAction` |
| Managed worktree helper (`worktree add` + node_modules link) | `libs/backend/vscode-core/src/utils/worktree-node-modules.ts:267-272,319` | Electron adapter for the hygiene port; pre-commit hook needs node_modules |
| Reconcile needs a session link with `worktreePath`+`branch` | `task-pr-reconcile-scan.ts:102-107` | Hygiene worktree (no session link) can never trigger `autoRemoveMergedWorktreeAndBranch` (X1.3) |
| Cross-lib token mirrored by `Symbol.for` string to avoid an edge | `libs/backend/task-end-hook/src/lib/di/tokens.ts:13-15` | 0a.7 status reader reaches rpc-handlers the same way |
| Latest migration `0088_memory_owner`; task_specs columns added by ALTER | `libs/backend/persistence-sqlite/src/lib/migrations/0088_memory_owner.ts`; `0031_task_specs_metadata.ts:28` | P1 and P4 each add one migration |

## Architecture decision

- Chosen approach: five PRs over existing services. (1) A git merged-evidence reader in task-specs feeds the
  existing overlay port (union with the close-out store) and a read-only report RPC. (2) A hygiene batch service
  in task-specs plans doctor/retirement rows and applies the selected ones in a new hygiene worktree through a
  host port bound by Electron, committing on a `chore/task-hygiene-*` branch. (3) Visibility service is
  extended to describe sibling worktrees; the board, S1 resolution and RPC root admission use it.
- Rationale: U1/U3 forbid carrier rewrites for merge state; option G is "derived, not stored" (task-description
  Decisions). Decision 15 forbids batch edits on the main checkout. Every seam reused has a precedent cited above.
- Rejected alternatives: tracked merged-index file on main (violates U3 and "main stays clean"); per-machine
  SQLite cache of git evidence (a restart-surviving cache adds a migration for a 1-2 s scan; in-memory keyed by
  base sha is enough); doctor journal undo for batches (the carriers are git-tracked and the edits are in a
  commit, so discarding the commit is exact); auto-routing D15 writes (task-description decision: refuse).
- Assumptions: listed per component with the check that resolves each.
- Effect on existing code: `effectiveTaskStatus` signature replaced; detector journals carrier status and
  ignores the new `'overlay'` index reason; `resolveRoot` stays (sync, open-folder only) and a separate async
  `resolveTaskRoot` serves seven per-task methods; `addManagedWorktree` gains an optional start point;
  harvester gains a retirement guard; `task_end_transitions` is rebuilt once (migration 0091); the visibility service's
  "only place that talks to git" header becomes "one of two" (evidence reader).

## Component specifications

### P1 — 0a UI and index hygiene

#### 1. Delta row refresh (0a.1-0a.4)

- Purpose: refresh only named rows on `tasks:changed`.
- Responsibilities: new RPC `tasks:rows`; renderer delta path; threshold fallback.
- Verified contracts: `TasksChangedNotification.folderNames` (`rpc-tasks.types.ts:736-740`);
  `refreshActiveFromPush` (`tasks-store.service.ts:2622-2645`); bulk-run `missedPush` / `reconcileAfterBulk`
  (`:1188-1191`, `:2202-2228`, per task-description); `tasks:` prefix already allowlisted (comment
  `tasks-rpc.handlers.ts:627-631`).
- New RPC: `tasks:rows` params `{ workspaceRoot?: string; folderNames: string[] /* 1..50, TaskIdRef each */ }`
  → `{ rows: TaskSpecSummary[]; missing: string[] }`. Handler: `resolveRoot` → `index.ensureStarted` →
  `index.list(root)` filtered by folder name (effective status preserved).
- Renderer rule: `folderNames` present and `length <= DELTA_REFRESH_MAX = 20` → one `tasks:rows` call; upsert
  returned rows, remove `missing` rows, add new ones into their status column; selected task re-open logic
  unchanged. Otherwise (absent, >20, or `tasks:rows` fails) → today's `refreshBoard`. Bulk-run branch untouched.
- Failure: RPC error → fall back to full board fetch once.
- Verification seam: `tasks-store.service.spec.ts` RPC spy: named push → only `tasks:rows`, no `tasks:board`;
  21 names → `tasks:board`; missing folder → row removed; new folder → row added; push during bulk run →
  no fetch until `reconcileAfterBulk` (0a.4 guard). Handler spec in `tasks-rpc.handlers.spec.ts`.
- Registration (F5, applies to every new RPC method in this plan): add the method to the handler class's
  `static readonly METHODS` (`tasks-rpc.handlers.ts:271-290`), to `RpcMethods` in
  `libs/shared/src/lib/types/rpc.types.ts` (the `tasks:*` block, `:3000-3014`) and to the runtime allowlist
  object in the same file (the `'tasks:list': true` block, `:4259-4278`, feeds `RPC_METHOD_NAMES`). Methods on
  an existing handler class need no manifest edit; a NEW handler class needs an `RPC_HANDLER_MANIFEST` entry
  (`libs/backend/rpc-handlers/src/lib/host-profile/manifest.ts:448-453` pattern `{ key, methods, requires, handler }`),
  which `rpc-surface.spec.ts:57-65` derives from. `host-source-registry.baseline.ts` is NOT edited (D20).
- Files: MODIFY `libs/shared/src/lib/types/rpc/rpc-tasks.types.ts`,
  `libs/backend/rpc-handlers/src/lib/handlers/tasks-rpc.handlers.ts`, `tasks-rpc.schema.ts` (same dir),
  `libs/shared/src/lib/types/rpc.types.ts`, `libs/frontend/tasks-ui/src/lib/services/tasks-store.service.ts`.

#### 2. Claim projection and excluded persistence (0a.5, 0a.6)

- Purpose: `claim` survives incremental update, reindex and restart; excluded list survives restart.
- Responsibilities: write parsed `claim` instead of `null` (`task-index.store.ts:423`), read it in
  `rowToSummary`; add `claim: string | Record<string, unknown> | null` to `TaskSpecSummary`
  (`task-spec.types.ts:143`), stored as text (string verbatim, record as JSON). Persist excluded rows:
  migration `0089_task_specs_excluded` adds `excluded_json TEXT NOT NULL DEFAULT '[]'` to
  `task_specs_scan_meta`; `setMeta` writes it, `getMeta` reads it (drop the `excludedRows` map);
  `applyFolderChanges` updates it. InMemory store unchanged in behaviour.
- Verified (F13): `parseTaskFile` does NOT lift `claim` today — only the schema declares it
  (`task-frontmatter.ts:60`). Lift it in the parse section with the warning-not-exclusion rule; one lift
  serves both `list` (store) and `getDetail`.
- Failure: malformed `excluded_json` → `[]` and a logger warning (no throw on read).
- Verification seam: `task-index.store.spec.ts` (claim after insert/applyFolderChanges/replaceWorkspace; new
  store instance over the same DB returns the excluded list); migration spec `0089_*.spec.ts`;
  `task-index.service.spec.ts` restart without full scan.
- Files: CREATE `libs/backend/persistence-sqlite/src/lib/migrations/0089_task_specs_excluded.ts` (+ spec, +
  registry entry in `libs/backend/persistence-sqlite/src/lib/migrations/index.ts`); MODIFY
  `libs/backend/task-specs/src/lib/task-index.store.ts`, `libs/backend/task-specs/src/lib/task-frontmatter.ts`
  (+ spec), `libs/shared/src/lib/types/task-spec.types.ts`.

#### 3. PR-check skip counters (0a.7)

- Purpose: show the last reconcile scan's skip counts and time.
- Responsibilities: `PrReconcileScanStatusHolder` (task-end-hook) keeps `{ at: number; skipped: Record<reason,
  number> }` per normalized root, written after `reconcileScanPass` returns
  (`task-end-hook.activation.ts:142`); token `TASK_END_TOKENS.PR_SCAN_STATUS =
  Symbol.for('PtahTaskEndPrScanStatus')`, mirrored as a literal in rpc-handlers (precedent `tokens.ts:13-15`)
  and injected `{ isOptional: true }`. New RPC `tasks:prScanStatus` `{ workspaceRoot? }` →
  `{ lastScanAt: number | null; skipped: Record<'no-session-link'|'no-branch'|'invalid-frontmatter'|'ineligible-status', number> | null }`
  (zero-filled; `close-out-recorded` not shown). Renderer: drawer block per design §3.2, inputs
  `prSkipCounts`, `prLastScanAt`; `taskPrSkipReasonLabel()` in `task-presentation`.
- Failure: holder unbound (VS Code) → `{ lastScanAt: null, skipped: null }` → "has not run" copy.
- Verification seam: holder unit spec; activation spec asserts the holder is written; handler spec; dialog
  component spec renders zeros and "never scanned".
- Files: CREATE `libs/backend/task-end-hook/src/lib/close-out/pr-reconcile-scan-status.ts` (+ spec); MODIFY
  `libs/backend/task-end-hook/src/lib/di/tokens.ts`, `.../di/register.ts`, `libs/backend/task-end-hook/src/index.ts`,
  `apps/ptah-electron/src/activation/task-end-hook.activation.ts`, `apps/ptah-electron/src/di/expected-resolvable.ts`,
  `tasks-rpc.handlers.ts`, `rpc-tasks.types.ts`, `libs/shared/src/lib/types/rpc.types.ts`,
  `libs/frontend/tasks-ui/src/lib/components/task-maintenance-dialog.component.ts`,
  `libs/frontend/tasks-ui/src/lib/task-presentation.ts` (verified location, F16), `tasks-store.service.ts`.

### P2 — 0b + 0d Git merged evidence (read-only)

#### 4. GitMergedEvidenceService (0b)

- Purpose: classify task IDs against the default branch's commit history, without `gh`, without writes.
- Location: `libs/backend/task-specs/src/lib/git-evidence/` (host-neutral; uses `VISIBILITY_EXEC_GIT_TOKEN`
  and the optional `SdkProcessSpawner` token like `git-task-folder-visibility.service.ts:247-265`).
- Base branch (0b.4): `git symbolic-ref --quiet --short refs/remotes/origin/HEAD` → e.g. `origin/main`;
  else first existing of `main`, `master` (`git rev-parse --verify --quiet`); none → typed error `NO_BASE_BRANCH`.
- History read: `git log <base> --no-color -i --grep=TASK_ --date=short --format=%x1e%h%x1f%ad%x1f%P%x1f%s%x1f%b`
  run with `cwd = root`; parse by `\x1e`/`\x1f`. Incremental: cache `{ baseSha, commits }` per git common dir
  (`git rev-parse --git-common-dir`, so all worktrees of a repo share one entry); when `baseSha` changes and the
  old sha is an ancestor (`merge-base --is-ancestor`), read only `<old>..<new>`; otherwise full read.
- Matching (0b.2): regex per commit text `/\bTASK_[A-Z0-9]+(?:_[A-Z0-9]+)*/gi`, take each token, uppercase,
  and match a task ID only when the token equals the ID (so `TASK_2026_1161` does not match
  `TASK_2026_1161_9efb`; right boundary = end of token).
- ID case (F7): task folder IDs carry lower-case hex suffixes (`TASK_2026_2412_64ac`). `byTask` is keyed by
  `id.toUpperCase()` and is read ONLY through the exported helper
  `evidenceForTask(snapshot | map, taskId): GitTaskEvidence | undefined` that upper-cases its argument; no caller
  does `byTask.get(row.id)`. `GitTaskEvidence.taskId` keeps the token as matched; consumers display `row.id`.
  Test vector: commit cites `TASK_2026_2412_64AC`, folder `TASK_2026_2412_64ac` → found; `_64ab` → not found.
- Classification (copied from `research-stale-audit.md` §2.1, required by 0b.1). A commit is **status-sync/docs**
  when its subject matches any of:
  1. `^(docs|chore)\(task-specs\)` (case-insensitive)
  2. `^docs: (add|record|set)` (case-insensitive)
  3. "set/mark … in review": `^.*\b(set|mark)(s|ed)?\b.*\bin[ _-]?review\b` (case-insensitive)
  Every other citing commit is **implementation** (feat/fix/perf/refactor/test, batch trailers, merges).
  Verdict per task: `merged` = ≥1 implementation commit cites it; `indeterminate` = only status-sync/docs
  commits cite it; `no-evidence` = none.
- Strength (decision 13): `strong` = an implementation commit whose **subject** cites the ID, or a merge
  commit (`%P` has 2 parents, subject `^Merge pull request #(\d+)`) whose first body line (the PR title) cites it
  (records `prNumber`). `weak` = merged only through body mentions.
- Types (new, exported from task-specs index):
  `GitEvidenceVerdict = 'merged' | 'indeterminate' | 'no-evidence'`;
  `GitEvidenceCommit = { shortSha: string; date: string; subject: string; prNumber: number | null; kind: 'implementation' | 'status-sync' }`;
  `GitTaskEvidence = { taskId: string; verdict; strength: 'strong' | 'weak' | null; commits: GitEvidenceCommit[] /* newest first, max 5 */ }`;
  `GitEvidenceSnapshot = { base: string; baseSha: string; commitsRead: number; byTask: ReadonlyMap<string, GitTaskEvidence> }`;
  `GitEvidenceError = { code: 'NOT_A_REPOSITORY' | 'GIT_UNAVAILABLE' | 'NO_BASE_BRANCH' | 'GIT_FAILED'; message: string }`.
- API: `read(root): Promise<{ ok: true; snapshot } | { ok: false; error }>` (awaits a fresh-enough snapshot);
  `peekStrong(root): ReadonlyMap<string, GitTaskEvidence> | null` (sync, cached, triggers a background refresh
  when older than 60 s or never read; on a changed strong set calls
  `TaskIndexService.notifyStatusOverlayChanged(root, changedTaskIds)` with the symmetric difference of the old
  and new strong sets — see Comp 5 for the `'overlay'` event). The notify is a no-op for a root whose index
  is not started (gate inside `notifyStatusOverlayChanged`, Comp 16, N1), so a `peekStrong(siblingRoot)` from a
  sibling read can never start that root's index.
  Concurrent callers share one in-flight read (visibility precedent `:277-288`).
- Failure: git missing / not a repo / base missing → typed error from `read`; `peekStrong` returns the last good
  snapshot or `null` (0d.8 fallback), logs one warning per root per base sha, never per task.
- Quality: one full read per base-sha change; output cap — Assumption: `ExecGitOptions` supports an output
  budget; check `libs/backend/vscode-core` `execGit` options, else pass `maxBuffer` equivalent (≥ 32 MiB).
- Verification seam: unit spec with a fake `ExecGitFn` (fixture log text): boundary match, three status-sync
  patterns, strong vs weak, merge-PR title, incremental read, typed errors, `notifyStatusOverlayChanged` once per
  change. Integration spec with a temp git repo (two clones at the same commit → identical `byTask`, 0d.2;
  `git status --porcelain` identical before/after, 0b.7).
- Files: CREATE `libs/backend/task-specs/src/lib/git-evidence/git-merged-evidence.service.ts`,
  `git-evidence-classifier.ts` (pure parse/classify), their specs, `git-merged-evidence.integration.spec.ts`;
  MODIFY `libs/backend/task-specs/src/lib/di/tokens.ts` (`GIT_MERGED_EVIDENCE: Symbol.for('TaskSpecsGitMergedEvidence')`),
  `.../di/register.ts`, `libs/backend/task-specs/src/index.ts`, header comment of
  `git-task-folder-visibility.service.ts:1-3`.

#### 5. Overlay union and effective status (0d)

- Purpose: portable `done` for strong git evidence; carrier untouched.
- Contract change (replaces boolean): `export type MergeKnowledge = 'none' | 'close-out' | 'git';`
  `effectiveTaskStatus(carrierStatus: TaskStatus, merge: MergeKnowledge): TaskStatus` — `close-out` keeps today's
  scope (`in_progress`/`in_review` → `done`); `git` (strong only) maps every non-terminal status (`backlog`,
  `blocked`, `in_progress`, `in_review`) → `done` (decision 13; widening reason recorded in Decisions D2).
  `TaskStatusOverlay` gains `gitEvidence?(root): ReadonlyMap<string, GitTaskEvidence>`.
- `TaskIndexService`: `isTaskMerged(root, id): boolean` → `mergeKnowledge(root, id): MergeKnowledge`;
  `withEffectiveTaskStatus(task, merge: MergeKnowledge)`; `list()` projection sets `status`, `carrierStatus` and
  `mergedEvidence: { sha; date; subject; prNumber } | null` (non-null only when the `git` source caused `done`
  and the close-out store did not). New optional field on `TaskSpecSummary`: `mergedEvidence?`.
- Overlay factory (`task-end-hook/src/lib/di/register.ts:54-87`): `mergedTaskIds` unchanged (store only);
  `gitEvidence(root)` = `GitMergedEvidenceService.peekStrong(root) ?? empty`.
- Detector (D4): journal and baseline with `row.carrierStatus ?? row.status` (`task-end-transition-detector.ts:442,496`).
  This removes overlay-only terminal entries; the run worker already reverts runs whose raw carrier is not
  terminal (`task-end-run-worker.ts:272-283`, research Gap-fill a), so no useful run is lost.
- Upgrade reversion storm (F6.1, D21): existing journals hold `last_status = 'done'` for close-out-merged
  tasks whose carrier is still `in_review` (they were journaled from the effective status). After the switch,
  `journalInTransaction` (`sqlite-task-end.store.ts:690-720`) would classify each as `wasTerminal && !terminal`
  → `reversion` (spurious transition row, `cancelRevertedRuns`, journal reset to `in_review`, and a SECOND
  close-out episode when the carrier later says `done`). Rule: in the store, before the reversion branch, when
  the observation is non-terminal, the journal is terminal, and `taskId ∈ this.mergedTaskIds(repoId)`
  (`sqlite-task-end.store.ts:279-283`) → return `{ kind: 'duplicate', dedupeKey }` without writing the journal or
  inserting a transition. The close-out record is the durable fact that the episode ended; a carrier that has
  not caught up is not a reopening. Accepted cost: a genuine reopen of a closed-out-and-merged task is not
  journaled as a reversion (its close-out already ran; nothing to cancel). Spec: journal `done` + close-out
  record + carrier `in_review` observation → no transition row, journal still `done`; same without the
  close-out record → `reversion` as today.
- Overlay refresh storm (F6.2, D21): `notifyStatusOverlayChanged` (`task-index.service.ts:211-213`) today fires
  `reason: 'write'` with `folderNames: []` (or one id), which the detector treats as "re-journal every row"
  (`task-end-transition-detector.ts:293-294`) and the renderer as a full board refetch. Change:
  `TaskIndexChangeEvent.reason` (`task-index.service.ts:66`) and `TasksChangedNotification.reason`
  (`rpc-tasks.types.ts:738`) gain `'overlay'`; `notifyStatusOverlayChanged(root, taskIds?: readonly string[])`
  emits `reason: 'overlay'` with the ids (`[]` when unknown). The detector returns at the top of
  `onIndexChange` for `'overlay'` — exact, not lossy, because the journal is carrier-only after D4 and an
  overlay change cannot change a carrier. This also keeps `'overlay'` out of `TaskEndTriggerSource`, whose
  stored values are CHECK-constrained (`0072_task_end_hook.ts:30`). Renderer: `'overlay'` with 1..20 ids → P1
  delta path; otherwise full refresh. Existing callers updated: `task-close-out.service.ts:114` (one id),
  `task-end-hook/di/register.ts:72` (no ids), `task-end-hook.activation.ts:191` (no ids).
- Other `onDidChangeIndex` subscribers (N1, Verified): both must explicitly ignore `'overlay'`, because neither
  treats it as harmless today.
  (a) `apps/ptah-electron/src/activation/task-end-hook.activation.ts:187` subscribes
  `index.onDidChangeIndex((event) => schedule(event.workspaceRoot))`; the scan's `listTasks` is
  `index.list(root)` (`:109`) → `ensureStarted` (`task-index.service.ts:402-407`), so every overlay event would
  run a full PR reconcile pass. Change: `(event) => { if (event.reason === 'overlay') return; schedule(event.workspaceRoot); }`.
  Exact: an overlay change alters no carrier, folder or session link, which is all the reconcile pass reads.
  (b) `libs/backend/session-organization/src/lib/session-auto-link.service.ts:331-344` `onIndexChange` skips only
  `'reindex'` (`:332`) and reconciles every session naming each folder (up to ~90 on a git-evidence refresh).
  Change: `if (event.reason === 'reindex' || event.reason === 'overlay') return;`. Exact: the service never reads
  or changes task status (`:26-27`), and an overlay event changes no folder.
  The sibling-root back door is closed independently by the `isStarted` gate in `notifyStatusOverlayChanged`
  (Comp 16), so (a) is about the open-root storm, not the leak.
- Harvest (0d.7): **not at all.** `TASK_COMPLETION_LEDGER` stays close-out-store only; `resolveCompletion`
  unchanged. Test proves an `in_review` carrier with git-only evidence resolves `pending`.
- Sweep (0d.6, F8): Verified — `task-sweep.service.ts:111` filters on `task.status` (effective). Required
  change: after the terminal check, `if (task.mergedEvidence) continue;`. This keeps today's eligibility exactly
  (close-out-overlaid `done` stays eligible, as it is today) and adds nothing from git evidence. Spec: git-only
  `done` row with `in_review` carrier and old `updated` → not a candidate.
- Failure: evidence unavailable → union degenerates to today's store set; no per-task error rows (0d.8).
- Verification seam: `task-status-overlay.spec.ts` table (all statuses × 3 sources); `task-index.service.spec.ts`
  (git-only task listed `done` with `mergedEvidence`, carrier bytes identical, `indeterminate`/weak not done);
  detector spec (overlay-only `done` with `in_review` carrier journals `in_review`, no run; `'overlay'` event
  arms no commit); store spec (upgrade reversion suppression, both vectors above);
  `tasks-store.service.spec.ts` (`'overlay'` push with 2 ids → `tasks:rows`, not `tasks:board`);
  `resolve-completion.spec.ts`/`spec-harvester.service.spec.ts` (git-only → no harvest); sweep spec (git-merged
  `in_review` not eligible); `task-digest.service.spec.ts` updated for the new signature;
  `task-end-hook.activation.spec.ts` (an `'overlay'` event schedules no reconcile scan, `listTasks` not called; a
  `'write'` event still schedules one); `session-auto-link.service.spec.ts` (an `'overlay'` event naming a task
  linked by a session triggers no reconcile and no `forgetTask`; `'write'` behaviour unchanged).
- Files: MODIFY `libs/backend/task-specs/src/lib/task-status-overlay.ts` (+ spec), `task-index.service.ts` (+ spec),
  `task-digest/task-digest.service.ts` (+ spec), `libs/backend/task-end-hook/src/lib/di/register.ts` (+ spec),
  `libs/backend/task-end-hook/src/lib/trigger/task-end-transition-detector.ts` (+ spec),
  `libs/backend/task-end-hook/src/lib/persistence/sqlite-task-end.store.ts` (+ spec),
  `libs/backend/task-end-hook/src/lib/close-out/task-close-out.service.ts`,
  `apps/ptah-electron/src/activation/task-end-hook.activation.ts` (+ spec, `'overlay'` ignored at `:187`),
  `libs/backend/session-organization/src/lib/session-auto-link.service.ts` (+ spec, `'overlay'` ignored at `:332`),
  `libs/shared/src/lib/types/task-spec.types.ts`, `libs/shared/src/lib/types/rpc/rpc-tasks.types.ts`
  (`'overlay'` reason), `libs/backend/task-specs/src/lib/task-sweep.service.ts` (+ spec),
  `libs/frontend/tasks-ui/src/lib/services/tasks-store.service.ts` (`'overlay'` routing; after P1).

#### 6. Reconcile report RPC/MCP and "merged (git)" badge (0b.3, 0b.5-0b.7, 0d.1)

- RPC `tasks:gitReconcileReport` `{ workspaceRoot? }` → `{ ok: true; base; baseSha; commitsRead; entries:
  Array<{ taskId; title; carrierStatus; verdict; strength; commits: GitEvidenceCommit[] }>; counts: Record<verdict, number> }
  | { ok: false; error: GitEvidenceError }`. Covers non-terminal carriers only (`backlog`, `in_progress`,
  `in_review`, `blocked`). No `ensureStarted` (precedent `tasks:doctorPlan`, `tasks-rpc.handlers.ts:584-592`): it
  reads `index.list` only when the index is already started, else scans via `TaskScannerService` read-only.
  Placed in a new `tasks-evidence-rpc.handlers.ts` to keep `tasks-rpc.handlers.ts` out of P2.
- MCP: `ptah_task_get`/`ptah_task_list` already go through the index (`tasks-namespace.builder.ts:1233,1291`), so
  effective `done` appears with no namespace change (0d.1). Raw report via `execute_code` only through the RPC —
  no new MCP tool in phase 0.
- Card badge "merged (git)" per design §3.4 when `mergedEvidence` is set.
- Verification seam: handler spec (typed error path, no `ensureStarted`, no writer call); card spec.
- Files: CREATE `libs/backend/rpc-handlers/src/lib/handlers/tasks-evidence-rpc.handlers.ts` (+ spec),
  `libs/shared/src/lib/types/rpc/rpc-tasks-evidence.types.ts`; MODIFY
  `libs/backend/rpc-handlers/src/lib/host-profile/manifest.ts` (new `tasksEvidence` entry, F5),
  `libs/backend/rpc-handlers/src/lib/handlers/index.ts` (export), `libs/shared/src/lib/types/rpc.types.ts`
  (`RpcMethods` + runtime allowlist), `libs/frontend/tasks-ui/src/lib/components/board/task-card.component.ts`
  (+ spec). `register-shared-rpc-handlers.ts` is NOT the registration site for `tasks:*` handlers (Verified:
  `TasksRpcHandlers` is registered only through `manifest.ts:448-453`).

### P3 — 0c doctor batch + X1 + hygiene delivery

#### 7. Hygiene git port and Electron adapter (decision 15)

- Purpose: write batch edits only in a new worktree on a new branch; never touch the main checkout.
- Port (task-specs, token beside interface like `task-folder-visibility.port.ts:27-30`):
  `TASK_HYGIENE_GIT_PORT = Symbol.for('TaskSpecsHygieneGitPort')`
  ```ts
  interface TaskHygieneGitPort {
    prepare(openRoot: string, stamp: string): Promise<PreparedHygieneWorktree>;
    commit(prepared: PreparedHygieneWorktree, paths: readonly string[], message: string): Promise<{ commitSha: string }>;
    /** Internal rollback inside the same apply call: nothing committed. */
    abortPrepared(prepared: PreparedHygieneWorktree): Promise<void>;
    /** User-clicked Undo of a committed, unpublished batch. */
    discardCommitted(target: { mainRoot: string; stamp: string; commitSha: string }): Promise<void>;
    /** Read-only patch of the batch commit for "View changes" (D23). */
    showCommit(target: { mainRoot: string; stamp: string; commitSha: string }): Promise<{ files: Array<{ path: string; patch: string }>; truncated: boolean }>;
    /** Re-derive a batch after restart from its stamp (F16). null = branch gone. */
    describeBatch(mainRoot: string, stamp: string): Promise<{ commitSha: string; baseSha: string; worktreePath: string | null; published: boolean; subject: string; trailers: readonly string[] /* raw `Ptah-Hygiene:` values */ } | null>;
    /** Restore (Comp 12): newest `Ptah-Hygiene: <taskId> ...` trailer reachable from the base branch
     *  (`git log -1 --grep` on the base ref, argument array). null = none. */
    latestHygieneTrailer /* added in P4 */(mainRoot: string, taskId: string): Promise<{ commitSha: string; kind: string; fromStatus: string } | null>;
    closeOutPolicy(): { queueCap: number; hookEnabled: boolean };
  }
  type PreparedHygieneWorktree = { mainRoot: string; base: string; baseSha: string; branch: string; worktreePath: string; stamp: string; token: symbol };
  ```
  `token` is a per-`prepare` `Symbol()` the adapter keeps in a private `Set`; `abortPrepared` refuses a
  `prepared` whose token it did not issue in this process (so a forged or restored object cannot reach the
  forced cleanup path).
  Null object `UnavailableTaskHygieneGitPort` (throws `HYGIENE_UNAVAILABLE`) registered by default; Electron
  rebinds.
- Electron adapter: `prepare` resolves base like component 4, branch `chore/task-hygiene-<yyyyMMdd-HHmmss>`,
  path `<mainRoot>/.claude-worktrees/task-hygiene-<stamp>`, created with
  `addManagedWorktree(mainRoot, path, branch, true, run, { startPoint: baseSha })`.
- Helper change (F14, Verified): `addManagedWorktree` (`libs/backend/vscode-core/src/utils/worktree-node-modules.ts:267-273`)
  has no start point; `resolveCheckoutBase` verifies `'HEAD'` when creating a branch (`:215`). Add a trailing
  optional `options?: { startPoint?: string }`; when `createBranch` and `startPoint` are set,
  `resolveCheckoutBase` verifies `startPoint` instead of `HEAD` (the recorded pending checkout `baseSha` and the
  `worktree add -b <branch> -- <path> <baseSha>` args at `:300-319` then follow automatically). Existing callers
  (`agent-worktree-admin.ts:109`, `git-namespace.builder.ts:195`) are unchanged. This keeps
  `withWorktreeMutationLease`, pending-checkout reconciliation and `linkWorktreeNodeModules`.
- `commit`: refuses unless `prepared.token` is live; `git add -- <paths>` then `git commit -m <message>` in
  `prepared.worktreePath` (argument arrays, hooks not bypassed); then verifies `rev-parse HEAD` ≠ `baseSha`.
- `abortPrepared` (internal rollback only — nothing applied, a write failed before commit, or commit failed;
  F4.2): guards — token issued by this adapter in this process; `rev-parse refs/heads/<branch>` == `baseSha`
  (no commit exists on the branch); `rev-parse --symbolic-full-name HEAD` in the worktree ==
  `refs/heads/<branch>`; path canonically under `<mainRoot>/.claude-worktrees/task-hygiene-`. Then
  `removeManagedWorktree(mainRoot, worktreePath, true)` (force: the only content is this call's own partial
  carrier writes) and `git update-ref -d refs/heads/<branch> <baseSha>` (compare-and-delete: refuses if the ref
  moved). Token released.
- `discardCommitted` (user-clicked Undo only; F4.1, D6 revised): every guard must pass, else
  `DISCARD_REFUSED` with the failing guard's name and nothing changed:
  1. `stamp` matches `^\d{8}-\d{6}$`; branch = `chore/task-hygiene-<stamp>`; worktree path =
     `<mainRoot>/.claude-worktrees/task-hygiene-<stamp>` and is a registered secondary worktree of `mainRoot`
     whose `rev-parse --symbolic-full-name HEAD` == `refs/heads/<branch>`.
  2. `rev-parse refs/heads/<branch>` == `commitSha`, and `rev-parse HEAD` in the worktree == `commitSha`.
  3. `rev-list --parents -n 1 <commitSha>` == `<commitSha> <parent>` (exactly one parent), commit subject ==
     `chore(task-specs): apply task hygiene batch <stamp>`, and every changed path (`diff-tree --no-commit-id
     --name-only -r <commitSha>`) is under `.ptah/specs/` (the commit is host-shaped).
  4. Never published or merged: `for-each-ref --contains <commitSha> refs/remotes/` is empty (catches a push
     without `-u`, since a push to a configured remote updates its tracking ref); `rev-parse --abbrev-ref
     <branch>@{upstream}` fails; `branch --format=%(refname) --contains <commitSha>` lists only
     `refs/heads/<branch>`; `merge-base --is-ancestor <commitSha> <base>` is false.
  5. Clean worktree: delegated to `removeManagedWorktree(mainRoot, worktreePath, false)`
     (`worktree-node-modules.ts:356-438`), which holds the mutation lease, refuses a locked worktree, refuses
     modified or untracked files other than `node_modules`, and unlinks the junction before `git worktree
     remove` — the CLAUDE.md link-safe order.
  Then `git update-ref -d refs/heads/<branch> <commitSha>` (compare-and-delete; never `branch -D`). The result
  and the logger record `commitSha`, so the unreachable commit stays recoverable until git gc prunes it.
  Residual risk, accepted in D6: a push to a remote URL that is not a configured remote leaves no tracking ref.
- `showCommit`: `git show --no-color --format= --patch <commitSha>` after guards 1-3, output capped at 256 KiB
  (`ExecGitOptions.maxOutputBytes`), split per file; over cap → `truncated: true`.
- `describeBatch`: `rev-parse --verify --quiet refs/heads/chore/task-hygiene-<stamp>` → null if absent;
  `baseSha` = its single parent; `worktreePath` if registered; `published` = guard 4 fails.
- `closeOutPolicy` reads `TaskEndHookSettingsReader`.
- Failure: any git step fails → typed `HygieneError { code: 'PREPARE_FAILED' | 'COMMIT_FAILED' | 'DISCARD_REFUSED' | 'HYGIENE_UNAVAILABLE'; message; guard?: string }`.
- Verification seam: adapter spec with a fake runner (each guard refuses independently; `update-ref -d` carries
  the expected old sha; `abortPrepared` refuses an unknown token); `worktree-node-modules.spec.ts` (start point
  honoured, default unchanged); temp-repo integration spec (main checkout `git status` unchanged after
  prepare+commit+discardCommitted; push to a bare remote without `-u` → `DISCARD_REFUSED`, worktree and branch
  intact; untracked file in worktree → refused).
- Files: CREATE `libs/backend/task-specs/src/lib/hygiene/task-hygiene-git.port.ts`,
  `apps/ptah-electron/src/di/task-hygiene-git.adapter.ts` (+ spec); MODIFY
  `libs/backend/vscode-core/src/utils/worktree-node-modules.ts` (+ spec),
  `libs/backend/task-specs/src/lib/di/register.ts`, `apps/ptah-electron/src/di/task-end-hook-composition.ts`
  (bind), `apps/ptah-electron/src/di/expected-resolvable.ts`.

#### 8. Doctor normalize/adopt rows (0c.1-0c.6)

- Purpose: plan carrier repairs with exact proposed text.
- Doctor (D22, F11): a NEW read-only method `planCarrierRepairs(root): Promise<CarrierRepairProposal[]>` with
  `CarrierRepairProposal = { folderName; defects: CarrierDefect[]; currentText; proposedText; proposedStatus }`
  and `CarrierDefect = 'bom' | 'no-frontmatter' | 'status-alias' | 'status-in-body' | 'status-missing'`.
  It is NOT a `DoctorAction` member: `DoctorAction = AdoptAction | RenameBatchesAction`
  (`task-doctor.service.ts:110`) is consumed by `buildJournalEntries` (`:974-997`) and `executeAction`
  (`:1014-1045`), whose non-`adopt` branch reads `action.from` and deletes it — the open-root journal model
  that decision 15 forbids for batches. `DoctorAction`, `toWireAction` and `TasksDoctorAction` stay unchanged.
  Rules: strip BOM; `in-review`→`in_review`, `completed`→`done`; lift `**Status:**`/`- status:`/`## Status`
  body value into frontmatter; missing → `backlog` + `status_inferred: true`; title from first `# ` heading else
  folder name; body bytes otherwise preserved. Adoption rows come from the existing `plan()` `adopt` actions
  (read-only; the hygiene service writes them with `writer.adoptFolder(..., { notify: false })`). Folder names
  never change (0c.5). Known gap (PR #1698 review, not fixed by P3 as shipped in #1704):
  `TaskDoctorService.listTaskFolders` keeps only `/^TASK_/` names (`task-doctor.service.ts:75,709`), so a
  non-`TASK_` §1.3 folder such as `mcp-handshake-fixes` gets no repair or adoption row. Follow-up: list every
  non-dot directory except residue (`isResidue`), matching `TaskScannerService`, with a fixture for that folder.
- Writer: `replaceCarrier(root, folderName, expectedRaw, nextRaw, { notify: false })` — conflict refusal like
  `patchCarrier`; `notify:false` keeps the hygiene root out of the index and detector. `adoptFolder` and
  `updateMetadata` gain the same `notify` option (internal `deferNotify` already exists, `:1227,1243`).
- Verification seam: `task-doctor.service.spec.ts` with the nine §1.3 shapes (fixtures), each `proposedText`
  passes `parseTaskFile` → `frontmatterValid` (0c.6); writer specs for `replaceCarrier` and `notify:false`.
- Files: MODIFY `libs/backend/task-specs/src/lib/task-doctor.service.ts` (+ spec), `task-writer.service.ts`
  (+ spec). (`tasks-rpc.handlers.ts` and `rpc-tasks.types.ts` are no longer touched by P3.)

#### 9. TaskHygieneBatchService + RPC (0c, X1)

- Purpose: one plan/apply/undo surface for doctor rows now and retirement rows in P4.
- Contract (shared, new file `rpc-tasks-hygiene.types.ts`, names from design §9):
  `DoctorBatchRow = { id: string; kind: 'repair'|'adopt'|'merged'|'superseded'|'artifacts'; taskId; title; evidence: DoctorBatchEvidence; changes: string[]; becomesTerminal: boolean; defaultSelected: boolean; proposedText: string | null; ageDays: number }`;
  `DoctorBatchPlan = { planId; base; baseSha; commitsRead: number; openTasksChecked: number; rows; targetRoot; targetBranch; targetWorktree; plannedCloseOutRuns; queueCap }`
  (`targetBranch`/`targetWorktree` are the names `prepare` will use, computed from a stamp reserved at plan time);
  `DoctorBatchResult = { batchId; applied: ItemOutcome[]; skipped: ItemOutcome[]; failed: ItemOutcome[]; deliveredAs: 'commit'|'pr'; commitSha: string | null; prNumber: null; prUrl: null; targetBranch; targetWorktree; closeOutRunsStarted: number }`.
- RPC: `tasks:hygienePlan { workspaceRoot? }` → `{ ok, plan } | { ok:false, error }`;
  `tasks:hygieneApply { workspaceRoot?, planId, rowIds }` → result; `tasks:hygieneUndo { workspaceRoot?, batchId }`;
  `tasks:hygieneDiff { workspaceRoot?, batchId }` → `{ ok: true; files: Array<{ path; patch }>; truncated } | { ok: false; error }`
  (D23); progress push `tasks:hygieneProgress { batchId, done, total }` via `WEBVIEW_MANAGER.broadcastMessage`
  like `tasks:changed` (`tasks-rpc.handlers.ts:1512-1516`). All roots via `resolveRoot` (open folder only, D17).
  `batchId` = the stamp `yyyyMMdd-HHmmss` (F16): branch and worktree path derive from it, so nothing opaque has
  to survive a restart.
- Apply: plan held in memory (TTL 15 min, keyed by `planId`) with each row's planned carrier bytes; `prepare`;
  for each selected row compare the worktree carrier with the planned `currentText` (mismatch → skipped
  `changed-since-preview`); write with `notify:false`; one item failure → `failed` with reason, batch continues
  (X1.4); `commit` once with subject `chore(task-specs): apply task hygiene batch <stamp>` and one trailer per
  row `Ptah-Hygiene: <taskId> <kind> from=<status>`. Nothing applied, or any failure before or during
  `commit` → `abortPrepared(prepared)` and `commitSha: null` (never `discardCommitted`, F4.2); a rollback
  refusal is logged and reported in the result (`failed` gets a `rollback-refused` item naming the worktree) —
  the worktree is left for the user, never force-removed outside the guarded path.
  Batch registry (`batchId → { mainRoot, commitSha }`) in memory. Undo, diff and the "Undo" visibility after a
  restart: `describeBatch(mainRoot, batchId)`; the service (host-neutral, runs no git) then requires the
  returned `subject` to equal the host subject for that stamp and `trailers` to be non-empty and well-formed
  (the adapter reads them with `git log -1 --format=%B <commitSha>`) before offering Undo; `published: true` or
  null → Undo hidden.
- X1: `plannedCloseOutRuns` = selected rows with `becomesTerminal` that are not retirement-marked (P3: repairs
  to `done`), capped at `queueCap`; it is `0` when `closeOutPolicy().hookEnabled === false` (those entries are
  journaled `hook-disabled`, `sqlite-task-end.store.ts:735`) (F16.3). If the uncapped count exceeds `queueCap`,
  apply takes the first `queueCap` such rows (age order) and reports the rest as skipped `queue-cap` (chunking). Runs fire only when the branch merges and the detector observes the new
  carriers. `autoRemoveMergedWorktreeAndBranch` cannot fire: the hygiene branch has no session link
  (`task-pr-reconcile-scan.ts:102-107`).
- Undo (0c.4 as amended): before merge and before any publish, `discardCommitted`; after merge or publish,
  not offered (per-task restore in P4 instead). The UI Undo click is the authorization (D6).
- Failure: git/port errors → typed RPC result, no partial commit shown as success; base unreadable → plan
  `error` state "Could not read git history".
- Verification seam: service spec with fake port and in-memory fs: unconfirmed → no write; subset → only subset
  written in `targetWorktree`, open root bytes unchanged; failing item reported; `queueCap` chunking with
  `queueCap=2` and 3 terminal rows (X1.2, R1 "test with 3"); `hookEnabled=false` → `plannedCloseOutRuns: 0`;
  empty apply and commit failure call `abortPrepared`, never `discardCommitted`; undo calls `discardCommitted`
  with the recorded sha; restart path uses `describeBatch` and hides Undo when `published`.
  Handler spec for the four methods.
- Files: CREATE `libs/backend/task-specs/src/lib/hygiene/task-hygiene-batch.service.ts` (+ spec),
  `libs/shared/src/lib/types/rpc/rpc-tasks-hygiene.types.ts`,
  `libs/backend/rpc-handlers/src/lib/handlers/tasks-hygiene-rpc.handlers.ts` (+ spec); MODIFY
  `libs/backend/task-specs/src/lib/di/tokens.ts`, `di/register.ts`, `src/index.ts`,
  `libs/backend/rpc-handlers/src/lib/host-profile/manifest.ts` (new `tasksHygiene` entry, F5),
  `libs/backend/rpc-handlers/src/lib/handlers/index.ts`, `libs/shared/src/lib/types/rpc.types.ts`,
  `apps/ptah-electron/src/di/expected-resolvable.ts`.

#### 10. Review stale tasks dialog — doctor rows (renderer)

- `TaskDoctorBatchDialogComponent` beside `TaskSweepDialogComponent` with the design §9 inputs/outputs, own
  `DIALOG_FOCUSABLE` selector, states table §3.1; Manage menu item + `aria-label` in
  `task-board-header.component.ts`; store methods `openDoctorBatch/applyDoctorBatch/undoDoctorBatch/viewDoctorBatchChanges`.
  "View changes" (`doctorBatchViewChanges`, design §3.1/§9) calls `tasks:hygieneDiff` and renders the per-file
  patches inline in a collapsible, scrollable monospace region inside the result state (no new window; truncated
  → "Diff truncated — open the worktree to see all changes" with the `targetWorktree` path).
  P3 renders "Fix task files" only; retirement groups arrive in P4 (component renders any group present).
- Verification seam: component spec (default selection from `defaultSelected`, counts, X1 sentence, focus trap
  wrap, Escape during applying keeps the batch); `typecheck-templates`; Electron visual review both themes.
- Files: MODIFY `task-maintenance-dialog.component.ts` (+ spec), `task-board-header.component.ts` (+ spec),
  `tasks-store.service.ts` — P3 touches the store only after P1 merges (see overlap table).

### P4 — 0e retirement queue

#### 11. Carrier model: `superseded_by`, archive label, relations

- `superseded_by: z.string().nullish()` in `TaskFrontmatterSchema` (`task-frontmatter.ts:34-69`), lifted in
  `parseTaskFile` (warning on non-TaskIdRef value). Archive tag = reserved label `archived` in existing
  `labels` (no new field). `TaskSpecSummary` gains `supersededBy: string | null` and `archived: boolean`
  (derived: `labels` contains `archived`). Index: migration `0090_task_specs_superseded_by` adds
  `superseded_by TEXT` to `task_specs`; insert/upsert/rowToSummary updated.
- Doctor: `dangling_relation` also checks `superseded_by` (0e.5). Relations pointing at an archived task
  stay non-dangling because the folder stays in place (0e.8, 0e.10); test pins it. Archived tasks keep a
  valid carrier, so they are never in the excluded list (0e.7).
- Files: MODIFY `task-frontmatter.ts` (+ spec), `task-index.store.ts` (+ spec), `task-doctor.service.ts` (+ spec),
  `task-spec.types.ts`; CREATE migration `0090_*.ts` (+ spec). Assumption: the scanner's `knownFolders` and the
  `TaskIdRef` guard need no change — check `task-scanner.service.ts:112-113,173-175`.

#### 12. Retirement rows in the hygiene planner (0e.1-0e.4, 0e.11)

- Candidate sources: 0b `merged` on any non-terminal carrier (`backlog`, `blocked`, `in_progress`,
  `in_review` — F9.1, 0e.11, design §3.1 "Merged on main"); doctor `status_contradicted_by_artifacts`
  (`task-doctor.service.ts:294`); explicit successor detection — `superseded` rows only where a later task's
  `duplicates`/`relates_to` names the candidate (proposed `superseded_by`). Age orders only.
- Row rules: strong `merged` (any non-terminal carrier, including `in_progress`/`in_review`) →
  `changes: ['+ archive tag']`, `becomesTerminal: false`, carrier `status` untouched (U3; already effective
  `done` via 0d) — patch `{ labels: [...labels, 'archived'] }` only;
  weak `merged`, `superseded`, `artifacts` → `['status: <s> → cancelled', '+ superseded_by: <id>' (when known),
  '+ archive tag']`, `becomesTerminal: true`, patch `{ status: 'cancelled', labels: [...labels, 'archived'],
  superseded_by? }`. All retirement rows `defaultSelected: false`. Writes use `notify:false` (only `updated`
  changes otherwise, 0e.4). Trailer: `Ptah-Hygiene: <taskId> <kind> from=<status>` records the carrier status
  before the patch for both shapes.
- Restore (0e.9): RPC `tasks:hygieneRestore { workspaceRoot?, taskId }` = a one-row batch on its own hygiene
  branch: always remove the `archived` label and clear `superseded_by`. Status (F9.2): only when the current
  carrier status is `cancelled` is it rewritten — to `from=<status>` of the newest
  `Ptah-Hygiene: <taskId> ...` trailer reachable from the base branch, read through
  `TaskHygieneGitPort.latestHygieneTrailer(mainRoot, taskId)` (Comp 7; the Electron adapter runs
  `git log -1 --grep`), or `backlog` with "(inferred)" when it returns null. A `fromStatus` that is not a valid
  `TaskStatus` is treated as null. Any other current status (e.g. an archive-only `in_review` row) is
  left as is.
- Verification seam: planner spec (strong-merged `in_review` → archive-only row, `defaultSelected: false`,
  patch without `status`); restore spec (`cancelled` + trailer → prior status; `cancelled` without trailer →
  `backlog` inferred; `in_review` archived → label removed, status unchanged).
- Files: MODIFY `task-hygiene-batch.service.ts` (+ spec), `rpc-tasks-hygiene.types.ts`,
  `tasks-hygiene-rpc.handlers.ts` (+ spec), `libs/shared/src/lib/types/rpc.types.ts` (`tasks:hygieneRestore`),
  `libs/backend/task-specs/src/lib/hygiene/task-hygiene-git.port.ts` (`latestHygieneTrailer` is added in P4,
  with the null object), `apps/ptah-electron/src/di/task-hygiene-git.adapter.ts` (+ spec: trailer parse, no
  match → null).

#### 13. Harvest guard and close-out suppression for retired tasks (0e.6, X1)

- Harvester: `HarvestedSpec` gains `retired: boolean` (`superseded_by` present or `archived` label) from
  `extractSpec` (`spec-extractor.ts:496`). In `harvestCompletedSpec` (`spec-harvester.service.ts:362-373`):
  `retired && taskStatus === 'cancelled'` → no `reconcileTaskEvents`, no grade, marker written, exit
  `skipped-retired` (new `SpecHarvestExit` member). `cancelled` without the mark keeps today's `failed`.
  F15 (Verified `spec-harvester.service.ts:102-108,238`): `TASK_OUTCOME_BY_EXIT` is an exhaustive `Record`, so
  add `'skipped-retired': 'not-completed'` (existing outcome member; no `TaskHarvestResult` widening); the
  `harvest()` loop counts it as neither harvested nor failed. The marker hashes `task.md`
  (`spec-extractor.ts:423,428`), so a later restore re-harvests normally.
- Detector: observation carries `retired`; `journalInTransaction` (`sqlite-task-end.store.ts:735-756`) records a
  terminal entry of a retired carrier with `noRunReason: 'retired'` (new member of the stored no-run reason
  union). Portable: any clone that pulls the merged batch suppresses the same runs.
- Migration `0091_task_end_retired_reason` is MANDATORY (F3, D19). Verified: `no_run_reason` carries
  `CHECK (no_run_reason IS NULL OR no_run_reason IN ('baseline', 'hook-disabled'))`
  (`0072_task_end_hook.ts:33`); `task_end_runs.transition_id` REFERENCES `task_end_transitions(transition_id)`
  (`:40`); connections open with `foreign_keys = ON` (`sqlite-connection.service.ts:107`). SQLite cannot alter a
  CHECK, so the table is rebuilt. It must use the `run` path (`migrations/index.ts:140`; the runner calls
  `run(db)` outside any transaction, `migration-runner.ts:260,302`), because `PRAGMA foreign_keys` is ignored
  inside a transaction (precedent comment `0035_skill_synthesis_budget_stage.ts:14-17`). The `run` path has no
  in-lock peer check of its own (Verified: `migration-runner.ts:302-311` calls `run(db)` directly; only the
  `sql` path re-reads the ledger under the lock, `:333-345`), so `run(db)` carries it (N3). Shape:
  ```
  db.exec('PRAGMA foreign_keys = OFF');
  try {
    db.exec('BEGIN IMMEDIATE');
    try {
      if (db.prepare('SELECT 1 FROM schema_migrations WHERE version = ?').get(91) !== undefined) {
        db.exec('COMMIT'); return;            // a peer (Electron / CLI) applied it meanwhile
      }
      DROP TABLE IF EXISTS task_end_transitions_new;   // leftover of a crashed earlier attempt
      CREATE TABLE task_end_transitions_new (...);      // 0072 columns verbatim, CHECK widened to
                                                        // ('baseline', 'hook-disabled', 'retired')
      INSERT INTO task_end_transitions_new SELECT * FROM task_end_transitions;
      DROP TABLE task_end_transitions;
      ALTER TABLE task_end_transitions_new RENAME TO task_end_transitions;
      recreate idx_task_end_transitions_task_episode;
      PRAGMA foreign_key_check → any row → throw;
      db.exec('COMMIT');
    } catch (err) { db.exec('ROLLBACK'); throw err; }
  } finally { db.exec('PRAGMA foreign_keys = ON'); }
  ```
  Every failure inside the transaction rolls back before the `finally`, so `PRAGMA foreign_keys = ON` never runs
  inside an open transaction (where SQLite ignores it). The runner then writes the ledger row
  (`INSERT OR REPLACE`, `:314-318`), which is harmless after a peer applied it. Not re-runnable by design (runner
  applies each version once, as `0035` documents). Assumption: no trigger or view references the table —
  implementer greps the migrations folder for `task_end_transitions` before writing it.
- Migration spec: a DB at 0090 with one transition + one run referencing it migrates; the run row still joins;
  inserting `no_run_reason = 'retired'` succeeds; `'bogus'` still fails; `PRAGMA foreign_keys` reads 1 after.
  N3 vectors: ledger already holds version 91 when `run(db)` starts → no rebuild, table unchanged, FK reads 1;
  a stale `task_end_transitions_new` table present → migration succeeds; a forced failure mid-body (e.g. a
  stubbed statement throws) → error rethrown, original `task_end_transitions` intact, no open transaction
  (`db.inTransaction === false`), FK reads 1.
- Verification seam: harvester spec (retired cancelled → no `reconcileTaskEvents` call, no grade; unmarked
  cancelled → `failed`); store spec (retired terminal entry → no run); detector spec.
- Files: CREATE `libs/backend/persistence-sqlite/src/lib/migrations/0091_task_end_retired_reason.ts` (+ spec);
  MODIFY `libs/backend/persistence-sqlite/src/lib/migrations/index.ts`,
  `libs/backend/skill-synthesis/src/lib/spec-extractor.ts`, `spec-harvester.service.ts` (+ specs),
  `libs/backend/task-end-hook/src/lib/persistence/sqlite-task-end.store.ts`, `task-end-store.interface.ts`,
  `task-end-row.mapper.ts`, `trigger/task-end-transition-detector.ts` (+ specs),
  `libs/shared/src/lib/types/task-end-hook.types.ts` (N4: `'retired'` appended to `TASK_END_NO_RUN_REASONS`,
  `:65-69`; `TaskEndStoredNoRunReason` (`:73`) derives from it, so the store interface (`task-end-store.interface.ts:6,68`)
  and row mapper (`task-end-row.mapper.ts:7,50`) pick it up by type; check any exhaustive switch or label map
  over `TaskEndNoRunReason` in shared/renderer code with `ptah_lsp_references`).

#### 14. Renderer: archived filter, archived card, retirement groups

- Filter `showArchived` (default false, in `EMPTY_FILTER`, persisted), `archivedCount`; archived cards hidden
  unless on; card dashed border + "archived" badge + "Replaced by" crumb; status-menu "Restore from archive"
  → `tasks:hygieneRestore`; dialog renders the three retirement groups. Bulk actions skip archived? No — only
  sibling rows are skipped (0f.6).
- Filter contract (F10, Verified `libs/shared/src/lib/types/task-filter.ts:153,176,341-346`): `TaskFilterSpec`
  gains `showArchived: boolean`, `EMPTY_TASK_FILTER.showArchived = false`. `isTaskFilterActive` returns true
  when `showArchived === true` (non-default, so "Clear" is enabled and resets it, design §142/§328).
  `filterTasks` must NOT take the `!isTaskFilterActive` fast path while archived rows would leak: the fast path
  becomes `return tasks.filter((t) => !t.archived)` when `!filter.showArchived`, and the full path also drops
  `task.archived === true` unless `showArchived`. `archivedCount` is computed by the store from the unfiltered
  board rows; `tasks:board` keeps calling `index.list(root)` without filters, so archived rows still reach the
  renderer. Spec vectors: empty filter hides archived; `showArchived` alone shows them and is "active"; text
  facet + archived row hidden unless `showArchived`.
- Store counts (design §3.3, PR #1698 review): while `showArchived` is off, `totalIndexed`, `totalCount`,
  `board().total` and `filteredEmpty` count only non-archived rows, so an all-archived workspace shows the
  empty board (with the "N archived" toggle), not an unclearable "no tasks match" state. `archivedCount`
  alone reads the unfiltered rows.
- Saved views: `task-views.service.ts` `FilterFieldComparators` maps every `keyof TaskFilterSpec`, so it gains
  a `showArchived` comparator (strict boolean equality) or the renderer does not compile.
- Files: MODIFY `filter/task-filter-bar.component.ts`, `board/task-card.component.ts`,
  `task-maintenance-dialog.component.ts`, `tasks-store.service.ts`, `services/task-views.service.ts`,
  `libs/shared/src/lib/types/task-filter.ts`,
  `libs/shared/src/lib/types/task-filter.schemas.ts` (+ specs). `TaskFilterSpecSchema` carries a compile-time
  proof against `TaskFilterSpec` and parses saved views and RPC filters, so `showArchived` is
  `z.boolean().default(false)` there: saved views and callers without the field stay valid.

### P5 — 0f sibling worktrees, D15 guard, S1 (split: P5a ships first, P5b later — D24)

P5a = Comp 15 part A + Comp 16 part A + Comp 18 (S1). P5b = Comp 15 part B + Comp 16 part B + Comp 17.
P5a touches no file of P1-P4 except `tasks-rpc.handlers.ts` and `task-index.service.ts` (Revision 2: the
overlay guard moved into `task-index.service.ts`, so P5a no longer edits `task-end-hook/di/register.ts`), and
lands before them, so they rebase on it.

#### 15. Worktree-aware visibility (0f.1, 0f.4, 0f.5)

- Part A (P5a): `GitTaskFolderVisibility` gains `describeWorktrees(root, opts?: { refresh?: boolean }): Promise<WorktreeTaskFolders>`
  = `{ listed: boolean; worktrees: Array<{ path: string; branch: string | null; isMain: boolean; folderNames: string[] }> }`
  (own root excluded from `worktrees`, main kept with `isMain`). It reuses ONLY the worktree half of the scan —
  `worktreeSpecDirs` (`git-task-folder-visibility.service.ts:430`) and `scanSpecsDir` (`:564`) — never the
  `git fetch` / `ls-tree origin/main` half (`:475-560`), so S1 and root admission never touch the network. Own
  per-root cache with `VISIBILITY_CACHE_TTL_MS` (`:60`) and shared in-flight promise; `refresh: true` bypasses the
  cache once (F2 cache-miss rule). `listBeyondWorkspace` keeps its behaviour and reuses the same worktree
  discovery. `listed: false` when `git worktree list` fails (degradation code
  `task-visibility.worktree-list-failed` reused). `ITaskFolderVisibility` (`task-folder-visibility.port.ts`) and
  `NoOpTaskFolderVisibility` gain the method (No-op → `{ listed: false, worktrees: [] }`).
- Part B (P5b): worktrees with branch prefix `chore/task-hygiene-` are excluded from sibling rows (they are
  batch deliveries, not tasks).
- `SiblingTaskReader` (task-specs, P5b): for folders present only in a sibling, read and parse that sibling's
  `task.md` (bounded concurrency 8, skip unparseable silently) → `TaskSpecSummary` with
  `worktree: { path; branch }`; for IDs also in the open root, attach `siblingCopies: { path; branch }[]`.
  Removed worktree → disappears on next scan; per-worktree read errors contribute nothing.
- `tasks:board` result gains `siblings: TaskSpecSummary[]`; open-root rows carry `siblingCopies`. Siblings are
  never written to the index, so reconciler, sweep, detector and hygiene batches cannot see them (0f.6).
- Files: Part A — MODIFY `libs/backend/task-specs/src/lib/git-task-folder-visibility.service.ts` (+ spec),
  `libs/backend/task-specs/src/lib/task-folder-visibility.port.ts` (+ No-op). Part B — MODIFY
  `task-spec.types.ts` (`worktree?`, `siblingCopies?`), `tasks-rpc.handlers.ts` (board), `rpc-tasks.types.ts`;
  CREATE `libs/backend/task-specs/src/lib/sibling-task-reader.ts` (+ spec).

#### 16. Repository-scoped root admission and routing (0f.3)

- Two resolvers (F2, D17). `resolveRoot` (`tasks-rpc.handlers.ts:1466-1481`) stays as is — sync, open folder
  only — for every workspace-level, bulk or destructive method: `tasks:list`, `create`, `sweepFinished`,
  `bulkUpdateStatus`, `bulkUpdateLabel`, `generateRegistry`, `board`, `reindex`, `adopt`, `doctorPlan`,
  `getViews`, `saveViews`, `rows` (P1), `prScanStatus` (P1), and all `tasks:hygiene*` / `gitReconcileReport`
  methods. New `async resolveTaskRoot(requested): Promise<{ root: string; scope: 'open' | 'sibling'; openRoot: string }>`
  (`openRoot` = the open workspace folder that admitted the request; equals `root` for `scope: 'open'`; used by
  P5b writes to refresh `describeWorktrees(openRoot)` and broadcast `tasks:changed` for it, N4) is used
  ONLY by the seven per-task methods: `get`, `getDigest`, `getArtifact`, `readFolderMarkdown`,
  `listFolderEntries` (Part A, P5a — the S1 reads) and `updateStatus`, `updateMetadata` (Part B, P5b).
- Admission rule (as shipped in P5a, PR #1697): `requested` absent or an open folder itself → `scope: 'open'`.
  A path inside an open folder is NOT admitted by `isAuthorizedWorkspace` first: it is matched against the
  registered worktrees before that lexical fallback, so a worktree nested under `<mainRoot>/.claude-worktrees/`
  is `scope: 'sibling'` and stays index-free. Known gap (follow-up, PR #1698 review): a nested hygiene
  worktree (`chore/task-hygiene-*`) is excluded from the sibling match and still falls through to
  `scope: 'open'`; P5b must refuse it explicitly before the fallback. Otherwise, for each `workspace.getWorkspaceFolders()` entry: `describeWorktrees(folder)`; compare
  `fs.realpath(requested)` with `fs.realpath(worktree.path)` by exact equality (normalize; lower-case on win32 —
  rule copied from `tasks-namespace.builder.ts:973-994`; never `isPathWithinRoots`, so a subdirectory of a
  sibling is refused). On no match, retry once with `{ refresh: true }` (a worktree created in the last 60 s).
  Match → `{ root: normalizeWorkspaceRoot(worktree.path) /* the registered path, not caller input */, scope:
  'sibling' }`; `realpath` ENOENT, `listed: false` or no match → `UNAUTHORIZED_WORKSPACE`. Hygiene worktrees
  (`chore/task-hygiene-*`) are refused (they are not tasks).
- Sibling scope is index-free (D18): handlers skip `index.ensureStarted` for `scope: 'sibling'`.
  `getDetail`, `readArtifact` and the digest read the folder from disk (Verified: `getDetail` parses the
  carrier and lists the folder, `task-index.service.ts:438-466`; the digest stats entries,
  `task-digest.service.ts:215-226`). Their one index touch, the overlay lookup
  `isTaskMerged(root)` → `mergedTaskIds(root)`, starts an identity probe for an unknown root that ends in
  `notifyStatusOverlayChanged(root)` (`task-end-hook/di/register.ts:66-73`), which would make the detector
  `taskIndex.list(siblingRoot)` → `ensureStarted` (`task-index.service.ts:402-407`) — the watcher/README leak
  by the back door. Fix in P5a (N1, single choke point): `TaskIndexService.isStarted(root): boolean`
  (`this.states.get(normalizeWorkspaceRoot(root))?.started === true`; `states` map `:159`, `started` latched
  synchronously in `ensureStarted`, `:216-260`), and `notifyStatusOverlayChanged` itself returns before
  `fireChange` when `!this.isStarted(root)`. This covers every overlay caller — the probe
  (`task-end-hook/di/register.ts:72`), close-out (`task-close-out.service.ts:114`), activation (`:191`) and P2's
  `GitMergedEvidenceService.peekStrong` — so no caller-side guard is needed and `register.ts` is not edited in
  P5a. Dropping a notify for an unstarted root loses nothing: no subscriber holds state for it, and its first
  `ensureStarted` reads the overlay fresh. The probe still caches the repo id, so the next read of that root
  gets the overlay. Writes (Part B): `writer.updateStatus/updateMetadata(...,
  { notify: false })` (option added by P3 Comp 8, so P5b lands after P3), then the handler calls
  `describeWorktrees(openRoot, { refresh: true })` and broadcasts `tasks:changed` for the OPEN root with no
  folder names, so the renderer refetches the board including `siblings`.
- Renderer (Part B): sibling-row actions pass `workspaceRoot: row.worktree.path`; bulk actions skip sibling
  rows and report "not attempted".
- Verification seam: handler spec — registered worktree outside the open folder admitted for the seven
  methods and returns the registered path; same path refused by `tasks:board`, `sweepFinished`,
  `bulkUpdateStatus`, `create`, `reindex`; subdirectory of a sibling refused; unregistered path refused;
  worktree created after the cache filled admitted via the refresh retry; `git worktree list` failure → today's
  rule only; sibling `get`/`getDigest` never call `ensureStarted` (spy) and no `README.md` is written; sibling
  `updateStatus` calls the writer with `notify: false` and broadcasts for `openRoot`. Index spec:
  `notifyStatusOverlayChanged` on an unstarted root fires no event and starts nothing; on a started root fires
  once. Store spec (P5b): sibling row status change sends the worktree root.
- Files: Part A — MODIFY `libs/backend/rpc-handlers/src/lib/handlers/tasks-rpc.handlers.ts` (+ spec),
  `libs/backend/task-specs/src/lib/task-index.service.ts` (+ spec, `isStarted` + gate in
  `notifyStatusOverlayChanged`). Part B — MODIFY `tasks-rpc.handlers.ts`
  (+ spec), `tasks-store.service.ts`, `board/task-card.component.ts`.

#### 17. D15 default-root guard (0f.7)

- In `ready()` (`tasks-namespace.builder.ts:913-926`), for `create` and `update` only: when `worktreePath` is
  absent and the caller session (`getCallerSessionId()`) maps through a new optional dep
  `getSessionWorktree?: (sessionId: string) => string | null` to a worktree whose canonical path differs from the
  workspace root → `{ ok: false, code: 'WORKTREE_REQUIRED', error: "This session works in <path>. Pass worktreePath: '<path>'." }`.
  Reads are unaffected.
- `code` forwarding (F13.2, Verified `tasks-namespace.builder.ts:1189-1190`): today `update` returns
  `{ ok: false, error: context.error }` and drops any code. `ReadyResult`'s failure arm gains
  `code?` typed as the existing `TaskMutationResult['code']` (which already carries `'INVALID_ARGS'`, `:1184`;
  add `'WORKTREE_REQUIRED'` to it) and both `create` and `update` return
  `{ ok: false, error: context.error, ...(context.code ? { code: context.code } : {}) }`.
- Caller session (F13.2): `update(args, callerSessionId?)` already receives an id (`:1180`). When it is absent
  or a native tab id, resolve it the way the builder already does for other namespaces —
  `resolveCallerLiveSessionId()` (`ptah-api-builder.service.ts:983,1070,1078`) — before the lookup.
  `getSessionWorktree` is bound in `ptah-api-builder.service.ts` from the injected `taskSessionStore`
  (`:620-629`): `(sessionId) => this.taskSessionStore?.getOrganization(root, sessionId)?.worktreePath ?? null`
  (same call shape as `:1048-1052`). No new token. Store unbound (VS Code / CLI) → `null` → guard inactive.
- Files: MODIFY `libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/tasks-namespace.builder.ts`
  (+ spec), `libs/backend/vscode-lm-tools/src/lib/code-execution/ptah-api-builder.service.ts` (+ spec).

#### 18. S1 session inspector resolution (0f-S1)

- Shared: `SessionTaskLinkSummary.resolution?: { resolvedFrom: 'worktree'|'main'|'main-worktree-removed'|'main-worktrees-unchecked'; root: string; branch: string | null; searchedWorktrees: number }`
  (design §9 names `resolvedFrom`, `resolvedBranch`, `resolvedPath`, `searchedWorktrees` map to these).
- Backend, ONE shared resolver for both sidebar and inspector paths (F1, D16). Verified: the sidebar's
  primary path is `session:list` → `findMissingTaskIds` (`session-rpc.handlers.ts:669-675,826-859`), which
  computes `missing` from `taskIndex.list(workspacePath)` for every page row and feeds
  `toSessionOrganizationSummary(..., missingTaskIds)` (`:726-731`); the renderer's `organizationCache` serves that
  row first (`session-task-reader.ts:171-176`). `session:getOrganization` / mutations use `withMissingTasks`
  (`session-organization-rpc.handlers.ts:380-410`). Both are replaced by calls to:
  `TaskLinkResolver.resolve(workspaceRoot, links: ReadonlyArray<{ taskId: string; sessionWorktreePath: string | null }>): Promise<TaskLinkLookup>`
  where `type TaskLinkLookup = (taskId: string, sessionWorktreePath: string | null) => SessionTaskLinkResolution | 'missing' | undefined`
  is declared in `libs/shared/src/lib/types/session-organization.types.ts` (so session-organization never imports
  task-specs). Results are keyed internally by the pair (`(sessionWorktreePath ?? '') + '\0' + taskId`, N2), so two
  sessions on one page that link the same task from different worktrees get their own resolution; `undefined`
  = a pair not passed to `resolve`.
  in task-specs (`libs/backend/task-specs/src/lib/task-link-resolver.ts`, token
  `TASK_SPECS_TOKENS.TASK_LINK_RESOLVER = Symbol.for('TaskSpecsTaskLinkResolver')`), injected
  `{ isOptional: true }` in both handlers (absent → today's behaviour). Per call: one `index.list(workspaceRoot)`
  (as today) and one `describeWorktrees(workspaceRoot)` (60 s cache, no network) — never per link.
  Candidate order per link — the session's `worktreePath` if it is a listed worktree, other listed worktrees,
  then the main/open root; a worktree "has" the task when its `folderNames` (from the same scan) contain the id
  (no extra `fs` call, no index start on worktree roots). `missing` only when no candidate has the folder (S1.4).
  `listed === false` → main-only lookup, `resolvedFrom: 'main-worktrees-unchecked'`, and never `missing`
  because of that failure alone (S1.6). Session `worktreePath` no longer listed and the folder in main →
  `main-worktree-removed` (S1.5). Hygiene worktrees are not candidates. `session:list` passes the resolution
  through `toSessionOrganizationSummary` the same way it passes `missingTaskIds` today: the helper's third
  argument (`session-organization.service.ts:175-179`) changes from `missingTaskIds: ReadonlySet<string>` to
  optional `taskLinks?: TaskLinkLookup`; each link reads `taskLinks?.(task.taskId, stored?.worktreePath ?? null)`
  → `'missing'` sets `missing: true`, an object sets `resolution`, `undefined`/absent → `missing: false`, no
  `resolution`. The service's own call (`:886`, today `new Set()`) omits the argument. Callers:
  `session-rpc.handlers.ts:726`, `session-organization-rpc.handlers.ts:310`.
- Renderer `SessionTaskReader`: `TaskLink.workspaceRoot` = `lead.resolution?.root ?? tab workspace`; all reads
  (digest, artifact, readFolderMarkdown, listFolderEntries, openDocument path) use it (S1.3); those RPCs accept
  the worktree root through Comp 16 part A (`resolveTaskRoot`, sibling scope, index-free) — this is why Comp
  15A and 16A ship in P5a. Opening a document path under a registered worktree is already admitted by
  `file-link-root-policy.ts:333` (reviewer-verified). `tasks:changed` filter compares against the resolved root.
  Inspector line per design §3.5.
- Verification seam: `task-link-resolver.spec.ts` (S1.1, S1.2, S1.4, S1.5, S1.6; one `describeWorktrees` and
  one `index.list` per call for a 20-link page; N2 vector: two links with the same `taskId` and different
  `sessionWorktreePath` — one removed worktree, one live — resolve `main-worktree-removed` and `worktree`
  respectively); `session-rpc.handlers.spec.ts` (`session:list` page row whose
  task lives only in the session's worktree → not `missing`, resolution `worktree`);
  `session-organization-rpc.handlers.spec.ts` (same through `session:getOrganization`);
  `session-task-reader.spec.ts` (digest + preview + open use the resolved root);
  `inspector-task-section.component.spec.ts` copy per state.
- Files (all P5a): CREATE `libs/backend/task-specs/src/lib/task-link-resolver.ts` (+ spec); MODIFY
  `libs/backend/task-specs/src/lib/di/tokens.ts`, `di/register.ts`, `src/index.ts`,
  `libs/shared/src/lib/types/session-organization.types.ts`,
  `libs/backend/rpc-handlers/src/lib/handlers/session-rpc.handlers.ts` (+ spec),
  `libs/backend/rpc-handlers/src/lib/handlers/session-organization-rpc.handlers.ts` (+ spec), `libs/backend/session-organization/src/lib/session-organization.service.ts`
  (`toSessionOrganizationSummary`, `:175`; + spec), `libs/frontend/chat/src/lib/components/organisms/session-inspector/session-task-reader.ts` (+ spec),
  `inspector-task-section.component.ts` (+ spec), `apps/ptah-electron/src/di/expected-resolvable.ts`.

## Integration architecture

- Data flow (0d): `TaskIndexService.list` → overlay `mergedTaskIds` (store) + `gitEvidence` (peek cache) →
  `effectiveTaskStatus` → board/MCP. Cache refresh → `notifyStatusOverlayChanged(root, changedIds)` →
  `reason: 'overlay'` → detector ignores; `tasks:changed` → renderer delta refresh (≤ 20 ids) or full.
- Data flow (S1, P5a): `session:list` / `session:getOrganization` → `TaskLinkResolver` (index.list once +
  describeWorktrees once) → `resolution` on each link → inspector reads via `resolveTaskRoot` (sibling scope,
  index-free).
- Data flow (batch): dialog → `tasks:hygienePlan` (doctor + evidence + artifacts, read-only) → user selection →
  `tasks:hygieneApply` → port `prepare` → writer (`notify:false`) in hygiene worktree → port `commit` → result
  → user merges the branch (PR outside the host) → main watcher → index → detector (retired rows suppressed,
  repairs ≤ queueCap) → board.
- State: evidence cache in memory per git common dir + base sha; plan cache 15 min; batch registry in memory
  (git is the durable record); scan-status holder in memory per root; excluded rows and `superseded_by` in
  SQLite.
- External boundaries: all RPC params Zod-parsed (`tasks-rpc.schema.ts` pattern); task IDs via `TaskIdRef`;
  git as argument arrays only; per-task roots via `resolveTaskRoot` (seven methods), all others via
  `resolveRoot`; hygiene `discardCommitted` refuses anything but its own unpublished, unmerged, clean, host-shaped
  batch; branch deletion is compare-and-delete.
- Failure and rollback: batch item failures are per row; nothing applied or commit failure → `abortPrepared`,
  result `failed`; undo = `discardCommitted` before merge/publish, per-task restore after merge.
- Observability: one logger line per evidence read (base, sha, commitsRead, ms); hygiene apply summary line;
  degradation reporter code `task-visibility.worktree-list-failed` reused.

## Architecture-level quality requirements

- Functional: acceptance IDs mapped in the table below.
- Performance: evidence read once per base-sha change (incremental afterwards); sibling scan shares the 60 s
  visibility cache; delta refresh ≤ 20 rows per push.
- Security: root admission widened only for seven per-task methods and only to the exact registered path of a
  worktree of an open folder's repository; reading a sibling never starts a watcher or writes into it; no
  string-built git commands; no push or PR from the host in phase 0.
- Maintainability: no new vscode-core imports in task-specs (port + Electron adapter); rpc-handlers reaches
  task-end-hook only through a mirrored `Symbol.for` token; new RPC types in domain files.
- Testability: every acceptance criterion has a unit spec; git behaviour has temp-repo integration specs.

| PR | Acceptance IDs |
|---|---|
| P1 | 0a.1, 0a.2, 0a.3, 0a.4 (guard), 0a.5, 0a.6, 0a.7 |
| P2 | 0b.1-0b.8, 0d.1-0d.8 |
| P3 | 0c.1-0c.7, X1.1-X1.4 |
| P4 | 0e.1-0e.12 |
| P5a | 0f-S1.1-S1.7 (and 0f.3 for reads) |
| P5b | 0f.1-0f.7 |

## Changed public exports (callers to check)

| Export | Package | Change | Known callers |
|---|---|---|---|
| `effectiveTaskStatus` | task-specs | 2nd param `boolean` → `MergeKnowledge` | `task-index.service.ts:414,503`, `task-status-overlay.spec.ts` |
| `TaskStatusOverlay` | task-specs | + optional `gitEvidence` | `task-end-hook/di/register.ts:54`, test doubles in `task-index.service.spec.ts:1910`, `task-digest.service.spec.ts:85`, `task-close-out.service.spec.ts:31` |
| `TaskIndexService.isTaskMerged` / `withEffectiveTaskStatus` | task-specs | replaced by `mergeKnowledge` / new param type | `task-digest.service.ts:226,311`, `task-index.service.ts:461` |
| `TaskSpecSummary` | shared | + `claim`, `mergedEvidence?`, `supersededBy`, `archived`, `worktree?`, `siblingCopies?` | all board/list consumers (additive) |
| `SessionTaskLinkSummary` | shared | + `resolution?` | session-organization service, chat renderer |
| `ITaskFolderVisibility` | task-specs | + `describeWorktrees` | `NoOpTaskFolderVisibility`, writer create path |
| `TasksBoardResult` | shared | + `siblings` (P5b) | renderer store (`TasksDoctorAction` unchanged, D22) |
| `TASK_END_TOKENS` | task-end-hook | + `PR_SCAN_STATUS` | rpc-handlers mirror literal |
| `HarvestedSpec`, `SpecHarvestExit` | skill-synthesis | + `retired`; + `skipped-retired` | harvester, harvest stats consumers |
| New: `GitMergedEvidenceService`, `evidenceForTask`, `TaskHygieneBatchService`, `TASK_HYGIENE_GIT_PORT`, `SiblingTaskReader`, `TaskLinkResolver` | task-specs | new | Electron composition, rpc-handlers |
| `TaskIndexChangeEvent.reason`, `TasksChangedNotification.reason` | task-specs, shared | + `'overlay'` | detector, `session-auto-link.service.ts`, `task-end-hook.activation.ts`, tasks-rpc broadcast, renderer store |
| `TaskIndexService.notifyStatusOverlayChanged` | task-specs | P5a: no-op unless `isStarted(root)`; P2: `taskId?` → `taskIds?: readonly string[]`, emits `'overlay'` | `task-close-out.service.ts:114`, `task-end-hook/di/register.ts:72`, `task-end-hook.activation.ts:191`, `GitMergedEvidenceService` |
| `TaskIndexService.isStarted` | task-specs | new | `notifyStatusOverlayChanged` (internal), `tasks:gitReconcileReport` |
| `addManagedWorktree` | vscode-core | + optional `{ startPoint }` | unchanged callers `agent-worktree-admin.ts:109`, `git-namespace.builder.ts:195` |
| `TaskFilterSpec`, `isTaskFilterActive`, `filterTasks` | shared | + `showArchived`; archived rule | board store, filter bar |
| `toSessionOrganizationSummary` | session-organization | 3rd arg: `ReadonlySet<string>` → optional `TaskLinkLookup` (N2) | `session-rpc.handlers.ts:726`, `session-organization-rpc.handlers.ts:310`, `session-organization.service.ts:886` (omits it) |
| `TaskLinkLookup` | shared | new type | `TaskLinkResolver`, `toSessionOrganizationSummary` |
| `TASK_END_NO_RUN_REASONS` / `TaskEndStoredNoRunReason` | shared | + `'retired'` (P4) | `task-end-store.interface.ts`, `task-end-row.mapper.ts` |
| `TaskHygieneGitPort` | task-specs | `describeBatch` + `subject`/`trailers` (P3); + `latestHygieneTrailer` (P4) | Electron adapter, null object, batch service |

## Team-leader handoff

- Recommended executors: backend-developer for components 2-9, 11-13, 15-17 (services, ports, migrations,
  handlers); frontend-developer for 1 (store part), 3 (drawer), 10, 14, 18 (renderer part); senior-tester for the
  temp-repo integration specs (4, 7) and X1 three-task test.
- Complexity: HIGH overall (git-derived state, bulk writes, trust boundary change); per PR: P5a M, P1 M,
  P2 M-H (store/detector semantics), P3 H (destructive git paths), P4 M-H (table rebuild), P5b M.
- Dependencies and ordering (component level, D24):

```
P5a (S1: 15A, 16A, 18) ──> merges first
   ├──> P1 ───────────────┐
   ├──> P2 ───────┐       │
   └──> P3 ───────┼───────┴──> P5b (15B, 16B, 17: store after P1, card after P2, writer notify after P3)
                  └─────────────> P4 (needs P2 evidence + store guard, P3 service/port/dialog, P1 dialog, P5b card)
```

  P5a has no dependency and lands first (user-reported S1). P1, P2, P3 start in parallel after P5a merges
  (they rebase over its `tasks-rpc.handlers.ts` and `task-index.service.ts` edits). P2's renderer `'overlay'` routing and P3's store/dialog edits wait for P1. P5b waits for P1, P2 and P3.
  P4 starts after P2, P3 and P5b merge.
- Parallel-safe work / file overlap:

| File | P5a | P1 | P2 | P3 | P4 | P5b | Rule |
|---|---|---|---|---|---|---|---|
| `tasks-store.service.ts` | | x | x | x | x | x | serial: P1 → (P2, P3 either order) → P5b → P4 |
| `task-maintenance-dialog.component.ts` | | x | | x | x | | serial P1 → P3 → P4 |
| `task-card.component.ts` | | | x | | x | x | serial P2 → P5b → P4 |
| `tasks-rpc.handlers.ts` | x (`resolveTaskRoot`, 5 reads) | x (`rows`, `prScanStatus`) | | | | x (board, 2 writes) | serial P5a → P1 → P5b; P2/P3/P4 use new handler files |
| `rpc-tasks.types.ts` | | x | x (`'overlay'`) | | | x | append-only; rebase |
| `libs/shared/src/lib/types/rpc.types.ts` (`RpcMethods` + runtime allowlist) | | x | x | x | x | | append-only in the `tasks:*` blocks; rebase |
| `rpc-handlers/src/lib/host-profile/manifest.ts`, `handlers/index.ts` | | | x (`tasksEvidence`) | x (`tasksHygiene`) | | | one entry each; rebase |
| `task-spec.types.ts` (`TaskSpecSummary`) | | x | x | | x | x | append-only fields; rebase |
| `session-organization.types.ts` | x (`resolution?`, `TaskLinkLookup`) | | | | | | P5a only |
| `session-rpc.handlers.ts`, `session-organization-rpc.handlers.ts`, `session-organization.service.ts` | x | | | | | | P5a only |
| `task-specs/di/register.ts`, `tokens.ts`, `index.ts` | x | | x | x | | x | append-only; rebase |
| `task-index.service.ts` | x (`isStarted`, notify gate) | | x (`mergeKnowledge`, `'overlay'`) | | | | serial P5a → P2 |
| `git-task-folder-visibility.service.ts`, `task-folder-visibility.port.ts` | x (`describeWorktrees`) | | | | | x (hygiene exclusion) | serial P5a → P5b |
| `task-frontmatter.ts` | | x (`claim`) | | | x (`superseded_by`) | | serial P1 → P4 |
| `task-writer.service.ts` | | | | x (`notify`, `replaceCarrier`) | | uses option | P3 before P5b |
| `task-sweep.service.ts` | | | x | | | | P2 only |
| `task-doctor.service.ts` | | | | x | x | | serial P3 → P4 |
| `task-index.store.ts` | | x | | | x | | serial P1 → P4 |
| `persistence-sqlite/.../migrations/index.ts` + new migrations | | x (0089) | | | x (0090, 0091) | | serial; take next free numbers at implementation |
| `task-end-hook/di/register.ts` | | x (token) | x (`gitEvidence`, `'overlay'`) | | | | serial P1 → P2; rebase (P5a no longer edits it, N1) |
| `task-end-hook/di/tokens.ts`, `src/index.ts` | | x | | | | | P1 only |
| `task-end-transition-detector.ts`, `sqlite-task-end.store.ts` | | | x | | x | | serial P2 → P4 |
| `task-close-out.service.ts` | | | x (`notifyStatusOverlayChanged` ids) | | | | P2 only |
| `task-end-hook.activation.ts` (+ spec) | | x (activation) | x (`notifyStatusOverlayChanged` ids; `'overlay'` ignored at `:187`, N1) | | | | serial P1 → P2 |
| `session-auto-link.service.ts` (+ spec) | | | x (`'overlay'` ignored at `:332`, N1) | | | | P2 only |
| `libs/shared/src/lib/types/task-end-hook.types.ts` | | | | | x (`'retired'`, N4) | | P4 only |
| `task-hygiene-git.port.ts`, `task-hygiene-git.adapter.ts` | | | | x (port, `describeBatch` subject/trailers) | x (`latestHygieneTrailer`, N4) | | serial P3 → P4 |
| `worktree-node-modules.ts` (vscode-core) | | | | x | | | P3 only |
| `libs/shared/src/lib/types/task-filter.ts` | | | | | x | | P4 only |
| `tasks-namespace.builder.ts`, `ptah-api-builder.service.ts` | | | | | | x | P5b only |
| `expected-resolvable.ts` | x | x | | x | | | one entry each |

`host-source-registry.baseline.ts` is deliberately absent (D20).

- Files affected:
  - CREATE: `libs/backend/persistence-sqlite/src/lib/migrations/0089_task_specs_excluded.ts`,
    `0090_task_specs_superseded_by.ts`, `0091_task_end_retired_reason.ts` (+ specs);
    `libs/backend/task-specs/src/lib/task-link-resolver.ts` (P5a); `libs/backend/task-end-hook/src/lib/close-out/pr-reconcile-scan-status.ts`;
    `libs/backend/task-specs/src/lib/git-evidence/git-merged-evidence.service.ts`, `git-evidence-classifier.ts`;
    `libs/backend/task-specs/src/lib/hygiene/task-hygiene-git.port.ts`, `task-hygiene-batch.service.ts`;
    `libs/backend/task-specs/src/lib/sibling-task-reader.ts`;
    `libs/backend/rpc-handlers/src/lib/handlers/tasks-evidence-rpc.handlers.ts`, `tasks-hygiene-rpc.handlers.ts`;
    `libs/shared/src/lib/types/rpc/rpc-tasks-evidence.types.ts`, `rpc-tasks-hygiene.types.ts`;
    `apps/ptah-electron/src/di/task-hygiene-git.adapter.ts`; specs beside each.
  - MODIFY: every file listed in components 1-18.
  - REWRITE: none.
- Verification points: per PR run the inner loop for the touched projects
  (`npm run verify -- --related -p <projects>` and `npm run verify -- -t lint,typecheck -p <projects>`); renderer
  PRs (P5a, P1, P2, P3, P4, P5b) also `npm run verify -- -t typecheck-templates -p ptah-extension-webview`; Electron DI PRs
  keep `container.smoke.spec.ts` and `rpc-surface.spec.ts` green; P3/P4 manual check on a scratch clone: batch of 3
  tasks, main checkout `git status` unchanged, close-out runs ≤ queueCap after merging the hygiene branch.
  VS Code host: must compile; it binds no overlay, no hygiene port (RPC returns `HYGIENE_UNAVAILABLE`) and no scan
  status (drawer shows "not run"). `cli-engine` container (`libs/backend/cli-engine/src/lib/container.ts:758`)
  needs no binding; confirm it still compiles after the `TaskStatusOverlay` change.

## Decisions

| # | Decision | Options | Evidence | Reversible |
|---|---|---|---|---|
| D1 | Evidence derived at read time, cached in memory per git common dir + base sha, incremental by ancestor range | tracked file / SQLite cache / memory | U3, task-description Decisions row 1; scan is one `git log --grep` | yes |
| D2 | Strong git evidence maps any non-terminal carrier to effective `done`; close-out store keeps `in_progress`/`in_review` scope | keep 0d.5 scope / widen for strong only | decisions.md row 13; design open question 1; 0d.5 allows a documented reason | yes |
| D3 | Harvest ignores git-only evidence (0d.7 "not at all") | treat as merged record / ignore | Harvest is pipeline 2 (`resolve-completion.ts:17-39`); feeding ~90 tasks risks mass grading (R1) | yes |
| D4 | Detector journals raw carrier `row.carrierStatus ?? row.status` (baseline `:442` and journal `:496`); upgrade reversions suppressed for close-out-merged tasks and overlay events ignored (D21) | effective / carrier / carrier + guards | `task-end-transition-detector.ts:442,496`; worker reverts non-terminal carriers (`task-end-run-worker.ts:272-283`); reversion branch `sqlite-task-end.store.ts:690-720` | yes |
| D5 | Batch writes go to `<mainRoot>/.claude-worktrees/task-hygiene-<stamp>` on `chore/task-hygiene-<stamp>`, delivered as a commit; host never pushes or opens a PR in phase 0 (`deliveredAs` contract kept) | commit / push+PR | decisions.md row 15; push is outward-facing; CLAUDE.md worktree layout | yes |
| D6 | (Revised) The user's explicit Undo click is the authorization for `discardCommitted`: removes only a host-created `chore/task-hygiene-<stamp>` worktree under `<mainRoot>/.claude-worktrees/` and its branch, after guards 1-5 (Comp 7: host-shaped single-parent commit touching only `.ptah/specs/`; no remote ref contains it; no upstream; no other branch contains it; not an ancestor of base; clean worktree via `removeManagedWorktree(force:false)`); branch removed by compare-and-delete `update-ref -d <ref> <sha>`; commit sha logged and shown. Internal rollback is a separate `abortPrepared` (no commit exists, token-bound). After merge/publish = per-task restore batch | doctor journal / discard / revert commit and keep worktree | carriers are git-tracked; journal (`task-doctor.service.ts:189-205`) targets untracked files; CLAUDE.md branch/worktree rule binds agents, not a user's UI action; guards mirror CLAUDE.md link-safe removal (`worktree-node-modules.ts:356-438`) | yes (commit recoverable by sha until gc) |
| D7 | 0c.4 "revertible through the doctor journal" is satisfied by D6, not by the journal | — | decisions.md row 15 supersedes | yes |
| D8 | X1 = chunking under `queueCap` for repair rows + `noRunReason: 'retired'` for retired carriers | hook suppression setting / chunking / carrier-derived suppression | Runs fire at merge time on any clone, so a per-machine toggle cannot hold; carrier mark is portable | yes |
| D9 | Archive tag = reserved label `archived` | new field / label | `labels` already in schema and writer (`task-frontmatter.ts:55`) | yes |
| D10 | (Narrowed by D17/D18) Seven per-task RPCs admit the exact registered path of a worktree of an open folder's repository; every other `tasks:*` method stays open-folder only | open-folder only / all methods / per-task methods only | Existing namespace rule `tasks-namespace.builder.ts:973-994`; needed by 0f.3 and S1.3; review F2 | yes |
| D11 | Delta-refresh threshold 20 folder names | — | 0a.2 asks the architect; bulk runs already use full reload | yes |
| D12 | Hygiene worktrees excluded from sibling rows | show / hide | They are deliveries, not tasks; avoids duplicate badges on every retired card | yes |
| D13 | Prior status for restore comes from `Ptah-Hygiene` commit trailers, fallback `backlog` (inferred) | carrier field / trailer | 0e.4 forbids extra carrier fields | yes |
| D14 | 0a.7 holder is in-memory; "not run since start" state shown | persist / memory | design §3.2 copy defines the never-scanned state | yes |
| D16 | One `TaskLinkResolver` in task-specs serves `session:list` and `session:getOrganization`/mutations | patch each handler / shared resolver | F1: `session-rpc.handlers.ts:826-859` and `session-organization-rpc.handlers.ts:380-410` compute the same flag two ways | yes |
| D17 | Keep `resolveRoot` for workspace/bulk/destructive methods; add `resolveTaskRoot` for 7 per-task methods only | replace everywhere / split | F2: least privilege; `tasks:sweepFinished` deletes folders | yes |
| D18 | Sibling scope is index-free: no `ensureStarted`, writes `notify:false`; `notifyStatusOverlayChanged` itself is a no-op for roots that are not started (`TaskIndexService.isStarted`; Revision 2 / N1 moved the guard from the overlay factory to this single choke point) | start index on sibling / index-free | `task-index.service.ts:216-303` (watcher + README); `task-end-hook/di/register.ts:66-73` back-door notify; `task-end-hook.activation.ts:109,187` (overlay → `index.list` → `ensureStarted`) | yes |
| D19 | Migration 0091 rebuilds `task_end_transitions` through the `run` path with FK off | ALTER (impossible) / `sql` path (pragma ignored in txn) / `run` path | `0072_task_end_hook.ts:33,40`; `sqlite-connection.service.ts:107`; `migration-runner.ts:260,302`; `0035_*.ts:14-17` | no (schema rebuild; forward-only like 0035) |
| D20 | `host-source-registry.baseline.ts` is not edited | edit / leave | Its contract spec checks only host-source-shaped names (turn, recap, ptah-ui, change-set, host-source, turn-tests, usage) (`host-source-registry.contract.spec.ts:17-18`); no new method matches; file header requires a TASK_2026_610 Gate 2 exception | yes |
| D21 | Upgrade reversion guard in the store (`mergedTaskIds` membership → `duplicate`) + index reason `'overlay'` with task ids, ignored by the detector | one-time reconcile migration / store guard; full refetch / `'overlay'` reason | `sqlite-task-end.store.ts:279-283,690-720`; `task-end-transition-detector.ts:287,293`; source CHECK `0072:30` | yes |
| D22 | Carrier repairs are a separate `CarrierRepairProposal` type, not a `DoctorAction` | extend `DoctorAction` / separate type | `task-doctor.service.ts:110,974-1045` assume adopt/rename only; journal model is open-root | yes |
| D23 | "View changes" = port `showCommit` + `tasks:hygieneDiff`, rendered inline | git window / external tool / inline diff | Git window is session-scoped (`rpc-git-window.types.ts:6-29`); design §3.1 needs the batch commit only | yes |
| D24 | Split P5 into P5a (S1 + read-only sibling admission + `describeWorktrees`) shipped first, and P5b | one P5 / split | User-reported S1 (decisions row 8); S1.3 needs read admission of worktree roots, nothing else from P5 | yes |

## Clarifications Needed

None.
