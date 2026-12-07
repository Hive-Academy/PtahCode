# Implementation notes — TASK_2026_2417_5971 (program TASK_2026_2412, phase P2)

Scope: P2.B1, P2.B2, P2.B3 and the backend/contract half of P2.B4. The renderer half of P2.B4
(`tasks-store.service.ts` `'overlay'` routing, task-card "merged (git)" badge) waits for P1 and
was not touched. No `libs/frontend/**` edit, no migration.

## Files per batch

### P2.B1 — GitMergedEvidenceService

- CREATED `libs/backend/task-specs/src/lib/git-evidence/git-evidence-classifier.ts` (+ spec):
  pure parse (`parseEvidenceLog`), token match (`taskTokens`), the three §2.1 status-sync subject
  patterns (`isStatusSyncSubject`), `classifyEvidence`, `evidenceForTask` (the one read path into
  `byTask`, upper-cases its argument, F7), `strongEvidence`.
- CREATED `.../git-evidence/git-merged-evidence.service.ts` (+ spec, + `git-merged-evidence.integration.spec.ts`):
  `read(root)` (typed result), `peekStrong(root)` (sync, 60 s background refresh, symmetric-difference
  `notifyStatusOverlayChanged`), cache per `git rev-parse --git-common-dir` + base, incremental
  `old..new` when `merge-base --is-ancestor`, shared in-flight read, one warning per root per error code.
  Git subcommands used: `rev-parse`, `symbolic-ref`, `merge-base`, `log`. No fetch, no `gh`, no write.
- MODIFIED `libs/backend/task-specs/src/lib/di/tokens.ts` (`GIT_MERGED_EVIDENCE`), `di/register.ts`
  (singleton), `src/index.ts` (exports), `git-task-folder-visibility.service.ts` (header comment only).
- MODIFIED `libs/backend/skill-synthesis/src/lib/completion/resolve-completion.spec.ts` (0d.7, spec only).

### P2.B2 — overlay union + effective status

- MODIFIED `libs/backend/task-specs/src/lib/task-status-overlay.ts` (+ spec): `MergeKnowledge`,
  `effectiveTaskStatus(carrier, merge)`, `TaskStatusOverlay.gitEvidence?`, helpers
  `mergeKnowledgeOf`, `mergedEvidenceField`. Spec = every status x 3 sources.
- MODIFIED `task-index.service.ts` (+ spec): `isTaskMerged` → `mergeKnowledge`;
  `withEffectiveTaskStatus(task, merge, workspaceRoot?)`; `list()`/`getDetail()` attach
  `mergedEvidence`; `TaskIndexChangeEvent.reason` gains `'overlay'`;
  `notifyStatusOverlayChanged(root, taskIds?: readonly string[])` emits `'overlay'` (start gate kept).
  A throwing `gitEvidence` provider degrades to the close-out set (0d.8).
- MODIFIED `task-digest/task-digest.service.ts` (new signature; existing spec passes unchanged).
- MODIFIED `task-sweep.service.ts` (+ spec): `if (task.mergedEvidence) continue;`.
- MODIFIED `libs/shared/src/lib/types/task-spec.types.ts` (`TaskMergedEvidence`, `mergedEvidence?`),
  `libs/shared/src/lib/types/rpc/rpc-tasks.types.ts` (`'overlay'` reason).

### P2.B3 — task-end-hook + `'overlay'` subscribers

- MODIFIED `libs/backend/task-end-hook/src/lib/di/register.ts` (+ spec): overlay `gitEvidence(root)` =
  `peekStrong(root) ?? empty`, resolved lazily; the no-id notify at the identity probe is unchanged
  (now emits `'overlay'`).
- MODIFIED `trigger/task-end-transition-detector.ts` (+ spec): early return on `'overlay'`; baseline and
  journal use `row.carrierStatus ?? row.status` (D4).
- MODIFIED `persistence/sqlite-task-end.store.ts` (+ spec): **peer-owned file, minimal change** —
  in `journalInTransaction`, a non-terminal observation against a terminal journal for a task with a
  close-out record returns `duplicate` (no journal write, no transition). Added one private helper
  `hasCloseOutRecord` (single-row query instead of loading the whole `mergedTaskIds` set). Both spec
  vectors added. No interface change, no migration.
- MODIFIED `close-out/task-close-out.service.ts` (only line ~114: `[record.taskId]`) and
  `task-close-out.service.spec.ts:542` (review-r2 note 4).
- MODIFIED `apps/ptah-electron/src/activation/task-end-hook.activation.ts` (+ spec): ignore `'overlay'`.
- MODIFIED `libs/backend/session-organization/src/lib/session-auto-link.service.ts` (+ spec): ignore `'overlay'`.

### P2.B4 — backend/contract half

