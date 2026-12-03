# Implementation Plan - TASK_2026_2385_27d7

Make the harvest learning loop produce grades, memories and router evidence from merged tasks.

## Scope of this task (narrowed 2026-12-02)

This task implements **PR 1 only — the loop produces grades end to end** (see `## Delivery split`,
decision D8 in `decisions.md`, and "Scope narrowed" in `context.md`). The following sections
stay in this file as design input for the follow-up tasks. They are not implemented here:

- **PR 2 → TASK_2026_2386_774c:** D6 (memory feed), D7 (router feed and Gate 0.1), the feed-state,
  generation/fence and `feeds-handover` parts of D8, migration 0084 in D9, C7, C9, and the
  feed-count part of C10.
- **PR 3 → TASK_2026_2387_2ffa:** D4 (no-session association) except the PR 1 `readPrByNumber`
  part of C6, D12 (backfill), the declared-skills part of D5/C5, migrations 0085/0086, the
  C6 PR 3 part, and the Harvest UI part of D10/C10 (scorecard, backfill view).

Where a PR 2 or PR 3 paragraph conflicts with a PR 1 paragraph below, the PR 1 text governs this
task. Review blockers 2-4 of `implementation-plan-review-3.md` belong to those tasks.

**PR 1 ships as two pull requests (decision D9 in `decisions.md`).** PR 1a lands first and
depends on no PR 1b contract; PR 1b builds on 1a. Full component and file lists are in
`## Delivery split`.

- **PR 1a — grades flowing.** C1 identity/conflict handling and the 0083 requeue of the 15
  failed `no-carrier` learning steps; C2 per-task scan isolation for linked tasks; D2 done-source
  from the close-out store (ledger port `readMerged` + Electron binding; legacy `done`/`cancelled`
  carriers kept); the learning step reads the **local main checkout** only; C4 verdict parsing
  (survey forms), attribution across worktree roots, roles without registry rows; C5 CLI phase
  derivation. The existing `.harvested.json` marker remains the replay guard in 1a.
  **1a wait state (the only new mechanism in 1a):** when the merged task folder is not yet
  present in the local main checkout, the learning step stays `pending` with reason
  `awaiting-main-update` (the existing D3 reason value), attempts are **not** consumed, and the
  cleanup gate refuses `learning-pending`. Re-checking is owned by the existing C2 scan/poll: the
  scan resumes stored incomplete runs on startup and on index change (a `main` pull changes the
  folder and fires the index change, V32), and the reconciler's PR poll tick resumes them in
  between. No scheduler, git-object read or worktree copy in 1a.
- **PR 1b — merged copy and visibility.** Pinned `origin/main` snapshot and verified worktree copy
  (D3, C3 selector, review-4 item 1); `CloseOutLearningScheduler`; run-bound harvest checkpoint
  (D8, review-4 item 2); legacy-marker promotion (review-4 item 3); `TaskCloseOutSummary` and the
  task-detail close-out view with its refresh (D10/C10 close-out part, review-4 item 4); the
  numbered PR lookup `prByNumber`/`readPrByNumber` (C6 PR 1 part); the 1b migration.
- **Requirements.** 1a satisfies §1.1-§1.6, §1.8, §2.4, §2.5, §2.2 (local-checkout form: a wait
  never consumes attempts), §3.1-§3.11, §4.1-§4.5, §4.7 (through the existing marker), §5.1-§5.3
  and §8.5 for these paths. 1a defers to 1b: §2.1-§2.3 (verified merged bytes, stale-ref copy,
  wake-up), §2.6, §2.7, §4.6 (Skill telemetry, gated by A8), §4.7 for store-backed snapshots
  (run-bound checkpoint) and §8.2.
- **A8** still gates only the C4 Skill-telemetry slice (§4.6). That slice is **deferred to PR 1b**
  so 1a is not blocked by it.

## Inputs and constraints

- Requirements used: `context.md`, `task-description.md` (Gate 1 approved, §1-§8, NFRs,
  Decisions, Handoff), `task-description-review-3.md` ("Notes for the architect").
- Corrections applied: `implementation-plan-review.md` (REVISE round 1: B1-B8, four Serious, two
  Minor, the Assumptions table and the lane-constraint table). Mapping in `## Revision log`.
- Corpus input: `review-corpus-survey.md` (A6, resolved). Its forms, counts and fixtures drive D5
  and C4.
- Design handoff used: none (D14).
- Missing decision-critical input: none open. A5 is settled as a contract in D6; only a read-only
  spelling check of live rows remains.
- Binding constraints:
  - `task.md` is never written (D3, §3.5).
  - "Done" comes from the close-out store.
  - Electron first. VS Code, `platform-cli` and `cli-engine` must still compile.
  - Migrations are additive (NFR).
  - No feed blocks close-out (NFR).
  - Verification is scoped only (CLAUDE.md).

## Codebase evidence

Each fact is labelled Verified (V, with file:line) or Assumption (A, with the check that settles it).
Paths are relative to the worktree root `C:\projects\PtahCode\.claude-worktrees\harvest-learning-loop`.

| # | Evidence | Location | Architectural implication |
| --- | --- | --- | --- |
| V1 | The scan loop has no per-row try/catch. One throw aborts the pass, and `report()` logs the stack. | `apps/ptah-electron/src/activation/task-end-hook.activation.ts:94-148` | Per-task isolation goes in the scan body (§1.4). |
| V2 | The scan picks worktreePath and branch from the first session organisation and only then from the stored run (`candidate ?? previous`). It also passes `mainRoot: root` raw. | `task-end-hook.activation.ts:114-126` | Reversing the precedence to stored-first and canonicalising mainRoot fixes §1.1-1.3. |
| V3 | `getOrCreateCloseOut` uses `INSERT OR IGNORE` on (repo, task, pr), compares the raw strings of prUrl, mainRoot, worktreePath and branch, and throws `close-out identity conflict`. | `libs/backend/task-end-hook/src/lib/persistence/sqlite-task-end.store.ts:162-182` | The comparison must be normalised, and the store must return a conflict result rather than throw. |
| V4 | `normalizeWorkspaceRoot` resolves the path, strips the trailing separator and lower-cases only the drive letter. | `libs/backend/platform-core/src/utils/normalize-workspace-root.ts:33-40` | This is the canonical root key. The stored `c:\projects\PtahCode` matches it, and the raw `C:\...` does not. |
| V5 | The detector already normalises roots. `MainRootResolver.resolve(seenRoot, identity, signal)` maps a worktree root to the main checkout root. | `trigger/task-end-transition-detector.ts:151,187,278,415`; `trigger/main-root-resolver.ts:82-100` | The scan resolves a canonical main root through the detector. A new public method `resolveMainRoot` wraps the private resolver. |
| V6 | Close-out run rows are created only after the PR is classified merged into `main`. The request schema has `merged: z.literal(true)`. `mergedTaskIds` = every run row of the repo. | `close-out/task-pr-reconciler.service.ts:74-92`; `close-out/task-close-out.service.ts:20-31`; `sqlite-task-end.store.ts:216-220` | "A merged store record of this repository" = a `task_close_out_runs` row for (repoId, taskId). No new merged flag is needed. |
| V7 | The learning step calls `harvest.harvestTask(request.mainRoot, taskId)` and maps every outcome except harvested/already-harvested to `failed`. A failed step with `attempts >= 5` is never retried automatically. | `task-close-out.service.ts:166-179,242` | The step needs source selection, a non-failed wait state, and readiness not counted as attempts. |
| V8 | The step state is a CHECK-constrained enum `pending,running,ok,failed,refused,skipped`. | `libs/backend/persistence-sqlite/src/lib/migrations/0073_task_close_out.ts:16-19` | The wait state is modelled as `pending` + reason + new columns, which avoids a table rebuild. |
| V9 | The worktree cleanup step runs right after learning, whatever the learning state is. | `task-close-out.service.ts:180,186-228` | §2.7 needs a learning-terminal guard in the worktree step. |
| V10 | `HarvestPort` is declared in task-end-hook (no skill-synthesis import). Electron binds it to `SpecHarvesterService.harvestTask`. | `task-end-hook/src/lib/ports/harvest.port.ts:11-31`; `apps/ptah-electron/src/di/task-end-hook-composition.ts:244-255` | Extend this port. The dependency direction stays task-end-hook → (port) ← Electron → skill-synthesis. |
| V11 | skill-synthesis already imports `@ptah-extension/lane-outcomes`, `lane-routing` and `memory-curator`. task-end-hook imports neither skill-synthesis nor those libs. All are tagged `scope:extension,type:feature`. platform-core is `scope:shared,type:util`. | `skill-synthesis/src/lib/di/register.ts:4`; `skill-enhancer.service.ts:7`; `triggers/skill-trigger.service.ts:14`; project.json tags | The feeds live in skill-synthesis on existing edges. The close-out store reaches skill-synthesis only through a port that skill-synthesis declares and Electron binds. No new lib edge. |
| V12 | `extractSpec` sets completed only for `done`/`cancelled`. `taskVerdict` returns null otherwise. `terminalVerdict` maps revise/needs_revision to fail. | `skill-synthesis/src/lib/spec-extractor.ts:101-105,176-189,309-310` | Completion moves out of the extractor into the harvester (store-first precedence). Verdict becomes tri-state. |
| V13 | `harvest(workspaceRoot?, options)` and `harvestTask(workspaceRoot, taskId)` return `HarvestResult{scanned,harvested,reconciled,pending?,skippedFolders?}` / `TaskHarvestResult`. `harvestCompletedSpec` skips on marker v3 digest equality. | `spec-harvester.service.ts:70-136,174-298` | Per-feed state replaces the marker as the skip authority. The marker is still written as today (§3.5). |
| V14 | `findAttributions` keeps lane role rows only for `executor_kind='subagent'` with a `skill_registry` agent row, and keeps every source only when `normalizeWorkspaceRoot(row.workspace_root) === root`. | `skill-task-grade.store.ts:211-262` | Replace this with a repository root matcher and a real-role allow-list (§4.3, §4.4, §5.1). |
| V15 | The grade PK is `(task_id, subject_kind, subject_slug, attribution_key)`. The table has columns `evidence_source`, `phase_kind` and `executor_kind`. | `migrations/0056_skill_nullable_grades.ts:50-64`; `0075_phase_grade_keys.ts:10-11` | Grade idempotency exists already. Declared-skill evidence fits `evidence_source='declared'`. |
| V16 | `reconcileTaskEvents` filters the event root by exact normalised equality. | `skill-invocation-event.store.ts:196-219` | It takes the same root matcher (§3.10). |
| V17 | `extractSkillSlug` reads `toolInput.command` only. The Claude Code Skill tool input is `{ skill, args? }`. | `skill-synthesis/src/lib/triggers/skill-trigger.service.ts:94-106,203-216` | Root cause of 0 `tool-use` events (§4.6). Read `skill` first, then `command`. |
| V18 | `taskKindForRole(role)` returns null for unknown roles (`general-purpose`, `Explore`, `unknown`). It resolves known roles through `phaseKindForRole`. | `lane-outcomes/src/lib/task-kind-mapping.ts:43-53` | This is the real-role allow-list for subjects without a registry row (§4.4). Free text yields null. |
| V19 | `recordLaneCompletion` stores `phaseKind ?? null` and `skillsLoaded: null` for CLI rows. The only caller passes `phaseKind: phaseKindFromAgentInfo(info)` and `taskId` = basename of the task folder. | `lane-outcomes/src/lib/lane-outcome-recorder.service.ts:191-206`; `cli-agent-runtime/src/lib/cli-agents/lane-completion-outcome.ts:68` | §5.2: derive the phase from the explicit taskKind when the agent info has none. §5.4: a new column for declared skills. |
| V20 | `attachReview(target,{verdict},{reportId})` submits a review report. `applyOutcomeEffect` sets `finalReview` for approved/rejected, and for revise does `reviseRounds+1`. Receipts are keyed by `report_id` PRIMARY KEY, so a replayed reportId is a `duplicate`. | `lane-outcome-recorder.service.ts:348-367`; `store/lane-outcome.store.ts:97-99,118-122`; `migrations/0054_lane_outcome_records.ts:75-76` | The router feed reuses the existing `final_review` channel with a deterministic reportId. No second evidence store. |
| V21 | `deriveLocalMatrix` dedupes by runId (newest wins). It buckets by (family, model, taskKind). Review total = approved + rejected + unresolvedRevise, where unresolvedRevise is counted only when `finalReview` is null. user-stop is excluded from review. | `lane-routing/src/lib/matrix/local-derivation.ts:46-57,106,142-160,202-243,313-353` | One row per run means a verdict counts once. A later approve after revise moves the run from unresolved to approved (§7.2, §7.6). |
| V22 | `loadMatrix`'s `load()` awaits the model listing before `matrix.load` (which reads outcomes). Both sit inside one `withinBudget(deadline)`. A timeout yields `neutralSnapshot('timeout')`, which always adds `outcomes-unavailable`. The gather budget is 2000 ms and the listing budget is 2000 ms. | `lane-routing/src/lib/pipeline/gather.ts:649-733`; `routing-constants.ts:169,186` | A slow listing eats the whole matrix budget. Decouple the listing and split the reasons (§7.3, §7.4). |
| V23 | `IMemoryWriter.upsert` is idempotent by (fingerprint, subject) plus a content hash, and supersedes on change. `purgeBySubjectPattern` exists. Token `PLATFORM_TOKENS.MEMORY_WRITER` is bound by memory-curator. Resolution throws when it is unbound. | `platform-core/src/interfaces/memory-writer.interface.ts:10-61`; `platform-core/src/di/tokens.ts:77`; `memory-curator/src/lib/di/register.ts:90-94` | The memory feed reuses this write API and its dedupe. There is no second store. |
| V24 | `redactSecrets(text)` exists but is not exported from the memory-curator index. Memory search scopes by exact `workspace_root IS ?`. | `memory-curator/src/lib/triggers/redact-secrets.ts:99`; `memory-search.service.ts:188-199` | Export `redactSecrets`. The feed must write the exact root string the search uses (A5). |
| V25 | `GH_PR_LIST_JSON_FIELDS` has no `mergeCommit` or `headRefOid`. `CloseOutPrStatusPort.prStatus(mainRoot, branch)` receives no task id. | `vscode-core/src/services/git/github-pr-status.reader.ts:25-36`; `task-end-hook-composition.ts:448-477` | Merged-artifact verification needs a merged ref, so add these fields. PR association needs task-specific evidence (D6). |
| V26 | ReadOnlyGit allows only fixed vectors (commonDir, worktreeList, status, originMain). | `task-end-hook/src/lib/ports/read-only-git.ts:62-183` | New read-only vectors (diff --quiet, ls-files --others, cat-file -e, first-parent log) get validated builders. |
| V27 | Migrations are registered in `MIGRATIONS` in `index.ts`. The last version is 82, and 0080 is unused. | `persistence-sqlite/src/lib/migrations/index.ts:157-164,547-552` | New migrations: 0083 (PR 1), 0084 (PR 2), 0085 (PR 3). |
| V28 | The Harvest RPC result is `{scanned,harvested,reconciled,pending?,skippedFolders?}`. The UI shows it in `skill-specs-control.component.ts` (`harvestSummary` :125-133, template :72-85). The state service is `skill-synthesis-state.service.ts:268-295`. | `libs/shared/src/lib/types/rpc.types.ts:2754,3109-3110`; `libs/frontend/skill-synthesis-ui/...` | The result shape is extended additively (D10). |
| V29 | The scorecard reads `getAggregates(kind, slugs, workspaceRoot)` and `getPhaseAggregates(root)`. It exposes no executor kind. | `skill-synthesis/src/lib/skill-scorecard.service.ts:53-84,111,144`; `skill-task-grade.store.ts:324,365` | §8.6 needs an executor-kind and evidence breakdown. |
| V30 | `start()` uses the caller's request as identity and schedules `execute(run.runId, request)`; `cleanupSteps` passes `request.mainRoot/worktreePath/branch` to inspection and removal; `cleanupCompleted` spreads the stored run instead. `step()` treats `skipped` as terminal and retries `failed` only below 5 attempts. | `task-close-out.service.ts:65-97,105-125,186-258` | Execution must use the stored record (D1). |
| V31 | The manual namespace maps a thrown start to `retryable-failure`, an accepted start to `{status:'accepted', runId}`, and status to per-step `{state, reason, retryable}`; its `canonical()` uses realpath plus whole-path lower-case on win32. | `vscode-lm-tools/src/lib/code-execution/namespace-builders/task-close-out.namespace.ts:67-95,105-186` | The conflict result needs an explicit mapping; status needs `detail`/`identityConflict` (D1, D10). |
| V32 | The reconciler returns before recording a merged `cancelled` task, drops the watch on merge, and polls only watched tasks (5 min → 1 h). The scan runs on startup and on `onDidChangeIndex`, one queued pass per root, and skips `cancelled` and invalid-frontmatter rows. | `task-pr-reconciler.service.ts:33-34,59-76,124-152`; `task-end-hook.activation.ts:99-104,139-158` | Nothing can wake a deferred step today (D3 scheduler). No-session tasks come through the scan (D4). |
| V33 | The Electron PR adapter returns only `{kind, number, url}`; the reconciler schema accepts `mergeCommit?` but nothing sets it. | `task-end-hook-composition.ts:448-477`; `task-pr-reconciler.service.ts:23` | Stored runs have no merge ref; D3 recovers it by PR number. |
| V34 | ReadOnlyGit already allows `rev-parse --verify --quiet ORIGIN_MAIN_REF` and `merge-base --is-ancestor <full-oid> ORIGIN_MAIN_REF`. | `ports/read-only-git.ts:74-79,156-169,179-196` | Landed-on-main proof reuses these vectors. |
| V35 | `extractSpec(dir, specsRoot)` reads the live folder (`readdir`, `lstat`, `realpath`, `open`). | `spec-extractor.ts:21,237,273-368` | Verified bytes need a snapshot source (D3). |
| V36 | `upsert` finds rows by exact (subject, tier) filtered by seed-prefix fingerprint, returns `unchanged` on one hash match, else forgets every match then inserts (two steps). `purgeBySubjectPattern('like')` passes the pattern verbatim with `ESCAPE '\'`. | `memory-curator/src/lib/memory-writer.adapter.ts:53-96`; `memory.store.ts:690-718`; `memory-writer.interface.ts:10-38` | No pattern purge; exact owned deletes only (D6). |
| V37 | `applyInTransaction` checks the receipt, applies the effect and inserts the receipt in `db.transaction`. Live `captureReview` uses `attachReview` with `deterministicReviewReportId`. `OutcomeWriteResult.ok` covers `applied`, `held` and `queued`. | `sqlite-lane-outcome.store.ts:178-212,270-283`; `lane-outcome-recorder.service.ts:348-408`; `outcome-write-pipeline.ts:51-57` | Harvested verdicts need their own transactional method with live precedence (D7). |
| V38 | `loadMatrix` awaits the listing before `matrix.load`; `load` reads outcomes first and uses `catalogLanes` only for an R17 debug diagnostic. | `gather.ts:213-251,663-681`; `capability-matrix.store.ts:241-263` | `matrix.load` can start without the listing (D7). |
| V39 | Memory search scopes by exact `workspace_root IS ?`; the close-out memory step passes `request.mainRoot`. | `memory-search.service.ts:188-199`; `task-close-out.service.ts:141-165` | One Electron-chosen memory root for curation and the feed (D6). |
| A1 | Resolved by review: `load` reads outcomes before the catalog diagnostic (V38). | — | |
| A2 | Resolved by review: `RECORDER` exists at `lane-outcomes/src/lib/di/tokens.ts:5` and is exported. | — | |
| A3 | Field availability resolved (gh 2.71.2). Ref contract settled in D3 (pinned `S`, `isAncestorOf`, never fetches): decode `mergeCommit.oid`, 40-hex only, null/absent → `awaiting-merged-ref`, URL must equal the stored prUrl; `headRefOid` is diagnostics only. PR 1 repository binding = the numbered-lookup binding in D3 step 1 (returned `url` equals stored `prUrl`); D4's `readRepoSlug`/`--repo <slug>` binding belongs to PR 3 (TASK_2026_2387_2ffa). Round 3: absent refs, missing objects and the verified-copy case are covered by D3's waiting-branch copy check; review-4: `unsupported` needs the numbered lookup's matching-URL, merged, explicit non-`main` `baseRefName` (absent base = wait). | Reader fixtures with `{oid}` and `null`; C3 git fixtures for absent ref, missing object, stale ref with equal/differing copy. | |
| A4 | Deferrable: spawn `skills` reach `lane-completion-outcome.ts`. PR 3 owns spawn → row → grade → scorecard. | Locate in `cli-agent-runtime`; thread from the spawn record if absent; one spawn-to-grade fixture. | |
| A5 | Contract settled in D6 (Electron-chosen workspace-folder string); storage ownership and fencing settled in D6/D8 (`replaceOwned`/`deleteOwned`, generation fence). Live spelling only, deferrable. | `SELECT DISTINCT workspace_root FROM memories` on a read-only DB copy. | |
| A6 | Resolved by `review-corpus-survey.md` (747 selected, 547 accepted, 200 not, 203 unselected; no in-file run provenance). | — | |
| A7 | Deferrable: `--diff-merges=first-parent` needs git ≥ 2.31 (local 2.49.0). Older git → `capability-unavailable`; no unproven fallback. | `git --version` once per process. | |
| A8 | Assumption, blocks the Skill telemetry part of C4 (§4.6): the Electron PostToolUse path delivers Skill input as `{skill, args?}` and reaches the trigger. A PreToolUse fixture alone does not verify the consuming path. | Capture the actual Electron PostToolUse payload as a `skill-trigger.service.spec.ts` fixture, trace the telemetry gate and session mapping, and establish the cause of the live zero-event result before closing §4.6. | |
| A9 | Resolved by review: `lane-outcomes/src/index.ts:28` exports `InMemoryLaneOutcomeStore`; the §7.1 fixture stays in skill-synthesis. | — | |
| A10 | Assumption: Electron binds `SqliteConnectionService.db` (used by `sqlite-lane-outcome.store.ts:97-103`) to the same connection as `PERSISTENCE_TOKENS.SQLITE_CONNECTION` (`memory.store.ts:164`, `skill-task-grade.store.ts:151`), so the D8 fence reads one connection. | Read the Electron persistence registration before coding C7; if separate, the fence reads the same DB file through the store's handle (WAL visibility). | |

