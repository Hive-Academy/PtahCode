# Batches — TASK_2026_2385_27d7 (PR 1a)

- **Source:** `implementation-plan.md` (approved), `task-description.md` §§1-8,
  `review-corpus-survey.md`, `implementation-plan-review-5.md`.
- **Scope:** PR 1a only. No item outside PR 1a appears in any batch below.
- **Worktree (absolute):** `C:\projects\PtahCode\.claude-worktrees\harvest-learning-loop`
  (written as `$WT` below; every `$WT\...` path is absolute).
- **Decomposed:** 2026-12-02.
- **Total batches:** 14. Batch 1 is `IN_PROGRESS`; every other batch is `PENDING`.
- **Batch limits applied:** max 6 write files and max 2 Nx projects per batch. Shared
  contracts land before consumers. One scoped verify set per batch.
- **Shared registries** (a batch touching one is never marked parallel-safe):
  `migrations/index.ts`, any `src/index.ts`, `di/tokens.ts`, `expected-resolvable.ts`.
- **Token weights** are estimates from `ptah_count_tokens` over the named write and read
  ranges, plus 10% framing. They are planning numbers, not quotas. Each batch records
  `actual tokens: pending` for the executor to fill in.

---

## 1. Summary

| # | Batch | Shape | Weight | Write files | Nx projects | State | Depends on | Parallel-safe |
| - | --- | --- | ---: | ---: | - | - | - | - |
| 1 | 0083 close-out learning migration | mechanical | 3.4k | 3 | persistence-sqlite | COMPLETE cd89612242 (codex 6443af32; BOM stripped by orchestrator) | — | no (registry) |
| 2 | C1 close-out identity, wait write, store contract | contract + logic | 32.5k | 6 | task-end-hook | COMPLETE (codex 539ff772) | 1 | no (registry) |
| 3 | C1 manual conflict and status surfaces | contract + logic | 4.5k | 2 | vscode-lm-tools | COMPLETE (codex c937ee8c) | 2 | with 4 |
| 4 | C2 scan, detector main root, reconciler learning wait | logic | 21k | 6 | task-end-hook | COMPLETE (codex c1c78fca) | 2 | with 3 |
| 5 | C2 activation wiring | logic | 7.5k | 3 | ptah-electron, task-end-hook | COMPLETE (codex 523ce62d) | 4 | no (2 projects) |
| 6 | C3 local-checkout wait and cleanup gate | logic | 8.2k | 2 | task-end-hook | COMPLETE (codex bd952af4) | 2 | with 12 |
| 7 | C4 completion ledger port and precedence | contract | 6.3k | 5 | skill-synthesis | COMPLETE 9ef264b6f4 (codex f1e47932) | — | no (registry) |
| 8 | Lane task-kind/phase mapping and barrel exports | contract | 2.5k | 3 | lane-outcomes | COMPLETE f18f8f86a9 (codex 46cf76a5) | — | no (registry) |
| 9 | C4 repository-root matcher and event attribution | logic | 9k | 4 | skill-synthesis | COMPLETE (codex a2327906) | — | with 13 |
| 10 | C4 verdict parsing and review chronology | logic + test | 12k | 2 | skill-synthesis | COMPLETE (codex 882de058) | — | with 13 |
| 11 | C4 role admission and CLI executor grades | logic | 13.7k | 2 | skill-synthesis | COMPLETE (codex eefb4f1d) | 8, 9 | with 13 |
| 12 | C4 harvester completion, fallback and strict match | logic | 23.5k | 2 | skill-synthesis | COMPLETE (codex d7387298) | 7, 10, 11 | with 6 |
| 13 | C5 CLI phase derivation | logic | 5.5k | 2 | cli-agent-runtime | COMPLETE (codex 82a68f9b) | 8 | with 9, 10, 11 |
| 14 | C8 Electron ledger binding and composition fixture | contract + test | 17k | 5 | ptah-electron, task-end-hook | COMPLETE (codex a3a76eff) | 2, 4, 5, 6, 7, 12 | no (registry) |

**Total batches: 14.** No BLOCKER.

---

## 2. Plan validation against the actual code

| Component | Status | Evidence checked | Consequence for the batches |
| --- | --- | --- | --- |
| C1 identity/store | **OK** | `ITaskCloseOutStore` at `task-end-store.interface.ts:165-180`; `startCloseOutStep` charges attempts at `sqlite-task-end.store.ts:222-229`; `finishCloseOutStep` excludes `pending`/`running` at `:231-239`; `getCloseOutForTask` at `:208-214`. | Batch 2 adds the union result, `deferCloseOutStep`, `listIncompleteRuns`, `waits`/`detail`, and the typed fixture in the same batch. |
| C3 local wait | **RISK** | Plan's own open check is real: `requestSchema` at `task-close-out.service.ts:20-31` uses `taskId: z.string().min(1)`, not the `TASK_` regex used by the reconciler at `task-pr-reconciler.service.ts:13`. | Batch 2 adds the regex to `requestSchema`; batch 6 relies on it and asserts `TASK_...` rejection/acceptance. No separate decision needed. |
| C2 scan/reconciler | **OK** | `watched` map `:39`; `POLL_MS`/`MAX_BACKOFF_MS` `:33-34`; merged branch deletes the watch and detaches `closeOut.run` `:74-92`; `arm()` exits on an empty map `:131-152`; `dispose()` `:95-100`; inline scan `task-end-hook.activation.ts:94-158`. | Batch 4 adds the scan and the second map; batch 5 replaces the inline scan. |
| C4 harvester/verdicts | **RISK** | `taskKindForRole` exists at `task-kind-mapping.ts:47`; the lane-outcomes barrel exports only `resolveTaskKind` at `src/index.ts:56`. `findAttributions` filters a single normalised root at `skill-task-grade.store.ts:234,242,260`. | Batch 8 adds the barrel export and the phase mapping; batches 9-12 implement the matcher, grades, verdicts and completion. |
| C5 phase part | **OK** | `phaseKindFromAgentInfo` at `lane-completion-result.ts:11`; the recorder already persists `phaseKind` at `lane-outcome-recorder.service.ts:198-199`; the CLI caller passes it at `lane-completion-outcome.ts:103`. | Batch 13 only changes the CLI producer; the recorder is untouched. |
| C8 Electron ledger | **ASSUMPTION** | `createHarvestPort` `task-end-hook-composition.ts:244-255`; registration `:508-530`; `requireEngine` `:204-213`; `EXPECTED_TASK_END_TOKENS` `expected-resolvable.ts:165`. | Batch 14 binds `readMerged` and a no-op `requestRescan`, registers `TASK_COMPLETION_LEDGER`, and asserts resolvability. The exact root sources are pinned by batch 14's spec. |
| 0083 migration | **OK** | Registry ends at 0082; 0080 is absent; `0083` is free. `0082` spec shows the version-pinned fixture pattern. | Batch 1 is safe to number 0083; recheck at landing. |

**BLOCKER count: 0.** Status mix: 4 OK (C1 identity/store, C2, C5, 0083), 2 RISK
(C3 schema gap, C4 barrel/attribution), 1 ASSUMPTION (C8 `memoryRoot`/worktree sources). A RISK
is handled inside the named batch; an ASSUMPTION gets a spec that pins the chosen behavior.

---

## 3. Assumptions to verify

| # | Assumption | Where it is verified | If it fails |
| - | --- | --- | --- |
| A1 | `requestSchema` must carry the `TASK_` regex `/^TASK_\d{4}_\d{3,4}(?:_[a-zA-Z0-9]+)?$/`, matching `task-pr-reconciler.service.ts:13` and the MCP args at `task-close-out.tools.ts:4`. | Batch 2 adds it and asserts `TASK_2026_1` and `task_2026_001` are rejected, `TASK_2026_2385_27d7` accepted. | If a caller relies on looser ids, keep the regex only on the learning wait path and record the reason. |
| A2 | A3 remainder: the PR adapter may return `mergeCommit?` (`task-pr-reconciler.service.ts:23`), but 1a ignores it and writes no ref. | Batch 4 keeps `prSchema` unchanged and records no ref. | None; no 1a behavior depends on it. |
| A3 | `CloseOutStepState` is **not** mirrored into a shared type in 1a; the shared `TaskCloseOutSummary` view is out of 1a. | Batches 2/3 do not create a shared mirror. | If a 1a surface needs it, put the union in `task-end-store.interface.ts` and map explicitly; never import task-end-hook from shared. |
| A4 | 0083 is the next free migration number at landing. | Batch 1's spec pins `version: 83` and `MIGRATIONS[position-1].version === 82`. | Renumber before landing, never edit an applied migration. |
| A5 | `deferCloseOutStep` is valid only from `pending`/`failed`/`refused`; `attempts` is untouched and `waits` increments by one. | Batch 2's store spec covers all three states and the `running`/`ok` throw. | If a wait can occur while `running`, stop and fix the state machine rather than widening the predicate. |
| A6 | `listIncompleteRuns(repoId)` reads only 0073 columns plus 0083 `waits`/`detail`, and returns runs having at least one step in `pending/running/failed/refused`. | Batch 2's store spec seeds a complete run and an incomplete run. | If a complete run must also be listed, the C2 scan must filter, not the store. |
| A7 | 1a binds `requestRescan` as a method that never throws and does no scheduling; the activation's per-root `schedule(root)` callback wiring is not part of 1a. | Batch 14 asserts the method exists and is a no-op. | If 1a needs an actual rescan trigger, the startup/index-change scan (batch 5) already covers it; do not add a scheduler. |
| A8 | C4 role admission is `skill_registry` agent row **or** `taskKindForRole(role) !== null`; `general-purpose` is admitted by neither. | Batch 11. | If `skill_registry` is empty in a fixture, task-kind admission still grades known roles. |
| A9 | The ledger's `repositoryRoots` are supplied to the grade store by the harvester; the matcher never queries the close-out store directly. | Batches 9 and 12. | Keep the single-root fallback (`[workspaceRoot]`) so old callers compile and behave. |
| A10 | The composition fixture uses a temp SQLite database and a temp main root, never the live DB. | Batch 14. | Use `:memory:` plus a temp folder; do not point at the developer's real `.ptah`. |

---

## 4. Risks and mitigations

