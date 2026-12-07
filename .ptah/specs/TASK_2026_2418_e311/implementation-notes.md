# Implementation notes — TASK_2026_2418_e311 (program TASK_2026_2412 phase P3)

Status: P3.B1, P3.B2 and P3.B3 implemented and checked (focused checks below). P3.B4 (renderer) is
out of scope until P1 merges.

## P3.B1 — hygiene port, doctor repairs, writer options

- CREATED `libs/backend/task-specs/src/lib/hygiene/task-hygiene-git.port.ts` — `TaskHygieneGitPort`,
  `TASK_HYGIENE_GIT_PORT = Symbol.for('TaskSpecsHygieneGitPort')`, `UnavailableTaskHygieneGitPort`
  (throws `HygieneError('HYGIENE_UNAVAILABLE')`, policy `{queueCap:0, hookEnabled:false}`),
  `HygieneError`, `PreparedHygieneWorktree`, helpers `hygieneBranchName`, `hygieneCommitSubject`,
  `hygieneWorktreePath`, `HYGIENE_STAMP_RE`, `HYGIENE_TRAILER_KEY`. `describeBatch` returns
  `subject` + `trailers`. No `latestHygieneTrailer` (P4).
- MODIFIED `task-doctor.service.ts` (+ spec) — new read-only `planCarrierRepairs(root)` and pure
  `proposeCarrierRepair(folder, raw)`; `CarrierDefect`, `CarrierRepairProposal`. `DoctorAction`,
  `toWireAction`, `TasksDoctorAction` untouched. Spec: the nine §1.3 shapes (bold status, BOM + bold,
  bare `status: in-review`, `- status:` CRLF, `## Status` heading, no status → `backlog` +
  `status_inferred`, non-`TASK_` folder `mcp-handshake-fixes`, frontmatter `completed`, BOM-only
  carrier that parses), canonical and unparseable-YAML carriers get no proposal, every `proposedText`
  parses (0c.6), no write and no rename (0c.3, 0c.5), CRLF preserved.
- MODIFIED `task-writer.service.ts` (+ spec) — `replaceCarrier(root, folder, expectedRaw, nextRaw,
  { notify })` (refuses `INVALID_PARAMS` / `INVALID_CARRIER` before write / `TASK_NOT_FOUND` /
  `TASK_CONFLICT` on a pre-write re-read; serialised through `carrierMutations`); `adoptFolder` takes
  optional 4th arg `CarrierWriteOptions { notify?: boolean }`.

### PI-3 resolution

Per decisions.md row 46: `notify` is added only to `replaceCarrier` and `adoptFolder`.
`updateMetadata` is NOT given a `notify` option (it already has `deferNotify`), and `updateStatus`
is unchanged. P5b uses `updateMetadata(..., { deferNotify: true })`. This deviates from plan Comp 8's
sentence "adoptFolder and updateMetadata gain the same notify option" on purpose (row 46 overrides).

## P3.B2 — TaskHygieneBatchService + RPC

- CREATED `libs/backend/task-specs/src/lib/hygiene/task-hygiene-batch.service.ts` (+ spec, 24 tests).
- CREATED `libs/shared/src/lib/types/rpc/rpc-tasks-hygiene.types.ts` (types + zod param schemas).
- CREATED `libs/backend/rpc-handlers/src/lib/handlers/tasks-hygiene-rpc.handlers.ts` (+ spec, 8 tests).
- MODIFIED `task-specs/src/lib/di/tokens.ts` (`TASK_HYGIENE_BATCH`), `di/register.ts` (null port bound
  only when the token is not registered yet, service singleton), `src/index.ts` (exports),
  `rpc-handlers/.../handlers/index.ts`, `host-profile/manifest.ts` (`tasksHygiene`, `requires: []`),
  `libs/shared/src/lib/types/rpc.types.ts` (export, `RpcMethods` entries, runtime allowlist),
  `apps/ptah-electron/src/di/expected-resolvable.ts` (`TASK_HYGIENE_BATCH`).