## Architecture decision

### D1 (a). Canonical close-out identity and conflict handling. Serves §1.1, §1.2, §1.3, §1.6, §1.8 and §2.4.

**Chosen approach.**
- The canonical identity is built in the scan before any store call:
  - `mainRoot = normalizeWorkspaceRoot(detector.resolveMainRoot(root) ?? root)`.
  - `worktreePath = normalizeWorkspaceRoot(...)`; every path comparison normalises both sides (V4).
  - The repo id comes from the detector cache, as today.
- **The stored run is the only executing identity (B4).** `execute`, `resume` and `cleanupSteps`
  read `mainRoot`, `worktreePath`, `branch`, `prNumber` and `prUrl` from `store.getCloseOut(runId)`.
  The caller supplies only `sessionIds`, the opt-in snapshot, `manual` and `memoryRoot` (D6). Today
  `start()` executes with the caller's request (V30); `cleanupCompleted` already spreads the stored
  run, and that becomes the rule everywhere.
- `getOrCreateCloseOut` compares normalised fields and never throws on a mismatch:
  - `{kind:'run', record}` when equal, or when only worktreePath/branch differ ("first recorded
    wins", §1.3).
  - **Synthetic-identity enrichment:** when the stored worktreePath canonically equals the stored
    mainRoot (a no-session run, D4) and an observation brings a real worktree and branch, the store
    updates those two fields once, clears `identity_conflict`, and resets worktree/branch steps that
    hold `refused`/`no-task-worktree` to `pending`. This is the only identity rewrite.
  - `{kind:'conflict', record, fields}` when prUrl or the normalised mainRoot differ. The store
    writes `identity_conflict` = JSON `{fields:[{field, stored, incoming}], observedAt}` on the
    stored row.
- **A conflict refuses the incoming observation only.** The stored run keeps executing with its
  stored identity, so a transient disagreement never strands it, and the wrong identity never runs
  a step (cleanup included). An observation that later matches the stored identity clears
  `identity_conflict`.
- **Manual API mapping** (`task-close-out.namespace.ts`, V31):
  - `run` → `{status:'accepted', runId}` (unchanged).
  - `conflict` → `{status:'refused', reason:'identity-conflict', runId:<stored runId>,
    fields:[field names]}`. Values are not echoed. The stored record is inspected through
    `closeOutStatus(runId)`, which now also returns `identityConflict` and step `detail`.
  - Explicit retry: `ptah_task_cleanup_completed {runId}` for cleanup (unchanged); a manual
    `closeOut` whose observation matches the stored identity retries learning with manual semantics.
  - Storage errors still throw and still map to `retryable-failure` (namespace:154-159 unchanged).
- Warnings: one per (repo, task) per app session across scan, poll and manual, from the warn-once
  set owned by `TaskCloseOutService` (V30 :76-80). It names the task, the PR number and the
  differing field names (§1.8).
- Data is never deleted.

**Evidence:** V2-V5, V30, V31.

**Rejected alternatives.**
- Normalising and rewriting stored rows: this risks merging truly distinct runs, and the stored rows
  are already canonical (V4).
- Keying the identity on the session's worktree: this is the alternating source itself (V2).
- Blocking the stored run on a conflict: a transient wrong link would strand a valid run (B4).

**Effect on existing code.**
- `start()` returns `{kind:'run', record} | {kind:'conflict', record, fields}`; `run()`, the
  reconciler and the namespace adapt.
- The `'close-out identity conflict'` string checks at `task-close-out.service.ts:75` and
  `task-pr-reconciler.service.ts:89` are removed.

**Repair and migration (0083).**
- Columns: see D9.
- Requeue exactly the historical cohort (B1):
  `UPDATE task_close_out_steps SET state='pending', reason='requeued-no-carrier', attempts=0,
  detail=json_object('requeuedFrom', json_object('state',state,'reason',reason,'attempts',attempts))
  WHERE step='learning' AND state='failed' AND reason='no-carrier' AND attempts >= 5`.
  SQLite evaluates SET expressions on the old row, so provenance holds the prior values.
  `task-not-completed` and uncapped failures are untouched; other columns and steps are untouched.
- Once only, because migrations run once (§2.4).
- The requeued runs have null merge refs; D3 step 1 recovers them from the stored PR number, so the
  stored completion is kept and only learning waits when the lookup fails.

**Failure behaviour:**
- A scan row that throws is caught and counted by failure class. One summary log per pass names up
  to 20 `(taskId, class)` pairs plus an overflow count (§1.4, Serious 3).
- Skips are counted, not logged per task (§1.7 last sentence).

### D2 (b). Where the harvester reads "done". Serves §3.1-§3.5 and the Handoff carry-forward.

**Chosen approach.**
- skill-synthesis declares a port `TaskCompletionLedger`, token
  `SKILL_SYNTHESIS_TOKENS.TASK_COMPLETION_LEDGER`, injected optionally:

  ```ts
  readMerged(workspaceRoot): Promise<
    | {kind:'ok'; repoKey: string; merged: ReadonlyMap<taskId,{prNumber,prUrl}>;
       repositoryRoots: readonly string[]; memoryRoot: string | null}
    | {kind:'unavailable'; reason: 'root-unresolved' | 'timeout' | 'error'}
  >
  readVerifiedSpec(workspaceRoot, taskId): Promise<VerifiedSpecResult>  // D3 selector result — PR 1b only
  requestRescan(workspaceRoot): void                                    // D12
  // round 3, item 5 — PR 1b only: the harvest checkpoint of a store-backed task (D8)
  // review-4 item 2: bound to the run that supplied the snapshot (runId from select(run) /
  // readVerifiedSpec); the adapter validates the run's repo/task against (workspaceRoot, taskId)
  readHarvestCheckpoint(workspaceRoot, taskId, runId): Promise<
    | {kind:'ok'; checkpoint: HarvestCheckpoint | null} | {kind:'unavailable'}>
  writeHarvestCheckpoint(workspaceRoot, taskId, runId, checkpoint: HarvestCheckpoint): Promise<boolean>
  ```

- `ok` with an empty map is a registered, resolvable, empty ledger. `root-unresolved` means the
  detector has no repo id for the root. An unbound port is `not-bound`. The Harvest result reports
  them differently (`storeAvailable:true, completedFromStore:0` vs `storeAvailable:false` + reason).
- Electron binds it (C8). `repositoryRoots` = the main root, this repository's
  `git worktree list` entries (existing ReadOnlyGit `worktreeList`, V26), and this repoId's stored
  run worktree paths. There is no path-containment rule (Serious 1).
- **Precedence** — one pure function `resolveCompletion(carrierStatus, mergedRecord, ledgerState)`:
  1. A merged record wins, whatever the carrier status. `cancelled` adds `carrier-cancelled-but-merged`.
  2. With no merged record, a `done`/`cancelled` carrier keeps today's rule.
  3. When the ledger is unavailable, the carrier status alone decides, with
     `close-out-store-unavailable`.
  4. Otherwise the task is pending.
- **PR 1a / PR 1b (review-5 blocker 3, D9).** PR 1a declares and binds only `readMerged` and
  `requestRescan`; the precedence rule below applies in 1a. In PR 1a every path, merged record or
  not, reads the spec with today's disk read from the local main checkout and uses the existing
  `.harvested.json` marker as the replay guard; a missing folder is C3's `awaiting-main-update`
  wait. `readVerifiedSpec`, `read/writeHarvestCheckpoint` and the next bullet are **PR 1b only**.
- **Every store-backed path reads verified bytes (B2) — PR 1b only.** When a merged record exists, close-out,
  Harvest and backfill all obtain the spec through `readVerifiedSpec` (D3). Only tasks without a
  merged record, and the `unavailable` case, use today's carrier-only disk read (the approved
  fallback, with today's real-path containment).
- **Cancelled carriers (Serious 4).** The scan skips `cancelled` rows and the reconciler returns
  before recording a merged cancelled task (V32). This stays: no record is created for a cancelled
  carrier. `carrier-cancelled-but-merged` applies to runs recorded before the cancellation.

**Evidence:** V6, V10, V11, V12, V32.

**Rejected alternative:** skill-synthesis importing task-end-hook (feature→feature edge into
close-out internals; V10 is the reverse-port pattern, and VS Code/`cli-engine` simply do not bind it).

**Effect on existing code.** `extractSpec` keeps reporting `taskStatus`; its `completed` becomes
"carrier-complete" only. `task.md` is never touched.

**Failure behaviour:** a throw or no answer within 5 s → `unavailable`; the carrier-only fallback
applies.

### D3 (c). Learning step: merged-tree source, ref recovery, wait state and wake-up. Serves §2.1-§2.3 and §2.5-§2.7.

**Source of truth = the merged result on `main`, read from git objects (B2).**
`LearningSourceSelector.select(run)` (task-end-hook) returns:
- `{kind:'verified', files: ReadonlyMap<relPath,string>, sourceCommit, mergeCommit}`
- `{kind:'waiting', reason:'awaiting-merged-ref'|'merge-ref-lookup-failed'|'awaiting-main-update', worktreeCopyMismatch?:true}`
- `{kind:'invalid-carrier', carrierDigest}`
- `{kind:'unrecoverable', reason:'missing-in-merge'|'deleted-after-merge', worktreeCopy:boolean}`
- `{kind:'unsupported', reason:'unsupported-merge-base', baseRefName:string}` (round 3, PR 1 item 1)

`verified` carries `source:'main-tree'|'worktree-verified'`; `sourceCommit` is `S` for
`main-tree` and `mergeCommit` for `worktree-verified`.

Steps:
1. **Merge ref (B1, A3).** Use the run's `merge_commit`. When it is null (all existing runs, V33),
   call `CloseOutPrStatusPort.prByNumber(mainRoot, run.prNumber)` (PR 1). The numbered lookup
   carries `baseRefName` through the PR port (review-4 item 1). Classify in this order: (a) the
   returned `url` equals the stored `prUrl` (repository binding — PR 1's numbered-lookup binding),
   `state==='MERGED'` and an explicit `baseRefName` that is not `main` → `unsupported`
   (`unsupported-merge-base`); this result is the only positive evidence for `unsupported`;
   (b) `baseRefName` absent → `awaiting-merged-ref` (wait, never `unsupported`); (c) only then
   apply the acceptance gate: matching `url`, `state==='MERGED'`, `baseRefName==='main'` and
   `mergeCommit.oid` matches `^[0-9a-f]{40}$`. gh returns `mergeCommit` as an object; absent or
   null → `awaiting-merged-ref`; a lookup failure → `merge-ref-lookup-failed`. On success `recordMergeRefs(runId, {mergeCommit, headOid})`.
   `headRefOid` is stored for diagnostics only and is never merge proof. Completion is never revoked.
2. **Pin first, then prove (round 2, blocker 1).** Pin `S` = the oid printed by the existing
   `originMain()` vector (`read-only-git.ts:183`), once per selection, before any other git read.
   Prove landing against that same oid with a new builder `isAncestorOf(mergeCommit, S)` → vector
   `merge-base --is-ancestor <oid> <oid>`, both full oids (CREATE; the existing allow-list branch at
   `read-only-git.ts:156-169` accepts only `ORIGIN_MAIN_REF` as the 4th argument, so the new branch
   validates both arguments with `FULL_OBJECT_ID`, `:29`). The existing `isAncestorOfOriginMain`
   (`:192-196`) is no longer used by the selector. Every later read in step 3 uses `S`. A ref that
   is absent, an `S` that does not contain the merge (exit 1), or a missing object →
   `awaiting-main-update`, a recoverable wait that works offline, **after** the waiting-branch
   copy check below.
   - **Waiting-branch copy check (round 3, item 1; §2.1-§2.3).** Before returning
     `awaiting-main-update`, when the run's worktree still holds `.ptah/specs/<taskId>/` (`stat`)
     and the authoritative merge object is available locally (`ls-tree -r -z --full-tree
     <mergeCommit> -- .ptah/specs/<taskId>` from step 3 exits 0), the selector reads the copy
     (real-path containment, extractor bounds) and compares it with the blobs listed at
     `mergeCommit`, exactly as in the step 3 verified-worktree rule. Equal file set and bytes →
     `verified` with `source:'worktree-verified'`, `sourceCommit = mergeCommit`; the run is eligible
     even while `origin/main` is behind or absent. Any difference, or a folder absent at
     `mergeCommit` → `waiting`/`awaiting-main-update` with `worktreeCopyMismatch:true` in `detail`;
     the step stays `pending` and cleanup stays refused (`learning-pending`). A merge object that is
     not available locally (non-zero `ls-tree` exit) skips the check and returns the plain wait; a
     later fetch makes it available and the scheduler re-runs the selector. No new git vector: the
     check reuses step 3's `ls-tree <oid>` and `cat-file blob <oid>` builders.
   - **§8.3 independence.** The §8.3 missing-from-main count (PR 3, TASK_2026_2387_2ffa) is derived
     from the tree at `S` by its own reader and never from this selector's result. A run made `ok`
     through `worktree-verified` is still counted as missing from main when its folder is absent at
     `S`.
   - **"Latest" is relative to the pinned local ref.** The selector never fetches; the read-only
     runner stays read-only (`read-only-git.ts:24`, "never fetched"). `refs/remotes/origin/main`
     advances only through the user's explicit sync, the existing `GitRemoteSync.fetch`
     (`git-remote-sync.ts:109-117`, `fetch --prune`) or a pull. Owner of re-checking: the
     `CloseOutLearningScheduler` re-runs the selector at each due time (D3 wake-up) and the scan
     re-runs it with `bypassBackoff` on index change. A run already `ok` at `S` is not re-read when
     the ref advances later; a carrier edit on main after that is out of scope except the §2.6
     invalid-carrier retry, which compares the digest at each new `S`.
   - **Unsupported configuration needs positive evidence (round 3, item 1; review-4 item 1).**
     Only the step 1 `prByNumber` result for a `MERGED` PR whose `url` matches and whose
     `baseRefName` is present and not `main` returns (no stored base exists: neither the identity
     at `task-end-store.interface.ts:143` nor 0083 has a base column, so none is read)
     `{kind:'unsupported', reason:'unsupported-merge-base', baseRefName}` → `failed`/
     `unsupported-merge-base`, visible in `detail`. This matches the approved path, which records
     only `baseRefName === 'main'` (`task-end-hook-composition.ts:467`). Absence is never
     evidence: a missing `refs/remotes/origin/main`, no `refs/remotes/origin/*` at all, a missing
     commit or blob object, or a failed `rev-parse` is recoverable and returns `waiting`
     (`awaiting-main-update`, or `merge-ref-lookup-failed` for a failed PR lookup) after the
     waiting-branch copy check. The round-2 "ref never existed → unsupported" rule is withdrawn.
3. **Read the tree at `S`.** New vectors: `ls-tree -r -z --full-tree <S> --
   .ptah/specs/<taskId>` and `cat-file blob <blobOid>` (output capped at the extractor's per-file
   bound). Entries with mode `120000`/`160000`, `..`, NUL, or a path outside
   `.ptah/specs/<taskId>/` are rejected (the same containment the extractor enforces on disk).
   `.harvested.json` is excluded.
   - Folder present at `S` → `verified`, `sourceCommit=S`. The consumed bytes are the blob bytes:
     no working tree, EOL filter, dirty or ignored file, or checkout race. `S` includes post-merge
     fixes on main, so these are the latest merged bytes.
   - Folder absent at `S`: `ls-tree <mergeCommit>` decides `deleted-after-merge` (present there) or
     `missing-in-merge`. Both are `unrecoverable`; historical extraction stays out of scope.
     `worktreeCopy` = the run's worktree still has the folder (`stat` only).
   - **Verified worktree path (§2.1-§2.3, round 2).** For `deleted-after-merge` with a worktree copy,
     the selector reads the copy's files (real-path containment, extractor bounds) and compares them
     byte for byte with the blobs listed at `mergeCommit`. Equal file set and bytes → `verified`
     with `sourceCommit = mergeCommit` and `detail.source = 'worktree-verified'`: the consumed bytes
     are proven merged bytes. Any difference, or `missing-in-merge` → `unrecoverable` with
     `worktreeCopy:true`, and cleanup stays refused (`learning-unverifiable-copy`) because a stat
     cannot tell a merged copy from an unmerged one. Backfill counts known runs in both cases as
     `unrecoverable` (§8.3).
   - `task.md` at `S` missing or invalid → `invalid-carrier` with its blob digest.
4. **Extraction from the snapshot.** The bytes travel through
   `HarvestPort.harvestTask(mainRoot, taskId, {source:{kind:'snapshot', files, sourceCommit},
   completion:{kind:'close-out', prNumber}})`. The extractor reads through a `SpecSource`
   (`list()`, `read(name)`): today's disk reader becomes one implementation, the snapshot the other,
   so one parser serves both (V35). `artifactDigest` is computed over the consumed bytes.

**Step results and cleanup eligibility:**

| Selector result | Learning step | Opted-in worktree step |
| --- | --- | --- |
| verified, harvested or already-harvested | `ok` | proceeds |
| verified via `worktree-verified` while `S` is stale or absent, harvested or already-harvested | `ok`, `detail.source='worktree-verified'` | proceeds |
| verified via `worktree-verified`, retryable grade or checkpoint write failure | `pending` + reason (retryable) | refused `learning-pending`: the copy is retained |
| waiting (incl. `worktreeCopyMismatch`) | `pending` + reason, `next_attempt_at`, attempts not consumed | refused `learning-pending` |
| invalid-carrier | `pending`/`invalid-carrier`, digest in `detail`; retried when the digest at a new `S` changes; no failure cap | refused `learning-pending` |
| unrecoverable, no worktree copy | `failed` + reason (terminal) | proceeds |
| unrecoverable, worktree copy present | `failed` + reason | refused `learning-unverifiable-copy`: the worktree holds the only copy; the user decides |
| harvest dependency missing or throws | `failed`/`dependency-failed` (terminal, §2.5) | proceeds |
| unsupported (positive non-`main` base evidence only) | `failed`/`unsupported-merge-base` (terminal, visible) | refused `learning-unverifiable-copy` while the worktree holds the folder, else proceeds |

Terminal learning = `ok`, `skipped`, `dependency-failed`, `unsupported-merge-base`, or an
unrecoverable reason without a worktree copy. `learning-pending` and `learning-unverifiable-copy` join the refused-retry reasons
at `task-close-out.service.ts:243-245`.

**Wait bound without abandonment (lane constraint).** Backoff 5 min doubling to 1 h. After 72 waits
`detail.stale=true` and the cadence becomes 24 h. Expiry never makes the step terminal, never
unlocks cleanup, and evidence that appears later is still picked up.

**Wake-up (B3).** New `CloseOutLearningScheduler` (task-end-hook, plain class like the reconciler):
- One host timer armed to `store.nextLearningDue()`. On fire it resumes each run from
  `store.listDueLearning(now)` sequentially, then re-arms. The timer is `unref()`ed and disposed
  with the reconciler (V32 pattern).
- **Readiness bypass:** the scan calls `resume(runId, {bypassBackoff:true})` for an incomplete
  stored run on startup and when the index changes for that task. A `main` pull changes the folder
  and fires the index change (V32); a fetch-only update is caught by the timer within 1 h (24 h
  when stale). The scheduler only re-reads local refs; it never fetches (blocker 1 owner rule).
- `step()` skips a pending step whose `next_attempt_at > now` unless `bypassBackoff`.

**Retry drivers.** An incomplete run with a merged record resumes from the store; a fresh lookup
never overrides a stored completion (§8.3). The scan iterates the repo's stored incomplete runs as
well as index rows, so a run whose carrier fell out of the index validity filter (V1) still resumes.

**Rejected alternatives.**
- A new `waiting` step state: CHECK rebuild of a live table (V8).
- Working-tree diff against the PR head or merge commit (round-0 plan): the head is not the merged
  tree under squash, diff-then-read races a checkout, and `--exclude-standard` hides ignored files
  the reader would consume (B2).
- The merge commit's tree only: misses post-merge fixes and the §2.6 carrier-edit retry.

**Failure behaviour:** any git error → `waiting` with the matching reason (never `unsupported`).
Nothing is extracted from unverified bytes (§2.2).

### D4 (d). Unique task-to-PR association for tasks with no session link. Serves §1.7 and §8.3.

**Chosen approach.** `TaskPrAssociationService.associate(mainRoot, taskId)`:
1. First-parent commits of `ORIGIN_MAIN_REF` that add or modify the folder: new vector
   `log <ORIGIN_MAIN_REF> --first-parent --diff-merges=first-parent --diff-filter=AM
   --format=%H%x1f%s -z -- .ptah/specs/<taskId>` (A7: git ≥ 2.31, else `capability-unavailable`).
2. Repository binding first: CREATE `GitInfoService.readRepoSlug(root): Promise<string | null>`
   (`gh repo view --json nameWithOwner`, zod-parsed `owner/name`). Every lookup below passes
   `--repo <slug>`, and a PR is accepted only when its `url` is under
   `https://github.com/<slug>/pull/`. No slug → `lookup-failed`/`pr-lookup-failed`.
3. Candidate PRs per commit: numbers from `Merge pull request #N` or a trailing `(#N)`. A commit
   with no number is looked up by sha: CREATE `CloseOutPrStatusPort.prsForCommit(slug, sha)`
   (`gh api repos/<slug>/commits/<sha>/pulls`, zod-parsed). Nothing is guessed from a custom
   subject; a commit whose sha lookup returns no validated PR is counted `no-pr-reference` (the
   manual path remains). The branch selector in `github-pr-status.reader.ts:316-342` is not reused
   (it selects by head branch, not by merge commit).
4. Validate every candidate BEFORE uniqueness is counted: `prByNumber(slug, n)` (or the
   `prsForCommit` row) must be `MERGED`, base `main`, url under the slug, and `mergeCommit.oid`
   equal to the first-parent commit that cited it. A candidate that fails validation is dropped
   with `pr-commit-mismatch` and does not force ambiguity (an unrelated cited PR cannot block the
   real one).
5. Exactly one distinct validated PR → associated. More than one validated PR → `ambiguous`.

| Case | Result | Counted as |
| --- | --- | --- |
| Zero candidates | `unassociated` | `no-pr-association` |
| Commit without a PR number and no validated PR for its sha | `unassociated` | `no-pr-reference` |
| More than one distinct validated PR | `ambiguous` | `no-pr-association` |
| Every candidate fails validation (oid, base, state or repo) | `unassociated` | `pr-commit-mismatch` |
| No repo slug, lookup failure or rate limit | `lookup-failed` | `pr-lookup-failed` |

- A PR that changed two task folders associates each task independently.
- Identity: `worktreePath = mainRoot` (synthetic, enrichable per D1), `branch = headRefName`.
  Worktree and branch steps compare canonical identities
  (`normalizeWorkspaceRoot(worktreePath) === normalizeWorkspaceRoot(mainRoot)`) and return
  `refused`/`no-task-worktree`, not `skipped` (terminal in `step()`, V30). D1 enrichment re-opens
  them. The branch step keeps `worktree-removal-pending`.
- **Persistent recheck (no-session discovery stays alive):** association needs the merge on main,
  so no-session tasks enter through the scan on startup, on index change and on continuation
  passes, AND every poll tick of `TaskPrReconcilerService` also runs a due association pass for
  no-session candidates whose `task_pr_associations.next_attempt_at <= now`. A task whose PR merges
  after the last scan is therefore found without a restart or index change. The poll keeps serving
  session-linked branches (V32) and the due pass shares the same per-pass budget below.
- **Pacing, not coverage:** at most 10 gh lookups per pass. Progress is persisted in
  `task_pr_associations(repo_id, task_id, state, reason, attempted_at, next_attempt_at)` (0086).
  Candidates are ordered never-attempted first, then by `attempted_at`, then task id, so every
  eligible task gets a turn across passes and restarts. When candidates remain, the scan schedules a
  continuation pass after 60 s. A rate limit or failure ends the pass and sets `next_attempt_at`
  with the reconciler's 5 min → 1 h backoff. Session-linked tasks do not use the budget, so §1.5's
  same-pass case holds.

**Scope of the gate:** automatic scan, PR poll and backfill. The manual `ptah_task_close_out` path is
unchanged (review-3 note 3).

**Rejected alternatives:** `gh pr list --search <taskId>` (title/body only); the branch merge check
alone (not task-specific, V25); a subject-only match (a citing commit qualifies falsely).

**Trust:** gh output is zod-parsed; oids are regex-validated; the task id passes the reconciler regex
(`task-pr-reconciler.service.ts:13`) before any pathspec; subjects are parsed with an anchored regex
and never logged.

### D5 (e). Attribution and verdict parsing. Serves §3.6-§3.11, §4.1-§4.7 and §5.1-§5.4.

**Repository root matcher** (`RepositoryRootMatcher`, pure). A row belongs to the task's repository
when its normalised root is the main root or one of the ledger's `repositoryRoots` (D2). There is no
`.claude-worktrees` containment rule: a foreign repository nested there is excluded, and a same-repo
worktree elsewhere is included (Serious 1).
- Ledger unavailable → main-root equality only; other roots are counted `unverifiable-root`.
- The same matcher drives `findAttributions`, `reconcileTaskEvents`, `attributionFingerprint`, the
  skip counters and the result reasons (V14, V16).
- The grade PK has no root (V15). For same-id tasks in two repositories the existing upsert guard
  refuses to replace another root's row (`skill-task-grade.store.ts:174-263`); the refusal is
  counted `cross-repo-key-collision`. New ids carry a random suffix, so only legacy ids can
  collide. No PK rebuild (not additive).

**Real roles without a registry row.** Admitted when `skill_registry` has an agent row or
`taskKindForRole(slug) !== null` (V18). `general-purpose`, `Explore` and free text are excluded.

**CLI and ptah-cli lanes.**
- Lane role rows of every executor kind are admitted; `executor_kind` is carried (§5.1).
- Verdict source on the CLI path: 1. the run's `final_review`; 2. else a work review naming exactly
  that run by runId, sessionId or batch; 3. else no grade, counted `no-run-provenance` (§5.3).
- Corpus fact (A6): 0 of 747 review files carry runId, sessionId, taskId or batch. For historical
  tasks rule 2 never fires, so CLI role grades come from `final_review` only, and the rest are
  counted, not guessed.
- Subagent fallbacks are unchanged.
- **Phase (§5.2)** and **Declared skills (§5.4)** as before: `phaseKindFromAgentInfo(info) ??
  phaseKindForTaskKind(taskKind)`; 0085 `declared_skills`; a `declared` skill grade only beside a
  role grade of the same run, else `no-skill-evidence`.

**Skill tool events (§4.6).** `extractSkillSlug` reads `toolInput.skill`, then `toolInput.command`
(V17; A8 confirms the live payload). The trigger keeps process-wide skip counts since start; the
Harvest result reports them as a labelled snapshot `{sinceStartedAt, counts}` (no reset). Per task,
the harvester reports `no-skill-events` for a graded task with zero matched events.

**Review selection (A6).** Today 747 files are selected and 203 review-like files are never read.
- Add: bare `review.md` (18), `review-N.md` (4), `review-round-N.md` (9), `review-codex[-N].md`
  (14), `*-rereview*`/`*-re-review*` (about 28), `code-logic-review.bN[b].md` (8), and
  `review-fixes.md` (6; survey fixture 10 shows it is a real re-review). These are review rounds.
- Exclude as non-reviews: `*fix-report*.md` (including `review-fix-report.md`, 10) and
  `*-review-fixes-report.md`. They report fixes, not verdicts; they are not parsed and do not warn.
- Planning-document reviews stay excluded (`isDocumentReview`, 66 files).
- A selected file with no verdict-bearing line counts `no-verdict-line` without a warning (51
  corpus files: fix reports, PR-comment digests, batch finding lists).

**Verdict grammar (§4.1, §4.2), from the survey.** `parseVerdict(text):
'approve'|'reject'|'revise'|null` reads the first and last 40 lines.
- Forms: `Verdict:`, `**Verdict:**`, `**Verdict X**` (no colon), `VERDICT:`, `Recommendation:`,
  an `Assessment` table cell; headings `## Verdict`, `## N. Verdict`, `## Final verdict`,
  `## Score and Verdict` with the value on the next non-empty line; scored one-liners
  (`Score: 7/10. Verdict: REVISE`, `**Score: 6.5/10 — Verdict: REVISE**`); value-first
  (`**FAIL · 6/10**`, `CHANGES REQUIRED. Score: 5/10`); a bare value line; JSON
  `verdict|finalVerdict|status`. The pre-existing `Status:` and `Review status:` fields and
  `## Status` and `## Review status` headings are also sanctioned verdict forms.
  Bold, backticks, bullets, scores and `—` tails are stripped first.
- Whole-phrase vocabulary, matched before any first-word rule:
  - approve: APPROVED, APPROVE, PASS, PASSED, COMPLETE, SUCCESS, READY, READY FOR DONE, "Pass with
    notes", APPROVED WITH NOTES.
  - revise: REVISE, NEEDS REVISION/NEEDS_REVISION, CHANGES REQUIRED/CHANGES_REQUIRED, CHANGES
    REQUESTED, REQUEST CHANGES, CHANGES, NEEDS_WORK, CONDITIONAL, and every conditional approval
    (APPROVE(D) WITH CHANGES/FIXES/DEFECTS/MINORS, APPROVE_WITH_FIXES, APPROVE AFTER FIXES).
  - reject: REJECT, REJECTED, FAIL, FAILED, BLOCKED, BLOCKER.
- This removes today's false accept (`VERDICT: APPROVE WITH CHANGES` read as pass).
- Prose `fail`/`pass` outside a verdict form is ignored (about 30 corpus one-offs).
- A review naming another task id is ignored with a diagnostic. Diagnostics become counts
  (`reviewsWithoutVerdict`, `reviewsUnparsed`); no per-file warning, no content in logs.

**Chronology (§3.6-§3.9, Serious 2). No mtime.**
- Chain key = file name without its round suffix (`-N`, `-round-N`, `-roundN`, `-rN`, `-vN`,
  `-deltaN`, `.bN`, `-final`, `-fix`, `-fixes`, `-re-review`, `-rereview`).
- Rank in a chain: no suffix = 1; numbered suffixes by number; un-numbered `-fix`, `-fixes`,
  `-re-review`, `-rereview` follow every numbered round; `-final` is last. Equal rank = a tie.
- Chain verdict = the verdict of the highest-ranked file that has one; a tie with different
  verdicts → `conflicting-verdicts`.
- Task verdict, with no cross-chain ordering because no trusted timestamp exists: any chain reject →
  fail; else all chains approve → succeed; else (any revise or conflicting chain) →
  `revise-unresolved`, no grade; no chain → `no-verdict`. So a later approval in a chain wins, a
  latest rejection fails, and approve + REVISE without a rejection gives no grade.
- Corpus: about 150 of the 198 suffixed files give a numeric rank; unsuffixed files are
  single-round chains.

**Fixtures (§4.1, §4.2):** the survey's 10 recommended fixtures verbatim (deleted folders from git
`61a5189282^`), plus synthetic cases: an invalid `judge-round-1.json`, an emoji verdict and a
runId-bearing review for §5.3.

- REVISE is never stored as a grade (D11).
- **Idempotency (§4.7):** PR 1 — the v3 marker and the grade PK (V13, V15); from PR 2 — feed state
  (D8).

### D6 (f). Memory feed. Serves §6.1-§6.6.

**Items.** `TaskMemoryFeed` (skill-synthesis) builds deterministic items from the verified spec
without an LLM: review findings (split per heading or bullet), rows of `## Decisions` tables in
`decisions.md` and plan documents, and lessons from failed or revised batches in `batches.md`.
Each item names the task id and source file and passes `redactSecrets`.

**Selection and caps (lane constraint: no silent loss).**
- Order: decisions; review findings by severity heading (Blocking, Serious, Minor, other); lessons.
  Document order inside each group.
- At most 40 items per task and 2,000 chars per item. Longer content is cut at a line boundary and
  ends with `[truncated: N chars]`; items past 40 are not written.
- Counts report `written`, `unchanged`, `omitted` (per source) and `truncated`. The Harvest result
  and the close-out `detail` show `memoriesOmitted` and `memoriesTruncated`.

**Ownership (B5).**
- Subject `task-learning:<repoKey>:<taskId>:<itemKey>`; `itemKey` = the first 16 hex of
  sha256(source file + item anchor). Only exact subjects are used.
- Ownership proof = the feed state's `owned_items` (D8: subject + seed hash per item this feed
  wrote) AND the row's seed-prefix fingerprint `deriveWorkspaceFingerprint(mainRoot)` (V36). A
  subject prefix alone proves nothing.