- CREATED `libs/shared/src/lib/types/rpc/rpc-tasks-evidence.types.ts`.
- MODIFIED `libs/shared/src/lib/types/rpc.types.ts` (export, `RpcMethods` entry, runtime allowlist).
- CREATED `libs/backend/rpc-handlers/src/lib/handlers/tasks-evidence-rpc.handlers.ts` (+ spec).
- MODIFIED `libs/backend/rpc-handlers/src/lib/host-profile/manifest.ts` (`tasksEvidence`), `handlers/index.ts`.

## Deviations

1. `GitTaskEvidence.mergedBy` (new field, not in plan): the newest commit carrying the verdict's
   strength. Needed because `commits` is capped at 5 and the strong commit can fall outside it;
   `mergedEvidence` on the row is taken from it.
2. Merge-PR commits are classified by their PR title (first body line) with the same status-sync
   rules, not by the "Merge pull request" subject. Otherwise a merged "chore(task-specs): mark … done"
   PR would count as implementation and a strong citation, marking tasks done falsely (task-description
   risk "False merged from cross-references"). A merge PR's own commits are on `main` too (merge, not
   squash), so real implementation evidence is not lost.
3. `mergedEvidence` is omitted (not `null`) when git did not cause `done`; the field is optional, and
   omitting it keeps every existing `toEqual` row assertion valid. Consumers test truthiness.
4. Warning dedup is per root per error code (the plan says per base sha); a failure has no sha.
5. The report's param schema is inlined in the handler (one optional `workspaceRoot`), matching
   `tasks-rpc.schema.ts`'s rule, rather than adding a schema file outside the write set.
6. `notifyStatusOverlayChanged` ids from git evidence carry the token as written in the commit
   (upper-case hex if the commit upper-cased it). Subscribers ignore `'overlay'` except the renderer,
   whose delta path (P2.B4 renderer half) should match ids case-insensitively or fall back to a full refresh.
7. `scenario-sanitizer.ts` (Electron replay read-only allowlist) does not list the new method; it was
   not in the plan. Add it in the renderer half if replay should capture it.

## ExecGitOptions output-budget finding (plan assumption, batches.md "Plan validation")

Verified: `ExecGitOptions.maxOutputBytes` exists (`libs/backend/vscode-core/src/utils/exec-git.ts:605`),
default `DEFAULT_GIT_MAX_OUTPUT_BYTES = 64 MiB`; overflow rejects with typed `GitOutputLimitError`
(`code: 'GIT_OUTPUT_LIMIT'`). The history read passes `maxOutputBytes: 32 MiB` explicitly
(`EVIDENCE_LOG_MAX_OUTPUT_BYTES`), `timeoutMs: 30 s`, `priority: 'background'`. Measured on this
repository: the full `git log origin/main -i --grep=TASK_ …` output is about 3 MB (13,388 commits on
`origin/main`) and runs in about 0.8 s.

## Checks run (focused only; no nx, no npm run verify)

- `npx tsc --noEmit --project` → exit 0 for: `libs/shared/tsconfig.lib.json`,
  `libs/backend/task-specs/tsconfig.spec.json`, `libs/backend/task-end-hook/tsconfig.spec.json`,
  `libs/backend/session-organization/tsconfig.spec.json`, `libs/backend/rpc-handlers/tsconfig.spec.json`,
  `libs/backend/skill-synthesis/tsconfig.spec.json`, `libs/backend/cli-engine/tsconfig.lib.json`
  (cli-engine still compiles after the `TaskStatusOverlay` change), and with
  `NODE_OPTIONS=--max-old-space-size=6144`: `apps/ptah-electron/tsconfig.app.json`,
  `apps/ptah-electron/tsconfig.spec.json`.
- Jest (`--runInBand --coverage=false --runTestsByPath`):
  - task-specs: classifier, service, integration (temp repos under `os.tmpdir()`), overlay, index
    service, sweep, digest, visibility → 8 suites, 255 tests passed.
  - skill-synthesis `resolve-completion.spec.ts` → 14 passed.
  - session-organization `session-auto-link.service.spec.ts` → 56 passed.
  - ptah-electron `task-end-hook.activation.spec.ts`, `task-end-hook-composition.integration.spec.ts` → 15 passed.
  - rpc-handlers `tasks-evidence-rpc.handlers.spec.ts` → 7 passed; `manifest.spec.ts`,
    `resolve-handler-plan.spec.ts` → 18 passed (needed `NODE_OPTIONS=--max-old-space-size=6144`;
    the first combined run hit a V8 heap abort).
  - task-end-hook: `register.spec.ts`, `sqlite-task-end.store.spec.ts`, `task-close-out.service.spec.ts`
    pass. `task-end-transition-detector.spec.ts`: the 2 new tests pass; **9 pre-existing tests fail**
    (writer `TASK_NOT_FOUND` / held-notifier timing). The same 9 fail on the primary checkout at
    `757616f39e` (main) with the original spec, so they are not caused by this change.