| # | Risk | Mitigation |
| - | --- | --- |
| R1 | Batch 2 changes the concrete `TaskCloseOutService.start()` to a union. `vscode-lm-tools` types the service structurally (its own `TaskCloseOutServiceLike`), so it still compiles, but a runtime call between batches 2 and 3 would read `runId` off a union object and break. | Batches 2 → 3 are sequential and the branch is pushed only after 1a is complete. Do not run the app or the `vscode-lm-tools` suite between them; batch 3 is the immediate follow-up. |
| R2 | `task-close-out.service.spec.ts` is edited by batch 2 (typed fixture) and batch 6 (wait/gate tests). | Sequential batches; never run 2 and 6 in parallel. The fixture change lands with the interface change (review-5 note). |
| R3 | `task-end-hook/src/index.ts` is edited by batch 2 (type exports) and batch 5 (scan export). | Sequential; batch 5 edits only the new export line. |
| R4 | 0083 touches a live-DB migration. | Batch 1's spec builds a fresh version-82 DB and, per the plan, the coordinator may also run it against a copy of the live DB. Never the live DB. |
| R5 | Grade-store role admission can duplicate a role that is both registered and task-kind mapped. | Deduplicate by `(kind, slug, attributionKey)` via the existing `groupGradeAttributions`; add a spec with both facts present. |
| R6 | Window path spelling (`C:\` vs `c:\`, separators, trailing separator) in the C3 stat and the matcher. | Normalise with `normalizeWorkspaceRoot` on both sides; batch 2 and 9 specs include casing/separator variants. |
| R7 | Replacing the activation's inline scan can double-schedule or drop the startup pass. | Batch 5 keeps the existing startup/index-change triggers and adds only the scan call; the activation spec asserts one pass per trigger and the disposed guard. |
| R8 | `spec-harvester.service.spec.ts` is 13k tokens; a lane reading it whole wastes budget. | The batch brief names the exact ranges (`:1-120`, `:150-360`, `:560-620`) and asks for targeted edits only. |
| R9 | A no-op `requestRescan` can hide a missed backfill. | 1a does not promise a rescan trigger: the startup pass and the index-change subscription in batch 5 are the backfill. Batch 14 pins `requestRescan` as a no-op and §4.6/scheduler work stays out of 1a. |

---

## 5. Cross-batch edge cases

These apply to every batch whose scope touches them; each batch repeats only the relevant ones.

1. Drive-letter case, `/` vs `\`, and a trailing separator resolve to the same run.
2. The same task id in two repositories never joins the wrong run.
3. A `prUrl` or normalised `mainRoot` conflict returns `conflict`, persists `identity_conflict`, and leaves the stored run executable.
4. A synthetic no-session identity is enriched once with a real worktree/branch.
5. A stored run's worktree/branch win over a later observation.
6. A missing `<mainRoot>/.ptah/specs/<taskId>/` and a stat error both wait; neither charges an attempt.
7. Learning `running`/`ok` is never deferred.
8. Cleanup is refused `learning-pending` on both the automatic and manual paths until learning leaves the wait.
9. A folder created after the merge is picked up by the `learningWaits` tick with no new PR lookup.
10. One throwing task does not stop the scan; its id appears in the summary.
11. An empty ledger, an unavailable ledger and a not-bound ledger produce different results.
12. A merged store record wins over `in_review`/`in_progress`/`done`/`cancelled`; a cancelled carrier adds `carrier-cancelled-but-merged`.
13. Planning-document reviews are excluded from the work verdict.
14. Equal-latest `approve` + `REVISE` is `conflicting-verdicts`, not a grade.
15. A nested foreign repository inside a known root is excluded; a same-repo external worktree is included.
16. A CLI role with no `skill_registry` row is graded through the task-kind mapping; `general-purpose` is not.
17. A second run of 0083 (simulated registry replay) changes nothing.
18. `deferCloseOutStep` on a `running` or `ok` row throws `close-out step unavailable`.
19. A conflict is warned once per (repo, task) per app session across scan, poll and manual.
20. No string-built shell or new lib dependency edge is introduced.

---

## Batch 1 — 0083 close-out learning migration

**Identity / state:** `B1` / `IN_PROGRESS`.
**Shape:** mechanical (SQL) with a contract-pinned fixture.
**Estimated weight:** ~3.4k tokens (0083 file ~0.5k, spec ~0.4k, registry tail ~0.8k, plan ranges ~1.2k, +10%).

### Write set (absolute, `$WT = C:\projects\PtahCode\.claude-worktrees\harvest-learning-loop`)

- CREATE `$WT\libs\backend\persistence-sqlite\src\lib\migrations\0083_task_close_out_learning.ts`
- CREATE `$WT\libs\backend\persistence-sqlite\src\lib\migrations\0083_task_close_out_learning.spec.ts`
- MODIFY `$WT\libs\backend\persistence-sqlite\src\lib\migrations\index.ts` (import and append
  `{ version: 83, name: '0083_task_close_out_learning', sql: sql0083TaskCloseOutLearning }`
  after version 82)

### Read set (line ranges)

- `$WT\libs\backend\persistence-sqlite\src\lib\migrations\0082_cron_job_budget.ts:1-20`
- `$WT\libs\backend\persistence-sqlite\src\lib\migrations\0082_cron_job_budget.spec.ts:1-35`
- `$WT\libs\backend\persistence-sqlite\src\lib\migrations\index.ts:100-120, 530-580`
- `.ptah\specs\TASK_2026_2385_27d7\implementation-plan.md:817-829, 182-192`

### Inline contract

```sql
ALTER TABLE task_close_out_runs ADD COLUMN identity_conflict TEXT NULL;
ALTER TABLE task_close_out_steps ADD COLUMN waits INTEGER NOT NULL DEFAULT 0;
ALTER TABLE task_close_out_steps ADD COLUMN detail TEXT NULL;

UPDATE task_close_out_steps
SET state = 'pending',
    reason = 'requeued-no-carrier',
    attempts = 0,
    detail = json_object(
      'requeuedFrom',
      json_object('state', state, 'reason', reason, 'attempts', attempts)
    )
WHERE step = 'learning'
  AND state = 'failed'
  AND reason = 'no-carrier'
  AND attempts >= 5;
```

The file exports `export const sql = \`...\`;` only, matching the other migrations. The
registry entry is version 83 and sits after 82.

### Dependencies

None. Must land before batch 2, which reads the 0083 columns.

### Requirement §§ and plan component

§2.4 (requeue the capped cohort once); plan C1 migration, D9 row 0083, D1 "Repair and
migration (0083)".

### Acceptance criteria

1. The registry contains exactly one version-83 entry, named
   `0083_task_close_out_learning`, immediately after version 82.
2. On a fresh DB built from versions 1-82 with refs absent, applying 0083 adds
   `identity_conflict`, `waits` (default `0`) and `detail` (default `NULL`).
3. Only `learning` steps with `state='failed'`, `reason='no-carrier'` and `attempts >= 5`
   become `pending`/`requeued-no-carrier` with `attempts=0`.
4. `detail` holds `{"requeuedFrom":{"state":"failed","reason":"no-carrier","attempts":N}}`
   with the **old** values (SQLite SET expressions evaluate on the old row).
5. `task-not-completed` failures, uncapped failures, `memory`/`worktree`/`branch` steps and
   other runs are byte-identical after the migration.
6. Executing the SQL a second time (not the registry) leaves the requeued rows unchanged in
   their second-run state, proving the predicate no longer matches.
7. No existing `task_close_out_runs` or `task_close_out_steps` row is deleted.

### Edge cases specific to this batch

- `attempts` is `NOT NULL` in 0073, so no null guard is needed; still assert a run with
  `attempts=4` is untouched.
- `json_object` requires SQLite ≥ 3.38; `node:sqlite` on the pinned Electron/Node version
  provides it. If not, fail the batch rather than string-concatenate JSON.
- The 0083 columns are nullable/defaulted so old rows load before the UPDATE.
- A DB where `task_close_out_steps` does not exist cannot occur (0073 precedes 0083).

### Exact focused verify commands

```bash
npx jest --config libs/backend/persistence-sqlite/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/persistence-sqlite/src/lib/migrations/0083_task_close_out_learning.spec.ts
npx tsc --noEmit --project libs/backend/persistence-sqlite/tsconfig.lib.json
npx eslint libs/backend/persistence-sqlite/src/lib/migrations/0083_task_close_out_learning.ts libs/backend/persistence-sqlite/src/lib/migrations/0083_task_close_out_learning.spec.ts libs/backend/persistence-sqlite/src/lib/migrations/index.ts
```

Coordinator after the batch:

```bash
npm run verify -- --related -p @ptah-extension/persistence-sqlite
npm run verify -- -t lint,typecheck -p @ptah-extension/persistence-sqlite
```

### Required Skills

`none`.

### Recommended executor

`backend-developer` (SQLite migration and fixture).

### Review-family note

`code-logic-reviewer` for the predicate and provenance; `senior-tester` for the version-82
fixture. `code-style-reviewer` optional (mechanical SQL). No visual review.

**Actual tokens:** pending.

---

## Batch 2 — C1 close-out identity, wait write, and store contract

**Identity / state:** `B2` / `PENDING`.
**Shape:** contract + logic.
**Estimated weight:** ~32.5k tokens (6 write files, 24k source; plan/store/service reads
~5.5k; +10%). This is the largest contract batch; it is intentionally the only batch that
changes `ITaskCloseOutStore` and `TaskCloseOutService.start()`.

### Write set

- MODIFY `$WT\libs\backend\task-end-hook\src\lib\persistence\task-end-store.interface.ts`
- MODIFY `$WT\libs\backend\task-end-hook\src\lib\persistence\sqlite-task-end.store.ts`
- MODIFY `$WT\libs\backend\task-end-hook\src\lib\persistence\sqlite-task-end.store.spec.ts`
- MODIFY `$WT\libs\backend\task-end-hook\src\lib\close-out\task-close-out.service.ts`
- MODIFY `$WT\libs\backend\task-end-hook\src\lib\close-out\task-close-out.service.spec.ts`
- MODIFY `$WT\libs\backend\task-end-hook\src\index.ts`

### Read set

- `$WT\libs\backend\task-end-hook\src\lib\persistence\task-end-store.interface.ts:119-180`
- `$WT\libs\backend\task-end-hook\src\lib\persistence\sqlite-task-end.store.ts:95-240`
- `$WT\libs\backend\task-end-hook\src\lib\close-out\task-close-out.service.ts:20-258`
- `$WT\libs\backend\task-end-hook\src\lib\close-out\task-close-out.service.spec.ts:1-140`
  plus the `execute`/`cleanupSteps` suites (locate with grep; read only those).
- `$WT\libs\backend\task-end-hook\src\index.ts:1-60`
- `.ptah\specs\TASK_2026_2385_27d7\implementation-plan.md:129-198, 922-972`

### Inline contract

```ts
export type CloseOutConflictField = 'prUrl' | 'mainRoot';

export interface CloseOutIdentityConflict {
  readonly fields: readonly {
    readonly field: CloseOutConflictField;
    readonly stored: string;
    readonly incoming: string;
  }[];
  readonly observedAt: number;
}

export type CloseOutLookup =
  | { readonly kind: 'run'; readonly record: CloseOutRunRecord }
  | {
      readonly kind: 'conflict';
      readonly record: CloseOutRunRecord;
      readonly fields: readonly CloseOutConflictField[];
    };

export interface CloseOutStepRecord {
  readonly step: CloseOutStep;
  readonly state: CloseOutStepState;
  readonly reason: string | null;
  readonly attempts: number;
  readonly waits: number;          // 0083
  readonly detail: string | null;  // 0083
}

// ITaskCloseOutStore additions
getOrCreateCloseOut(identity: CloseOutIdentity): CloseOutLookup;
clearIdentityConflict(runId: string): boolean;
deferCloseOutStep(
  runId: string,
  step: CloseOutStep,
  reason: string,
  detail?: string | null,
): void;
listIncompleteRuns(repoId: string): readonly CloseOutRunRecord[];
finishCloseOutStep(
  runId: string,
  step: CloseOutStep,
  state: Exclude<CloseOutStepState, 'pending' | 'running'>,
  reason: string | null,
  detail?: string | null,
): void;
```

```ts
export type CloseOutStartResult =
  | { readonly kind: 'run'; readonly record: CloseOutRunRecord }
  | {
      readonly kind: 'conflict';
      readonly record: CloseOutRunRecord;
      readonly fields: readonly CloseOutConflictField[];
    };

start(input: TaskCloseOutRequest, manual?: boolean): CloseOutStartResult;
```

The stored run is the executing identity (D1):

```ts
async run(input: TaskCloseOutRequest): Promise<CloseOutRunRecord> {
  const result = this.start(input);
  const record = result.record;
  return this.active.get(record.runId) ?? record;
}

// execute(runId, record, manual): reads mainRoot, worktreePath, branch,
// prNumber, prUrl from `record`, never from the incoming request.
// cleanupSteps(runId, record, manual): same.
```

On `conflict`, `start()` persists `identity_conflict`, warns once, and starts no execution for
the incoming observation. `run()` returns the stored record (or the already-active work). A
later observation that matches the stored identity returns `run` and executes normally.

`deferCloseOutStep` is exactly one statement:

```sql
UPDATE task_close_out_steps
SET state = 'pending', reason = ?, waits = waits + 1, detail = ?, updated_at = ?
WHERE run_id = ? AND step = ? AND state IN ('pending', 'failed', 'refused')
```

`changes !== 1` throws `close-out step unavailable`. `attempts` is never touched.

Identity comparison normalises both sides with `normalizeWorkspaceRoot`. A match on
`prUrl` and normalised `mainRoot` returns `run`; a mismatch returns `conflict` and persists
`identity_conflict` JSON. Only `worktreePath`/`branch` differences keep the stored values and
return `run`. Synthetic enrichment happens once, clears `identity_conflict`, and resets
`refused`/`no-task-worktree` worktree/branch steps to `pending`.

`requestSchema.taskId` becomes:

```ts
taskId: z.string().regex(/^TASK_\d{4}_\d{3,4}(?:_[a-zA-Z0-9]+)?$/)
```

`task-end-hook/src/index.ts` exports `CloseOutIdentity`, `CloseOutIdentityConflict`,
`CloseOutLookup`, `CloseOutRunRecord`, `CloseOutStartResult`, `CloseOutStep`,
`CloseOutStepRecord`, `CloseOutStepState` beside `ITaskCloseOutStore`.

### Dependencies

Batch 1 (0083 columns). Batch 6 reuses the same service; batch 3 consumes the new `start`
union.

### Requirement §§ and plan component

§1.1, §1.3, §1.6, §1.8, §2.2 (wait write), §2.4 (requeue reads), §8.5. Plan C1 (identity,
store, wait write), D1, review-5 blocker 1 and the typed-fixture note.

### Acceptance criteria

1. Case, separator and trailing-separator variants of `mainRoot` reuse the stored run; no
   `close-out identity conflict` throw and no warning.
2. A `prUrl` mismatch returns `conflict`, persists `identity_conflict`, and leaves the
   stored record executable; a normalised `mainRoot` mismatch does the same.
3. A worktree/branch-only drift returns `run` with the stored worktree/branch.
4. Synthetic enrichment updates worktree/branch once, clears `identity_conflict`, and resets
   only `refused`/`no-task-worktree` worktree/branch steps.
5. `deferCloseOutStep` from `pending`, `failed` and `refused` sets `pending`, adds one to
   `waits`, stores reason/detail and leaves `attempts` unchanged; from `running` or `ok` it
   throws `close-out step unavailable`.
6. `finishCloseOutStep` writes `detail` when supplied and still requires `running`.
7. `listIncompleteRuns` returns only runs with at least one non-terminal step and reads the
   0083 columns.
8. `start()` never throws on an identity mismatch: it returns `conflict`, persists the
   fields and starts no execution for the incoming observation. `run()` unwraps either kind
   and returns the stored record (awaiting active work when present); on a conflict it never
   executes the incoming fields.
9. `execute` and `cleanupSteps` read `mainRoot`/`worktreePath`/`branch`/`prNumber`/`prUrl`
   from the stored record: a caller whose `worktreePath`/`branch` drifted cannot change the
   values a step uses.
10. The warn-once set logs one `[task-close-out] identity conflict` per (repo, task), naming
    the task, PR number and differing field names.
11. `TASK_2026_1` and `task_2026_001` are rejected by `requestSchema`;
    `TASK_2026_2385_27d7` is accepted.
12. Storage errors still throw.
13. The typed fixture in `task-close-out.service.spec.ts` implements `deferCloseOutStep` and
    `listIncompleteRuns` in this same batch.

### Edge cases specific to this batch

- The same task id in two repos is two runs.
- A conflict observed twice logs once.
- A later matching observation clears `identity_conflict`.
- Enrichment must not rewrite `mainRoot`, `prUrl`, `prNumber` or steps that are `ok`.
- `waits` defaults to `0`; old rows and fixtures compile only after the record type changes.
- `detail` may be `NULL`; `waits` may exceed 5 without capping attempts.

### Exact focused verify commands

```bash
npx jest --config libs/backend/task-end-hook/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/task-end-hook/src/lib/persistence/sqlite-task-end.store.spec.ts libs/backend/task-end-hook/src/lib/close-out/task-close-out.service.spec.ts
npx tsc --noEmit --project libs/backend/task-end-hook/tsconfig.lib.json
npx eslint libs/backend/task-end-hook/src/lib/persistence/task-end-store.interface.ts libs/backend/task-end-hook/src/lib/persistence/sqlite-task-end.store.ts libs/backend/task-end-hook/src/lib/persistence/sqlite-task-end.store.spec.ts libs/backend/task-end-hook/src/lib/close-out/task-close-out.service.ts libs/backend/task-end-hook/src/lib/close-out/task-close-out.service.spec.ts libs/backend/task-end-hook/src/index.ts
```

Coordinator:

```bash
npm run verify -- --related -p @ptah-extension/task-end-hook
npm run verify -- -t lint,typecheck -p @ptah-extension/task-end-hook
```

### Required Skills

`none`.

### Recommended executor

`backend-developer` (TypeScript SQLite store and service contract).

### Review-family note

`code-logic-reviewer` primary (identity/conflict and state transitions);
`code-style-reviewer` secondary (interface and barrel shape). `senior-tester` for the store
and typed-fixture coverage.

**Actual tokens:** pending.

---

## Batch 3 — C1 manual conflict and status surfaces

**Identity / state:** `B3` / `PENDING`.
**Shape:** contract + logic.
**Estimated weight:** ~4.5k tokens (namespace ~1.8k, new spec ~1.5k, plan/read ~0.8k, +10%).

### Write set

- MODIFY `$WT\libs\backend\vscode-lm-tools\src\lib\code-execution\namespace-builders\task-close-out.namespace.ts`
- CREATE `$WT\libs\backend\vscode-lm-tools\src\lib\code-execution\namespace-builders\task-close-out.namespace.spec.ts`

`mcp-core/task-close-out.tools.ts` and both MCP tool specs are **read-only** here: the wrapper
forwards the namespace object (`api.tasks.closeOut(...)`), and the specs mock `api.tasks.*`,
not `TaskCloseOutServiceLike.start`. They are listed in the read set so the lane proves this
before deciding otherwise.

### Read set

- `$WT\libs\backend\vscode-lm-tools\src\lib\code-execution\namespace-builders\task-close-out.namespace.ts:5-237`
- `$WT\libs\backend\vscode-lm-tools\src\lib\code-execution\mcp-core\task-close-out.tools.ts:1-80`
- `$WT\libs\backend\vscode-lm-tools\src\lib\code-execution\mcp-core\task-close-out.tools.spec.ts:1-70`
- `$WT\libs\backend\vscode-lm-tools\src\lib\code-execution\mcp-core\task-cleanup-completed.tool.spec.ts:1-90`
- `.ptah\specs\TASK_2026_2385_27d7\implementation-plan.md:155-166, 843-846`

### Inline contract

```ts
type CloseOutStartLike =
  | { readonly kind: 'run'; readonly record: CloseOutRunLike }
  | {
      readonly kind: 'conflict';
      readonly record: CloseOutRunLike;
      readonly fields: readonly ('prUrl' | 'mainRoot')[];
    };

interface TaskCloseOutServiceLike {
  start(input: TaskCloseOutRequestLike, manual?: boolean): CloseOutStartLike;
  status(runId: string): CloseOutRunLike | null;
  cleanupCompleted(runId: string, allowRemoval: boolean): Promise<CloseOutRunLike | null>;
}

interface CloseOutRunLike {
  readonly runId: string;
  readonly taskId: string;
  readonly mainRoot: string;
  readonly identityConflict?: {
    readonly fields: readonly { field: string; stored: string; incoming: string }[];
    readonly observedAt: number;
  } | null;
  readonly steps: readonly {
    readonly step: string;
    readonly state: string;
    readonly reason: string | null;
    readonly attempts: number;
    readonly waits: number;
    readonly detail: string | null;
  }[];
}
```

`closeOut` mapping:

```ts
// run  -> { status: 'accepted', runId }
// conflict -> { status: 'refused', reason: 'identity-conflict',
//               runId: storedRunId, fields: [field names] }
```

No stored/incoming **values** are echoed. `closeOutStatus` returns `identityConflict` and
each step's `detail`. Storage errors still map to `retryable-failure`.

### Dependencies

Batch 2. Do not run before the `start` union exists.

### Requirement §§ and plan component

§1.6, §1.8, §8.2 (status detail for `ptah_task_close_out_status`). Plan C1 manual API
mapping, D10 close-out surfaces item 1, V31.

### Acceptance criteria

1. `start` returning `{kind:'run'}` maps to `{status:'accepted', runId}` unchanged.
2. `start` returning `{kind:'conflict'}` maps to
   `{status:'refused', reason:'identity-conflict', runId:<stored>, fields:[...]}` and never
   echoes values.
3. A thrown storage error maps to `retryable-failure`.
4. `closeOutStatus` includes `identityConflict` and each step's `detail` (nullable).
5. A missing service still returns `unavailable`; an unknown run id still returns
   `not-found`.
6. The MCP wrapper forwards every field (or is proven not to narrow it).
7. The two existing MCP tool specs still pass unchanged: they mock `api.tasks.closeOut` /
   `api.tasks.closeOutStatus`, not `TaskCloseOutServiceLike.start`.

### Edge cases specific to this batch

- `fields` is empty only if the store returns a conflict without fields; treat as a contract
  violation and fail the spec.
- A status call on a run with no `identity_conflict` returns `null`, not `undefined`.
- `detail` may contain JSON; the namespace must pass the string, not parse it.
- The workspace-root check and `realpath` behaviour are unchanged.

### Exact focused verify commands

```bash
npx jest --config libs/backend/vscode-lm-tools/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/task-close-out.namespace.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/task-close-out.tools.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/task-cleanup-completed.tool.spec.ts
npx tsc --noEmit --project libs/backend/vscode-lm-tools/tsconfig.lib.json
npx eslint libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/task-close-out.namespace.ts libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/task-close-out.namespace.spec.ts
```

Coordinator:

```bash
npm run verify -- --related -p @ptah-extension/vscode-lm-tools
npm run verify -- -t lint,typecheck -p @ptah-extension/vscode-lm-tools
```

### Required Skills

`none`.

### Recommended executor

`backend-developer` (host-neutral namespace and MCP surface).

### Review-family note

`code-logic-reviewer` (conflict mapping and no value echo); `code-style-reviewer`
(structural interface). No visual review.

**Actual tokens:** pending.

---

## Batch 4 — C2 scan, detector main root, reconciler learning wait

**Identity / state:** `B4` / `PENDING`.
**Shape:** logic.
**Estimated weight:** ~21k tokens (scan ~1.2k new, spec ~2k, reconciler 1.9k + spec 1k,
detector 4.7k + spec 7.1k, plan/reads ~1.2k, +10%). Most of the weight is existing spec
context; edits are small and targeted.

### Write set

- CREATE `$WT\libs\backend\task-end-hook\src\lib\close-out\task-pr-reconcile-scan.ts`
- CREATE `$WT\libs\backend\task-end-hook\src\lib\close-out\task-pr-reconcile-scan.spec.ts`
- MODIFY `$WT\libs\backend\task-end-hook\src\lib\close-out\task-pr-reconciler.service.ts`
- MODIFY `$WT\libs\backend\task-end-hook\src\lib\close-out\task-pr-reconciler.service.spec.ts`
- MODIFY `$WT\libs\backend\task-end-hook\src\lib\trigger\task-end-transition-detector.ts`
- MODIFY `$WT\libs\backend\task-end-hook\src\lib\trigger\task-end-transition-detector.spec.ts`

### Read set

- `$WT\libs\backend\task-end-hook\src\lib\close-out\task-pr-reconciler.service.ts:33-152`
- `$WT\libs\backend\task-end-hook\src\lib\trigger\task-end-transition-detector.ts:140-260, 398-430`
- `$WT\libs\backend\task-end-hook\src\lib\trigger\main-root-resolver.ts:54-105`
- `$WT\libs\backend\task-end-hook\src\lib\close-out\task-close-out.service.ts:56-98`
- `$WT\apps\ptah-electron\src\activation\task-end-hook.activation.ts:94-158` (reference only)
- `.ptah\specs\TASK_2026_2385_27d7\implementation-plan.md:973-1043, 132-136`

### Inline contract

```ts
// task-end-transition-detector.ts
/** Main worktree root for a seen root; null when git cannot prove it. */
async resolveMainRoot(root: string): Promise<string | null>;

// task-pr-reconciler.service.ts
private readonly learningWaits = new Map<string, {
  readonly request: TaskCloseOutRequest;
  due: number;
  backoff: number;
}>();

watchLearningWait(record: CloseOutRunRecord, request: TaskCloseOutRequest): void;
```

`watchLearningWait` sets/rearms `learningWaits[record.runId]` only when the `learning` step is
`pending` with reason `awaiting-main-update`; otherwise it deletes the key. The stored
`request` is rebuilt from `record`'s identity (`mainRoot`, `worktreePath`, `branch`,
`prNumber`, `prUrl`) plus the caller's `sessionIds` and opt-in snapshot, so a conflicting
observation can never resume the stored run with foreign fields. Backoff is `POLL_MS` (5 min)
doubling to `MAX_BACKOFF_MS` (60 min). `arm()` exits only when **both** maps are empty and
takes the minimum `due` over both. A learning tick calls `this.closeOut.run(entry.request)`
without `lookup()`/`prStatus`. `dispose()` clears both maps.