- `tier:'recall'`, `kind:'fact'`, `pinned:false`.
- **Workspace root (A5 contract).** `memoryRoot` is chosen once in Electron (ledger, D2): the open
  workspace-folder string from `IWorkspaceProvider.getWorkspaceFolders()` whose normalised form
  equals the run's main root; else `null` → `skipped`/`memory-root-unresolved` (retryable). The
  close-out memory step receives the same string as request field `memoryRoot`, so session curation,
  the feed and memory search (exact `workspace_root IS ?`, V39) agree at every entry point.

**Write order (replay-safe, no pattern purge).**
Why the adapter cannot carry this: `memory-writer.adapter.ts:53-95` `upsert` forgets every match
and then awaits an insert, so a crash between them loses the row and a concurrent user edit is
deleted unchecked; `memory.store.ts:256-380` `insertMemoryWithChunks` embeds asynchronously and then
runs one synchronous `db.transaction`, and `:641-644` `forget` is a bare `DELETE` by id. Ownership
and fencing are therefore enforced at the row write, inside that transaction.

1. Claim the feed for this input digest (D8): the claim increments `generation` and returns it as
   this attempt's fence.
2. For each new or changed item, call CREATE `IMemoryWriter.replaceOwned({id?, subject, tier,
   workspaceRoot, expectedContent?, content, fence})`, implemented in `MemoryStore` (`:164`
   injects `PERSISTENCE_TOKENS.SQLITE_CONNECTION`) as: embed first (outside the transaction), then
   one synchronous `db.transaction` that (a) evaluates `fence(): boolean` (D8: `SELECT generation`
   on the same connection equals the claimed one), (b) when replacing, deletes with the predicate
   `id = ? AND workspace_root IS ? AND tier = ? AND pinned = 0 AND content = ?` (the expected full
   content), and (c) inserts the new row with its chunks. A predicate miss (user edit, pin, other
   tier) keeps the row and counts `kept-user-modified`; a fence miss aborts the transaction with
   no change.
3. For each previously owned item not in the new set, call CREATE
   `IMemoryWriter.deleteOwned({id, subject, tier, workspaceRoot, expectedContent, fence})`: the same
   transaction shape without the insert.
4. Commit the feed state (digest, owned list `{subject, id, contentHash}`, counts) with
   `generation = ?` (D8).
- **Ownership is recorded with the mutation, so a crash leaves no unprovable orphan.** An owned row
  is identified by the owned-namespace subject, the seed-prefix fingerprint and a self-consistent
  seed hash (the hash recomputed from the body equals the hash embedded in it). A replay after a
  crash between insert and state commit adopts such a row instead of duplicating it; a row whose
  body no longer matches its embedded hash is user-modified and kept.
- `upsert`, `removeOwned` and `purgeBySubjectPattern` are not used by the feed (raw LIKE treats
  `_` as a wildcard, V36).
- After the 30 s bound the feed's AbortSignal stops further writes; a timed-out write that still
  reaches the transaction fails its fence because a newer claim has incremented `generation`.
- Tests: crash between delete and insert (transaction rolls back, old row kept); an unjournaled
  insert followed by a changed digest (adopted, not duplicated, then replaced); a concurrent user
  edit (kept, counted); a timed-out write after a newer generation (no change).

**Dedupe vs session curation:** the `task-learning:` namespace is never produced by curation;
overlapping content is accepted as distinct provenance (Risk row 5).

**Failure behaviour:** writer unbound → `skipped`/`memory-unavailable`; root unresolved →
`skipped`/`memory-root-unresolved`; throw → `failed`; no result within 30 s → `stalled`. Grades are
still written and the feed stays retryable (D8).

**Rejected alternatives:** `MemoryCuratorService.curate` (non-deterministic, network, session-gated);
purge-by-pattern then rewrite (wildcards, no ownership, loses rows on a crash between the steps).

### D7 (g). Router feed and Gate 0.1. Serves §7.1-§7.7.

**Matching.** `TaskRouterFeed` maps work-review verdicts to lane runs of the task by runId, else a
sessionId mapping to one run, else a batch mapping to one run. Historical reviews carry no
provenance (A6), so without one a verdict maps only when the task has exactly one candidate lane run
in this repository; otherwise it is counted `ambiguous-run` or `no-run` (§7.7). Roots go through
the matcher.

**Per run:** the mapped verdicts in chain order (D5) reduce to one effective verdict with D5's rule
(§7.6).

**Precedence and supersession (B6).** New store method
`LaneOutcomeStore.applyHarvestedReview({runId, verdict, reviseCount, evidenceVersion, fence})` in
the SQLite and in-memory stores, exposed as `LaneOutcomeRecorder.applyHarvestedReview`.
`evidenceVersion` is the router feed's claimed `generation` (D8) and `fence` is the same callback
the memory feed uses. One `db.transaction` (V37 pattern) evaluates `fence()` first (a miss aborts
with no change) and then decides:
1. Run row missing → `missing` (retryable).
2. user-stop row → `excluded-user-stop` (§7.5).
3. `final_review_source = 'live'`, or a legacy row (`final_review_source IS NULL AND final_review
   IS NOT NULL`), or any review receipt for the run whose `report_id` does not start with
   `harvest-review:` → `superseded-by-live`. A live verdict, including one of unknown provenance,
   always wins.
4. `evidenceVersion < harvest_evidence_version` → `stale` (settled, inert: a later correction has
   already been applied). Equal → `duplicate`.
5. Greater (or stored NULL) → **set** (not increment): approve/reject → `final_review = verdict`;
   revise → `final_review = NULL, revise_rounds = reviseCount`. Set `final_review_source =
   'harvest'`, `harvest_evidence_version = evidenceVersion`, insert the receipt
   `harvest-review:<runId>:<evidenceVersion>` → `applied`.

| Stored row | Incoming harvest | Result | final_review / revise_rounds after |
| --- | --- | --- | --- |
| live or legacy verdict | any | `superseded-by-live` | unchanged |
| harvest v1 APPROVE | v2 REVISE ×n | `applied` | NULL / n |
| harvest v2 REVISE ×n | v1 APPROVE (late replay) | `stale` | NULL / n |
| harvest v2 | v2 | `duplicate` | unchanged |
| harvest vN | live REVISE | (live path) | NULL / +1, source `live` |
| harvest vN | live APPROVE/REJECT | (live path) | verdict, source `live` |