- `npx eslint <all changed/new .ts files>` → 0 errors, 10 warnings (all pre-existing `max-lines` /
  unused-var warnings, plus one `preserve-caught-error` on the handler's sanitized rethrow, which
  deliberately drops the raw error so no path reaches the webview; the raw error is logged).
- `npx ts-node --transpile-only tools/di-lint/check-injects.ts` → OK.
- `npx ts-node --transpile-only tools/degradation-audit/check-degradation.ts` → 0 unsuppressed sites.

## Unverified

- No `npm run verify` / Nx targets run (lane rule); the coordinator runs the inner loop and CI.
- The 0b.8 live cross-check (90/25/96 on this repository) was not run; the fixture test covers the rule.
- Renderer behaviour (`'overlay'` delta path, badge) — P2.B4 renderer half, after P1.

## Decisions

| Decision | Options | Evidence | Reversible |
|---|---|---|---|
| Classify merge-PR commits by PR title | subject (plan literal) / PR title | false-positive risk in task-description Risks; repo uses merge commits | yes |
| Add `mergedBy` to `GitTaskEvidence` | first commit / strong flag per commit / `mergedBy` | `commits` capped at 5 | yes |
| Store guard uses a one-row query | `mergedTaskIds(repoId).has` / `SELECT 1 … LIMIT 1` | `mergedTaskIds` loads every row per observation | yes |

## Peer coordination: PR #1696 (TASK_2026_2415_82b2)

PR #1696 also edits `sqlite-task-end.store.ts`: it adds the `linked` column (migration 0090) and a
guard so an unlinked call cannot overwrite a linked run's `worktree_path`. If #1696 merges first,
merge origin/main into this branch (no rebase, no force push) and re-check that
`hasCloseOutRecord` and the early `duplicate` return still behave with the `linked` field.

## Review and coordinator verification (2026-12-07)

- Kimi code-logic review: APPROVE (`code-logic-review.md`), 3 minor findings, 2 observations.
  - Finding 1 fixed: `readFresh`'s catch-all now maps an unexpected throw to `GIT_FAILED`;
    `GIT_UNAVAILABLE` stays reserved for a missing git binary. Spec: "maps an unexpected internal
    failure to GIT_FAILED, not GIT_UNAVAILABLE".
  - Finding 2 (overlay ids keep the commit's token case) and observation 5 (`tasks:gitReconcileReport`
    not in the Electron replay allowlist) belong to the renderer half P2.B4, after P1 merges.
  - Finding 3 (history cache never evicted): bounded to one entry per repo and base in phase 0;
    no change now.
- `npm run verify -- --related` for shared, task-specs, skill-synthesis, task-end-hook,
  session-organization, rpc-handlers, ptah-electron: 15 of 17 passed.
  - `task-end-hook:test`: the same 15 local-only failures that also fail on the P5a branch with no
    task-end-hook change (`task-end-run.reader.spec.ts`, `task-end-transition-detector.spec.ts`).
  - `ptah-electron:test`: `wire-runtime.boot-order.spec.ts` failed once under memory pressure;
    run alone it passes 25 of 25.
- `npm run verify -- -t lint,typecheck` for the same 7 projects (6 GB): 14 of 14 passed; after the
  finding 1 fix, `lint,typecheck -p task-specs` 2 of 2 passed.
- Merge note: this branch is stacked on the P5a head `32a40c1b06`. P5a's review fix `6b0c712ac0`
  also edits `git-task-folder-visibility.service.ts`; expect to merge `origin/main` (or the P5a
  branch) into this branch once #1697 merges and resolve that file.

## Merge of main (#1696) and P5a (2026-12-07)