Scan contract:

```ts
export interface ReconcileScanDeps {
  listTasks(root: string): Promise<{
    readonly tasks: readonly {
      readonly id: string;
      readonly frontmatterValid: boolean;
      readonly status: string;
    }[];
  }>;
  listTaskLinks(root: string, taskId: string): readonly {
    readonly sessionId: string;
    readonly worktreePath?: string;
    readonly branch?: string;
  }[];
  resolveRepoId(root: string): Promise<string | null>;
  resolveMainRoot(root: string): Promise<string | null>;
  getCloseOutForTask(repoId: string, taskId: string): CloseOutRunRecord | null;
  listIncompleteRuns(repoId: string): readonly CloseOutRunRecord[];
  isOptedIn(): boolean;
  scheduleContinuation(delayMs: number): void;
  reconcile(input: TaskPrReconcileTask): Promise<TaskPrReconcileResult>;
  resumeStored(run: CloseOutRunRecord, request: TaskCloseOutRequest): Promise<CloseOutRunRecord>;
  warnLearningWait(record: CloseOutRunRecord, request: TaskCloseOutRequest): void;
  logger: { warn(message: string, meta?: unknown): void };
}

export interface ReconcileScanSummary {
  readonly scanned: number;
  readonly resumed: number;
  readonly merged: number;
  readonly skipped: Readonly<Record<string, number>>;
  readonly failed: Readonly<Record<string, number>>;
}

export function reconcileScanPass(
  deps: ReconcileScanDeps,
  root: string,
): Promise<ReconcileScanSummary>;
```

