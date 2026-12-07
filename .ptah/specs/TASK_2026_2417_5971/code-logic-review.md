# Code-Logic Review — TASK_2026_2417_5971 (phase 0 P2, backend half)

Reviewer lane: p2-git-evidence review (kimi). Scope reviewed: P2.B1–P2.B3 and the backend/contract
half of P2.B4, exactly as delivered uncommitted on branch `feat/git-merged-evidence` in worktree
`C:\projects\PtahCode\.claude-worktrees\p2-git-evidence` (29 modified + 5 new files, 518 insertions /
48 deletions). Reviewed against `TASK_2026_2412_64ac` batches.md (Phase P2), implementation-plan.md
Components 4–6, decisions.md rows 13/25/26/36/39/44/47 and implementation-plan-review-r2.md carry-in
note 4. Plan-doc line references below are to those files.

## VERDICT: APPROVE

No Serious or Moderate findings. The implementation matches the approved plan for every in-scope
batch; all deviations are recorded in implementation-notes.md with reasons and are individually
justified. Four Minor findings and two observations below; none blocks merge. All focused checks
pass (section 3), with the one documented exception: 9 pre-existing environment-dependent failures
in `task-end-transition-detector.spec.ts` that this change cannot cause (section 5).

## 1. Findings

| # | Severity | File:line | Issue | Evidence | Fix |
|---|---|---|---|---|---|
| 1 | Minor | `libs/backend/task-specs/src/lib/git-evidence/git-merged-evidence.service.ts:169-174` | `readFresh`'s catch-all maps any non-`EvidenceFailure` throw to `GIT_UNAVAILABLE`, conflating internal programming errors with "git not installed". `run()` (`:245-251`) already maps git-layer failures precisely (ENOENT→`GIT_UNAVAILABLE`, else→`GIT_FAILED`); the outer catch only sees unexpected bugs (e.g. a parse throw), yet labels them `GIT_UNAVAILABLE`, which is the code the renderer would surface. | Code read; typed-error spec (`git-merged-evidence.service.spec.ts:85-102`) covers only the git-layer paths. | Map the catch-all to `GIT_FAILED` (and log), reserving `GIT_UNAVAILABLE` for ENOENT. Not blocking: no known throw path exists today. |
| 2 | Minor (documented deviation 6) | `git-merged-evidence.service.ts:261-275` | `symmetricDifference` pushes `evidence.taskId` — the token **as written in the commit**, which may be upper-case (`TASK_2026_2412_64AC`) while the folder is `TASK_2026_2412_64ac`. No in-repo subscriber breaks (detector, activation, auto-link all ignore `'overlay'`; verified), but the P2.B4 renderer delta path must match these ids case-insensitively or fall back to a full refresh. | Implementation-notes deviation 6; handoff contract for the renderer half states the same; handler/notify spec asserts the token case is preserved (`git-merged-evidence.service.spec.ts:151`). | None in this scope. Enforce at the renderer half (P2.B4, after P1); already recorded in the handoff contract. |
| 3 | Minor | `git-merged-evidence.service.ts:72,167` | The `history` cache (`<commonDir>\0<base>` → raw commits) is never evicted; a host reading many repositories or a base that changes often retains every raw commit list for the process lifetime. | Code read; per-workspace growth is one entry per repo+base, bounded in practice for phase 0. | Optional cap/LRU if later phases widen usage. No change required now. |
| 4 | Observation (accepted plan cost) | `libs/backend/task-end-hook/src/lib/persistence/sqlite-task-end.store.ts:705-710` | The upgrade-reversion guard returns `duplicate` for **any** non-terminal observation against a terminal journal when a close-out record exists — including the theoretical journal-terminal-`cancelled` case. Plan D21 (decisions row 36) explicitly accepts this cost: "a reopen of an already closed-out merged task is not journaled". Both spec vectors pass (`sqlite-task-end.store.spec.ts:370-399`). | Store spec "upgrade reversion guard" describe; plan Comp 5 "Accepted cost". | None — plan-sanctioned trade-off, correctly implemented and tested. |
| 5 | Observation | `apps/ptah-electron` `scenario-sanitizer.ts` (not edited) | The new RPC method `tasks:gitReconcileReport` is not in the Electron replay read-only allowlist, so replay captures will not record it. | Implementation-notes deviation 7. | Add in the P2.B4 renderer half if replay should capture the report. |