- Merged `origin/main` (with #1696, `linked` on `task_close_out_runs`, migration 0090): no conflict.
  `hasCloseOutRecord` stays unfiltered by `linked`. An unlinked close-out record still means the PR
  merged, and `mergedTaskIds` (the overlay source) does not filter on `linked` either, so the guard
  keeps matching overlay membership. `linked` only gates dispose in `task-close-out.service.ts`.
- Merged the P5a branch (`6b0c712ac0`): one conflict in `notifyStatusOverlayChanged`. Kept P2's
  `taskIds` array and `'overlay'` reason with P5a's "ever started" gate; the P5a spec now uses the
  array form and asserts `reason: 'overlay'`.
- After the merges: `--related` for task-specs, task-end-hook, rpc-handlers, chat,
  persistence-sqlite: 4 of 5; `task-end-hook` shows only the same 15 local-only failures.
  `lint,typecheck` for task-specs, task-end-hook, rpc-handlers, ptah-electron: 8 of 8.

## PR #1703 review round (CodeRabbit, 2026-12-07)

| Comment | Verdict | Change | Spec |
| --- | --- | --- | --- |
| 4825649756 | Valid | `tasks:gitReconcileReport` no longer reads the index; it always scans carriers read-only, so the warm-up latch cannot hand it an empty store read. | `tasks-evidence-rpc.handlers.spec.ts` "always scans the carriers read-only" |
| 4825649824 | Valid | An `unreadable` excluded carrier returns `{ ok: false, error: { code: 'CARRIERS_UNREADABLE' } }`; malformed carriers (`missing_title` etc.) stay a complete report. Dropping the index path also removes the hidden store-read failure. New shared code `CARRIERS_UNREADABLE` in `rpc-tasks-evidence.types.ts`. | handler spec "returns CARRIERS_UNREADABLE ... carrier", "reports a malformed ... without failing" |
| 4825649829 | Valid | `TaskScanResult.specsDirUnreadable` (additive) is set when `.ptah/specs` stat or enumeration throws; the report turns it into `CARRIERS_UNREADABLE`. An absent folder stays a successful empty report. | `task-scanner.service.spec.ts` "flags an existing .ptah/specs ..."; handler spec "specs folder cannot be enumerated", "absent specs folder" |
| 4825649837 | Valid | `TASK_TOKEN_RE` ends with `\b`; `TASK_2026_2412__draft` no longer matches `TASK_2026_2412`. | `git-evidence-classifier.spec.ts` "rejects a prefix of a longer word token" |
| 4825649850 | Valid | `retryAfter` per root: a failed background refresh blocks further git attempts for `EVIDENCE_REFRESH_MS`; the last good strong set stays; a success clears it. Explicit `read()` is not throttled. | `git-merged-evidence.service.spec.ts` "throttles background retries ...", "throttles a never-read root ..." |
| 4825649865 | Valid | `baseBranch` verifies each candidate (`origin/HEAD` target, `main`, `master`) with `rev-parse --verify <ref>^{commit}` and returns the first that resolves, with its sha. `revParse` removed. | evidence spec "skips an origin/HEAD that names a deleted remote branch" |
| 4825649899 | Valid | New `TaskIndexService.mergeObservation()` returns merge source + git map from one read; the digest uses it for both the cache signature (adds `decidingCommit`) and `withEffectiveTaskStatus(task, observation)`. | `task-digest.service.spec.ts` "misses the cache when the deciding git commit moves" |
| 4825649939 | Valid | `TasksChangedFeed` accepts `'overlay'`. Consumer sweep: `TasksStore` uses the raw relay (refreshes on any reason); chat inspector filters `folderNames` exactly, and git evidence notifies upper-cased IDs, so `notifyStatusOverlayChanged` now maps IDs to listed folder names (unknown IDs pass through; a store failure widens to `[]`, the whole root). Backend: `session-auto-link`, `task-end-transition-detector`, Electron reconcile subscription already ignore `'overlay'` by design (carrier-only readers); `tasks-rpc` broadcasts every reason. | `tasks-changed-feed.service.spec.ts` "publishes an overlay push"; `task-index.service.spec.ts` "maps upper-cased overlay IDs ...", "widens to the whole root ..." |
| 4825649878 | Not P2 | P2's only change to `git-task-folder-visibility.service.ts` is the header comment; line 368 (worktree candidate filter) is P5a code. | — |
| 4825649885, 4825649904, 4825649917, 4825649927 | Not P2 | P5a-owned (`git-task-folder-visibility.service.ts` readSpecsDir, `task-link-resolver.ts`, inspector section, `session-task-reader.ts`). | — |

Decision: the report reads carriers through the scanner only. Options were re-checking the latch after
`list()` (fixes 756 only) or adding a degraded flag to `IndexListResult` (wider change to a shared
index API). Scanning is read-only, already the cold path, and the report is on demand; reversible.

Known limit: the Electron/CLI `exists()` returns `false` on an access failure, so a `.ptah` that
denies traversal still reads as absent (same platform behaviour as finding 4825649885, P5a).

Focused checks (NODE_OPTIONS=--max-old-space-size=6144, `--runInBand`): jest
`git-merged-evidence.service.spec` 16/16, `git-merged-evidence.integration.spec` 4/4,
`git-evidence-classifier.spec` 25/25, `task-digest.service.spec` 26/26, `task-scanner.service.spec`
18/18, `task-index.service.spec` 104/104, `task-status-overlay.spec` 24/24,
`tasks-evidence-rpc.handlers.spec` 10/10, `tasks-changed-feed.service.spec` 4/4. `tsc --noEmit`
clean for task-specs lib+spec, rpc-handlers lib+spec, shared lib; tasks-ui spec config shows the
same 12 pre-existing errors with and without this change. ESLint on changed files: 0 errors,
4 pre-existing warnings.