### Dependencies

Batch 2 (`listIncompleteRuns`, `CloseOutRunRecord`, `deferCloseOutStep`). Batch 5 wires the
scan.

### Requirement §§ and plan component

§1.1-§1.4, §1.7, §8.3, §8.5. Plan C2 (scan, `resolveMainRoot`, `learningWaits`), D1, D3,
review-5 blocker 2.

### Acceptance criteria

1. One throwing task does not stop the pass; its `(taskId, class)` appears in the summary
   (up to 20 pairs plus an overflow count).
2. `C:\` vs `c:\`, `/` vs `\`, and a trailing separator resolve to the same run.
3. A worktree folder as workspace root resolves `mainRoot` to the main checkout.
4. Two linked worktrees keep the first stored identity; the scan does not alternate.
5. A stored incomplete run resumes with `bypassBackoff` and **no** `prStatus` lookup.
6. A stored run whose carrier is now invalid still resumes.
7. Skips are counted by reason (`ineligible-status`, `invalid-frontmatter`,
   `no-session-link`), not logged per task.
8. Conflict handling goes through the service's warn-once set; the scan does not throw.
9. Reconciler: after a merge, `watched` is empty but `learningWaits` holds the run; a tick
   with fake timers leaves `pending`/`awaiting-main-update`, `attempts` unchanged and the
   `prStatus` call count frozen; creating the folder reaches `ok`, removes the key, and
   leaves no armed timer.
10. A run resumed by the startup scan that is still waiting registers the same key.
11. A stored run whose observation conflicted resumes on the tick with the stored identity,
    not the conflicting observation's fields.
12. `dispose()` clears both maps and the timer.
13. The detector's `resolveMainRoot` returns `null` on an unresolved identity and the
    normalised main root otherwise.

### Edge cases specific to this batch

- `mainRoot` unresolved → fall back to the normalised seen root, per D1.
- A run with all steps `ok`/`skipped` is not incomplete.
- A `cancelled` carrier is skipped by the scan and no record is created.
- A no-session row with no stored run is `no-session-link`, counted.
- A lookup failure keeps today's backoff and does not delete the watch.
- A learning wait tick must not call `prs.prStatus`, even indirectly.

### Exact focused verify commands

```bash
npx jest --config libs/backend/task-end-hook/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/task-end-hook/src/lib/close-out/task-pr-reconcile-scan.spec.ts libs/backend/task-end-hook/src/lib/close-out/task-pr-reconciler.service.spec.ts libs/backend/task-end-hook/src/lib/trigger/task-end-transition-detector.spec.ts
npx tsc --noEmit --project libs/backend/task-end-hook/tsconfig.lib.json
npx eslint libs/backend/task-end-hook/src/lib/close-out/task-pr-reconcile-scan.ts libs/backend/task-end-hook/src/lib/close-out/task-pr-reconcile-scan.spec.ts libs/backend/task-end-hook/src/lib/close-out/task-pr-reconciler.service.ts libs/backend/task-end-hook/src/lib/close-out/task-pr-reconciler.service.spec.ts libs/backend/task-end-hook/src/lib/trigger/task-end-transition-detector.ts libs/backend/task-end-hook/src/lib/trigger/task-end-transition-detector.spec.ts
```

Coordinator:

```bash
npm run verify -- --related -p @ptah-extension/task-end-hook
npm run verify -- -t lint,typecheck -p @ptah-extension/task-end-hook
```

### Required Skills

`none`.

### Recommended executor

`backend-developer` (git/gh-adjacent scheduling and store resume).

### Review-family note

`code-logic-reviewer` primary (per-task isolation, timer lifecycle, no-lookup resume);
`senior-tester` for the fake-timer learning-wait fixture; `code-style-reviewer` secondary.

**Actual tokens:** pending.

---

## Batch 5 — C2 activation wiring

**Identity / state:** `B5` / `PENDING`.
**Shape:** logic.
**Estimated weight:** ~7.5k tokens (activation 1.8k, spec 2.9k, index 0.5k, plan/read
~1.5k, +10%).

### Write set

- MODIFY `$WT\apps\ptah-electron\src\activation\task-end-hook.activation.ts`
- MODIFY `$WT\apps\ptah-electron\src\activation\task-end-hook.activation.spec.ts`
- MODIFY `$WT\libs\backend\task-end-hook\src\index.ts` (export `reconcileScanPass` and
  `ReconcileScanDeps`/`ReconcileScanSummary`)

### Read set

- `$WT\apps\ptah-electron\src\activation\task-end-hook.activation.ts:80-180`
- `$WT\apps\ptah-electron\src\activation\task-end-hook.activation.spec.ts:1-160`
- `$WT\libs\backend\task-end-hook\src\index.ts:1-60`
- `.ptah\specs\TASK_2026_2385_27d7\implementation-plan.md:977-1012, 905-918`

### Inline contract

The activation's inline `scan` closure is replaced by:

```ts
import { reconcileScanPass, type ReconcileScanDeps } from '@ptah-extension/task-end-hook';

// The scan dep carries the linked worktree and branch, which the current
// activation reads from the organization store per session.
const sessionLinks = (root: string, taskId: string) =>
  organization
    .listTaskLinks(root, [taskId])
    .map((link) => ({
      sessionId: link.sessionId,
      worktreePath: organization.getOrganization(root, link.sessionId)?.worktreePath,
      branch: organization.getOrganization(root, link.sessionId)?.branch,
    }));

const deps: ReconcileScanDeps = {
  listTasks: (root) => index.list(root),
  listTaskLinks: sessionLinks,
  resolveRepoId: (root) => hook.detector.resolveRepoId(root),
  resolveMainRoot: (root) => hook.detector.resolveMainRoot(root),
  getCloseOutForTask: (repoId, taskId) => store.getCloseOutForTask(repoId, taskId),
  listIncompleteRuns: (repoId) => store.listIncompleteRuns(repoId),
  isOptedIn: () => readOptIn(),
  scheduleContinuation: (delayMs) => schedule(root, delayMs),
  reconcile: (input) => reconciler.reconcile(input),
  resumeStored: (run, request) => closeOut.run(request),
  warnLearningWait: (record, request) => reconciler.watchLearningWait(record, request),
  logger,
};

const schedule = (root: string, delayMs = 0) => { /* existing timer */ };
```

The activation keeps its existing per-root `schedule(root, delayMs)` timer. There is no ledger
callback registration in this batch: 1a binds `requestRescan` as a no-op (batch 14), and the
activation side is unchanged beyond running the scan.

### Dependencies

Batch 4. Batch 14 uses the same `ReadOnlyGit` worktree vector; no activation callback is
involved.

### Requirement §§ and plan component

§1.4, §1.7, §8.3, §8.5. Plan C2 activation.

### Acceptance criteria

1. On startup and on every index change, the activation runs exactly one `reconcileScanPass`
   per root; no duplicate inline loop remains.
2. A disposed activation does not schedule or run a pass.
3. The summary is logged once per pass; skips are not logged per task.
4. The existing opt-in read and index-change subscription are unchanged.
5. The activation spec covers startup, index change and dispose.

### Edge cases specific to this batch

- The index can emit before the detector has a cached repo id; the scan returns early without
  a warning storm.
- A root whose `resolveMainRoot` fails still scans with the seen root.
- `schedule` must debounce like the existing activation timer; the batch reuses it, not a
  second timer.
- `hook.detector` may be disposed between a schedule and a run.

### Exact focused verify commands

```bash
npx jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/activation/task-end-hook.activation.spec.ts
npx tsc --noEmit --project apps/ptah-electron/tsconfig.app.json
npx eslint apps/ptah-electron/src/activation/task-end-hook.activation.ts apps/ptah-electron/src/activation/task-end-hook.activation.spec.ts libs/backend/task-end-hook/src/index.ts
```

Coordinator:

```bash
npm run verify -- --related -p ptah-electron,@ptah-extension/task-end-hook
npm run verify -- -t lint,typecheck -p ptah-electron,@ptah-extension/task-end-hook
```

### Required Skills

`none`.

### Recommended executor

`backend-developer` (Electron activation is main-process wiring, not UI).

### Review-family note

`code-logic-reviewer` (lifecycle and scheduling); `code-style-reviewer` (dep object shape).
`visual-reviewer` not applicable.

**Actual tokens:** pending.

---

## Batch 6 — C3 local-checkout wait and cleanup gate

**Identity / state:** `B6` / `PENDING`.
**Shape:** logic.
**Estimated weight:** ~8.2k tokens (service 2.6k, spec 3.4k, plan/read ~1.5k, +10%).

### Write set

- MODIFY `$WT\libs\backend\task-end-hook\src\lib\close-out\task-close-out.service.ts`
- MODIFY `$WT\libs\backend\task-end-hook\src\lib\close-out\task-close-out.service.spec.ts`

### Read set

- `$WT\libs\backend\task-end-hook\src\lib\close-out\task-close-out.service.ts:56-258`
- `$WT\libs\backend\task-end-hook\src\lib\close-out\task-close-out.service.spec.ts:1-140`
- `$WT\libs\backend\task-end-hook\src\lib\persistence\sqlite-task-end.store.ts:222-239` (reference)
- `.ptah\specs\TASK_2026_2385_27d7\implementation-plan.md:1044-1119, 136-140`

### Inline contract

Before the learning `step()` in `execute`:

```ts
const stored = this.store.getCloseOut(runId);
const learning = stored?.steps.find((s) => s.step === 'learning');
const wouldRun =
  learning !== undefined &&
  learning.state !== 'ok' &&
  learning.state !== 'skipped' &&
  (manual ||
    !(learning.state === 'failed' && learning.attempts >= 5) &&
    !(learning.state === 'refused' && /* existing opted-in exceptions */ false));