- **Both live transaction paths are covered.** The live REVISE fast path
  (`sqlite-lane-outcome.store.ts:196-201`, today it only increments `revise_rounds`, `:182-211`)
  becomes one `UPDATE` setting `final_review = NULL, final_review_source = 'live', revise_rounds =
  revise_rounds + 1`. The live terminal effect (`applyOutcomeEffect`, V20) sets
  `final_review_source = 'live'`. Held reports, when released, apply through the same live path, so
  a held REVISE also clears a harvested approval. Rows never touched by harvest behave exactly as
  today apart from the source column. Both paths run inside SQLite transactions, so a race resolves
  in commit order with live precedence.
- `applied`, `duplicate`, `stale`, `excluded-user-stop` and `superseded-by-live` are settled.
  `missing`, a fence miss or a store error leaves the feed `failed` (retryable). The feed commits its
  state only when every mapped run is settled. `attachReview` is not used, because its `ok` also
  covers `held` and `queued` (V37).
- 0084 adds `lane_outcome_records.final_review_source TEXT NULL` and `harvest_evidence_version
  INTEGER NULL`. PR 2 owns the schema (`lane-outcome.schema.ts:81-82`) and the row codec
  (`sqlite-lane-outcome.store.ts:54,77-78,111,143`).
- Tests: v1 APPROVE then v2 REVISE applies; a late v1 replay after v2 is `stale`; live REVISE after
  a harvested APPROVE clears it (fast path); a held REVISE released after harvest clears it; a fence
  miss changes nothing.

**Gate 0.1 fix (B7).**
- `loadMatrix` starts `matrix.load` immediately, in parallel with the listing. It passes
  `catalogLanes` only when the listing has already settled (a flag set by `listing.then`); otherwise
  it omits them, which only skips the R17 debug diagnostic (V38). Outcome loading gets the whole
  gather deadline, independent of listing latency.
- The round-0 `model-listing-slow` reason is dropped; the catalog feeds only a debug log.
- `neutralSnapshot('timeout')` → `matrix-load-timeout` without `outcomes-unavailable`;
  `'unreadable'` → `matrix-invalid: capability-matrix.json (unreadable)`. `outcomes-unavailable`
  stays only where the reader is missing or failed (`capability-matrix.store.ts:359-381`).
- `classifyMatrixReasons` (`gather.ts:958`) learns `matrix-load-timeout`. PR #954 exclusions are
  unchanged (V21).

**Rejected alternatives:** a separate review-evidence table (two channels per verdict, Risk row 4);
the round-0 inner race of the listing inside the matrix budget (both defaults are 2,000 ms, so a
late listing left no time for outcomes, B7).

**Failure behaviour:** recorder unbound, throw, or no result within 30 s → `skipped`/`failed`/
`stalled`, retryable (D8).

### D8 (h). Per-feed state, retry, and result shapes. Serves §8.1, §8.2, §8.5 and §8.7.

**Chosen approach.** Migration 0084 creates `task_learning_feeds`, owned by skill-synthesis through
`HarvestFeedStateStore`.

| Column | Meaning |
| --- | --- |
| `workspace_root`, `task_id`, `feed` | PK. Normalised main root; feed ∈ `grades`, `memory`, `router`. |
| `input_digest` | sha256(artifactDigest + attributionDigest + feed version). |
| `state`, `reason` | `ok`/`failed`/`stalled`/`skipped` + reason from the fixed vocabulary. |
| `attempts` | Attempts on the current inputs, the first included. |
| `counts` | JSON of the feed's counts. |
| `owned_items` | Memory feed only: JSON `[{subject, id, contentHash}]` it wrote (D6). |
| `lease_token`, `lease_until` | Cross-process claim. |
| `generation` | Incremented by each claim; the claimed value is the write fence. |
| `updated_at` | Last write time. |

**Rules (B5).**
- **Claim:** insert-or-ignore the row, then `UPDATE … SET lease_token=?, lease_until=now+60s,
  generation=generation+1 WHERE <pk> AND (lease_until IS NULL OR lease_until < now) RETURNING
  generation`. One SQLite write, atomic across processes. Not claimed → `skipped`/`feed-busy`,
  attempts unchanged.
- **Fence:** the returned generation fences every memory, router and grade mutation of the attempt:
  each mutation's transaction runs `SELECT generation … WHERE <pk>` on the same connection and
  aborts unless it equals the claimed value (D6, D7). `MemoryStore` (`memory.store.ts:164`) and
  `SkillTaskGradeStore` (`skill-task-grade.store.ts:151`) inject `PERSISTENCE_TOKENS.SQLITE_CONNECTION`;
  `SqliteLaneOutcomeStore` uses `SqliteConnectionService.db` (`sqlite-lane-outcome.store.ts:97-103`).
  Assumption A10: Electron binds both to the same connection; the implementer confirms in the
  Electron persistence registration, and if not, the fence reads through the store's own handle of
  the same database file (WAL makes the committed generation visible).
- **Commit:** `UPDATE … SET input_digest, state, reason, counts, owned_items, attempts,
  lease_token=NULL WHERE <pk> AND lease_token=? AND generation=?`. A late or timed-out attempt has a
  stale token and generation and changes nothing, so an older completion cannot overwrite a newer
  digest, and its in-flight writes already failed their fence.
- **Skip:** stored digest equals the new digest and state is `ok`, or `skipped` with a
  non-retryable reason → `already-harvested`.
- **Retry:** `failed`/`stalled` retry until 5 attempts including the first; then
  `retry-limit-reached`, shown in the feed status.
- **Missing dependency** (`memory-unavailable`, `recorder-unavailable`, `memory-root-unresolved`):
  `skipped`, attempts not consumed, retried on the next harvest once the dependency is bound.
- **New inputs** reset `attempts`.
- **PR 1 harvest checkpoint (round 3, item 5; §4.7).** One contract for both snapshot entry points
  (the close-out learning step and the manual Harvest button / `harvest()` for store-backed
  tasks), with one owner and no dependency on a local task directory:
  - **Shape** (CREATE in `skill-synthesis/src/lib/completion/task-completion-ledger.port.ts`):
    `interface HarvestCheckpoint { version: 3; artifactDigest: string; attributionDigest?: string;
    harvestedAt: number; reconciledCount: number }` — the fields of today's `HarvestMarker`
    (`spec-harvester.service.ts:566-573`) minus `taskId`, which the key carries.
  - **Storage owner (PR 1b only):** task-end-hook. The 1b migration (next free number, expected
    0084 `task_close_out_merged_snapshot`, D9) adds `harvest_checkpoint TEXT NULL` (JSON) to
    `task_close_out_runs`; 0083 is 1a-only and does not carry it (review-5 blocker 3). CREATE on `ITaskCloseOutStore` (`task-end-store.interface.ts:165`) and
    `SqliteTaskEndStore`: `getHarvestCheckpoint(runId): {repoId, taskId, json: string | null} | null`
    and `setHarvestCheckpoint(runId, json: string): boolean`, addressing the **run that supplied
    the snapshot** (review-4 item 2): `0073_task_close_out.ts:14` permits several PR runs per
    repo/task, so a key-only latest-row lookup could checkpoint run A's bytes on run B. The chosen
    `runId` travels from `select(run)` (close-out step) or `readVerifiedSpec` (manual Harvest,
    which enters through `HarvestPort` and carries it in the snapshot identity) into both
    checkpoint calls; the C8 adapter rejects a run whose `repo_id`/`task_id` differ from the
    caller's. Task-facing entry points that start from a task key (manual Harvest, the C10
    projection) use one shared deterministic latest-row selection — `ORDER BY created_at DESC,
    run_id DESC LIMIT 1`, so ties resolve by `run_id` (Verified: today's query at
    `sqlite-task-end.store.ts:209-210` orders by `created_at` only; CREATE the tie-break as a
    private helper in that file, reused by `getCloseOutForTask`) — and select once per attempt.
    `set` is one `UPDATE … WHERE run_id = ?` and returns `changes === 1`. The store
    treats the JSON as opaque; zod parsing happens in the C8 adapter.
  - **Reader/writer owner:** `SpecHarvesterService.harvestCompletedSpec` alone
    (`spec-harvester.service.ts:252-300`), through `TaskCompletionLedger.read/writeHarvestCheckpoint`
    (bound by C8 over the store methods, resolving `repoId` as `readMerged` does). The close-out
    service never writes digests; it copies `artifactDigest`/`attributionDigest` from the harvest
    result into the learning step `detail` for display only.
  - **Which checkpoint a spec uses** is fixed by its completion source, not by the directory:
    a spec obtained through `readVerifiedSpec` (merged record) uses the ledger checkpoint whether
    or not a local folder exists; a disk-read spec (no merged record, or ledger `unavailable`)
    keeps `.harvested.json` via `spec.dir` (`:265`, `:560-578`) unchanged. For a store-backed spec
    whose ledger checkpoint is `null`, a v3 `.harvested.json` in a real-path-contained local folder
    is read once as the previous pair (legacy, read-only); it is never written again for that task.
    **Legacy marker hit (review-4 item 3).** The reused early return at
    `spec-harvester.service.ts:265-299` would leave the DB checkpoint null, so a later replay after
    worktree cleanup or folder deletion would lose the skip. On a matching v3 marker the harvester
    first validates the marker's task id (parser returns it at `:590-617`) and the
    repository-contained real path, then seeds the run-bound checkpoint with **no grade write**,
    then returns `already-harvested`. `reconciledCount` carries the marker's cumulative count
    forward once, adding only events newly reconciled in this invocation. A failed seed write →
    the existing `marker-failed` exit.
  - **Previous digest pair:** `readHarvestCheckpoint` is called after event reconciliation and
    before any grade write, replacing `readMarker(spec.dir)` at `:265` for store-backed specs.
  - **`already-harvested` (§4.7)** is produced by the existing predicate at `:277-279` applied to
    that checkpoint (`version === 3`, equal `artifactDigest`, and equal `attributionDigest` when one
    is computed). It returns before `writeGrades`, so a replay performs no grade write; the grade
    PK is not what produces it.
  - **Write:** after `writeGrades` succeeds, `writeHarvestCheckpoint`. `false` or a throw →
    existing `marker-failed` exit (the step retries; regrading is idempotent by the grade PK).
    `unavailable` on read → treated as no checkpoint (regrade), and the write outcome decides the
    exit. Both entry points run in the Electron main process under the existing per-(root, task)
    keyed mutex, so a Harvest-button run that checkpoints first makes the later close-out step
    return `already-harvested` → `ok`.
  - **Note for TASK_2026_2386_774c (PR 2):** the 0084 `feeds-handover` requeue and the two-digest
    decision read this checkpoint (not the step `detail`) and must preserve it until that decision
    runs.