### Verified plan assumptions and risk items (no findings)

- **ExecGitOptions output budget** (batches.md "Plan validation", unverified at plan time): confirmed
  `ExecGitOptions.maxOutputBytes` exists at `libs/backend/vscode-core/src/utils/exec-git.ts:605`,
  default `DEFAULT_GIT_MAX_OUTPUT_BYTES = 64 MiB` (`:22,823`), overflow → typed `GitOutputLimitError`
  (`code: 'GIT_OUTPUT_LIMIT'`, `:96`). The service passes 32 MiB (`EVIDENCE_LOG_MAX_OUTPUT_BYTES`).
- **F7 mixed case**: `byTask` keyed upper-case, single read path `evidenceForTask`
  (`git-evidence-classifier.ts:192-198`); spec vector `TASK_2026_2412_64AC` commit vs `_64ac` folder
  passes.
- **N1 storm/leak**: `notifyStatusOverlayChanged` keeps the P5a `isStarted` gate
  (`task-index.service.ts:244-250`); both non-renderer subscribers ignore `'overlay'`
  (`task-end-hook.activation.ts:187-191`, `session-auto-link.service.ts:331-333`) with specs.
- **Peer constraint**: the only peer-owned file touched is `sqlite-task-end.store.ts`, with the
  minimal planned guard (one private `hasCloseOutRecord`, no interface change, no migration). The
  `hasCloseOutRecord` predicate (`SELECT 1 … LIMIT 1` on `task_close_out_runs`) is semantically
  identical to `mergedTaskIds(repoId).has(taskId)` (`sqlite-task-end.store.ts:279-283`) — same table,
  same predicates. PR #1696 (0090 `linked` column) merge-order note is recorded in
  implementation-notes.md.

## 2. Acceptance mapping (in-scope backend half)

| Acceptance | Where implemented | Verification evidence |
|---|---|---|
| 0b.1 classify every non-terminal task `merged`/`indeterminate`/`no-evidence` | Handler `REPORTED_STATUSES` (`tasks-evidence-rpc.handlers.ts:46-49,91-105`) over carrier rows; verdict from `evidenceForTask` | Handler spec "reports non-terminal carriers only…" (7 tests, pass) |
| 0b.2 case-insensitive match with right boundary | `taskTokens` whole-token regex (`git-evidence-classifier.ts:70,100-107`); `byTask` keyed by full token | Classifier spec boundary + `TASK_2026_1161`/`_9efb` vectors (pass) |
| 0b.3 evidence lists short hash, date, subject | `GitEvidenceCommit`; report `entries[].commits` | Handler spec asserts full commit array (pass) |
| 0b.4 default branch from repo config, not hard-coded `main` | `baseBranch` origin/HEAD → `main` → `master` (`git-merged-evidence.service.ts:185-203`) | Service spec fallback test; integration spec expects `origin/main` (pass) |
| 0b.5 completes git-only, no `gh` | Service runs only `rev-parse`, `symbolic-ref`, `merge-base`, `log` | Service spec asserts the exact subcommand set; no `gh` anywhere in the diff (pass) |
| 0b.6 typed error, no partial result shown as complete | `GitEvidenceError` 4 codes; handler returns `{ok:false,error}` | Service spec 4 typed-error tests; handler spec typed-error test (pass) |
| 0b.7 `git status` identical before/after, no close-out run | Read-only commands only; handler never calls `ensureStarted`/writer | Integration spec asserts `status --porcelain` + `HEAD` unchanged; handler spec asserts `ensureStarted`/`list` not called when unstarted (pass) |
| 0b.8 reproducible report on fixture history | Deterministic classifier + sort by taskId | Integration spec verdict map `{merged/strong, indeterminate/null, merged/weak, merged/strong}`; live 90/25/96 cross-check is manual-only per plan (not run) |
| 0d.1 board/`ptah_task_get`/`ptah_task_list` show `done` on any machine, empty close-out store | `effectiveTaskStatus` `git` branch (`task-status-overlay.ts:34-45`); `TaskIndexService.list`/`getDetail` projection | Index spec git-only strong → `done` + `mergedEvidence`, `getDetail` match (pass) |
| 0d.2 two clones at same commit → same merged set | History read keyed by git common dir + base sha | Integration spec two-clone equality (pass) |
| 0d.3 carrier byte-identical, `git status` clean | Overlay changes only projected rows; no writer involvement | Index spec asserts zero `task.md` writes (pass) |
| 0d.4 `indeterminate`/weak not `done` | `mergeKnowledgeOf` requires `verdict === 'merged' && strength === 'strong'` | Overlay spec weak/indeterminate vectors; index spec (pass) |
| 0d.5 scope kept (`close-out`: `in_progress`/`in_review`; `git`: all non-terminal; widening reason recorded) | `effectiveTaskStatus` both branches; decisions row 13 | Overlay spec full 6-status × 3-source table (pass) |
| 0d.6 no new sweep eligibility | `task-sweep.service.ts:112-114` `if (task.mergedEvidence) continue;` | Sweep spec git-merged `in_review` excluded, close-out still eligible (pass) |
| 0d.7 harvest: git evidence not used at all | `TASK_COMPLETION_LEDGER` untouched; `resolveCompletion` unchanged | `resolve-completion.spec.ts` git-only → `pending` (14 tests pass) |
| 0d.8 unreadable history → close-out set fallback, no per-task error row | `TaskIndexService.gitEvidence` try/catch → warn + `undefined` (`task-index.service.ts:571-581`); `peekStrong` last-good/null | Index spec provider-throws fallback; service spec 0d.8 warn-once (pass) |
| D4 detector journals/baselines raw carrier | `task-end-transition-detector.ts:443-447,496-502` `row.carrierStatus ?? row.status` | Detector spec "merge overlay" — overlay-only `done` journals `in_review`, no run (pass) |
| D21 no close-out flood / reversion storm | Detector early return on `'overlay'` (`:286-289`); store `duplicate` guard (`sqlite-task-end.store.ts:699-710`) | Detector spec "'overlay' event arms no commit"; store spec both vectors incl. no second episode on later `done` (pass) |
| N1 subscribers ignore `'overlay'`; notify start-gate kept | activation + auto-link diffs; `notifyStatusOverlayChanged` gate kept | Activation spec, auto-link spec, index gate specs (all pass) |
| F5 registration | `RpcMethods` + runtime allowlist (`rpc.types.ts`), manifest `tasksEvidence` entry, handlers index export | Handler spec asserts `RPC_METHOD_NAMES` contains the method; `manifest.spec.ts`, `resolve-handler-plan.spec.ts` (pass) |
| P2.B4 renderer half | **Out of scope**, correctly untouched: no `libs/frontend/**` edit in the diff | `git status` file list confirms |