if (wouldRun) {
  const folder = join(mainRoot, '.ptah', 'specs', taskId);
  const present = await stat(folder).then((s) => s.isDirectory()).catch(() => false);
  if (!present) {
    this.store.deferCloseOutStep(runId, 'learning', 'awaiting-main-update');
    // do NOT call step('learning', ...)
  }
}
```

Cleanup gate, before the opt-in check in `cleanupSteps`:

```ts
const learning = this.store.getCloseOut(runId)?.steps.find((s) => s.step === 'learning');
if (learning?.state === 'pending' || learning?.state === 'running') {
  refuse worktree with { state: 'refused', reason: 'learning-pending' };
}
```

Opted-in automatic retry adds `'learning-pending'` to the `refused` set at
`task-close-out.service.ts:243-245`.

Stored identity: batch 2 makes `execute`/`cleanupSteps` read `mainRoot`, `worktreePath`,
`branch`, `prNumber`, `prUrl` from the stored record. This batch only reads the stored
`mainRoot`/`taskId` for the `stat`; it must not stat the caller's `mainRoot` when it differs.
Do not add `resume(runId, {sessionIds, optedIn, memoryRoot, ...})`; that is 1b.

### Dependencies

Batch 2 (`deferCloseOutStep`, stored record with `waits`). Batch 12's composition depends on
this wait behavior.

### Requirement §§ and plan component

§1.3, §2.2, §2.4, §2.5. Plan C3 1a (uncharged wait, `learning-pending` gate, opted-in retry),
D1 stored identity, review-5 blocker 1.

### Acceptance criteria

1. Folder absent → `deferCloseOutStep(runId, 'learning', 'awaiting-main-update')` is called;
   `startCloseOutStep` is not called for learning; `attempts` is unchanged;
   `harvestTask` is not called.
2. Folder present → the existing `step()` runs and `harvestTask(mainRoot, taskId)` is called.
3. A `stat` error (permission/ENOENT) waits, same as absent.
4. `learning` already `ok` or `skipped` is untouched; a capped `failed` step is not retried
   unless `manual`.
5. The worktree step is refused `learning-pending` while learning is `pending` or `running`,
   on both `execute` (automatic) and `cleanupCompleted` (manual).
6. Once learning is `ok`, an opted-in automatic resume retries the refused worktree step;
   a non-opted-in run does not.
7. The wait stats the stored `mainRoot`/`taskId`; a caller-supplied `mainRoot` that differs
   from the stored one cannot change the stat path.
8. The branch step keeps its existing `worktree-removal-pending` refusal.
9. `TASK_...` validation still rejects a malformed id before any `stat`.

### Edge cases specific to this batch

- `mainRoot` may be null on an old run; wait rather than stat `null`.
- The task folder may exist but be a file; treat as absent.
- Windows path joining uses `node:path.join`, not string concatenation.
- A manual `closeOut` that matches the stored identity retries learning with manual
  semantics; a conflict does not execute.
- Do not add `learning-unverifiable-copy`; that is not 1a behavior.

### Exact focused verify commands

```bash
npx jest --config libs/backend/task-end-hook/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/task-end-hook/src/lib/close-out/task-close-out.service.spec.ts
npx tsc --noEmit --project libs/backend/task-end-hook/tsconfig.lib.json
npx eslint libs/backend/task-end-hook/src/lib/close-out/task-close-out.service.ts libs/backend/task-end-hook/src/lib/close-out/task-close-out.service.spec.ts
```

Coordinator:

```bash
npm run verify -- --related -p @ptah-extension/task-end-hook
npm run verify -- -t lint,typecheck -p @ptah-extension/task-end-hook
```

### Required Skills

`none`.

### Recommended executor

`backend-developer` (close-out state machine).

### Review-family note

`code-logic-reviewer` primary (charged vs uncharged transitions, manual/automatic gate);
`senior-tester` for the folder-present/absent fixture; `code-style-reviewer` secondary.

**Actual tokens:** pending.

---

## Batch 7 — C4 completion ledger port and precedence

**Identity / state:** `B7` / `PENDING`.
**Shape:** contract.
**Estimated weight:** ~6.3k tokens (port ~0.6k, resolve ~0.6k, spec ~1.2k, tokens 1.2k,
index 1.3k, plan ~0.8k, +10%).

### Write set

- CREATE `$WT\libs\backend\skill-synthesis\src\lib\completion\task-completion-ledger.port.ts`
- CREATE `$WT\libs\backend\skill-synthesis\src\lib\completion\resolve-completion.ts`
- CREATE `$WT\libs\backend\skill-synthesis\src\lib\completion\resolve-completion.spec.ts`
- MODIFY `$WT\libs\backend\skill-synthesis\src\lib\di\tokens.ts`
- MODIFY `$WT\libs\backend\skill-synthesis\src\index.ts`

### Read set

- `$WT\libs\backend\skill-synthesis\src\lib\di\tokens.ts:60-110`
- `$WT\libs\backend\skill-synthesis\src\index.ts:1-20, 100-180`
- `$WT\libs\backend\skill-synthesis\src\lib\spec-extractor.ts:32-60`
- `.ptah\specs\TASK_2026_2385_27d7\implementation-plan.md:199-256, 1309-1337`

### Inline contract

```ts
// completion/task-completion-ledger.port.ts
export interface MergedTaskRecord {
  readonly prNumber: number;
  readonly prUrl: string;
}

export type MergedLedgerRead =
  | {
      readonly kind: 'ok';
      readonly repoKey: string;
      readonly merged: ReadonlyMap<string, MergedTaskRecord>;
      readonly repositoryRoots: readonly string[];
      readonly memoryRoot: string | null;
    }
  | {
      readonly kind: 'unavailable';
      readonly reason: 'root-unresolved' | 'timeout' | 'error';
    };

export interface TaskCompletionLedger {
  readMerged(workspaceRoot: string): Promise<MergedLedgerRead>;
  requestRescan(workspaceRoot: string): void;
}
```

```ts
// completion/resolve-completion.ts
export type LedgerState = 'ok' | 'unavailable' | 'not-bound';

export interface CompletionResolution {
  readonly completed: boolean;
  readonly source: 'close-out-store' | 'carrier' | 'pending';
  readonly note:
    | 'carrier-cancelled-but-merged'
    | 'close-out-store-unavailable'
    | null;
}

export function resolveCompletion(
  carrierStatus: TaskStatus,
  mergedRecord: MergedTaskRecord | null,
  ledgerState: LedgerState,
): CompletionResolution;
```

Precedence:

1. `mergedRecord !== null` → `completed: true`, `source: 'close-out-store'`; a `cancelled`
   carrier adds `carrier-cancelled-but-merged`.
2. No merged record and carrier `done`/`cancelled` → `completed: true`,
   `source: 'carrier'`.
3. Ledger `unavailable`/`not-bound` and carrier not finished → `completed: false`,
   `source: 'pending'`, note `close-out-store-unavailable`.
4. Otherwise `completed: false`, `source: 'pending'`, note `null`.

Token:

```ts
TASK_COMPLETION_LEDGER: Symbol.for('PtahTaskCompletionLedger')
```

The `src/index.ts` barrel exports the port types and `resolveCompletion`.

### Dependencies

None. Batch 12 consumes it; batch 14 binds it.

### Requirement §§ and plan component

§3.1-§3.5. Plan C4 port and `resolveCompletion`, D2, C8 1a scope.

### Acceptance criteria

1. A merged record wins over `in_review`, `in_progress`, `done` and `cancelled`.
2. `cancelled` + merged returns `carrier-cancelled-but-merged`.
3. No merged record + `done`/`cancelled` keeps today's completion.
4. No merged record + `in_review`/`in_progress`/absent ledger is pending with
   `close-out-store-unavailable` only when the ledger is unavailable/not-bound.
5. An empty `ok` ledger is `ok`, not unavailable.
6. The port declares only `readMerged` and `requestRescan`.
7. The token is registered in `SKILL_SYNTHESIS_TOKENS` and exported.
8. No `task-end-hook` import is added to skill-synthesis.

### Edge cases specific to this batch

- `not-bound` is a state the harvester supplies when the optional injection is absent.
- `root-unresolved` is not `not-found`; it is an unavailable ledger.
- A merged record's `prUrl` is not re-validated here; the adapter owns that.
- `TaskStatus` includes `blocked`; it is not finished.

### Exact focused verify commands

```bash
npx jest --config libs/backend/skill-synthesis/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/skill-synthesis/src/lib/completion/resolve-completion.spec.ts
npx tsc --noEmit --project libs/backend/skill-synthesis/tsconfig.lib.json
npx eslint libs/backend/skill-synthesis/src/lib/completion/task-completion-ledger.port.ts libs/backend/skill-synthesis/src/lib/completion/resolve-completion.ts libs/backend/skill-synthesis/src/lib/completion/resolve-completion.spec.ts libs/backend/skill-synthesis/src/lib/di/tokens.ts libs/backend/skill-synthesis/src/index.ts
```

Coordinator:

```bash
npm run verify -- --related -p @ptah-extension/skill-synthesis
npm run verify -- -t lint,typecheck -p @ptah-extension/skill-synthesis
```

### Required Skills

`none`.

### Recommended executor

`backend-developer` (port and pure precedence function).

### Review-family note

`code-logic-reviewer` (precedence table); `code-style-reviewer` (port/token/barrel).

**Actual tokens:** pending.

---

## Batch 8 — Lane task-kind/phase mapping and barrel exports

**Identity / state:** `B8` / `PENDING`.
**Shape:** contract.
**Estimated weight:** ~2.5k tokens (mapping 0.7k, spec 0.5k, index 0.7k, plan ~0.4k, +10%).

### Write set

- MODIFY `$WT\libs\backend\lane-outcomes\src\lib\task-kind-mapping.ts`
- MODIFY `$WT\libs\backend\lane-outcomes\src\lib\task-kind-mapping.spec.ts`
- MODIFY `$WT\libs\backend\lane-outcomes\src\index.ts`

### Read set

- `$WT\libs\backend\lane-outcomes\src\lib\task-kind-mapping.ts:1-80`
- `$WT\libs\backend\lane-outcomes\src\index.ts:50-60`
- `$WT\libs\shared\src\lib\types\lane-outcome.types.ts:27-42`
- `$WT\libs\shared\src\lib\types\phase-contract.types.ts:5-20`
- `.ptah\specs\TASK_2026_2385_27d7\implementation-plan.md:1194-1206, 1174`

### Inline contract

```ts
export function phaseKindForTaskKind(
  taskKind: OutcomeTaskKind | null,
): PhaseKind | null {
  if (taskKind === null) return null;
  return PHASE_KINDS.find((kind) => kind === taskKind) ?? null;
}
```

`src/index.ts` exports both:

```ts
export { resolveTaskKind, taskKindForRole, phaseKindForTaskKind } from './lib/task-kind-mapping';
```

### Dependencies

None. Batches 11 and 13 consume it.

### Requirement §§ and plan component

§5.1, §5.2 (phase part), and the C4 role-admission prerequisite. Plan C5, C4 verified
contracts, review-5 note on the missing `taskKindForRole` export.

### Acceptance criteria

1. `taskKindForRole` is exported from the lane-outcomes barrel.
2. `phaseKindForTaskKind` returns the same phase kind for every `OutcomeTaskKind` and `null`
   for `null`.
3. `resolveTaskKind` behavior is unchanged.
4. The spec covers `plan|implement|review|research|tests|docs` and `null`.
5. No new dependency edge is added.

### Edge cases specific to this batch

- `OutcomeTaskKind` is a subset of `PhaseKind`; the function still returns `null` rather
  than casting if a future member is missing.
- Role strings are trimmed/lower-cased only in `taskKindForRole`, not here.
- A phase kind is not a task kind; do not accept `PhaseKind` as input.

### Exact focused verify commands

```bash
npx jest --config libs/backend/lane-outcomes/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/lane-outcomes/src/lib/task-kind-mapping.spec.ts
npx tsc --noEmit --project libs/backend/lane-outcomes/tsconfig.lib.json
npx eslint libs/backend/lane-outcomes/src/lib/task-kind-mapping.ts libs/backend/lane-outcomes/src/lib/task-kind-mapping.spec.ts libs/backend/lane-outcomes/src/index.ts
```

Coordinator:

```bash
npm run verify -- --related -p @ptah-extension/lane-outcomes
npm run verify -- -t lint,typecheck -p @ptah-extension/lane-outcomes
```

### Required Skills

`none`.

### Recommended executor

`backend-developer`.

### Review-family note

`code-style-reviewer` primary (barrel and pure mapping); `code-logic-reviewer` secondary.

**Actual tokens:** pending.

---

## Batch 9 — C4 repository-root matcher and event attribution

**Identity / state:** `B9` / `PENDING`.
**Shape:** logic.
**Estimated weight:** ~9k tokens (matcher ~0.8k, spec ~1.6k, invocation store 3k, spec
2.2k, plan ~0.7k, +10%).

### Write set

- CREATE `$WT\libs\backend\skill-synthesis\src\lib\attribution\repository-root-matcher.ts`
- CREATE `$WT\libs\backend\skill-synthesis\src\lib\attribution\repository-root-matcher.spec.ts`
- MODIFY `$WT\libs\backend\skill-synthesis\src\lib\skill-invocation-event.store.ts`
- MODIFY `$WT\libs\backend\skill-synthesis\src\lib\skill-invocation-event.store.spec.ts`

### Read set

- `$WT\libs\backend\skill-synthesis\src\lib\skill-invocation-event.store.ts:180-240`
- `$WT\libs\backend\skill-synthesis\src\lib\skill-task-grade.store.ts:211-264` (call site)
- `$WT\libs\backend\skill-synthesis\src\lib\skill-task-grade.store.ts:95-105`
- `.ptah\specs\TASK_2026_2385_27d7\implementation-plan.md:1148-1186, 224-226`

### Inline contract

```ts
export interface RepositoryRootMatcherOptions {
  readonly realpath?: (path: string) => string;
  /** True when `directory` is itself a git repository root (has `.git`). */
  readonly isRepositoryRoot?: (directory: string) => boolean;
}