- **Legacy handover from PR 1 (§8.7), executable (PR 2 design input):** PR 1 stores the digest pair
  in the `harvest_checkpoint` above for store-backed tasks, and still reads and writes
  `.harvested.json` through `spec.dir` for disk-read tasks
  (real-path containment; `spec-harvester.service.ts:265-298,560-578`). With no feed rows, PR 2
  skips the regrade only when BOTH digests match (v3 marker or the checkpoint); otherwise it
  re-grades safely (the grade PK makes it idempotent). Memory and router run once either way.
  0084 requeues learning steps that are `ok` with no feed state to `pending` with reason
  `feeds-handover` (0083's requeue pattern), not blocking cleanup, so the C2 stored-incomplete-run
  iteration enumerates and resumes them.
- **Overlap:** an in-process keyed mutex per (root, task) in `SpecHarvesterService`, plus the lease
  across processes. The grade PK, receipts and owned-subject upserts make a lease-expiry overlap
  idempotent.

**Result types:**
- `TaskHarvestResult` gains `feeds: Record<feed,{state,reason,counts}>` and `completionSource`;
  `HarvestPort`'s result mirrors it.
- The close-out service stores the JSON summary in `task_close_out_steps.detail` (0083, PR 1);
  `ptah_task_close_out_status` shows it (§8.2). `CloseOutStepRecord` gains `detail?`.
- `SkillSynthesisHarvestSpecsResult` gains optional fields (D10).

### D9 (i). Migrations.

| Migration | PR | Changes |
| --- | --- | --- |
| 0083 `task_close_out_learning` | 1a | runs: `identity_conflict`. steps: `waits INTEGER NOT NULL DEFAULT 0`, `detail TEXT NULL`. Exact capped learning requeue of the 15 failed `no-carrier` steps with provenance (D1). |
| next free number at landing (expected 0084) `task_close_out_merged_snapshot` | 1b | runs: `merge_commit`, `head_oid`, `harvest_checkpoint TEXT NULL` (D8 run-bound checkpoint). steps: `next_attempt_at INTEGER NULL` (scheduler). Moved out of 0083 because only 1b reads them (D9 split); PR 2/PR 3 migrations shift by one at landing per the recheck rule below. |
| 0084 `task_learning_feeds` | 2 | Feed state table (D8); `lane_outcome_records.final_review_source TEXT NULL` and `harvest_evidence_version INTEGER NULL` (D7); requeue of `ok` learning steps with no feed state to `pending`/`feeds-handover` (D8). |
| 0085 `lane_outcome_declared_skills` | 3 | `lane_outcome_records.declared_skills TEXT NULL`. |
| 0086 `task_pr_associations` | 3 | Association progress (D4). |

All are additive and registered in `migrations/index.ts` after 0082 (V27), in order 0083 → 0084 →
0085 → 0086. Each PR rechecks the next free number on `main` at landing; earlier PRs are
prerequisites.

### D10. Harvest RPC and UI.

- `SkillSynthesisHarvestSpecsResult` (`rpc.types.ts:3110`) gains optional fields only:
  `completed`, `completedFromStore`, `alreadyHarvested`, `gradesWritten: {bySubjectKind,
  byExecutorKind}`, `eventsReconciled`, `memoriesWritten`, `memoriesOmitted`, `memoriesTruncated`,
  `routerEvidenceWritten`, `reviewsWithoutVerdict`, `reviewsUnparsed`, `unrecoverable`,
  `storeAvailable`, `backfillPending`, `skillEventSkips`, `reasons: Record<string,number>`,
  `feeds: Record<'grades'|'memory'|'router',{state,reason}>`.
- `skill-specs-control.component.ts` renders the counts, per-feed lines, "nothing new — N already
  harvested", and the existing error block (§8.1). Design reference: the existing Harvest result
  block (`skill-specs-control.component.ts:72-85`) and the scorecard component (Minor 2).
- Scorecard aggregates gain `byExecutorKind` and an `observed|declared` evidence split (§8.6).
- **Close-out surfaces (§8.2, task-description.md:435 "ptah_task_close_out_status and the task's
  close-out view").** Two surfaces read the same stored learning-step row:
  1. `ptah_task_close_out_status`: the namespace's `outcome()` (V31) passes `reason`, `detail`
     (per-feed counts, waiting reason) and `identityConflict` through; the MCP wrapper forwards them.
  2. The renderer task detail view (`libs/frontend/tasks-ui/src/lib/components/detail/task-detail.component.ts`).
     `TaskStatusOverlay` (`task-status-overlay.ts:4-6`, today `{ mergedTaskIds }`, bound in
     `task-end-hook/src/lib/di/register.ts:54-75`) gains optional
     `closeOutSummary?(root, taskId): TaskCloseOutSummary | null`. The producer in task-end-hook
     `register.ts` reads the latest run's learning step through a CREATE store method
     (`getLatestLearningStep(repoId, taskId)`). `TaskIndexService` (`task-index.service.ts:409-413`
     list overlay, `:436` `getDetail`) gains `closeOutSummary`; the `tasks:get` handler
     (`tasks-rpc.handlers.ts:659-672`) adds it, and `TasksGetResult` (`rpc-tasks.types.ts:59-61`,
     today `{ task }`) gains optional `closeOut?: TaskCloseOutSummary | null`. The task detail
     component renders a Close-out block (state, waiting reason, and, from PR 2, per-feed counts).
  PR 1 ships the reason/state; PR 2 adds feed counts. One fixture asserts the same stored row
  produces the same values on both surfaces; an Electron visual check covers the block.
- **Renderer state carries the summary (round 3, item 6; PR 1).** Chosen: keep `closeOut` as a
  top-level `tasks:get` field and carry it through `TasksStore` beside the detail. Rejected:
  projecting it into `TaskSpecDetail` — that type is the carrier/folder detail that other paths
  also set from `data.task` (e.g. `writeMetadata`, `tasks-store.service.ts:2388`, and
  `folder.setDetail`, `:1335`), so every such path would have to carry or would silently drop a
  close-out field it does not own.
  - **Shared type** (CREATE in `libs/shared/src/lib/types/rpc/rpc-tasks.types.ts` beside
    `TasksGetResult`, `:59-61`):
    `export interface TaskCloseOutSummary { runId: string; learningState: 'pending' | 'running' |
    'ok' | 'failed' | 'refused' | 'skipped'; reason: string | null; stale: boolean;
    updatedAt: number }` and `TasksGetResult.closeOut?: TaskCloseOutSummary | null` (absent = no
    producer bound, `null` = no close-out run for this task). PR 2 adds optional `feeds?`.
    Assumption: the state union equals `CloseOutStepState` in `task-end-store.interface.ts`; the
    implementer checks it and copies the members (shared cannot import task-end-hook).
  - **Store result** (CREATE on `ITaskCloseOutStore`, `task-end-store.interface.ts:165`, and
    `SqliteTaskEndStore`): `getLatestLearningStep(repoId, taskId): { runId: string; state:
    CloseOutStepState; reason: string | null; detail: string | null; updatedAt: number } | null`,
    selecting the latest run as `getCloseOutForTask` does (`sqlite-task-end.store.ts:208-214`);
    `null` when there is no run. The register.ts producer maps it to `TaskCloseOutSummary`
    (`stale` from `detail.stale`, default `false`).
  - **Renderer store** (MODIFY `libs/frontend/tasks-ui/src/lib/services/tasks-store.service.ts`):
    a private `_taskCloseOut = signal<TaskCloseOutSummary | null>(null)` with public
    `taskCloseOut` readonly. `loadTaskDetail` clears it with `_taskDetail.set(null)` before the
    await (`:1325`) and sets `result.data.closeOut ?? null` beside `_taskDetail.set(result.data.task)`
    (`:1334`) under the same `seq` guard (`:1332`); `closeTask` clears it with `_taskDetail`
    (`:1352`). Paths that refresh only `data.task` leave it unchanged (same selected task).
  - **View:** `TaskDetailComponent` (`task-detail.component.ts:333`) gains
    `closeOut = input<TaskCloseOutSummary | null>(null)`; `tasks-view.component.ts:324` binds
    `[closeOut]="store.taskCloseOut()"` next to `[detail]`.
  - **Refresh of an open detail (review-4 item 4, §8.2).** The service's overlay notification
    fires only on first record creation (`task-close-out.service.ts:84-86`); the learning outcome
    is persisted later (`:257`). After the persisted learning result changes (state, reason or
    detail), `TaskCloseOutService` fires the same overlay notification, which reaches
    `TaskIndexService.notifyStatusOverlayChanged(workspaceRoot, taskId)` (Verified
    `task-index.service.ts:210-213`) and travels the existing `tasks:changed` path into
    `tasks-store.service.ts:2622-2642`, which reloads the open detail and so `_taskCloseOut`.
    No new channel. Fixture: an open detail reaches the final learning state through the actual
    `TasksViewComponent` binding at `tasks-view.component.ts:324`, and its state/reason equal the
    status tool's answer for the projected `runId`. `getLatestLearningStep` uses the shared
    deterministic latest-row selection of D8 (ties by `run_id`). The PR 1b Electron visual check
    uses the existing Tasks detail page at `task-detail.component.ts:155-205` as its reference.

### D11. REVISE grade value.

The minimum applies: REVISE is non-terminal and never stored as a grade. TASK_2026_720 item 3 in full stays out. The task-description open question lets the architect choose the minimum.

### D12. Backfill.

Backfill is the scan itself.
- **Triggers:** startup, index change, D4 continuation passes, the D4 due association pass on every
  reconciler poll tick (`task_pr_associations.next_attempt_at <= now`), and Harvest's
  `requestRescan(root)`,
  which Electron binds to the activation's per-root `schedule(root)` (V32) through a callback the
  activation registers with the ledger adapter.
- **First Harvest while backfill runs:** returns what is harvestable now and
  `backfillPending` = eligible no-session tasks not yet attempted or associated. A later Harvest
  reports the rest.
- **Coverage:** every in_review/in_progress task with a merge on main and no merged record. A record
  is created before any harvest (§8.3). Pacing per D4 never limits coverage.
- **Unrecoverable:** counted from the D3 selector results.

## Component specifications

### C1. Close-out identity and store (task-end-hook persistence)

- **Purpose:** canonical, non-throwing identity; the step wait state; merge refs; step detail.
- **Responsibilities:**
  - `getOrCreateCloseOut` → `{kind:'run',record}|{kind:'conflict',record,fields}` with normalised
    comparison and the one-time synthetic enrichment (D1); `clearIdentityConflict(runId)`.
  - **PR 1a (review-5 blocker 1): the uncharged wait write.** CREATE on `ITaskCloseOutStore`
    (`task-end-store.interface.ts:165-180`) and `SqliteTaskEndStore` (beside
    `startCloseOutStep`/`finishCloseOutStep`, `sqlite-task-end.store.ts:222-239`):
    `deferCloseOutStep(runId: string, step: CloseOutStep, reason: string, detail?: string | null): void`.
    One statement, 0083 columns only: `UPDATE task_close_out_steps SET state = 'pending',
    reason = ?, waits = waits + 1, detail = ?, updated_at = ? WHERE run_id = ? AND step = ? AND
    state IN ('pending', 'failed', 'refused')`; `attempts` is not touched; `changes !== 1` throws
    `close-out step unavailable` like `:228`. It is called **instead of** `startCloseOutStep`
    (which charges `attempts = attempts + 1`, `:222-229`), because `finishCloseOutStep` cannot
    write `pending` (`:231-233` excludes it). C3 calls it with reason `awaiting-main-update`.
  - PR 1a: `finishCloseOutStep` accepts `detail`; `listIncompleteRuns(repoId)` (C2 stored-run
    resume; reads only 0073 columns + 0083 `waits`).
  - **PR 1b only:** the `nextAttemptAt` parameter of `deferCloseOutStep`;
    `recordMergeRefs(runId, {mergeCommit?, headOid?})`; `nextLearningDue()`, `listDueLearning(now)`
    (D3 wake-up); `get/setHarvestCheckpoint` (D8). They use the 1b migration's columns.
  - Reads expose `waits`, `detail`, `identityConflict` (PR 1a); `nextAttemptAt`, `mergeCommit`,
    `headOid` (**PR 1b only**).
  - Migration 0083 (1a columns only, D9).
- **Verified contracts:** `ITaskCloseOutStore` (`task-end-store.interface.ts:165-180`);
  `SqliteTaskEndStore` (`sqlite-task-end.store.ts:162-239`); `startCloseOutStep` charges an
  attempt (`:222-229`); `finishCloseOutStep` excludes `pending`/`running` (`:231-239`);
  `closeOutStepRow` zod (`:123-127`); migration index (`migrations/index.ts:164,547-552`).
- **Dependencies:** persistence-sqlite and platform-core `normalizeWorkspaceRoot` (existing edges).
- **Failure behaviour:** storage errors still throw. An identity mismatch never throws.
- **Verification seam:**
  - `sqlite-task-end.store.spec.ts`: case, separator and trailing-separator variants reuse the run
    (§1.1); worktree drift keeps stored values (§1.3); enrichment of a synthetic identity; a prUrl
    conflict returns `conflict`, persists fields and leaves the stored run executable (§1.6, §1.8);
    `deferCloseOutStep` from `pending`, `failed` and `refused` leaves `attempts` unchanged, adds
    one to `waits`, stores the reason, and throws on a `running`/`ok` row (§2.2, PR 1a);
    due-learning queries (**PR 1b only**); same task id in two repos (§1.6).
  - `0083_task_close_out_learning.spec.ts` on a version-82 fixture with refs absent: only failed
    `no-carrier` learning steps at attempts ≥ 5 are requeued, with provenance; `task-not-completed`,
    uncapped failures and other steps are untouched; a second run of the registry is a no-op (§2.4).
- **Files:**
  - MODIFY `libs/backend/task-end-hook/src/lib/persistence/task-end-store.interface.ts`,
    `sqlite-task-end.store.ts` and its spec
  - CREATE `libs/backend/persistence-sqlite/src/lib/migrations/0083_task_close_out_learning.ts` and
    its spec
  - MODIFY `libs/backend/persistence-sqlite/src/lib/migrations/index.ts`
  - Fakes implementing `ITaskCloseOutStore` that the compiler flags, in the same batch as the
    interface addition — including the typed close-out store fixture at
    `close-out/task-close-out.service.spec.ts:20`, which gains `deferCloseOutStep` (and
    `listIncompleteRuns`) in PR 1a (review-5 note)

### C2. Reconcile scan and reconciler (Electron activation + task-end-hook close-out)

- **Purpose:** a per-task reliable scan with canonical identity and store-first resume.
- **Responsibilities:**
  - `reconcileScanPass(deps, root)` in task-end-hook. `deps` are narrow callbacks:
    `listTaskLinks(root, taskId) → {sessionId, worktreePath?, branch?}[]`, `isOptedIn()`,
    `scheduleContinuation(delayMs)`. Session-organisation access stays in Electron (B8).
  - Iterates index rows and `store.listIncompleteRuns(repoId)`; a stored incomplete run resumes with
    `bypassBackoff` and no PR lookup (§8.3, D3).
  - Per-row try/catch; counters by failure class and skip reason; one summary log naming up to 20
    `(taskId, class)` pairs plus an overflow count (§1.4, §1.7).
  - mainRoot via the new `detector.resolveMainRoot(root)`, normalised (§1.2); stored-first worktree
    and branch (§1.3).
  - No-session rows → `TaskPrAssociationService` (C6, PR 3); until then `no-session-link`, counted.
  - The reconciler handles `conflict` through the service's warn-once set. **PR 1b only:** it
    records merge refs (`recordMergeRefs`) when the PR adapter returns them; PR 1a ignores the
    adapter's optional `mergeCommit` (`task-pr-reconciler.service.ts:23`) and writes no ref.
  - **PR 1a learning-wait watch (review-5 blocker 2).** Today the merged branch deletes the task's
    watch before the detached close-out (`task-pr-reconciler.service.ts:74-92`) and `arm()` exits
    on an empty `watched` map (`:131-134`), so nothing rechecks a run waiting on the local main
    checkout. Add to `TaskPrReconcilerService`:
    - a second map `learningWaits = new Map<string /* stored runId */, {request:
      TaskCloseOutRequest; due: number; backoff: number}>()` beside `watched` (`:39`), keyed by
      the stored `runId`;
    - public `watchLearningWait(record: CloseOutRunRecord, request: TaskCloseOutRequest): void`.
      When `record`'s `learning` step is `pending` with reason `awaiting-main-update`, it sets or
      rearms `learningWaits[record.runId]` (`due = now + backoff`, backoff `POLL_MS` doubling to
      `MAX_BACKOFF_MS`, the existing constants `:33-34`); otherwise it deletes that key. Then it
      calls `arm()`.
    - Callers: the merged branch chains `.then((record) => this.watchLearningWait(record,
      request))` on `this.closeOut.run(...)` (`:83-91`; `TaskCloseOutService.run` returns
      `Promise<CloseOutRunRecord>`, `task-close-out.service.ts:56`); the C2 startup/index scan
      calls it with the record its stored-run resume returns.
    - `arm()` (`:131-152`) exits only when both maps are empty and takes `due` as the minimum over
      both. A tick deletes each due `learningWaits` entry and resumes **that stored run directly**:
      `this.closeOut.run(entry.request)` with the stored identity of `runId` (it rejoins the run
      through `getOrCreateCloseOut`), with no `lookup()`/`prs.prStatus` call; the returned record
      goes back through `watchLearningWait`, which drops the key once learning leaves the wait.
      A throw re-watches with doubled backoff, as `:144-147` does. `dispose()` (`:95-100`) also
      clears `learningWaits`.
  - *PR 3 only:* each poll tick of `TaskPrReconcilerService` also runs a due association pass for
    no-session candidates (`task_pr_associations.next_attempt_at <= now`, D4), within the same
    10-lookup budget, so a PR merged after the last scan is found without a restart.
- **Verified contracts:** the scan (`task-end-hook.activation.ts:94-158`);
  `TaskPrReconcilerService.reconcile` and the poll (`task-pr-reconciler.service.ts:53-152`); the
  prSchema merged variant with `mergeCommit?` (`:23`); `cachedRepoId`/`resolveRepoId`
  (`task-end-transition-detector.ts:238-246`).
- **Dependencies:** unchanged DI tokens.
- **Failure behaviour:** a per-task error is counted and the pass continues; a lookup failure keeps
  today's watch backoff; a conflict is visible on the run and never thrown.
- **Verification seam:** `task-pr-reconcile-scan.spec.ts`: one throwing task does not stop others,
  with its id in the summary (§1.4); `C:\` vs `c:\`, separators (§1.1); worktree root as workspace
  (§1.2); two-worktree stability (§1.3); stored resume without lookup (§8.3); a stored run whose
  carrier is now invalid still resumes; one conflict warning across scan and poll; execute and
  cleanup use the stored identity. `task-pr-reconciler.service.spec.ts`: poll after startup,
  conflict content (§1.8), §1.5 with both named PRs in one pass, same PR/task in separate repos;
  a no-session task whose PR merges after the last scan is associated on a later poll tick with no
  index change or restart (PR 3). **PR 1a learning-wait fixture (review-5 blocker 2):** a merged
  task whose local main checkout lacks the folder is the only watched entry (`watched` is empty
  after the merge); with fake timers, no index change and the `prs.prStatus` call count frozen
  after the merge lookup, a tick leaves it `pending`/`awaiting-main-update` with `attempts`
  unchanged; the folder is then created and the next tick reaches learning `ok`, removes the
  `learningWaits` key and leaves no armed timer. A run resumed by the startup scan that is still
  waiting registers the same key.
- **Files:**
  - MODIFY `apps/ptah-electron/src/activation/task-end-hook.activation.ts` and its spec
  - CREATE `libs/backend/task-end-hook/src/lib/close-out/task-pr-reconcile-scan.ts` and its spec
  - MODIFY `task-pr-reconciler.service.ts` and its spec
  - MODIFY `libs/backend/task-end-hook/src/lib/trigger/task-end-transition-detector.ts`
  - MODIFY `libs/backend/task-end-hook/src/index.ts`

### C3. Learning step: source selection and close-out service (task-end-hook)

- **Purpose:** learning consumes only the merged result on main, waits otherwise, wakes reliably,
  and orders cleanup after learning.
- **Responsibilities — PR 1a (review-5 blocker 1), in `task-close-out.service.ts` only:**
  - **Uncharged wait before a charged start.** Today `step()` calls `startCloseOutStep`
    (`:246`, which increments `attempts`, `sqlite-task-end.store.ts:222-229`) before the action,
    and `finishCloseOutStep` cannot write `pending`. In `execute`, before the learning `step`
    (`:166-179`): read the stored learning step; when `step()` would run it (the skip rules at
    `:240-245`), check the local main checkout for `<mainRoot>/.ptah/specs/<taskId>/` with an
    `fs` stat (task id already validated by `requestSchema`; Assumption — confirm it carries the
    `TASK_…` regex the reconciler uses at `task-pr-reconciler.service.ts:13`, else add it). Absent,
    or any stat error → `store.deferCloseOutStep(runId, 'learning', 'awaiting-main-update')` (C1)
    and **do not** call `step()`, so `attempts` is not charged. Present → the existing `step()`
    and `harvestTask(mainRoot, taskId)` disk read, with `.harvested.json` as the replay guard.
  - **Learning gate on automatic and manual cleanup.** The worktree action in `cleanupSteps`
    (`:191-216`) first reads the run's learning step; `pending` or `running` →
    `{state:'refused', reason:'learning-pending'}`, before the opt-in check at `:192`. Because
    `cleanupSteps` serves both the automatic path (`execute` → `:180`) and the manual
    `cleanupCompleted` (`:105-125`, `manual = true`), both are gated; the branch step follows
    through its existing `worktree-removal-pending` refusal (`:220-221`).
  - **Opted-in automatic retry once learning leaves the wait.** The automatic skip at
    `:243-245` today retries a refusal only for `pending-user-approval`/`worktree-removal-pending`;
    add `learning-pending` to that opted-in set, so the resume that turns learning `ok` (C2 tick or
    scan) re-runs the refused worktree step. (`learning-unverifiable-copy` joins in **PR 1b**.)
  - `TaskCloseOutService.run` (`:56`) stays the stored-run resume entry for the C2 tick and scan.
- **Responsibilities — PR 1b only** (D9; selector, scheduler, numbered lookup, checkpoint):
  - `LearningSourceSelector` (D3). New ReadOnlyGit builders `isAncestorOf(oid, pinnedOid)`,
    `lsTreeTaskFolder(oid, taskId)`, `catBlob(oid)` and (PR 3) `firstParentChanges(taskId)`; each
    validates full oids and the task id.
    The existing `originMain()` pins `S` (V34); ancestry and all reads use that `S` (round 2). The
    selector never fetches; refresh is the user's explicit `GitRemoteSync.fetch`/pull.
  - `CloseOutPrStatusPort.prByNumber(mainRoot, n)` declared here (bound in C8).
  - `CloseOutLearningScheduler` (D3 wake-up).
  - `TaskCloseOutService`: `start()` returns the start result; `execute`/`resume(runId, {sessionIds,
    optedIn, memoryRoot, bypassBackoff?, manual?})`/`cleanupSteps` use the stored identity; the
    learning step follows the D3 table; the worktree step applies the cleanup-eligibility rules and
    the canonical `no-task-worktree` guard.
  - `HarvestPort.harvestTask(workspaceRoot, taskId, options?)` with the snapshot source and the
    extended result (V10 pattern).
- **Verified contracts:** `TaskCloseOutService.start`/`execute`/`step`/`cleanupSteps`
  (`task-close-out.service.ts:65-258`); `HarvestPort` (`ports/harvest.port.ts:26-31`); ReadOnlyGit
  (`ports/read-only-git.ts:62-197`).
- **Failure behaviour:** git error → waiting; harvest dependency missing or throwing →
  `dependency-failed`, cleanup continues (§2.5).
- **Verification seam:**
  - `learning-source-selector.spec.ts` (fake runner): ref absent → recovery; null oid; URL mismatch;
    not landed; invalid carrier; unrecoverable with and without a worktree copy.
  - `learning-source-selector.git.spec.ts` (real git in a temp repo): squash merge whose head
    differs from the merged tree; only the head available (no merge object → waiting); dirty and
    ignored working-tree files do not change the consumed bytes; stale `origin/main`; folder deleted
    after merge; the ref moved between pin and read does not change the consumed `S` (ancestry and
    reads use one oid); ref advanced later → the next scheduler pass re-pins; a worktree copy equal
    to the merge-commit blobs → `verified`/`worktree-verified`, a differing copy → protected;
    non-`main` base → `unsupported-merge-base`. Round 3 (item 1): `origin/main` behind the merge
    with the merge object present and a byte-equal worktree copy → `verified`/`worktree-verified`
    (cleanup proceeds only after the harvest returns `harvested`/`already-harvested`; a retryable
    grade or checkpoint write failure keeps the step `pending` and the copy retained); same with a
    differing copy → `waiting` + `worktreeCopyMismatch`, cleanup
    refused `learning-pending`; merge object absent → plain wait; no `refs/remotes/origin/*` at
    all and a missing object → `waiting`, never `unsupported`; `unsupported` only from the
    numbered `prByNumber` result (matching URL, `MERGED`, explicit non-`main` `baseRefName`);
    the same result with `baseRefName` absent → `awaiting-merged-ref` (review-4 item 1).
  - `task-close-out.service.spec.ts` **PR 1a:** folder absent → `deferCloseOutStep` called,
    `startCloseOutStep` not called for learning, `attempts` unchanged, `harvestTask` not called;
    folder present → harvest runs; worktree step refused `learning-pending` on the automatic path
    and on `cleanupCompleted` while learning is `pending`; once learning is `ok` an opted-in
    automatic resume retries the refused worktree step and a non-opted-in one does not. The
    typed store fixture at `:20` gains `deferCloseOutStep`/`listIncompleteRuns` in that batch.
  - `task-close-out.service.spec.ts` **PR 1b:** wait does not consume the cap (§2.2); scheduler wake and
    readiness bypass (§2.3); stale cadence is not terminal; malformed carrier edited after the old
    cap retries (§2.6); dependency missing (§2.5); both opt-in settings incl. the branch dependency
    (§2.7); stored identity used by cleanup; the learning step's `detail` stores `artifactDigest`
    and `attributionDigest` (D8 handover).
  - PR 1a composition fixture: as in the Delivery split (folder in the local main checkout →
    `ok` with real grades; folder absent → `pending`/`awaiting-main-update`, attempts unchanged).
  - **PR 1b** composition fixture (end to end): a requeued run reaches `ok` and writes positive grades
    through the real `SpecHarvesterService` and the real `SkillTaskGradeStore` on a SQLite fixture,
    not a fake harvester, and the stored step `detail` carries both digests. Round 3 (item 5): the
    run has no local task directory (snapshot only); the first harvest writes grades and the
    run's `harvest_checkpoint`; a second `resume` with the same snapshot returns
    `already-harvested` with no new or updated grade rows in the real `SkillTaskGradeStore`; a
    Harvest-button `harvestTask` before close-out checkpoints first, and the close-out step then
    returns `already-harvested` → `ok`. Review-4 item 2: the replay is driven through a path that
    reaches the harvester (a requeued/`pending` learning step or the Harvest button), because
    `task-close-out.service.ts:236-242` skips an `ok` step; a two-run fixture (runs A and B for
    one repo/task) resumes the older run A and asserts B's `harvest_checkpoint` is untouched.
    Review-4 item 3: a legacy fixture with a matching v3 `.harvested.json` seeds the checkpoint
    with no grade write, then removes the folder and verifies a second skip with the real grade
    store. Replay assertions check unchanged grade rows including `graded_at` (or zero calls into
    the real grade store) — a stable row count alone would miss an upsert
    (`skill-task-grade.store.ts:174-192`). The typed close-out store fixture at
    `task-close-out.service.spec.ts:20` gains the additive store methods.
  - `read-only-git.spec.ts`: new vectors and their rejections.
- **Files:**
  - PR 1a: MODIFY `close-out/task-close-out.service.ts` and its spec (wait, gate, retry above).
  - **PR 1b only:** CREATE `close-out/learning-source-selector.ts`,
    `close-out/close-out-learning-scheduler.ts` and their specs (incl.
    `learning-source-selector.git.spec.ts`)
  - MODIFY `close-out/task-close-out.service.ts`, `ports/harvest.port.ts`, `ports/pr-status.port.ts`,
    `ports/read-only-git.ts`, `di/register.ts` and specs
  - MODIFY `libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/task-close-out.namespace.ts`
    and `mcp-core/task-close-out.tools.ts` with specs (conflict mapping, detail passthrough; B4)

### C4. Harvester completion, verdicts and attribution (skill-synthesis)

- **Purpose:** decide completion from the ledger, parse verdicts tri-state, and attribute across repository roots and executor kinds.
- **Responsibilities:**
  - The `TaskCompletionLedger` port and token (D2), plus `resolveCompletion`.
  - `harvestTask(root, taskId, {source?, completion?})`: a snapshot `source` (D3) is read through the new `SpecSource` (`list()`, `read(name)`); today's disk reader becomes the other implementation, keeping its real-path containment. Grades key to `root`.
  - Store-backed tasks in `harvest()` and backfill obtain their spec through `ledger.readVerifiedSpec` (D2, D3); only tasks without a merged record use the disk reader.
  - Review selection rule, survey grammar, suffix-ranked chronology (D5).
  - `harvest()` reads the ledger once per call, counts `completedFromStore`, `unrecoverable` and `storeAvailable`, and aggregates diagnostics.
  - `parseVerdict` and chain-ranked `taskVerdict` (D5); diagnostics as counts.
  - `RepositoryRootMatcher`, used in `findAttributions` and `reconcileTaskEvents`.
  - Role admission through `taskKindForRole`.
  - CLI/ptah-cli role grades with `executor_kind`, and the strict CLI verdict match (§5.3).
  - `extractSkillSlug` reads `skill` (§4.6), with skip counters.
  - A keyed mutex per (root, task).
  - PR 1 checkpoint (D8 "PR 1 harvest checkpoint", round 3): for store-backed specs the harvester
    reads the previous pair through `ledger.readHarvestCheckpoint` and writes it through
    `ledger.writeHarvestCheckpoint` after grades; `already-harvested` comes from the `:277-279`
    predicate on that checkpoint. Disk-read specs keep `.harvested.json` through `spec.dir`
    (`spec-harvester.service.ts:265-298,560-578`). The result still carries `artifactDigest` and
    `attributionDigest`, which the close-out service copies into step `detail` for display only.
- **Verified contracts:**
  - `SpecHarvesterService` (`spec-harvester.service.ts:154-298`)
  - `extractSpec`/`taskVerdict` (`spec-extractor.ts:101-189,273-353`)
  - `findAttributions`/`upsert` (`skill-task-grade.store.ts:174,211-262`)
  - `reconcileTaskEvents` (`skill-invocation-event.store.ts:196`)
  - `taskKindForRole` (`lane-outcomes/src/lib/task-kind-mapping.ts:47`). It must be exported from the lane-outcomes index; check, and add it if it is missing.
  - `SKILL_SYNTHESIS_TOKENS` (`skill-synthesis/src/lib/di/tokens.ts:67-84`)
- **Dependencies:** existing edges only (V11). The ledger is bound by Electron (C8).
- **Failure behaviour:** ledger unavailable → carrier fallback plus `close-out-store-unavailable`. A parse failure → one counted diagnostic.
- **Verification seam:**
  - `spec-extractor.spec.ts`: the survey's 10 recommended fixtures and the synthetic JSON/emoji/runId cases (§4.1, §4.2); selection of the 203 formerly unselected shapes and exclusion of fix reports; the §3.6-§3.9 chain cases (later approval, latest rejection, approve + REVISE across chains, ties, no-grade cases, legacy fallback); snapshot and disk sources produce the same spec.
  - `spec-harvester.service.spec.ts`: §3.1-§3.5 precedence over every entry point and carrier status, including `task.md` byte-identity, open/closed PRs without a record, empty vs unavailable ledger; store-backed Harvest never reads disk; §3.10/§3.11 (same-repo external worktree included, nested foreign repo excluded, for events and lane rows); §4.7 with no grade writes and correct `already-harvested`.
  - `skill-task-grade.store.spec.ts`:
    - repository-root rows are included, a foreign repo is excluded, a cross-repo key collision is refused and counted (§4.3)
    - an unregistered real role is graded and `general-purpose` is not (§4.4)
    - CLI/ptah-cli role grades and `no-phase` (§5.1, §5.2)
    - §5.3 strict match
  - `skill-trigger.service.spec.ts`: §4.6.
- **Files:**
  - MODIFY `libs/backend/skill-synthesis/src/lib/spec-harvester.service.ts`, `spec-extractor.ts`, `skill-task-grade.store.ts`, `skill-invocation-event.store.ts`, `triggers/skill-trigger.service.ts`, `di/tokens.ts`, `src/index.ts` and their specs
  - CREATE `libs/backend/skill-synthesis/src/lib/spec-source.ts`, `completion/task-completion-ledger.port.ts`, `completion/resolve-completion.ts`, `attribution/repository-root-matcher.ts` and their specs
  - MODIFY `libs/backend/lane-outcomes/src/index.ts` only if `taskKindForRole` is not exported
    (review-4 note: it is defined at `task-kind-mapping.ts:47`, and the barrel today exports only
    `resolveTaskKind` at `lane-outcomes/src/index.ts:56`, so expect to add it)

### C5. CLI phase derivation and declared skills (lane-outcomes + cli-agent-runtime)

- **Purpose:** new CLI rows carry a phase (§5.2) and declared skills (§5.4).
- **Responsibilities:**
  - `phaseKindFromAgentInfo(info) ?? phaseKindForTaskKind(taskKind)` in `lane-completion-outcome.ts`, with a pure mapping in `task-kind-mapping.ts`.
  - `declaredSkills` on `LaneCompletionOutcomeInput` → column `declared_skills` (0085). `LaneOutcomeRecord` gains optional `declaredSkills?: readonly string[] | null` in `libs/shared/src/lib/types/lane-outcome.types.ts:98`, so earlier callers and fakes compile.
  - The phase part ships in PR 1. The declared-skills producer, the 0085 column and the harvest/scorecard consumer ship together in PR 3 (B8).
- **Verified contracts:**
  - `recordLaneCompletion` (`lane-outcome-recorder.service.ts:191-206`)
  - The caller (`cli-agent-runtime/.../lane-completion-outcome.ts:68`)
  - SQLite decode (`store/sqlite-lane-outcome.store.ts:110-115`)
- **Failure behaviour:** a malformed skills list is stored as null. A row with no declared skills is counted `no-skill-evidence` at harvest.
- **Verification seam:** `lane-outcome-recorder.service.spec.ts` (phase derived, skills persisted), `sqlite-lane-outcome.store.spec.ts` (round trip), `lane-completion-outcome.spec.ts`.
- **Files:**
  - MODIFY `libs/backend/lane-outcomes/src/lib/lane-outcome-recorder.service.ts`, `task-kind-mapping.ts`, `store/sqlite-lane-outcome.store.ts`, `store/in-memory-lane-outcome.store.ts` and specs
  - MODIFY `libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-outcome.ts` and its spec
  - MODIFY `libs/shared/src/lib/types/lane-outcome.types.ts`
  - CREATE `libs/backend/persistence-sqlite/src/lib/migrations/0085_lane_outcome_declared_skills.ts`
  - MODIFY `migrations/index.ts`

### C6. Task-to-PR association (task-end-hook)

- **Purpose:** a unique, task-specific, commit-verified PR for no-session tasks (D4).
- **Responsibilities:**
  - PR 1 part: `GitInfoService.readPrByNumber(root, n)` (`gh pr view <n> --json
    number,url,state,baseRefName,headRefName,mergeCommit,headRefOid`, same runner, timeout and zod
    parsing as the reader); `mergeCommit` decoded as `{oid}` (A3); fields added to
    `GH_PR_LIST_JSON_FIELDS`. The reader's existing branch selector already parses JSON and validates
    shape in code (`github-pr-status.reader.ts:316-342`, Minor 1); the zod schema for the new call is
    new work.
  - PR 3 part: `TaskPrAssociationService.associate(mainRoot, taskId)`; vector
    `firstParentChanges(taskId)`; the persisted, fair 10-lookup pacing and continuation (0086);
    the due pass the reconciler poll runs from `next_attempt_at` (D4).
  - PR 3 part, repo binding: CREATE `GitInfoService.readRepoSlug(root): Promise<string | null>`
    (`gh repo view --json nameWithOwner`); every lookup passes `--repo <slug>` and accepts a PR only
    when its url is under that slug. CREATE `CloseOutPrStatusPort.prsForCommit(slug, sha)`
    (`gh api repos/<slug>/commits/<sha>/pulls`, zod-parsed) for commits with no cited number.
    Every candidate is validated (MERGED, base `main`, slug url, `mergeCommit.oid` = citing commit)
    before uniqueness is counted. The branch selector (`github-pr-status.reader.ts:316-342`) is
    not reused for association.
- **Verified contracts:** `CloseOutPrStatusPort` binding (`task-end-hook-composition.ts:448-477`);
  `GitInfoService.readPrStatus` (`git-info.service.ts:1546`); fields (`github-pr-status.reader.ts:25-36`).
- **Failure behaviour:** lookup failed → pending, `pr-lookup-failed`, `next_attempt_at` backoff;
  ambiguous/none/mismatch → no record, counted.
- **Verification seam:** `task-pr-association.service.spec.ts`: inherited folder (§1.7a), two PRs
  (§1.7b), unique (§1.7c), squash subject, custom subject without number, commit-cite mismatch, a PR
  changing two task folders, rate limit, more than 10 candidates over several passes and a restart;
  an unrelated cited PR plus the real PR associates the real one (not `ambiguous`); a PR from a
  fork or another repo url is rejected; a commit with no number resolves through `prsForCommit`;
  no repo slug → `pr-lookup-failed`.
  `github-pr-status.reader.spec.ts`: new fields, `mergeCommit: null`. Scan spec: a no-session unique
  task creates a record before any harvest; a second pass writes nothing (§8.3, §8.4).
- **Files:**
  - PR 1: MODIFY `libs/backend/vscode-core/src/services/git/github-pr-status.reader.ts`,
    `git-info.service.ts` and specs
  - PR 3: CREATE `close-out/task-pr-association.service.ts` and its spec; CREATE
    `migrations/0086_task_pr_associations.ts`; MODIFY `ports/read-only-git.ts`, `di/register.ts`,
    `di/tokens.ts` (`PR_ASSOCIATION`), `apps/ptah-electron/src/di/expected-resolvable.ts`

### C7. Feeds: state store, memory feed, router feed (skill-synthesis)

- **Purpose:** the memory and router feeds with leased, generation-checked state (D6, D7, D8).
- **Responsibilities:**
  - `HarvestFeedStateStore` (0084) with claim (increments and returns `generation`), the
    `fence(): boolean` callback, and the `generation`-conditioned commit (D8).
  - `TaskMemoryFeed` (optional `PLATFORM_TOKENS.MEMORY_WRITER`, `redactSecrets`,
    `deriveWorkspaceFingerprint`); CREATE `IMemoryWriter.replaceOwned` and `deleteOwned` in
    platform-core, implemented in `MemoryStore` (`libs/backend/memory-curator/src/lib/memory.store.ts`)
    as one synchronous transaction with the fence and the full-content predicate, and delegated by
    `MemoryWriterAdapter` (D6). The feed no longer uses `upsert`.
  - `TaskRouterFeed` (optional `LANE_OUTCOME_TOKENS.RECORDER`, A2) using the new
    `applyHarvestedReview({runId, verdict, reviseCount, evidenceVersion, fence})`; the live REVISE
    fast path and the live terminal effect set `final_review_source = 'live'` (D7).
  - Grade writes of the attempt are fenced the same way (`SkillTaskGradeStore`, same connection token).
  - A 30 s bound per feed with an AbortSignal and a cleared timer.
  - The harvester orchestrates grades → memory → router and returns `feeds`.
- **Verified contracts:** `IMemoryWriter` (`memory-writer.interface.ts:10-61`);
  `MemoryWriterAdapter.upsert` (`memory-writer.adapter.ts:53-96`); `PLATFORM_TOKENS.MEMORY_WRITER`
  (`tokens.ts:77`); `attachReview`/`captureReview` (`lane-outcome-recorder.service.ts:348-408`);
  `applyInTransaction` (`sqlite-lane-outcome.store.ts:178-212`); `applyOutcomeEffect`
  (`lane-outcome.store.ts:97-99`); `redactSecrets` (`redact-secrets.ts:99`, export added).
- **Failure behaviour:** per D6-D8. A feed never fails grades or the close-out step; feed status lives
  in `detail`.
- **Verification seam:**
  - `task-memory-feed.spec.ts`: §6.1-§6.6; readback through memory search with the chosen root; a
    task id containing `_` never touches another task's rows; user-edited and pinned rows kept;
    changed input removes only owned stale items; crash between delete and insert rolls back;
    an unjournaled insert followed by a changed digest is adopted, not duplicated; a concurrent user
    edit is kept; a timed-out write after a newer generation changes nothing; caps report
    omitted/truncated. `memory.store.spec.ts`: `replaceOwned`/`deleteOwned` predicate and fence.
  - `task-router-feed.spec.ts` + `sqlite-lane-outcome.store.spec.ts`: live-first, harvest-first, late
    live arrival, terminal → REVISE (live fast path, held release and harvested), replay, v1 → v2
    applies, late v1 after v2 is `stale`, fence miss, user-stop, unmatched and ambiguous counted
    (§7.2, §7.5-§7.7).
  - `task-router-feed.integration.spec.ts` (skill-synthesis, which already depends on lane-outcomes
    and lane-routing, V11; A9): one harvested verdict changes exactly one `deriveLocalMatrix` cell
    (§7.1).
  - `harvest-feed-state.store.spec.ts`: claim contention, stale-token commit refused, retry cap
    including the first attempt, legacy handover, restart (§8.7).
- **Files:**
  - CREATE `libs/backend/skill-synthesis/src/lib/feeds/harvest-feed-state.store.ts`,
    `task-memory-feed.ts`, `task-router-feed.ts`, `feed-timeout.ts` and specs
  - MODIFY `spec-harvester.service.ts`, `di/register.ts`, `di/tokens.ts`
  - MODIFY `libs/backend/platform-core/src/interfaces/memory-writer.interface.ts`;
    `libs/backend/memory-curator/src/lib/memory-writer.adapter.ts`,
    `libs/backend/memory-curator/src/lib/memory.store.ts`, `src/index.ts` and specs
  - MODIFY `libs/backend/lane-outcomes/src/lib/lane-outcome.schema.ts` (`final_review_source`,
    `harvest_evidence_version`)
  - MODIFY `libs/backend/lane-outcomes/src/lib/store/lane-outcome.store.ts`,
    `sqlite-lane-outcome.store.ts`, `in-memory-lane-outcome.store.ts`,
    `lane-outcome-recorder.service.ts` and specs; `libs/shared/src/lib/types/lane-outcome.types.ts`
    (optional `finalReviewSource`)
  - CREATE `libs/backend/persistence-sqlite/src/lib/migrations/0084_task_learning_feeds.ts`; MODIFY
    `migrations/index.ts`

### C8. Electron composition (ledger and harvest port binding)

- **Purpose:** bind `TaskCompletionLedger` (D2), the extended `HarvestPort` and `prByNumber` (C3),
  and the learning scheduler.
- **Responsibilities:**
  - **PR 1a:** ledger adapter over `TASK_END_TOKENS.STORE` and the detector (`requireEngine`),
    5 s bound, binding `readMerged` (over `mergedTaskIds`/stored runs) and `requestRescan` only;
    `repositoryRoots` from `git worktree list`; `memoryRoot` from the workspace provider.
  - **PR 1b only:** `readVerifiedSpec` delegating to `LearningSourceSelector`; `requestRescan` delegating to the
    callback the activation registers; `read/writeHarvestCheckpoint` (round 3, D8) take the
    snapshot's `runId` (review-4 item 2), resolve `repoId` like `readMerged`, reject a run whose
    stored `repo_id`/`task_id` differ, and delegate to `ITaskCloseOutStore.get/setHarvestCheckpoint`,
    zod-parsing the JSON on read (a malformed value → `checkpoint: null`, warned once) and
    returning `{kind:'unavailable'}` on engine miss, throw or timeout.
  - **PR 1b only:** `prByNumber` in `createCloseOutPrStatusPort` over `readPrByNumber`;
    `prStatus` also returns `mergeCommit` when known (V33).
  - **PR 1b only:** map `HarvestPort` options (snapshot source) and result.
  - PR 1a: register `SKILL_SYNTHESIS_TOKENS.TASK_COMPLETION_LEDGER`. **PR 1b only:** start/dispose
    the scheduler with the reconciler (PR 1a's wait is rechecked by the C2 `learningWaits` watch).
- **Verified contracts:** `createHarvestPort` (`task-end-hook-composition.ts:244-255`); registration
  (`:508-530`); `requireEngine` (`:204-213`); PR port (`:448-477`).
- **Failure behaviour:** engine missing → `unavailable/root-unresolved`; adapter throw or timeout →
  `unavailable`.
- **Verification seam:** `task-end-hook-composition.spec.ts`: merged set mapping; empty ledger vs
  root-unresolved vs throw; memoryRoot selection; `prByNumber` decoding; checkpoint round trip,
  malformed JSON and unavailable store; `container.smoke.spec.ts`
  with `expected-resolvable.ts`.
- **Files:** MODIFY `apps/ptah-electron/src/di/task-end-hook-composition.ts`, its spec,
  `apps/ptah-electron/src/di/expected-resolvable.ts`.

### C9. Gate 0.1 matrix load (lane-routing)

- **Purpose:** a slow listing never costs outcome scoring (D7, §7.3, §7.4).
- **Responsibilities:** start `matrix.load` without awaiting the listing; pass `catalogLanes` only
  when the listing has settled; split the `neutralSnapshot` reasons; extend `classifyMatrixReasons`.
- **Verified contracts:** `loadMatrix`/`neutralSnapshot` (`gather.ts:649-733`); gather scheduling
  (`gather.ts:213-251`); constants (`routing-constants.ts:169,186`); `CapabilityMatrixStore.load`
  (`capability-matrix.store.ts:241-263`); `OUTCOMES_UNAVAILABLE_REASON` (`:60`).
- **Failure behaviour:** a stalled matrix load → neutral with `matrix-load-timeout`; no reader →
  `outcomes-unavailable`; distinct.
- **Verification seam:** with the production default budgets, a listing that resolves after the
  2,000 ms listing budget and a seeded outcome: `gather.spec.ts` shows `sampleCount > 0` and no
  false reasons (§7.3); `route-decide.gate.spec.ts` shows candidate scoring consumes it; stalled
  matrix vs missing reader give distinct reasons (§7.4). No lane-outcomes import in lane-routing
  specs; the §7.1 store-to-derivation fixture lives in C7.
- **Files:** MODIFY `libs/backend/lane-routing/src/lib/pipeline/gather.ts`, `gather.spec.ts`,
  `route-decide.gate.spec.ts`.

### C10. Harvest RPC result and Electron UI (shared, rpc-handlers, skill-synthesis-ui, scorecard)

- **Purpose:** show what the loop did (§8.1, §8.2, §8.6).
- **Responsibilities:**
  - Additive `SkillSynthesisHarvestSpecsResult` fields (D10); the handler maps them and keeps the
    reject path.
  - `skill-specs-control.component.ts` renders counts, feeds, "nothing new" and the error.
  - Scorecard `byExecutorKind` and evidence split (service, RPC types, component).
  - Close-out surfaces: the namespace and MCP wrapper changes ship in PR 1 (C3); PR 2 only adds feed
    counts to `detail`.
  - Task-facing close-out view (D10): `TaskStatusOverlay.closeOutSummary?(root, taskId)`, its
    producer in task-end-hook `di/register.ts` (`:54-75`) over CREATE
    `ITaskCloseOutStore.getLatestLearningStep(repoId, taskId)`, `TaskIndexService.closeOutSummary`,
    `tasks:get` → `TasksGetResult.closeOut?: TaskCloseOutSummary | null` (CREATE type in
    `rpc-tasks.types.ts`), and a Close-out block in `task-detail.component.ts`. PR 1 ships state and
    reason; PR 2 adds per-feed counts.
- **Verified contracts:** `rpc.types.ts:2754,3109-3110`; handler
  (`skills-synthesis-rpc.handlers.ts:1185-1198`); UI (`skill-specs-control.component.ts:72-85,125-146`);
  state (`skill-synthesis-state.service.ts:268-295`); scorecard (`skill-scorecard.service.ts:53-84`);
  status namespace (`task-close-out.namespace.ts:67-80,162-186`).
- **Failure behaviour:** RPC reject → existing error block; missing optional fields → today's summary.
- **Verification seam:** `skills-synthesis-rpc.handlers.spec.ts` (each count, review diagnostic
  totals, pending vs skipped folders, partial success, replay, visible error, zero-row reasons across
  feeds with one serialization); `skill-specs-control.component.spec.ts`; `skill-scorecard.service.spec.ts`
  and the scorecard component spec (§8.6 fixture); `task-close-out.namespace.spec.ts` (persisted
  per-feed counts and a waiting/conflict reason through `closeOutStatus`); template check
  `npm run verify -- -t typecheck-templates -p ptah-extension-webview` (coordinator); Electron visual
  check of the Harvest result, the scorecard and the task detail Close-out block. One fixture
  (`tasks-rpc.handlers.spec.ts` with the same stored learning-step row used by
  `task-close-out.namespace.spec.ts`) asserts identical state, reason and counts on both surfaces;
  `task-index.service.spec.ts` and `task-detail.component.spec.ts` cover the overlay and the block.
  Round 3 (item 6, PR 1): the same persisted learning-step row drives the status tool
  (`task-close-out.namespace.spec.ts`) and the renderer path: `tasks-rpc.handlers.spec.ts` returns
  `closeOut` from it; `tasks-store.service.spec.ts` feeds that RPC payload to `openTask` and asserts
  `taskCloseOut()` equals it, is cleared when another task opens (incl. a stale late response
  dropped by `seq`) and on `closeTask`, and survives a `data.task`-only refresh;
  `task-detail.component.spec.ts` renders the same `learningState` and `reason` from the input.
- **Files:**
  - MODIFY `libs/shared/src/lib/types/rpc.types.ts`
  - MODIFY `libs/backend/rpc-handlers/src/lib/handlers/skills-synthesis-rpc.handlers.ts` and its spec
  - MODIFY `libs/frontend/skill-synthesis-ui/src/lib/components/skill-specs-control.component.ts`,
    the scorecard component in the same lib, and specs
  - MODIFY `libs/backend/skill-synthesis/src/lib/skill-scorecard.service.ts`,
    `skill-task-grade.store.ts` (aggregates)
  - Close-out view (PR 1, counts in PR 2): MODIFY `libs/backend/task-specs/src/lib/task-status-overlay.ts`,
    `libs/backend/task-specs/src/lib/task-index.service.ts`,
    `libs/backend/task-end-hook/src/lib/di/register.ts`,
    `libs/backend/task-end-hook/src/lib/persistence/task-end-store.interface.ts` and
    `sqlite-task-end.store.ts`, `libs/backend/rpc-handlers/src/lib/handlers/tasks-rpc.handlers.ts`,
    `libs/shared/src/lib/types/rpc/rpc-tasks.types.ts`,
    `libs/frontend/tasks-ui/src/lib/components/detail/task-detail.component.ts`,
    `libs/frontend/tasks-ui/src/lib/services/tasks-store.service.ts`,
    `libs/frontend/tasks-ui/src/lib/components/tasks-view.component.ts`, and their specs

## Integration architecture

**Data flow — PR 1a (review-5 blocker 3; no merge refs, selector, numbered lookup or checkpoint):**
1. A PR merges to `main`.
2. The scan or PR poll (C2) iterates existing linked tasks and stored incomplete runs, builds the canonical identity and creates or reuses the run (C1). No merge ref is recorded.
3. Close-out runs the `memory` step (unchanged).
4. Before charging the learning step, `TaskCloseOutService` stats `<mainRoot>/.ptah/specs/<taskId>/` on the local main checkout. Absent → `deferCloseOutStep(runId, 'learning', 'awaiting-main-update')` (no attempt charged); the reconciler registers `learningWaits[runId]` (C2) and the run's worktree cleanup is refused `learning-pending`.
5. Present → `step()` → `HarvestPort.harvestTask(mainRoot, taskId)` → `SpecHarvesterService` reads the folder from disk, resolves completion through `readMerged` (store-first precedence, D2), grades and reconciles events; the existing `.harvested.json` marker is the replay guard.
6. The learning result and digests go to `task_close_out_steps.detail` (0083).
7. The cleanup steps run behind the learning gate; an opted-in automatic resume retries a `learning-pending` refusal once learning is `ok`. A `learningWaits` tick resumes the stored run with no PR lookup and drops the key when learning leaves the wait.

**Data flow — PR 1b (and PR 2/PR 3 branches as labelled):**
1. A PR merges to `main`.
2. **PR 1b only:** the scan or PR poll (C2) iterates existing linked tasks, builds the canonical identity, creates or reuses the run (C1) and records the merge refs; the stored-URL check is PR 1's numbered-lookup binding (`prByNumber` `url` equals the stored `prUrl`, D3 step 1), not D4. Composition seams: `task-end-hook-composition.ts:244-252,448-477`. *PR 3 (TASK_2026_2387_2ffa):* D4 association for no-session tasks (C6).
3. Close-out runs the `memory` step (session curation, unchanged).
4. **PR 1b only:** close-out runs the `learning` step: `LearningSourceSelector` (C3) pins `S`, proves the merge is an ancestor of `S`, and reads the blobs at `S`. When `S` is stale or absent it first compares a recorded worktree copy with the blobs at the locally available `mergeCommit` (byte match → `worktree-verified`, mismatch → pending with cleanup refused; D3 round 3), and only the numbered lookup's matching-URL, merged, explicit non-`main` `baseRefName` yields `unsupported` (review-4 item 1). Then `HarvestPort` → Electron (C8) → `SpecHarvesterService.harvestTask(mainRoot, taskId, {source:{kind:'snapshot', files, sourceCommit}, completion:{kind:'close-out', prNumber}})` (C4).
5. **PR 1b only:** the harvester resolves completion through the ledger (store-first), grades and reconciles events (C4), then writes the D8 run-bound checkpoint. *PR 2 (TASK_2026_2386_774c):* the memory feed (C7) → `IMemoryWriter`, then the router feed (C7) → `LaneOutcomeRecorder.applyHarvestedReview` (fenced, versioned, D7) → `lane_outcome_records.final_review`/`revise_rounds` → `deriveLocalMatrix` → route decide (C9).
6. **PR 1b only:** the learning result and digests go to `task_close_out_steps.detail`; the stored result is projected (D10) and the learning cleanup gate is applied. *PR 2:* the per-feed state goes to `task_learning_feeds`.
7. The cleanup steps run, guarded by the learning state.

In PR 1a the Harvest button keeps today's disk read and marker. **PR 1b:** the Harvest button and backfill enter at step 5. For a task with a merged record they first call `ledger.readVerifiedSpec`, so they consume the same verified snapshot as step 4 (B2); only tasks without a merged record read the carrier from disk. Backfill records come from step 2. Deferred learning is woken by `CloseOutLearningScheduler` or a readiness event (D3).

**State and persistence:**

| Store | Owner | Lifetime |
| --- | --- | --- |
| `task_close_out_runs` and `task_close_out_steps` | task-end-hook | Permanent |
| `task_learning_feeds` | skill-synthesis — **PR 2 (TASK_2026_2386_774c) only** | Permanent; the PR 2 per-feed state. Not the "already harvested" authority in PR 1 |
| `.harvested.json` | skill-synthesis | PR 1a: the replay guard for every task (unchanged). PR 1b: disk-read tasks only (no merged record), through `spec.dir`; a legacy hit is promoted once into the checkpoint |
| `task_close_out_runs.harvest_checkpoint` | task-end-hook stores it; `SpecHarvesterService` is the only reader/writer, via the ledger (D8 round 3, run-bound per review-4 item 2) — **PR 1b** | Permanent; the PR 1 "already harvested" authority for store-backed tasks on both the close-out step and the Harvest button |
| Grades, events, memories, lane rows | Their existing stores | As today |
| Conflict warn-once set and scan counters | In memory | Per app session |

**External boundaries:**
- gh JSON is zod-parsed. Only number, url, state, refs and oids are used.
- Git output is parsed from `-z` records. Oids are regex-validated before they are reused in a vector.
- Task folder content is untrusted text:
  - It is read through the existing bounded extractor.
  - Memory content is redacted and capped.
  - It is never executed, used in a path, or logged.
- Task ids are regex-validated before any pathspec.

**Failure and rollback:**
- Every feed is isolated and bounded, and its state is persisted for retry.
- The learning step's wait is non-destructive.
- A genuine identity conflict stops only that task's close-out.
- Migrations are additive. Rolling back the code leaves extra columns unused. The 0083 requeue only resets the state of failed learning steps.

**Observability:**
- One scan summary log per pass (counts by skip reason and failure class).
- One conflict warning per task per session, with its fields.
- `task_close_out_steps.detail` is surfaced by `ptah_task_close_out_status` and the task detail
  Close-out block (`tasks:get`, D10).
- The Harvest result shows per-feed state and reasons.
- Route-decide reasons are distinct.

## Delivery split

| PR | Covers | Components | Leaves stubbed or unchanged |
| --- | --- | --- | --- |
| **PR 1a — grades flowing** (D9) | §1.1-§1.6, §1.8; §2.2 (local-checkout wait), §2.4, §2.5; §3.1-§3.11; §4.1-§4.5, §4.7 (existing marker); §5.1-§5.3; §8.5 for these paths | C1 identity/conflict part + 0083 requeue; C2 (no C6 wiring); C3 1a part (local-checkout wait in `task-close-out.service.ts`: `pending`/`awaiting-main-update`, attempts not consumed, `learning-pending` cleanup refusal; namespace/MCP conflict mapping and detail passthrough); C4 except snapshot `SpecSource`, checkpoint and §4.6; C5 phase part; C8 `readMerged` ledger binding; migration 0083 (1a columns only) | Replay guard = existing `.harvested.json` + grade PK + `reconciled_at`. No selector, scheduler, new git vectors, `prByNumber`, checkpoint, `TaskCloseOutSummary` or renderer change. The ledger port declares only `readMerged` (+ `requestRescan`); 1b adds its methods. Composition fixture: a requeued run whose folder is in the local main checkout reaches `ok` with positive grades through the real `SpecHarvesterService` and `SkillTaskGradeStore`; one whose folder is absent stays `pending`/`awaiting-main-update` with attempts unchanged and resumes on the next scan or the reconciler's `learningWaits` tick (C2), with no new PR lookup. |
| **PR 1b — merged copy and visibility** (D9) | §2.1-§2.3, §2.6, §2.7; §4.6 (A8-gated); §4.7 for store-backed snapshots; §8.2 (status detail + refresh) | C3 selector + scheduler + git vectors (review-4 item 1); C6 PR 1 part (`readPrByNumber` with `baseRefName`, fields); C1 checkpoint and `getLatestLearningStep` store methods + shared latest-row helper; C4 `SpecSource` snapshot, run-bound checkpoint and legacy promotion (items 2-3), §4.6; C8 `readVerifiedSpec`, `prByNumber`, checkpoint adapter; C10 close-out view part + refresh (item 4); 1b migration (`merge_commit`, `head_oid`, `harvest_checkpoint`, `next_attempt_at`) | Idempotency = `task_close_out_runs.harvest_checkpoint` for store-backed tasks (both entry points, D8 round 3) + v3 marker via `spec.dir` for disk-read tasks + grade PK + `reconciled_at` (V13, V15); step `detail` copies the digests for display. Renderer carries `closeOut` through `TasksStore` (D10 round 3). Composition fixture uses the real `SkillTaskGradeStore`. No feeds: `TaskHarvestResult.feeds` is optional and absent. No-session rows stay `no-session-link`. Ledger `requestRescan` is bound; `backfillPending` is absent. Shared row type unchanged. |
| **PR 2 — memory and router feeds** (moved to TASK_2026_2386_774c) | §6.1-§6.6; §7.1-§7.7; §8.7; feed counts in §8.2 | C7, C9; C10 close-out view feed counts; migration 0084 (owns `final_review_source`, `harvest_evidence_version`, the lane-outcome schema and codec, and the `feeds-handover` requeue) | Legacy handover per D8: skip regrade only when both digests match (v3 marker or step `detail`), else safe re-grade; 0084 requeues `ok` learning steps with no feed state to `pending`/`feeds-handover` so C2 resumes them. `finalReviewSource` optional in the shared type so earlier fakes compile. |
| **PR 3 — association, backfill, declared skills, UI** (moved to TASK_2026_2387_2ffa) | §1.7; §5.4; §8.1, §8.3, §8.4, §8.6 | C6 PR 3 part, C5 declared part (producer and consumer together), C10; migrations 0085, 0086 | `declaredSkills` optional in the shared type. |

Each PR is self-sufficient: PR 1a turns the 15 requeued runs into learning `ok` (or the named
`awaiting-main-update` wait) and positive grades without PR 1b, PR 2 or PR 3; PR 1b adds verified
merged bytes, the run-bound checkpoint and the task-detail view on 1a's state without changing a 1a
contract (it only adds ports, store methods and columns); PR 2 adds feeds on PR 1's state; PR 3 closes no-session
coverage and makes it visible. The task-end-hook ↔ skill-synthesis coupling stays in Electron in
every PR.

## Architecture-level quality requirements

- **Functional:**
  - After PR 1, re-scanning the live workspace creates runs for #1600 and #1607, with no `identity conflict` log lines.
  - The 15 requeued learning steps reach `ok`, or a named wait.
  - `skill_task_grades` > 0, including `cli`/`ptah-cli` executor kinds.
- **Performance:**
  - At most 10 association lookups per scan pass (pacing; persisted fair continuation, D4).
  - Each feed is bounded to 30 s.
  - The ledger read is bounded to 5 s.
  - All of it is background work. The Gate 0.1 total stays within the existing 8 s deadline.
- **Security:** no secrets in memory content (`redactSecrets`). gh and git output is zod/regex-validated. No string-built shell; argument arrays only through ReadOnlyGit.
- **Maintainability:**
  - No new lib dependency edges. Ports go through Electron.
  - Tags are unchanged.
  - No `vscode-core` import is added to host-neutral libs. skill-synthesis already uses `TOKENS.LOGGER`, and the new skill-synthesis units must not add `RpcUserError` imports.
- **Testability:** every acceptance criterion maps to a spec named in its component's verification seam. §8.6 is a scorecard fixture test, plus an Electron visual check in PR 3.

## Team-leader handoff

**Recommended executors:**

| Components | Executor | Reason |
| --- | --- | --- |
| C1, C2, C3, C6, C8 | backend-developer | task-end-hook, SQLite, git ports, Electron composition |
| C4, C5, C7 | backend-developer | skill-synthesis and lane-outcomes |
| C9 | backend-developer | lane-routing, concurrency-sensitive |
| C10 | frontend-developer for the components; backend-developer for the RPC types and handler | Split by layer |

**Required skills:** `orchestration` / `execute-phase-gated-task` for the batches, and `angular-frontend-patterns` for C10. `ddd-architecture` was not loaded in this phase, and the plan does not depend on it.

**Complexity:** HIGH. There are 10 components across 10 projects, a live-DB migration, git and gh boundaries, and concurrency between close-out, Harvest and backfill.

**Dependencies and ordering (component level):**
- C1 before C2 and C3.
- C3's `HarvestPort` shape before C8.
- C4 before C7.
- C7 before C10's feed fields.
- C6 depends on C1 and C2.
- C5's declared part before the declared-grade part of C4/C10.

**Parallel-safe work (file-disjoint):**
- C9 (lane-routing) is independent of everything.
- C5 (lane-outcomes/cli-agent-runtime) is independent of C1-C3.
- C1/C3 (task-end-hook persistence/close-out) can run beside C4 (skill-synthesis), provided only one owner edits `migrations/index.ts` per PR.

**PR 1a / PR 1b split (D9).** Batch PR 1a to completion and merge it before any PR 1b batch.
Ordering inside 1a: C1 (0083) before C2 and the C3 1a wait; C4 ledger port before C8 `readMerged`.
Inside 1b: the 1b migration and C1 store methods before C3/C4 checkpoint work; C3 `HarvestPort`
snapshot shape before C8; C10 after the C3 learning-result notification.

- **PR 1a files.**
  - CREATE: `libs/backend/persistence-sqlite/src/lib/migrations/0083_task_close_out_learning.ts`
    + spec; `libs/backend/task-end-hook/src/lib/close-out/task-pr-reconcile-scan.ts` + spec;
    `libs/backend/skill-synthesis/src/lib/completion/task-completion-ledger.port.ts` (`readMerged`,
    `requestRescan` only), `completion/resolve-completion.ts`,
    `attribution/repository-root-matcher.ts` + specs.
  - MODIFY: `persistence-sqlite/src/lib/migrations/index.ts`;
    `task-end-hook/src/lib/persistence/task-end-store.interface.ts`, `sqlite-task-end.store.ts`
    (identity/conflict, `deferCloseOutStep`, `listIncompleteRuns`; review-5 blocker 1);
    `task-end-hook/src/lib/close-out/task-close-out.service.ts` (uncharged `awaiting-main-update`
    wait, `learning-pending` gate on automatic and manual cleanup, opted-in retry at `:243-245`)
    and `task-close-out.service.spec.ts` (typed store fixture at `:20` updated in the same batch as
    the store interface additions); `task-pr-reconciler.service.ts` (`learningWaits` keyed by
    stored `runId`, `watchLearningWait`, two-map `arm()`; review-5 blocker 2),
    `trigger/task-end-transition-detector.ts`, `task-end-hook/src/index.ts`;
    `apps/ptah-electron/src/activation/task-end-hook.activation.ts`;
    `vscode-lm-tools/.../namespace-builders/task-close-out.namespace.ts`,
    `mcp-core/task-close-out.tools.ts` (conflict mapping, detail passthrough);
    `skill-synthesis/src/lib/spec-harvester.service.ts`, `spec-extractor.ts`,
    `skill-task-grade.store.ts`, `skill-invocation-event.store.ts`, `di/tokens.ts`, `src/index.ts`;
    `lane-outcomes/src/lib/lane-outcome-recorder.service.ts`, `task-kind-mapping.ts`,
    `lane-outcomes/src/index.ts` (`taskKindForRole` barrel export, in the same batch as its 1a
    consumer `lane-outcome-recorder.service.ts`/C4 role admission; review-5 note);
    `cli-agent-runtime/src/lib/cli-agents/lane-completion-outcome.ts`;
    `apps/ptah-electron/src/di/task-end-hook-composition.ts`, `expected-resolvable.ts`; all with specs.
  - Focused checks (lanes): jest `--runTestsByPath` on the specs above per project (task-end-hook,
    persistence-sqlite, skill-synthesis, lane-outcomes, cli-agent-runtime, vscode-lm-tools,
    mcp-core); `tsc --noEmit` per touched lib; `eslint` on changed files. Coordinator:
    `npm run verify -- --related -p <those projects>,ptah-electron` and
    `npm run verify -- -t lint,typecheck -p <same>`; `container.smoke.spec.ts`; the 0083 spec on
    a copy of the live DB.
- **PR 1b files.**
  - CREATE: 1b migration (next free number, expected 0084) + spec;
    `task-end-hook/src/lib/close-out/learning-source-selector.ts`,
    `close-out-learning-scheduler.ts` + specs (incl. `learning-source-selector.git.spec.ts`);
    `skill-synthesis/src/lib/spec-source.ts` + spec.
  - MODIFY: `persistence-sqlite/src/lib/migrations/index.ts`; `task-end-store.interface.ts`,
    `sqlite-task-end.store.ts` (checkpoint, `getLatestLearningStep`, shared latest-row helper);
    `task-close-out.service.ts` (learning-result notification, verified-copy gating),
    `ports/harvest.port.ts`, `ports/pr-status.port.ts`, `ports/read-only-git.ts`,
    `task-end-hook/src/lib/di/register.ts`; `vscode-core/src/services/git/github-pr-status.reader.ts`,
    `git-info.service.ts`; `skill-synthesis/.../completion/task-completion-ledger.port.ts`
    (`readVerifiedSpec`, checkpoint methods), `spec-harvester.service.ts` (snapshot, checkpoint,
    legacy promotion), `triggers/skill-trigger.service.ts` (§4.6, A8-gated);
    `apps/ptah-electron/src/di/task-end-hook-composition.ts`; `task-specs/src/lib/task-status-overlay.ts`,
    `task-index.service.ts`; `rpc-handlers/src/lib/handlers/tasks-rpc.handlers.ts`;
    `shared/src/lib/types/rpc/rpc-tasks.types.ts`; `tasks-ui/.../detail/task-detail.component.ts`,
    `tasks-store.service.ts`, `tasks-view.component.ts`; all with specs, incl. the typed store
    fixture at `task-close-out.service.spec.ts:20`.
  - Focused checks: as 1a for task-end-hook, persistence-sqlite, skill-synthesis, vscode-core,
    task-specs, rpc-handlers, shared, tasks-ui and ptah-electron; plus
    `npm run verify -- -t typecheck-templates -p ptah-extension-webview` for the C10 template and
    the Electron visual check against `task-detail.component.ts:155-205`.

**Files affected, by PR** (see the Delivery split and each component's file list):
- CREATE: 0083-0086 migrations (+ 0083 spec); `close-out-learning-scheduler.ts`; `learning-source-selector.git.spec.ts`; `spec-source.ts`; `task-router-feed.integration.spec.ts`; `task-pr-reconcile-scan.ts`; `learning-source-selector.ts`; `task-pr-association.service.ts`; `completion/task-completion-ledger.port.ts`; `completion/resolve-completion.ts`; `attribution/repository-root-matcher.ts`; `feeds/*` (4 files); with their specs.
- MODIFY: as listed per component.

**Verification points:**
- **Review-4 (round 4):** items 1-5 are applied in D3 step 1/2 and table, C3 fixtures, D2 ledger
  signatures, D8 checkpoint/legacy promotion, C8, D10 refresh and Integration steps 2/5/6; A8's
  Skill-telemetry slice is in PR 1b.
- **PR 1 prerequisites (this task, round 3):** review items 1, 5 and 6 are addressed in D3, D8 (PR 1 checkpoint) and D10/C10. A3's absent-ref, missing-object, unsupported and verified-copy cases are covered by D3 and need no pre-batch decision. A8 still gates only the C4 Skill-telemetry (§4.6) batch; every other PR 1 batch can proceed. A10 is verified (review 3 notes) and matters only to PR 2. Recheck migration numbering (registry ends at 0082) at landing.
- A1, A2, A6 and A9 are resolved; A3 (repo and ref) and A5 (contract, ownership, fencing) are settled. A8 blocks the Skill telemetry part of C4 until the PostToolUse payload is captured. Check A10 before C7. A4 and A7 are deferrable to PR 3; A5's live spelling on a read-only DB copy.
- Batch-phase notes (review 2): D5 keeps `revise-only` for revise-only inputs and `conflicting-verdicts` for an equal-latest approval plus REVISE (§3.7, §3.9), keeps planning-document reviews excluded, and covers ambiguous suffixes with corpus fixtures. Attribution from stored worktree roots covers a path reused by a foreign repository and keeps the legacy grade-key collision visible in counts. PR 1 keeps status fields additive for shared hosts; PR 3 ships the declared-skills row schema and codec with the producer, grade, scorecard and 0085. C9 keeps its route-level scoring fixture and asserts the listing-specific timeout reason beside the matrix-timeout and unavailable-reader reasons. The Electron visual handoff includes the task detail Close-out block.
- Lanes run only focused checks:
  - `npx jest --config libs/backend/<project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`
  - `npx tsc --noEmit --project libs/backend/<project>/tsconfig.lib.json`
  - `npx eslint <changed files>`
- The coordinator runs:
  - `npm run verify -- --related -p <changed projects>`
  - `npm run verify -- -t lint,typecheck -p <changed projects>`
  - `ptah-electron` for the composition changes, including `container.smoke.spec.ts`
  - `typecheck-templates` for C10
  - `migrations` specs for 0083-0086 in persistence-sqlite
- Test the migrations on a copy of the live DB, never on the live DB itself.

## Decisions

| Decision | Options | Evidence | Reversible |
| --- | --- | --- | --- |
| D1: normalised comparison; stored-first worktree/branch; the stored run is the only executing identity; a conflict refuses only the incoming observation; synthetic identity enrichable once | Throw (today); rewrite rows; block the stored run | V2-V5, V30, V31 | Yes |
| D1: manual conflict → `refused`/`identity-conflict` + stored runId; storage errors still `retryable-failure` | New status value; echo values | V31 | Yes |
| D1: 0083 requeues only failed `no-carrier` learning at attempts ≥ 5, provenance in `detail` | Broader predicate (round 0) | V7, V27; review B1 | Yes (state only) |
| D2: ledger port with `readVerifiedSpec`, `memoryRoot`, `requestRescan`; repository roots from `git worktree list` + stored runs, no containment rule | Import task-end-hook; containment | V10, V11, V26 | Yes |
| D2: cancelled carriers get no new record (existing behaviour kept) | Record merged cancelled tasks | V32 | Yes |
| D3: learning consumes blobs of `ORIGIN_MAIN_REF` after proving the merge commit landed; merge ref recovered by stored PR number | Working-tree diff vs head/merge commit; merge-commit tree only | V33-V35; review B2 | Yes |
| D3: waits never become terminal; 24 h cadence after 72 waits; scheduler + readiness bypass | Terminal expiry (round 0) | V30, V32; lane-constraint row 1 | Yes |
| D3: an unrecoverable task with a worktree copy blocks opted-in cleanup (`learning-unverifiable-copy`) | Treat as terminal | §2.7 only-copy protection | Yes |
| D4: association requires merge oid = citing first-parent commit; no-number commits unattributed; persisted fair pacing (0086) | Subject-only; gh search; in-memory budget | V25, V32; review B3 | Yes |
| D5: review selection adds bare/`review-*`/re-review/`.bN` files, excludes fix reports; survey grammar; conditional approvals are revise | Today's rule; first-word rule | A6 survey | Yes |
| D5: chronology by suffix rank within chains; no mtime; no cross-chain order | mtime (round 0) | A6 survey; Serious 2 | Yes |
| D5: CLI verdicts from `final_review` only when no run provenance exists | Infer from review text | A6: 0 of 747 carry provenance | Yes |
| D5: grade PK unchanged; cross-repo collisions refused and counted | PK rebuild | V15; `skill-task-grade.store.ts:174-263` | Yes |
| D6: owned-item list + fingerprint + self-consistent seed hash; `replaceOwned`/`deleteOwned` in one `MemoryStore` transaction with a full-content predicate and the D8 generation fence; no `upsert` or pattern purge; 40-item/2,000-char caps with surfaced counts | Purge-and-write (round 0); upsert then `removeOwned` (round 1, two-step, unfenced) | V36; `memory-writer.adapter.ts:53-95`; `memory.store.ts:256-380,641-644`; review-2 blocker 3 | Yes |
| D6: memory root = the workspace-folder string chosen in Electron, shared with curation | DISTINCT live roots | V39; A5 | Yes |
| D7: `applyHarvestedReview` transaction with live precedence and set semantics; `final_review_source` | `attachReview` with deterministic id (round 0) | V20, V37; review B6 | Yes |
| D7: `matrix.load` starts without awaiting the listing | Inner race (round 0); larger budget | V38; review B7 | Yes |
| D8: leased, generation-checked feed state; 5 attempts incl. the first | Process mutex only | V36, V37; review B5 | Yes |
| D10: additive optional RPC fields; close-out surfaces = status tool + index overlay | New close-out view | V28, V31 | Yes |
| D11: REVISE never stored as a grade (minimum) | Distinct grade value | Task-description open question | Yes |
| D12: backfill = scan + association with continuation; Harvest requests a rescan and reports `backfillPending` | Separate backfill service | §8.3 ↔ §1.7 | Yes |
| D14: no design handoff; extend the Harvest result block and scorecard | New screen | V28 | Yes |

## Lane-introduced constraints

These were added by this plan. They are neither user-requested nor project rules:

- Learning wait: 5 min → 1 h backoff; after 72 waits a 24 h cadence, never terminal, never a
  cleanup unlock, still woken by readiness (D3).
- Feeds: 5 attempts including the first, surfaced as `retry-limit-reached`; 30 s bound with
  AbortSignal and lease fencing; 5 s ledger bound with the carrier-only fallback; missing
  dependencies do not consume attempts (D8).
- Association: 10 lookups per pass is pacing; persisted fair order and continuation passes reach every
  eligible task (D4).
- Memory: 40 items and 2,000 chars per item, with a selection order and surfaced omitted/truncated
  counts; ownership by owned-item list + fingerprint + seed hash, not by prefix (D6).
- Safety guard: canonical `worktreePath` = `mainRoot` → `refused`/`no-task-worktree`, re-opened by
  D1 enrichment.
- Reason vocabulary (additive; `already-harvested` and `outcomes-unavailable` keep their meanings):
  `awaiting-merged-ref`, `merge-ref-lookup-failed`, `awaiting-main-update`, `invalid-carrier`,
  `missing-in-merge`, `deleted-after-merge`, `learning-pending`, `learning-unverifiable-copy`,
  `no-task-worktree`, `requeued-no-carrier`, `identity-conflict`, `close-out-store-unavailable`,
  `unverifiable-root`, `cross-repo-key-collision`, `no-run-provenance`, `no-verdict-line`,
  `revise-unresolved`, `no-pr-reference`, `pr-commit-mismatch`, `capability-unavailable`,
  `memory-root-unresolved`, `kept-user-modified`, `feed-busy`, `superseded-by-live`,
  `ambiguous-run`, `retry-limit-reached`, `matrix-load-timeout`.
- Migrations split per PR (0083-0086).

## Proposed Removals

- The thrown `'close-out identity conflict'` error and its string-matching catches
  (`task-close-out.service.ts:75`, `task-pr-reconciler.service.ts:89`) are replaced by a returned
  conflict result. The boundary behaviour is kept: the manual API still rejects a genuine mismatch
  (`refused`/`identity-conflict` with the stored runId), the stored record is inspectable through
  `closeOutStatus`, retry stays explicit, and unexpected storage failures still map to
  `retryable-failure` (D1). No capability is removed.
- None otherwise.

## Clarifications Needed

None blocking. The open question "recover deleted folders from git history" stays out of scope, as the task description states. Those tasks are counted `unrecoverable`.

## Revision log

Round 1 against `implementation-plan-review.md` (REVISE). All items addressed; none disputed.

| Review item | Change | Plan sections |
| --- | --- | --- |
| B1 stored runs lack merge refs | Ref recovery by stored PR number + URL binding; exact capped requeue with provenance; `prByNumber` and `readPrByNumber` moved to PR 1; version-82 fixture and PR 1 end-to-end fixture | D1 repair, D3 step 1, C1, C3, C6, C8, Delivery split |
| B2 unmerged artifacts | Source = blobs at `ORIGIN_MAIN_REF` after a landed-merge proof; snapshot `SpecSource`; all store-backed entry points via `readVerifiedSpec`; real-git fixtures | D2, D3, C3, C4, Integration architecture |
| B3 no guaranteed progress | `CloseOutLearningScheduler`, readiness bypass, stored-run iteration; association commit cross-check, persisted fair pacing, continuation passes, `requestRescan` binding, `backfillPending` | D3, D4, D12, C2, C3, C6, C8 |
| B4 wrong identity executes | Stored record is the executing identity; conflict refuses only the observation; enrichment; namespace mapping | D1, C1, C3, Proposed Removals |
| B5 memory and feed state | Owned items + fingerprint + seed hash; `removeOwned`; upsert-then-remove order; lease and token-conditioned commit | D6, D8, C7 |
| B6 verdict precedence | `applyHarvestedReview` transaction, live precedence, set semantics, `final_review_source`, A → B → A | D7, C7, D9 |
| B7 Gate 0.1 budget | `matrix.load` starts at once; catalog only when settled; production-default fixtures | D7, C9 |
| B8 delivery contracts | Per-PR idempotency, handover, optional shared fields, producer+consumer in PR 3, scan callbacks in Electron, §7.1 fixture outside lane-routing, 0083-0086 order | Delivery split, D8, D9, C2, C5, C9 |
| Serious 1 repository attribution | No containment; worktree-list roots; `unverifiable-root`; collision handling | D2, D5, C4 |
| Serious 2 chronology and telemetry | Suffix-ranked chains, no mtime; A8 live payload check; snapshot counters | D5, C4, Codebase evidence |
| Serious 3 scan and cleanup states | Bounded task-id diagnostics; one conflict warning across scan and poll; stored runs resume despite invalid frontmatter; terminal learning defined | D1, D3, C2, C3 |
| Serious 4 close-out visibility | Namespace + MCP wrapper in PR 1; overlay as the second surface; empty vs unresolved ledger; cancelled decision | D2, D10, C3, C10 |
| Minor 1 | Branch selector parses in code; zod is new work | C6 |
| Minor 2 | Design references named; scorecard in the visual check | D10, C10 |
| Lane constraints | Wait expiry not terminal; feed attempts include the first; pacing not coverage; memory caps with counts; canonical main-root guard with enrichment; vocabulary kept | Lane-introduced constraints, D3, D4, D6, D8 |
| Assumptions | A1, A2, A6 resolved; A3 and A5 contracts settled; A4, A7 deferrable; A8, A9 added | Codebase evidence |
| A6 survey | Folded in: selection rule for the 203 unselected files, grammar, chronology, fixtures, no-provenance consequence for D5/D7 | D5, D7, C4 |

Round 2 against `implementation-plan-review-2.md` (REVISE). All six blockers addressed; none disputed.

| Review item | Change | Plan sections |
| --- | --- | --- |
| Blocker 1 pinned ref and readiness owner | Pin `S` via `originMain()`; CREATE `isAncestorOf(oid, S)`; selector never fetches; scheduler and scan own re-checks; verified worktree path; `unsupported-merge-base` | D3 steps 2-3 and table, C3, Integration data flow steps 4-5 |
| Blocker 2 no-session discovery and candidate validation | Reconciler poll runs a due association pass from `next_attempt_at`; CREATE `readRepoSlug` + `--repo <slug>` + slug url check; CREATE `prsForCommit`; every candidate validated before uniqueness | D4, D12, C2, C6 |
| Blocker 3 memory ownership and fencing | CREATE `replaceOwned`/`deleteOwned` in `MemoryStore` (one sync transaction, full-content predicate, fence); claim increments `generation` = fence; `generation`-conditioned commit; crash-orphan adoption by self-consistent seed hash; A10 | D6, D8, C7, Decisions, Assumptions |
| Blocker 4 router replay vs correction | `evidenceVersion` + `harvest_evidence_version`; `stale` for older versions; receipt per version; transition table; live REVISE fast path and held release set source `live`; PR 2 owns schema and codec | D7, D9, C7, Delivery split |
| Blocker 5 PR 1 marker and PR 2 handover | Digests in learning step `detail` in snapshot mode; `.harvested.json` via `spec.dir` when safe; real-grade-store composition fixture; two-digest skip else safe re-grade; 0084 `feeds-handover` requeue enumerated by C2; migration order rechecked at landing | D8, D9, C3, C4, Integration state table, Delivery split |
| Blocker 6 task-facing close-out surface | `TaskStatusOverlay.closeOutSummary?` → `TaskIndexService` → `tasks:get` `closeOut?` → task detail Close-out block; CREATE `getLatestLearningStep`; one fixture on both surfaces; Electron visual check | D10, C10, Observability, Delivery split |
| Non-blocking notes | Folded into Verification points (D5 diagnostics, foreign-repo root reuse, additive status fields, PR 3 schema/codec, C9 timeout reasons, visual handoff) | Team-leader handoff |
| Assumptions table | A9 resolved; A3 repo/ref and A5 ownership/fencing settled; A8 blocks C4 telemetry (PostToolUse); A10 added | Codebase evidence, Team-leader handoff |

Round 3 (PR 1 scope) against `implementation-plan-review-3.md` (REVISE at the cap; user narrowed the
task to PR 1, D8 in `decisions.md`). PR 1 items 1, 5, 6 addressed with the reviewer's fixes; items
2-4 belong to TASK_2026_2387_2ffa / TASK_2026_2386_774c and are not addressed here.

| Review item | Change | Plan sections |
| --- | --- | --- |
| Scope | `## Scope of this task` banner; PR 2/PR 3 rows marked moved; their text kept as design input | Scope banner, Delivery split |
| 1 verified copy while waiting | Waiting branch compares the worktree copy with blobs at a locally available `mergeCommit`: match → `worktree-verified`, mismatch → pending + `worktreeCopyMismatch`, cleanup refused; §8.3 count independent; `unsupported` only from a recorded non-`main` base, absent refs/objects wait; `unsupported` added to `select(run)` | D3 union, step 2, table, failure behaviour; C3 seam; Integration step 4; A3 |
| 5 PR 1 checkpoint | `HarvestCheckpoint` in `task_close_out_runs.harvest_checkpoint` (0083), CREATE store `get/setHarvestCheckpoint`, ledger `read/writeHarvestCheckpoint`; harvester is the only reader/writer for store-backed specs on both entry points; `already-harvested` from the `:277-279` predicate before any grade write; no-directory first harvest, replay and Harvest-before-close-out fixtures with the real grade store; 0084 handover left as a note for TASK_2026_2386_774c | D2 port, D8, D9 0083 row, C3 seam, C4, C8, Integration state table, Delivery split |
| 6 renderer state | Top-level `closeOut` carried by `TasksStore._taskCloseOut` (set/cleared with the selected task under `seq`), bound to `TaskDetailComponent.closeOut`; `TaskCloseOutSummary` and nullable `getLatestLearningStep` result defined; RPC → store → view fixture on the status tool's row | D10, C10 seam and files, Delivery split |
| Handoff | PR 1 prerequisites explicit; A8 gates only C4 telemetry | Team-leader handoff, A3 |


Round 4 (review-4 + PR 1a/1b split) against `implementation-plan-review-4.md` (REVISE, five minimal
changes) and decision D9 in `decisions.md`. Items 1-5 applied as written; none disputed.

| Review item | Change | Plan sections |
| --- | --- | --- |
| 1 selector evidence and cleanup | Numbered lookup carries `baseRefName`; matching-URL, `MERGED`, explicit non-`main` result classified as `unsupported` before the main-base/OID gate; absent base → `awaiting-merged-ref`; stored-base reference removed (no base column exists); `worktree-verified` → `ok` and cleanup only after `harvested`/`already-harvested`; a retryable grade/checkpoint failure keeps the step `pending` and the copy | D3 step 1, step 2 bullet, result table; C3 git fixture; Integration step 4; A3 |
| 2 run-bound checkpoint | Ledger `read/writeHarvestCheckpoint` take the snapshot's `runId` (from `select(run)` / `readVerifiedSpec`); store methods address `run_id`; adapter validates repo/task; one shared latest-row selection `ORDER BY created_at DESC, run_id DESC` for task-facing entry points, selected once per attempt; two-run fixture; replay through a path that reaches the harvester | D2 port, D8, C3 composition fixture, C8 |
| 3 legacy marker promotion | Validated v3 marker hit (task id, contained path) seeds the checkpoint with no grade write, carries `reconciledCount` forward once, `marker-failed` on write failure; folder-removed second-skip fixture with the real grade store | D8, C3 composition fixture |
| 4 open-detail refresh | Overlay notification after the persisted learning result changes, through `task-index.service.ts:210-213` and `tasks:changed`; open-detail fixture through `TasksViewComponent` compared with the status tool | D10 |
| 5 integration labels | Steps 2, 5, 6 and the persistence table name the PR 1 path and label PR 2/PR 3 branches; stored-URL check restated as PR 1's numbered-lookup binding | Integration architecture, A3 |
| Non-blocking notes | `graded_at`/zero-call replay assertion; typed store fixture at `task-close-out.service.spec.ts:20`; `taskKindForRole` barrel export expected; visual check reference `task-detail.component.ts:155-205` | C3 seam, C4 files, D10 |
| D9 split | PR 1 split into PR 1a (grades flowing; local-main-checkout `awaiting-main-update` wait without attempts, re-checked by the C2 scan/poll; existing marker as replay guard) and PR 1b (merged copy, checkpoint, legacy promotion, close-out view); 0083 keeps 1a columns, `merge_commit`/`head_oid`/`harvest_checkpoint`/`next_attempt_at` move to a 1b migration; A8 Skill telemetry deferred to 1b | Scope banner, D9 migrations, Integration state table, Delivery split, Team-leader handoff |

Round 5 (review-5, PR 1a) against `implementation-plan-review-5.md` (REVISE). Blockers 1-3 and both
notes applied as prescribed; no new mechanism; none disputed.

| Review item | Change | Plan sections |
| --- | --- | --- |
| 1 uncharged wait + cleanup retry | CREATE `ITaskCloseOutStore`/`SqliteTaskEndStore.deferCloseOutStep(runId, step, reason, detail?)` (0083 columns: `state='pending'`, `waits+1`, `attempts` untouched), called instead of the charging `startCloseOutStep` (`sqlite-task-end.store.ts:222-229`) when the local main checkout lacks the folder; `learning-pending` gate in the worktree action of `cleanupSteps`, so automatic and manual (`cleanupCompleted`) cleanup are gated; `learning-pending` joins the opted-in automatic retry set at `task-close-out.service.ts:243-245` | C1, C3, Team-leader PR 1a files |
| 2 poll watches stored waiting runs | `TaskPrReconcilerService.learningWaits` keyed by stored `runId` + `watchLearningWait(record, request)`, called after merged close-out (`:83-91`) and the C2 scan resume; `arm()` covers both maps; tick resumes via `TaskCloseOutService.run` with no PR lookup and drops the key when learning leaves the wait; only-watched-task fixture | C2 responsibilities and seam, Delivery split 1a row |
| 3 1a/1b labelling | C2 merge refs, D2 `readVerifiedSpec`/checkpoint/verified-bytes bullet, Integration steps 2 and 4-6, C1/C3/C8 checkpoint, selector, scheduler, numbered lookup → **PR 1b only** in place; explicit PR 1a data flow with local disk read and `.harvested.json`; D8 storage owner moved to the 1b migration, matching D9 | C1, C2, C3, C8, D2, D8, Integration architecture |
| Notes | Typed store fixture at `task-close-out.service.spec.ts:20` updated with the 1a store additions; `taskKindForRole` barrel export carried with its 1a consumer | C1 files, C3 seam, Team-leader PR 1a files |