## 3. Checks run in this worktree (focused only; no nx / verify / build / e2e)

All commands run in `C:\projects\PtahCode\.claude-worktrees\p2-git-evidence`; logs under
`.ptah/tmp/*.log`.

- **Jest** (`--runInBand --coverage=false --runTestsByPath`):
  - task-end-hook `task-end-transition-detector.spec.ts`: **17 passed, 9 failed** (see section 5).
  - task-end-hook `sqlite-task-end.store.spec.ts`: 34 passed. `register.spec.ts` + `task-close-out.service.spec.ts`: 33 passed.
  - task-specs `git-evidence-classifier` + `git-merged-evidence.service` + `git-merged-evidence.integration` + `task-status-overlay` + `task-sweep`: 82 passed. `task-index.service` + `task-digest.service`: 126 passed.
  - rpc-handlers `tasks-evidence-rpc.handlers` (7) + `manifest` (12) + `resolve-handler-plan` (6): 25 passed.
  - session-organization `session-auto-link.service`: 56 passed.
  - skill-synthesis `resolve-completion`: 14 passed.
  - ptah-electron `task-end-hook.activation` (13) + `di/task-end-hook-composition.integration` (1): 14 passed.
- **tsc --noEmit**: exit 0 for `libs/shared/tsconfig.lib.json`, `task-specs/tsconfig.spec.json`,
  `task-end-hook/tsconfig.spec.json`, `session-organization/tsconfig.spec.json`,
  `skill-synthesis/tsconfig.spec.json`; with `NODE_OPTIONS=--max-old-space-size=6144` (plain run hits
  V8 heap abort): `rpc-handlers/tsconfig.spec.json`, `cli-engine/tsconfig.lib.json`,
  `apps/ptah-electron/tsconfig.app.json`, `apps/ptah-electron/tsconfig.spec.json`.