export class RepositoryRootMatcher {
  constructor(
    private readonly roots: readonly string[],
    private readonly options?: RepositoryRootMatcherOptions,
  ) {}

  /** The known root that owns `candidate`, or null. */
  match(candidate: string): string | null;
}
```

Rules:

- Normalise and `realpath` both sides; compare case-insensitively on win32.
- A candidate matches a root when it equals the root or is under it.
- Among matching roots choose the longest (most specific).
- Walk the candidate's ancestors up to the matched root; if any ancestor below the root has
  its own `.git`, the candidate is a foreign repository and matches `null`.
- A root with its own `.git` is valid; the check is for nested repositories.

`reconcileTaskEvents` gains:

```ts
reconcileTaskEvents(input: {
  taskId: string;
  workspaceRoot: string;
  repositoryRoots?: readonly string[];
  succeeded: boolean;
  verdictSource: string;
  reconciledAt: number;
}): number;
```

When `repositoryRoots` is omitted, the matcher is `[workspaceRoot]` (today's behavior).

### Dependencies

None. Batch 11 consumes the matcher for `findAttributions`.

### Requirement §§ and plan component

§3.10, §3.11, §4.3. Plan C4 `RepositoryRootMatcher`, D2 repository roots, review-5
attribution note.

### Acceptance criteria

1. A same-repo external worktree path is included.
2. A nested foreign repository inside a known root is excluded.
3. Case/separator variants match.
4. Event reconciliation uses the matcher for its `workspace_root` filter; events outside all
   roots are not flipped.
5. The single-root fallback preserves today's event behavior.
6. A path reused by a foreign repository is not attributed to this task.

### Edge cases specific to this batch

- A root that does not exist still matches its own literal path; `realpath` failure falls
  back to the normalised literal.
- A candidate equal to a nested foreign repo root must not match the parent.
- A trailing separator on either side is ignored.
- UNC/Windows drive roots are compared case-insensitively only on win32.
- The matcher is pure and synchronous; no git call.

### Exact focused verify commands

```bash
npx jest --config libs/backend/skill-synthesis/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/skill-synthesis/src/lib/attribution/repository-root-matcher.spec.ts libs/backend/skill-synthesis/src/lib/skill-invocation-event.store.spec.ts
npx tsc --noEmit --project libs/backend/skill-synthesis/tsconfig.lib.json
npx eslint libs/backend/skill-synthesis/src/lib/attribution/repository-root-matcher.ts libs/backend/skill-synthesis/src/lib/attribution/repository-root-matcher.spec.ts libs/backend/skill-synthesis/src/lib/skill-invocation-event.store.ts libs/backend/skill-synthesis/src/lib/skill-invocation-event.store.spec.ts
```

Coordinator:

```bash
npm run verify -- --related -p @ptah-extension/skill-synthesis
npm run verify -- -t lint,typecheck -p @ptah-extension/skill-synthesis
```

### Required Skills

`none`.

### Recommended executor

`backend-developer` (path semantics and SQLite event reconciliation).

### Review-family note

`code-logic-reviewer` primary (containment/foreign-repo logic); `senior-tester` for the
Windows/path fixtures; `code-style-reviewer` secondary.

**Actual tokens:** pending.

---

## Batch 10 — C4 verdict parsing and review chronology

**Identity / state:** `B10` / `PENDING`.
**Shape:** logic + test.
**Estimated weight:** ~12k tokens (extractor 4.3k, spec 4.7k, plan/corpus ~2k, +10%).

### Write set

- MODIFY `$WT\libs\backend\skill-synthesis\src\lib\spec-extractor.ts`
- MODIFY `$WT\libs\backend\skill-synthesis\src\lib\spec-extractor.spec.ts`

### Read set

- `$WT\libs\backend\skill-synthesis\src\lib\spec-extractor.ts:30-190, 273-354`
- `$WT\libs\backend\skill-synthesis\src\lib\spec-extractor.spec.ts:1-120` (style)
- `.ptah\specs\TASK_2026_2385_27d7\implementation-plan.md:461-546, 1155-1157, 1179`
- `.ptah\specs\TASK_2026_2385_27d7\review-corpus-survey.md` (10 recommended fixtures)

### Inline contract

```ts
export type ReviewVerdict = 'approve' | 'reject' | 'revise' | null;

/** Parse one review body. Unknown shapes return null, never a guess. */
export function parseVerdict(text: string): ReviewVerdict;

/** Chain-ranked, suffix-aware; no mtime. */
export function taskVerdict(
  reviews: readonly SpecReviewVerdict[],
): 'succeeded' | 'failed' | null;
```

Rules:

- `approve`/`APPROVED`/`pass` → `approve`; `reject`/`REJECTED`/`fail` → `reject`;
  `revise`/`REVISE`/`request changes` → `revise`; anything else → `null`.
- A review file name's chain suffix (`judge-round-*`, `review-N`) ranks later than an
  unsuffixed file; never use `mtime`.
- Planning-document reviews (`plan-review`, design docs) are excluded from the work verdict.
- Equal-latest `approve` + `revise` is `conflicting-verdicts`, not a grade.
- A later approval in the same chain wins; a later rejection wins; otherwise the chain's
  last verdict.
- `extractSpec.completed` becomes carrier-complete only; the harvester owns the ledger
  decision (batch 12).

The existing `taskVerdict` (`spec-extractor.ts:176-186`) orders reviews by `modifiedAt`
(`lstat` mtime). This batch replaces that ordering with chain rank. Keep `modifiedAt` on
`SpecReviewVerdict` for diagnostics and for the extractor's existing record shape, but do not
consult it to decide a verdict.

### Dependencies

None. Batch 12 consumes the extractor.

### Requirement §§ and plan component

§4.1, §4.2, §4.5. Plan C4 verdict/selection rule, D5, review-corpus-survey fixtures.

### Acceptance criteria

1. The 10 recommended survey fixtures pass (synthetic JSON, emoji, runId, no verdict,
   ambiguous suffix).
2. A file with no recognizable verdict returns `null` and is counted, not graded.
3. The 203 formerly unselected shapes are selected; fix reports are excluded.
4. Chronology is chain-ranked and independent of file mtime.
5. Equal-latest `approve` + `revise` is `conflicting-verdicts`.
6. Planning-document reviews do not decide the work verdict.
7. A legacy fallback still yields today's verdict when no chain marker exists.
8. Snapshot and disk reads are not added here; the function stays pure.

### Edge cases specific to this batch

- A `judge-round-*` file is never the deciding file when a final review exists.
- A tie between two chains with different verdicts is conflicting.
- A review with a verdict in prose but no header is still parsed if the grammar matches.
- A `reject` in a superseded round does not override a later approval.
- Empty/oversized files remain diagnostics, not verdicts.

### Exact focused verify commands

```bash
npx jest --config libs/backend/skill-synthesis/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/skill-synthesis/src/lib/spec-extractor.spec.ts
npx tsc --noEmit --project libs/backend/skill-synthesis/tsconfig.lib.json
npx eslint libs/backend/skill-synthesis/src/lib/spec-extractor.ts libs/backend/skill-synthesis/src/lib/spec-extractor.spec.ts
```

Coordinator:

```bash
npm run verify -- --related -p @ptah-extension/skill-synthesis
npm run verify -- -t lint,typecheck -p @ptah-extension/skill-synthesis
```

### Required Skills

`none`.

### Recommended executor

`backend-developer` (text parsing with corpus fixtures).

### Review-family note

`senior-tester` primary (corpus fixtures); `code-logic-reviewer` for chronology/conflict
rules; `code-style-reviewer` secondary.

**Actual tokens:** pending.

---

## Batch 11 — C4 role admission and CLI executor grades

**Identity / state:** `B11` / `PENDING`.
**Shape:** logic.
**Estimated weight:** ~13.7k tokens (grade store 4.8k, spec 6.7k, plan/reads ~1.2k, +10%).

### Write set

- MODIFY `$WT\libs\backend\skill-synthesis\src\lib\skill-task-grade.store.ts`
- MODIFY `$WT\libs\backend\skill-synthesis\src\lib\skill-task-grade.store.spec.ts`

### Read set

- `$WT\libs\backend\skill-synthesis\src\lib\skill-task-grade.store.ts:95-340`
- `$WT\libs\backend\skill-synthesis\src\lib\skill-task-grade.store.spec.ts:1-120` (style)
- `$WT\libs\backend\lane-outcomes\src\lib\task-kind-mapping.ts:16-78`
- `.ptah\specs\TASK_2026_2385_27d7\implementation-plan.md:1148-1186`

### Inline contract

```ts
findAttributions(
  taskId: string,
  workspaceRoot: string,
  repositoryRoots?: readonly string[],
): GradeAttribution[];

writeGrades(
  taskId: string,
  workspaceRoot: string,
  grades: readonly SkillTaskGrade[],
  repositoryRoots?: readonly string[],
): number;
```

Role admission:

```ts
const registeredAgents = new Set(
  this.db.prepare(`SELECT slug FROM skill_registry WHERE kind = 'agent'`).all()
    .map((row) => row.slug),
);
const admitted = (role: string): boolean =>
  registeredAgents.has(role) || taskKindForRole(role) !== null;