Behaviour: plan reads only (open root); apply writes only in `prepared.worktreePath` with
`notify:false`; per-row compare with previewed bytes (`changed-since-preview`, `not-on-base`);
failed items listed (X1.4); X1 chunking: when the hook is enabled, at most `queueCap` terminal rows
(oldest first) are applied, the rest `queue-cap`; `plannedCloseOutRuns` = min(terminal default rows,
queueCap), 0 when hook disabled; nothing applied / commit failure → `abortPrepared` only; refused
rollback → failed item `rollback-refused` naming the worktree; commit subject
`chore(task-specs): apply task hygiene batch <stamp>` + one `Ptah-Hygiene: <taskId> <kind> from=<status>`
trailer per applied row; Undo/diff re-derive via `describeBatch` (subject + well-formed trailers;
Undo also requires `published: false` and, in-process, the recorded sha).

### Deviations (P3.B2)

1. **Port gains `resolveBase(openRoot) → { mainRoot, base, baseSha }`** (read-only). The plan's
   `DoctorBatchPlan` needs `base`, `baseSha`, `targetWorktree` (`<mainRoot>/.claude-worktrees/...`) at
   plan time, and the host-neutral service runs no git. No other port method can supply them before
   `prepare`. The P3.B3 adapter must implement it (same base resolution as `prepare`).
2. RPC results are wrapped as `{ ok: true, ... } | { ok: false, error }` for all four methods
   (plan said apply "→ result"); consistent with `tasks:hygienePlan`/`Diff`.
3. `DoctorBatchPlan` adds `closeOutHookEnabled: boolean` so the dialog can word the X1 sentence when
   the hook is off. `DoctorBatchEvidence` is a union with `carrier-defects` and `adoption` variants;
   P4 adds retirement variants.
4. `becomesTerminal` for a repair counts any terminal proposed status unless the only defect is `bom`
   (a carrier that failed to parse was off the board, so it appears as done after the merge). Errs on
   counting more, which is the safe side for X1.
5. The doctor proposal keeps the body bytes unchanged after the new frontmatter; a body status line
   is "lifted" (copied into frontmatter), not deleted. Plan: "body bytes otherwise preserved".
6. Electron handler class registration: resolved in P3.B3 — `phase-4-handlers.ts` now
   `registerSingleton(TasksHygieneRpcHandlers)` beside `TasksRpcHandlers` and names it in the
   logged handler list.
7. `ageDays` comes from `fs.stat(...).mtime` (carrier, or folder for adoptions).
8. `commitsRead` is 0 in P3 (no history evidence until P4).

## Checks run (focused, in this worktree)

| Command | Result |
|---|---|
| `npx jest --config libs/backend/task-specs/jest.config.ts --runInBand --coverage=false --runTestsByPath .../task-writer.service.spec.ts` | 26 passed |
| same, `task-doctor.service.spec.ts` | 36 passed |
| same, `hygiene/task-hygiene-batch.service.spec.ts` | 24 passed |
| `npx jest --config libs/backend/rpc-handlers/jest.config.ts ... tasks-hygiene-rpc.handlers.spec.ts` | 8 passed |
| `NODE_OPTIONS=--max-old-space-size=6144 npx jest ... host-profile/manifest.spec.ts` | 12 passed |
| `npx jest --config libs/shared/jest.config.ts ... host-source-registry.contract.spec.ts` | 5 passed |
| `npx tsc --noEmit --project libs/backend/task-specs/tsconfig.lib.json` / `tsconfig.spec.json` | exit 0 / exit 0 |
| `npx tsc --noEmit --project libs/shared/tsconfig.lib.json` | exit 0 |
| `npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.lib.json` | exit 0 |
| `npx eslint <all changed files>` | exit 0 (module-boundary rule skipped: "No cached ProjectGraph") |

## Unverified