- **eslint** on all 32 changed/new TS files: 0 errors, 10 warnings — all pre-existing patterns
  (`max-lines`, unused vars incl. `task-end-hook.activation.ts:57,207` which predate the diff) plus
  one deliberate `preserve-caught-error` on the handler's sanitized rethrow
  (`tasks-evidence-rpc.handlers.ts:115-123`, raw error logged first).
- Not re-run (unchanged since implementer, low risk): `tools/di-lint/check-injects.ts`,
  `tools/degradation-audit/check-degradation.ts` — both reported OK in implementation-notes.md.

## 4. Notes on correctness verified by reading (beyond the specs)

- **Incremental history merge** (`git-merged-evidence.service.ts:155-160`): `old..new` commits are
  prepended before the cached list, preserving global newest-first order; force-push (non-ancestor)
  falls back to a full read. Spec vectors pass.
- **`hasCloseOutRecord` equivalence**: same table/predicates as `mergedTaskIds`, single-row `LIMIT 1`
  instead of loading the whole set per observation — the deviation is strictly an optimization.
- **Guard safety**: `wasTerminal` implies `current !== null` (`sqlite-task-end.store.ts:687-688`), so
  `current.episode` in the `duplicate` dedupeKey (`:708`) cannot throw.
- **`mergedEvidenceField`** is set only when the `git` source *changed* the status and close-out did
  not claim the task — matches plan Comp 5 wording exactly.
- **Report determinism**: entries sorted by `taskId`; counts aggregated from the same loop; no
  clock/random input — supports 0b.8 reproducibility.
- **No DI cycle**: `TaskIndexService` takes `statusOverlay` as a plain optional constructor
  parameter (`task-index.service.ts:194`); the overlay's `gitEvidence` resolves the evidence service
  lazily inside the factory (`task-end-hook/src/lib/di/register.ts:93-100`), which is why the
  evidence service can inject `TASK_INDEX_SERVICE` `{isOptional:true}` safely.

## 5. Conclusion on the `task-end-transition-detector` pre-existing failures

**Reproduced in this worktree:** `task-end-transition-detector.spec.ts` — 17 passed, 9 failed.
The 2 new P2 tests ("merge overlay" describe) pass. The 9 failures are all in pre-existing
describes: 3× "deduplication and episodes (AC 1.3)", 3× "post-write boundary (AC 1.8)" (incl. the
held-notifier test), "run notifications", 2× "startup and settings" (dubious-ownership,
worktree-only startup).

**Not caused by this change — attribution analysis:**

1. **The diff hunks are inert in these tests.** The detector diff has exactly two behavior hunks:
   the `'overlay'` early return and `row.carrierStatus ?? row.status`. The spec's `summary()` helper
   never sets `carrierStatus` for these tests, so `row.carrierStatus ?? row.status` ≡ `row.status`
   — byte-identical to pre-diff behavior. None of the 9 failing tests fire an `reason: 'overlay'`
   event, so the early return never executes in them.
2. **Failure modes are git-environment/repo-identity issues**, not status logic: `main_root`
   recorded as `…\repo-23\.claude-worktrees\wt-a` instead of `…\repo-23`; `cachedRepoId` null;
   unexpected `task_end_repo_state` rows on the dubious-ownership test; held-notifier timing. These
   run real git against throwaway repos under `%TEMP%` on this machine (git 2.49.0.windows.1) and
   are the same class of environment-dependent failure the store/detector suites have exhibited
   elsewhere on Windows.
3. **Cross-check on main is recorded**: implementation-notes.md states the same 9 fail at
   `757616f39e` (main) on the primary checkout with the original spec. I did not re-run on main
   myself (lane rule: no jest in the primary checkout), so the pre-existing attribution rests on
   (1)+(2) plus the implementer's recorded main-branch run — all three agree.

**Conclusion:** the 9 failures are pre-existing, environment-dependent, and out of P2 scope; they
must not gate this phase. **Recommendation to the coordinator:** confirm with one run of
`task-end-transition-detector.spec.ts` on current origin/main (or in CI) and, if confirmed, open a
separate BUGFIX task for the repo-identity/held-notifier tests; that work is independent of this
branch and should not be folded into P2.

## 6. Review scope and method

Diff review of all 34 files (29 modified + 5 new) against plan Components 4–6, decisions rows
13/25/26/36/39, review-r2 carry-in note 4 and batches.md PI/PI-6 handling; focused jest/tsc/eslint
re-verification in this worktree only; no nx, no `npm run verify`, no build/serve/e2e; no edits to
any file other than this review; no git state changes.