```

The lane-row query keeps `executor_kind = 'subagent'` for role rows but drops the SQL
`EXISTS skill_registry` clause; admission is the code predicate above. CLI role grades
include `executor_kind IN ('cli', 'ptah-cli')` with the same admission. A role grade stores
the real `executor_kind` and `phase_kind` (null when the row has none, reason `no-phase`).

The matcher filters `workspace_root` for both event and lane rows; when
`repositoryRoots` is omitted, use `[workspaceRoot]`.

### Dependencies

Batch 8 (`taskKindForRole` barrel export) and batch 9 (matcher). Batch 12 consumes the
grades.

### Requirement §§ and plan component

§4.3, §4.4, §5.1, §5.2. Plan C4 role admission, CLI grades, `executor_kind`; review-5 note.

### Acceptance criteria

1. A repository-root row is included; a foreign repo is excluded; a cross-repo key
   collision is refused and counted.
2. An unregistered real role (e.g. `backend-developer`) is graded through
   `taskKindForRole`; `general-purpose`, `Explore` and `unknown` are not.
3. A CLI/ptah-cli role row is graded with its real `executor_kind`.
4. A row with no phase gets `phase_kind = NULL` and the `no-phase` reason.
5. A role that is both registered and task-kind mapped produces one row, not two.
6. Omitting `repositoryRoots` preserves today's single-root behavior.
7. `attributionFingerprint` includes the new rows deterministically.
8. No duplicate grade rows are written for the same `(kind, slug, attributionKey)`.

### Edge cases specific to this batch

- A role string with mixed case is normalized by `taskKindForRole`, but `skill_registry.slug`
  is matched exactly; keep the existing exact registry semantics.
- A CLI row with a null `subagent_session_id` still grades through its run.
- A nested foreign repo's lane rows are excluded by the matcher, not by task id.
- `phase_kind` may be present for a non-phase subject; it is stored but not counted twice.
- An empty `skill_registry` table must not crash.

### Exact focused verify commands

```bash
npx jest --config libs/backend/skill-synthesis/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/skill-synthesis/src/lib/skill-task-grade.store.spec.ts
npx tsc --noEmit --project libs/backend/skill-synthesis/tsconfig.lib.json
npx eslint libs/backend/skill-synthesis/src/lib/skill-task-grade.store.ts libs/backend/skill-synthesis/src/lib/skill-task-grade.store.spec.ts
```

Coordinator:

```bash
npm run verify -- --related -p @ptah-extension/skill-synthesis
npm run verify -- -t lint,typecheck -p @ptah-extension/skill-synthesis
```

### Required Skills

`none`.

### Recommended executor

`backend-developer` (SQLite attribution and grading).

### Review-family note

`code-logic-reviewer` primary (admission and dedupe); `senior-tester` for cross-repo/CLI
fixtures; `code-style-reviewer` secondary.

**Actual tokens:** pending.

---

## Batch 12 — C4 harvester completion, fallback, and strict match

**Identity / state:** `B12` / `PENDING`.
**Shape:** logic.
**Estimated weight:** ~23.5k tokens (harvester 6.6k, spec 13.3k, plan/reads ~1.5k, +10%).
The spec is large; the lane must edit targeted sections only.

### Write set

- MODIFY `$WT\libs\backend\skill-synthesis\src\lib\spec-harvester.service.ts`
- MODIFY `$WT\libs\backend\skill-synthesis\src\lib\spec-harvester.service.spec.ts`

### Read set

- `$WT\libs\backend\skill-synthesis\src\lib\spec-harvester.service.ts:154-320, 560-620`
- `$WT\libs\backend\skill-synthesis\src\lib\spec-extractor.ts:101-189` (verdict helpers)
- `$WT\libs\backend\skill-synthesis\src\lib\skill-task-grade.store.ts:174-264`
- `.ptah\specs\TASK_2026_2385_27d7\implementation-plan.md:1148-1186, 199-256`

### Inline contract

```ts
@inject(SKILL_SYNTHESIS_TOKENS.TASK_COMPLETION_LEDGER, { isOptional: true })
private readonly ledger?: TaskCompletionLedger;

async harvest(workspaceRoot?: string, options?: HarvestOptions): Promise<HarvestResult>;
async harvestTask(workspaceRoot: string, taskId: string): Promise<TaskHarvestResult>;
```

Per `harvest()` call:

```ts
const read = this.ledger
  ? await this.ledger.readMerged(workspaceRoot)   // bound to 5 s by the adapter
  : null;
const ledgerState: LedgerState = !this.ledger
  ? 'not-bound'
  : read?.kind === 'ok'
    ? 'ok'
    : 'unavailable';
const merged = read?.kind === 'ok' ? read.merged : new Map();
const repositoryRoots = read?.kind === 'ok' ? read.repositoryRoots : undefined;
```

For each spec:

```ts
const resolution = resolveCompletion(spec.taskStatus, merged.get(spec.taskId) ?? null, ledgerState);
if (!resolution.completed) { pending++; continue; }
```

The same precedence replaces the `if (!spec.completed) return not-completed` gate in
`harvestTask` (`spec-harvester.service.ts:235`) and the `!spec.completed` skip in `harvest`
(`:184`). `spec.completed` is carrier-complete only and never decides a store-backed task.
`harvestTask` reads the ledger once for its one task, and `already-harvested` from the
existing marker is unchanged.

Then:
- `writeGrades(...)` receives `repositoryRoots` for the matcher.
- `reconcileTaskEvents` receives `repositoryRoots` (batch 9's optional parameter).
- `harvestCompletedSpec` keeps the existing `.harvested.json` replay guard; the
  `already-harvested` early return performs **no** grade write.
- `carrier-cancelled-but-merged` is recorded as a reason; the grade is still written.
- `close-out-store-unavailable` is recorded once per call, not per task.
- Counter fields: `completedFromStore`, `storeAvailable`, `unrecoverable`, `reasons`.
- The strict CLI verdict match (D5 §5.3): an attribution's verdict uses only a review whose
  `runId` equals the attribution's `runId`; when `runId` is null, require exactly one
  sibling session match; otherwise no verdict.
- §4.6 (Skill telemetry) is not part of this batch.

### Dependencies

Batch 7 (port), batch 10 (verdict/extractor), batch 11 (grades/matcher). Batch 14's
composition fixture uses the real service.

### Requirement §§ and plan component

§3.1-§3.11, §4.7 (existing marker), §5.3 (strict match), §8.5. Plan C4 harvester, D2, D5,
and the existing `.harvested.json` replay guard.

### Acceptance criteria

1. A merged store record marks the task completed for every carrier status; `cancelled`
   adds `carrier-cancelled-but-merged`.
2. No merged record + carrier `done`/`cancelled` keeps today's behavior; `cancelled` keeps
   the `failed` task verdict.
3. No merged record + `in_review`/`in_progress`/open/closed-unmerged stays pending and
   writes nothing.
4. `harvestTask` with an `in_progress` carrier and a merged record writes grades; the same
   task without a merged record still returns `not-completed` and writes nothing.
5. The ledger is read once per `harvest()`; an empty `ok` ledger reports
   `storeAvailable:true, completedFromStore:0`.
6. An unavailable/not-bound ledger uses the carrier fallback and reports
   `close-out-store-unavailable` once.
7. `task.md` is byte-identical after a harvest.
8. The same-repo external worktree is attributed; a nested foreign repo is excluded, for
   events and lane rows.
9. `already-harvested` returns before any grade write and reports the count.
10. Strict CLI match: a review is used only by exact run id, or by a unique sibling session
    when the run id is absent; ambiguous matches yield no verdict.
11. The 10 corpus verdicts and the synthetic cases from batch 10 still pass end to end.
12. No `readVerifiedSpec`, snapshot or checkpoint path is added.

### Edge cases specific to this batch

- `ledger.readMerged` throwing is `unavailable`, not a crash; the carrier fallback applies.
- A merged record with a null `prUrl` is a contract violation; fail the spec, do not grade.
- A task with `carrier-cancelled-but-merged` is completed but still gets the `failed`
  verdict when the carrier is cancelled and no approval exists.
- A store-backed task with a missing local folder is handled by batch 6's wait; the
  harvester is not called.
- A replay finds nothing new and reports `already-harvested`, not an error.
- `reconciled_at` idempotency is unchanged.

### Exact focused verify commands

```bash
npx jest --config libs/backend/skill-synthesis/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/skill-synthesis/src/lib/spec-harvester.service.spec.ts
npx tsc --noEmit --project libs/backend/skill-synthesis/tsconfig.lib.json
npx eslint libs/backend/skill-synthesis/src/lib/spec-harvester.service.ts libs/backend/skill-synthesis/src/lib/spec-harvester.service.spec.ts
```

Coordinator:

```bash
npm run verify -- --related -p @ptah-extension/skill-synthesis
npm run verify -- -t lint,typecheck -p @ptah-extension/skill-synthesis
```

### Required Skills

`none`.

### Recommended executor

`backend-developer` (harvester orchestration and ledger precedence).

### Review-family note

`code-logic-reviewer` primary (precedence, replay guard, strict match);
`senior-tester` for the entry-point/carrier matrix; `code-style-reviewer` secondary.

**Actual tokens:** pending.

---

## Batch 13 — C5 CLI phase derivation

**Identity / state:** `B13` / `PENDING`.
**Shape:** logic.
**Estimated weight:** ~5.5k tokens (outcome 2.7k, spec 2.7k, plan ~0.4k, +10%).

### Write set

- MODIFY `$WT\libs\backend\cli-agent-runtime\src\lib\cli-agents\lane-completion-outcome.ts`
- MODIFY `$WT\libs\backend\cli-agent-runtime\src\lib\cli-agents\lane-completion-outcome.spec.ts`

### Read set

- `$WT\libs\backend\cli-agent-runtime\src\lib\cli-agents\lane-completion-outcome.ts:1-125, 190-210`
- `$WT\libs\backend\cli-agent-runtime\src\lib\cli-agents\lane-completion-result.ts:1-40`
- `$WT\libs\backend\lane-outcomes\src\lib\task-kind-mapping.ts:47-78`
- `.ptah\specs\TASK_2026_2385_27d7\implementation-plan.md:1194-1206`

### Inline contract

```ts
import { phaseKindForTaskKind } from '@ptah-extension/lane-outcomes';

const phaseKind =
  phaseKindFromAgentInfo(info) ?? phaseKindForTaskKind(info.taskKind ?? null);
```

The derived `phaseKind` is passed to `recorder.recordLaneCompletion` in both the row and the
fallback path (`lane-completion-outcome.ts:68-120, 196-201`). The recorder already persists
it; no recorder edit in this batch.

### Dependencies

Batch 8 (`phaseKindForTaskKind` barrel export).

### Requirement §§ and plan component

§5.1, §5.2 (phase part only). Plan C5 phase part, review-5 note.

### Acceptance criteria

1. A row with no agent-info phase but a known task kind stores the mapped phase.
2. An agent-info phase wins over the task-kind fallback.
3. A null/unknown task kind and no agent-info phase stores `null`.
4. Both the primary row and the fallback path derive the same phase.
5. No `declaredSkills` field, column, or producer is added.
6. The existing completion/verdict/failure fields are unchanged.

### Edge cases specific to this batch

- `info.taskKind` may be an `OutcomeTaskKind`; `phaseKindForTaskKind` accepts null.
- A `stopped` verdict still maps to `failed` as before.
- A CLI row with no run id still records the phase.
- Do not add a `recordLaneCompletion` signature change; only the input value changes.

### Exact focused verify commands

```bash
npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-outcome.spec.ts
npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.lib.json
npx eslint libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-outcome.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-outcome.spec.ts
```

Coordinator:

```bash
npm run verify -- --related -p @ptah-extension/cli-agent-runtime
npm run verify -- -t lint,typecheck -p @ptah-extension/cli-agent-runtime
```

### Required Skills

`none`.

### Recommended executor

`backend-developer`.

### Review-family note

`code-logic-reviewer` (precedence of agent-info vs task-kind); `code-style-reviewer`
secondary.

**Actual tokens:** pending.

---

## Batch 14 — C8 Electron ledger binding and composition fixture

**Identity / state:** `B14` / `PENDING`.
**Shape:** contract + test.
**Estimated weight:** ~17k tokens (composition ~4.4k, specs ~5.6k, new fixture ~3k,
expected-resolvable ~3.4k, barrel/store vector reads ~1.5k, +10%).

### Write set

- MODIFY `$WT\apps\ptah-electron\src\di\task-end-hook-composition.ts`
- MODIFY `$WT\apps\ptah-electron\src\di\task-end-hook-composition.spec.ts`
- CREATE `$WT\apps\ptah-electron\src\di\task-end-hook-composition.integration.spec.ts`
- MODIFY `$WT\apps\ptah-electron\src\di\expected-resolvable.ts`
- MODIFY `$WT\libs\backend\task-end-hook\src\index.ts` (export `READ_ONLY_GIT_VECTORS` beside
  `ReadOnlyGit`; no other barrel change)

### Read set

- `$WT\apps\ptah-electron\src\di\task-end-hook-composition.ts:189-255, 480-537`
- `$WT\apps\ptah-electron\src\di\task-end-hook-composition.spec.ts:80-200`
- `$WT\apps\ptah-electron\src\di\expected-resolvable.ts:160-175`
- `$WT\apps\ptah-electron\src\di\container.smoke.spec.ts:1735-1748`
- `$WT\libs\backend\task-end-hook\src\index.ts:54-63`
- `$WT\libs\backend\task-end-hook\src\lib\ports\read-only-git.ts:176-219`
- `$WT\libs\backend\task-end-hook\src\lib\persistence\task-end-store.interface.ts:143-180`
- `$WT\libs\backend\platform-core\src\interfaces\workspace-provider.interface.ts:9-24`
- `$WT\libs\backend\skill-synthesis\src\lib\completion\task-completion-ledger.port.ts` (batch 7 output)
- `.ptah\specs\TASK_2026_2385_27d7\implementation-plan.md:1309-1337, 1471`

### Inline contract

```ts
// apps/ptah-electron/src/di/task-end-hook-composition.ts
import {
  READ_ONLY_GIT_VECTORS,
  ReadOnlyGit,
  TASK_END_TOKENS,
  type GitReadRunner,
  type ITaskCloseOutStore,
  type TaskEndTransitionDetector,
} from '@ptah-extension/task-end-hook';
import { normalizeWorkspaceRoot, parseWorktreeList } from '@ptah-extension/shared';
import type {
  MergedLedgerRead,
  MergedTaskRecord,
  TaskCompletionLedger,
} from '@ptah-extension/skill-synthesis';