- `resolve-handler-plan.spec.ts` (first run OOM'd together with manifest.spec; not rerun).
- (Resolved in P3.B3: ptah-electron `tsc` and its DI specs now run — see the P3.B3 table.)
- `@nx/enforce-module-boundaries` (skipped by eslint without a project graph) — CI lint covers it.
- No full `test` target for any project (by rule); CI is the full gate.

## P3.B3 — Electron adapter + managed-worktree start point (DONE)

Written by the first B3 implementer (killed by a host restart after its checks ran); finished and
re-checked by a second implementer. The second pass changed no source: it reviewed the adapter against
plan Comp 7 and reran the checks whose logs predated the last edits (Electron `tsc` app/spec,
eslint).

- MODIFIED `libs/backend/vscode-core/src/utils/worktree-node-modules.ts` (+ spec) — trailing
  `options: AddManagedWorktreeOptions = {}` on `addManagedWorktree`; `resolveCheckoutBase` verifies
  `startPoint` instead of `HEAD` when `createBranch` (F14). Existing callers unchanged. Spec: default
  `HEAD` and explicit start point; the pending checkout records the start-point `baseSha` and
  `worktree add -b` receives it.
- MODIFIED `libs/backend/vscode-core/src/index.ts` — exports type `AddManagedWorktreeOptions`.
- CREATED `apps/ptah-electron/src/di/task-hygiene-git.adapter.ts` — `TaskHygieneGitAdapter`
  implements `TaskHygieneGitPort` including `resolveBase` (B2 deviation 1; `origin/HEAD`, `main`,
  `master`, the same resolution `prepare` uses). `prepare` refuses an existing branch and calls
  `addManagedWorktree(..., { startPoint: baseSha })`; `commit` is token-bound, stages only
  `.ptah/specs/` relative paths, runs hooks, checks `HEAD != baseSha`. `abortPrepared`: token, tip ==
  base, HEAD on branch, canonical path, then forced removal + compare-and-delete. `discardCommitted`:
  guards 1 identity, 2 tip, 3 host-commit (single parent, host subject, `diff-tree -z` paths under
  `.ptah/specs/`), 4 unpublished (`for-each-ref --contains refs/remotes/`, no upstream, `branch
  --contains` only itself, not an ancestor of base; any git failure fails closed), 5 clean worktree
  via `removeManagedWorktree(force:false)`; then `git update-ref -d refs/heads/<branch> <commitSha>`
  (never `branch -D`); commit sha logged. `showCommit` after guards 1-3, `maxOutputBytes` 256 KiB,
  over cap → file list with `truncated: true`. `describeBatch` reads `git log -1 --format=%B` for
  subject + `Ptah-Hygiene:` trailers. `closeOutPolicy` reads the task-end settings reader.
  `DISCARD_REFUSED` messages carry no paths or raw git output (logger keeps detail).
- CREATED `task-hygiene-git.adapter.spec.ts` (fake runner: each guard refuses independently,
  `update-ref -d` carries the expected sha, `abortPrepared` refuses an unknown token) and
  `task-hygiene-git.adapter.integration.spec.ts` (temp repo under `os.tmpdir()`; main checkout
  `git status` unchanged after prepare → commit → Undo; Undo refused after a push without `-u`;
  Undo refused with an untracked file in the worktree; `abortPrepared` removes worktree + branch).
- MODIFIED `apps/ptah-electron/src/di/task-end-hook-composition.ts` (+ spec) — binds
  `TASK_HYGIENE_GIT_PORT` to one adapter instance (overrides the null object from
  `registerTaskSpecsServices`), running `execGit` through `SDK_PROCESS_SPAWNER` when bound, policy
  from `TASK_END_TOKENS.SETTINGS_READER`. Spec: rebinding, singleton, policy mapping.
- MODIFIED `apps/ptah-electron/src/di/phase-4-handlers.ts` — `registerSingleton(TasksHygieneRpcHandlers)`
  and the logged handler list.
- MODIFIED `apps/ptah-electron/src/di/expected-resolvable.ts` — `TASK_HYGIENE_BATCH` and
  `TASK_HYGIENE_GIT_PORT`.
- RPC allowlist / manifest entries were already added in P3.B2 (`rpc.types.ts`, `manifest.ts`).

### P3.B3 checks (focused, `NODE_OPTIONS=--max-old-space-size=6144`, logs in `.ptah/tmp/b3-*.log`)

| Command | Result |
|---|---|
| `npx jest --config libs/backend/vscode-core/jest.config.ts --runInBand --coverage=false --runTestsByPath .../worktree-node-modules.spec.ts` | 13 passed |
| `npx jest --config apps/ptah-electron/jest.config.ts ... task-hygiene-git.adapter.spec.ts` | 24 passed |
| same, `task-hygiene-git.adapter.integration.spec.ts` | 4 passed |
| same, `task-end-hook-composition.spec.ts` | 34 passed |
| same, `rpc-surface.spec.ts` | 20 passed |
| same, `container.smoke.spec.ts` | 101 passed (Jest "did not exit one second after" notice only) |
| `npx tsc --noEmit --project libs/backend/vscode-core/tsconfig.lib.json` / `tsconfig.spec.json` | exit 0 / exit 0 |
| `npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.lib.json` | exit 0 |
| `npx tsc --noEmit --project apps/ptah-electron/tsconfig.app.json` / `tsconfig.spec.json` (rerun after last edits) | exit 0 / exit 0 |
| `npx eslint <10 B3 files>` (rerun) | exit 0; 2 warnings in pre-existing `createCloseOutPrStatusPort` (not B3 code); module-boundary rule skipped (no project graph) |

### P3.B3 unverified

- `degradation-audit` and `di-lint` run only through nx / the pre-push hook (not allowed here);
  the adapter's catches log through the logger and the one fail-closed catch carries a
  `degradation-audit: reported` justification. CI / pre-push covers both.
- `resolve-handler-plan.spec.ts` still not rerun (B2 item).

## Review fixes (code-logic-review.md, findings 1-4)

| Finding | Change | Spec |
|---|---|---|
| 1 (LOW) `proposal.title` vs repaired carrier, frontmatter branch | `proposeCarrierRepair` (`task-doctor.service.ts`) patches status first, re-parses, and takes the parsed title when it is usable; only a missing/invalid title falls back to `headingTitle \|\| folderName`. The `FRONTMATTER_TITLE_RE` regex guess is removed (it could not see an empty `title: ""` behind an invalid status). | `task-doctor.service.spec.ts`: per-fixture test now asserts `proposal.title` and the re-parsed title for every fixture; `TASK_2026_893_6b26` expects `Arabic` (was the unused `Task: ignored`). |
| 2 (LOW) missing/invalid title with an otherwise valid carrier | New `title-missing` value in `CarrierDefect` (task-specs) and `DoctorBatchCarrierDefect` (`libs/shared/.../rpc-tasks-hygiene.types.ts`); pushed when the status-fixed carrier still excludes as `missing_title`. `repairChanges` adds `+ title: <title>`. `becomesTerminal` already counts every non-`bom` defect, so a terminal `title-missing` repair is counted for X1 (comment updated). No exhaustive switch/record over the union exists (grep of `libs/` and `apps/`, renderer included: only the shared type, the doctor and the batch service reference it). | `task-doctor.service.spec.ts`: fixtures `TASK_2026_703` (valid status, no title, heading), `TASK_2026_704` (empty title, no heading → folder name), `TASK_2026_705` (alias status + empty title → `['status-alias','title-missing']`). `task-hygiene-batch.service.spec.ts`: "lists a title-missing repair with its defect and counts its terminal status" (evidence, `changes`, `becomesTerminal`, `plannedCloseOutRuns` 5). |
| 3 (NIT) lost cause chain | `tasks-hygiene-rpc.handlers.ts` `guard()` throws with `{ cause: error }`; message unchanged and sanitized. | `tasks-hygiene-rpc.handlers.spec.ts`: sanitized-failure test asserts the exact message and `cause` identity. |
| 4 (NIT) rollback-refused item misstates residual state | Message now `The hygiene worktree <path> or its branch could not be fully removed; finish by hand.` | `task-hygiene-batch.service.spec.ts`: refused-rollback test asserts the new wording. |

### Review-fix checks (focused, `NODE_OPTIONS=--max-old-space-size=6144`, jest `--runInBand --coverage=false --runTestsByPath`)

| Command | Result |
|---|---|
| task-specs `task-doctor.service.spec.ts` | 39 passed |
| task-specs `hygiene/task-hygiene-batch.service.spec.ts` | 25 passed |
| rpc-handlers `handlers/tasks-hygiene-rpc.handlers.spec.ts` | 8 passed |
| `tsc --noEmit` task-specs lib + spec, shared lib, rpc-handlers lib + spec | all exit 0 |
| `eslint` (7 changed files) | 0 errors; 1 pre-existing `max-lines` warning on `task-doctor.service.ts` (over 700 at HEAD already); the `preserve-caught-error` warning is gone |

## Coordinator verification (2026-12-07)

- Kimi code-logic review: APPROVED (`code-logic-review.md`); its 2 low findings and 2 nits are fixed
  (see "Review fixes").
- `npm run verify -- --related` for shared, task-specs, rpc-handlers, vscode-core, task-end-hook,
  ptah-electron (6 GB): 16 of 16 passed. `-t lint,typecheck` for the same 6 projects: 12 of 12.
- After the review fixes: `--related` for shared, task-specs, rpc-handlers 3 of 3;
  `lint,typecheck` 6 of 6.