const READ_MERGED_TIMEOUT_MS = 5_000;
const WORKTREE_LIST_MAX_BYTES = 4 * 1024 * 1024;

function createCompletionLedger(c: DependencyContainer): TaskCompletionLedger {
  const store = () =>
    requireEngine<ITaskCloseOutStore>(c, TASK_END_TOKENS.STORE, 'task-end store');
  const detector = () =>
    requireEngine<TaskEndTransitionDetector>(c, TASK_END_TOKENS.DETECTOR, 'task-end detector');
  const workspace = () =>
    c.resolve<IWorkspaceProvider>(PLATFORM_TOKENS.WORKSPACE_PROVIDER);
  const git = () =>
    new ReadOnlyGit(c.resolve<GitReadRunner>(TASK_END_TOKENS.GIT_READ_RUNNER));

  return {
    async readMerged(workspaceRoot): Promise<MergedLedgerRead> {
      const work = (async (): Promise<MergedLedgerRead> => {
        try {
          if (
            !c.isRegistered(TASK_END_TOKENS.STORE, true) ||
            !c.isRegistered(TASK_END_TOKENS.DETECTOR, true)
          ) {
            return { kind: 'unavailable', reason: 'root-unresolved' };
          }
          const repoId =
            detector().cachedRepoId(workspaceRoot) ??
            (await detector().resolveRepoId(workspaceRoot));
          if (!repoId) return { kind: 'unavailable', reason: 'root-unresolved' };

          const mainRoot = normalizeWorkspaceRoot(
            (await detector().resolveMainRoot(workspaceRoot)) ?? workspaceRoot,
          );
          const roots = new Set<string>([mainRoot, workspaceRoot]);
          try {
            const listed = await git().run(
              READ_ONLY_GIT_VECTORS.worktreeList(),
              workspaceRoot,
              { timeoutMs: READ_MERGED_TIMEOUT_MS, maxOutputBytes: WORKTREE_LIST_MAX_BYTES },
            );
            if (listed.exitCode === 0) {
              for (const entry of parseWorktreeList(listed.stdout)) roots.add(entry.path);
            }
          } catch {
            // Degrade to the main root + stored run worktree paths.
          }

          const merged = new Map<string, MergedTaskRecord>();
          for (const taskId of store().mergedTaskIds(repoId)) {
            const run = store().getCloseOutForTask(repoId, taskId);
            if (!run) continue;
            merged.set(taskId, { prNumber: run.prNumber, prUrl: run.prUrl });
            roots.add(run.worktreePath);
          }

          const memoryRoot =
            workspace()
              .getWorkspaceFolders()
              .find((folder) => normalizeWorkspaceRoot(folder) === mainRoot) ?? null;

          return { kind: 'ok', repoKey: repoId, merged, repositoryRoots: [...roots], memoryRoot };
        } catch {
          return { kind: 'unavailable', reason: 'error' };
        }
      })();

      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<MergedLedgerRead>((resolve) => {
        timer = setTimeout(
          () => resolve({ kind: 'unavailable', reason: 'timeout' }),
          READ_MERGED_TIMEOUT_MS,
        );
        timer.unref?.();
      });
      try {
        return await Promise.race([work, timeout]);
      } finally {
        if (timer !== undefined) clearTimeout(timer);
      }
    },
    requestRescan(_workspaceRoot: string): void {
      // 1a: the port method is bound; scheduling is not part of this PR.
    },
  };
}
```

The adapter is registered as:

```ts
container.register<TaskCompletionLedger>(
  SKILL_SYNTHESIS_TOKENS.TASK_COMPLETION_LEDGER,
  { useValue: createCompletionLedger(container) },
);
```

`expected-resolvable.ts` appends a tuple to `EXPECTED_TASK_END_TOKENS` (the list is
`readonly [name, token]` pairs and `container.smoke.spec.ts` iterates `[, token]`):

```ts
['TASK_COMPLETION_LEDGER', SKILL_SYNTHESIS_TOKENS.TASK_COMPLETION_LEDGER] as const,
```

Composition fixture (integration spec): a requeued `failed/no-carrier` run whose folder is
in the local main checkout reaches learning `ok` with positive grades through the real
`SpecHarvesterService` and `SkillTaskGradeStore`; a run whose folder is absent stays
`pending`/`awaiting-main-update`, attempts unchanged, and resumes on the next scan or a
`learningWaits` tick with no PR lookup.

### Dependencies

Batch 2 (store contract), batch 4 (`resolveMainRoot`, `reconcileScanPass`), batch 6 (wait
behavior), batch 7 (port types), batch 12 (real harvester). Batch 5 is not needed for
behavior (1a binds `requestRescan` as a no-op), but it is ordered before this batch because
both edit `libs/backend/task-end-hook/src/index.ts`.

### Requirement §§ and plan component

§8.5, §2.2, §2.4, §3.1-§3.5 (via the fixture), §8.2 (status surface already built in
batch 3). Plan C8 1a, D2, D12 (`requestRescan` bound only).

### Acceptance criteria

1. `readMerged` maps the repo's merged task ids to `{prNumber, prUrl}` and returns
   `repositoryRoots` = main root + `git worktree list` entries + stored run worktree paths.
2. Missing store/detector engine → `unavailable/root-unresolved`; no repo id →
   `root-unresolved`; unexpected throw → `error`; 5 s elapsed → `timeout`.
3. An empty merged set is `ok`, not `unavailable`.
4. `memoryRoot` is the first open workspace folder whose normalised form equals the main
   root, else `null`.
5. `requestRescan` is bound, returns `void`, schedules nothing and never throws.
6. `TASK_COMPLETION_LEDGER` is resolvable and `container.smoke.spec.ts` still passes
   without editing the smoke spec.
7. The composition fixture proves the real grades path and the `awaiting-main-update`
   path, with attempts unchanged in the wait.
8. The fixture uses a temp DB/workspace, never the live DB.
9. `READ_ONLY_GIT_VECTORS` is exported from the task-end-hook barrel and no other export
   changes.

### Edge cases specific to this batch

- A `git worktree list` failure degrades to the main root + stored paths; it does not fail
  the read.
- A store with `mergedTaskIds` but a deleted run is skipped, not fatal.
- The 5 s timer is `unref`'d and cleared in `finally`; a late result cannot resolve twice.
- `IWorkspaceProvider` has no memory-root accessor: use `getWorkspaceFolders()` as the plan's
  A5 contract says; do not add a new port or config key.
- Several folders may normalise to the same main root; take `getWorkspaceFolders()` order.
- `requireEngine` throws `TaskEndEngineUnavailableError`; the explicit `isRegistered` guard
  maps the miss to `root-unresolved` before the generic `error` catch.
- The composition must not create a new lib dependency edge (`shared`, `platform-core` and
  `task-end-hook` are already dependencies).

### Exact focused verify commands

```bash
npx jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/di/task-end-hook-composition.spec.ts apps/ptah-electron/src/di/task-end-hook-composition.integration.spec.ts apps/ptah-electron/src/di/container.smoke.spec.ts
npx tsc --noEmit --project apps/ptah-electron/tsconfig.app.json
npx tsc --noEmit --project libs/backend/task-end-hook/tsconfig.lib.json
npx eslint apps/ptah-electron/src/di/task-end-hook-composition.ts apps/ptah-electron/src/di/task-end-hook-composition.spec.ts apps/ptah-electron/src/di/task-end-hook-composition.integration.spec.ts apps/ptah-electron/src/di/expected-resolvable.ts libs/backend/task-end-hook/src/index.ts
```

Coordinator:

```bash
npm run verify -- --related -p ptah-electron,@ptah-extension/task-end-hook
npm run verify -- -t lint,typecheck -p ptah-electron,@ptah-extension/task-end-hook
```

### Required Skills

`none`.

### Recommended executor

`backend-developer` (Electron DI and adapters).

### Review-family note

`code-logic-reviewer` primary (timeout, engine miss, roots/memoryRoot selection);
`senior-tester` for the real-grades composition fixture; `code-style-reviewer` secondary.
`visual-reviewer` not applicable (no UI in 1a).

**Actual tokens:** pending.

---

## 6. Dependency graph

```
B1 → B2
B2 → B3, B4, B6, B14
B4 → B5, B14
B5 → B14
B6 → B14
B7 → B12, B14
B8 → B11, B13
B9 → B11
B10 → B12
B11 → B12
B12 → B14
```

Read as: `B1 → B2`; `B2 → B3`, `B2 → B4 → B5`, `B2 → B6`, `B2 → B14`; `B7`, `B8`, `B9`,
`B10` are independent contracts/logic; `B8 + B9 → B11`; `B7 + B10 + B11 → B12`; `B8 → B13`;
`B4 + B6 + B7 + B12 → B14` (`B2` is already an ancestor of each). `B5 → B14` is a file-order
edge only: both edit `task-end-hook/src/index.ts`; 1a does not use a rescan callback.

## 7. Which batches may run in parallel

Parallel-safe means **file-disjoint and no shared registry** (`migrations/index.ts`, any
`src/index.ts`, `di/tokens.ts`, `expected-resolvable.ts`). Two lanes still must not edit the
same Nx project at the same time, and the coordinator serialises verification per project.

| Group | Batches | Why safe |
| - | - | - |
| P1 | `B3` + `B4` | Different projects (`vscode-lm-tools` vs `task-end-hook`); no shared registry; both depend only on `B2`. |
| P2 | `B6` + `B12` | Different projects (`task-end-hook` vs `skill-synthesis`); no shared registry; `B6` depends on `B2`, `B12` on `B7/B10/B11`. |
| P3 | `B9` + `B13` | Different projects (`skill-synthesis` vs `cli-agent-runtime`); no shared registry. |
| P4 | `B10` + `B13` | Different projects; no shared registry. |
| P5 | `B11` + `B13` | Different projects; no shared registry. |

Not parallel-safe: `B1` (migration registry), `B2` (barrel), `B3` alone is safe but shares
`B4`'s dependency, `B5` (two projects + barrel), `B7` (`tokens.ts` + barrel), `B8` (barrel),
`B14` (`expected-resolvable.ts` + `task-end-hook/src/index.ts`). `B2` and `B6` share
`task-close-out.service.spec.ts`; `B2`, `B5` and `B14` all edit `task-end-hook/src/index.ts`,
so those three are strictly ordered; `B9`, `B10`, `B11`, `B12` are all in `skill-synthesis`
and must be sequenced there.
