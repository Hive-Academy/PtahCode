## Root cause

**Proven (log + code):** readiness timed out because `ready()` awaited `index.ensureStarted(worktreeRoot)`,
and the first index start of a worktree root not seen before takes 30-40 s. Git was not the slow step.

Evidence, `%APPDATA%/Ptah/logs/Ptah Electron-2026-12-03.log`:
- Each readiness timeout is followed by an `[task-specs] index rebuild timing` line with
  `"trigger":"activation"` for a NEW root (`activeRoots` goes 4 -> 5 -> 6 -> 7):
  - 14:12:00.780Z rootId 9c78ead1 `totalMs":29863` -> started 14:11:30.917Z; readiness start 14:11:30.826Z (+91 ms)
  - 14:28:06.871Z rootId 02dc974e `totalMs":32307` -> started ~14:27:34.56Z; readiness start 14:27:34.483Z
  - 15:54:40.614Z rootId 9eab0085 `totalMs":33698` -> started ~15:54:06.92Z; readiness start 15:54:06.824Z
  - 16:51:20.512Z rootId acdf9626 `totalMs":40746` -> started 16:50:39.766Z; readiness start 16:50:39.649Z (+117 ms)
- So realpath + `git worktree list` + per-worktree realpath together finished in about 90-120 ms. The
  rest of the 10 s budget went to `ensureStarted`. In the same lines `waitedMs` is 0 (no rebuild queue
  wait) and `scanMs` is only 229-329 ms.
- The windows show no git gate saturation warnings. The `worktree list` call runs on the interactive
  lane (no `priority`), and one slot of that lane is always reserved
  (`libs/backend/vscode-core/src/utils/exec-git.ts:207-222`).

Code path:
- `tasks-namespace.builder.ts` (before the fix, ~line 908-914): `await index.ensureStarted(root)` inside
  `withinReadinessDeadline` (10 s race). The catch comment says "a cold index is not a reason to refuse
  a write", but the race made it one.
- `libs/backend/task-specs/src/lib/task-index.service.ts:225` `ensureStarted` -> `performStart` ->
  `scheduleRebuild(... 'reindex')` -> `rebuild()` (line 846). Line 870 calls `captureFingerprints` BEFORE
  `scanStarted` (line 872), and `totalMs` counts from `started` (line 855).
- **Inferred (strongly, not timed directly):** the ~30-40 s are `captureFingerprints`
  (`task-index.service.ts:1044-1067`). On a full rebuild it reads `.ptah/specs`, then fingerprints up
  to 512 folders SERIALLY. `fingerprintFolder` (line 1024) does exists + readDirectory + lstat + a
  bounded read of EVERY file in each folder. `totalMs - scanMs - sqliteReplaceMs` is about 29.5-40.5 s,
  and `captureFingerprints` is the only other awaited work in that window.
- A second hazard is on the same path (proven by reading code, not seen in the log because readiness
  failed first). `TaskWriterService.writeCarrier` awaited `notify` -> `applyFolderChange`
  (`task-index.service.ts:378-383`). That call first awaits `ensureStarted(root)` and joins the same
  cold start. With only the readiness fix, a create would have claimed and written the folder, then
  hung in `carrierWrite` until the 15 s response deadline and returned `TASK_CREATE_OUTCOME_UNKNOWN`.
  So the writer had to change too. The duplicate-claim and visibility logic stays untouched.

## Changes

- `libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/tasks-namespace.builder.ts`
  - New `TASK_CREATE_INDEX_START_WAIT_MS = 1_000` and `startIndexWithin()`. In the create path, the
    index start waits at most 1 s (or the remaining deadline, if shorter) and never rejects. A start
    still pending keeps running in the background. Non-create callers (`update`/`list`/...) still await
    the index as before.
  - Readiness sub-step trace (`ReadinessTrace`, `timedStep`): steps `realpath`, `gitWorktreeList`,
    `worktreeRealpath`, `indexStart`. `readinessTimeout(context, step)` returns
    `phase: 'readiness:<step>'` and the message `Task create timed out during readiness (step <step>).`
    The race timer names the step that was in flight. `GIT_TIMEOUT`/`GIT_QUEUE_DEADLINE` map to
    `readiness:gitWorktreeList`.
  - The readiness phase `end` log adds `stepsMs` (ids -> durations), `slowStep` (on timeout) and
    `indexStart` (`ready|pending|failed`). It logs ids and durations only, with no paths.
  - Worktree validation is unchanged in meaning: the path must be the workspace root or a registered
    worktree. git stays on the interactive lane, now with a comment that says so.
- `libs/backend/task-specs/src/lib/task-writer.service.ts`
  - New `CREATE_NOTIFY_WAIT_MS = 2_000`, `CarrierWriteResult` type, and `CreateContext.notification`.
  - `writeCarrier` is split into `writeCarrierFile` (write + round-trip) and `writeCarrier` (file + awaited
    notify; used by adopt, unchanged behaviour). The new `writeCreatedCarrier` (create only) writes the
    file first (R3.5 order is kept). It then starts `notify` and waits for it at most 2 s (or up to the
    response deadline, if sooner).
  - `create()`: the operation result is published as soon as `runCreate` settles, through a separate
    promise. The tracked write (`trackWrite`) also awaits `context.notification`, so
    `hasWriteInFlight` and `onDidSettleWrites` still cover the index notification (task-end detector
    contract). Requests with the same requestId share the published promise.
- Specs:
  - `tasks-namespace.builder.spec.ts`: the two tests that encoded the bug (a stalled index ->
    TASK_CREATE_TIMEOUT) are replaced by: an index start that never resolves -> create succeeds; an
    index start that rejects -> create succeeds with the supplied requestId kept; the readiness end log
    has `indexStart: 'pending'` and `stepsMs.indexStart`.
  - NEW `tasks-namespace.builder.readiness.spec.ts` (mocks `realpath` and `execGit`): a registered
    worktree whose index never starts -> ok, and `writer.create` is called with the worktree root; an
    unregistered path is still refused; `git worktree list` never resolves -> `TASK_CREATE_TIMEOUT`,
    `phase: 'readiness:gitWorktreeList'`, log `slowStep: 'gitWorktreeList'`; a `GIT_QUEUE_DEADLINE`
    rejection -> `readiness:gitWorktreeList`, outcome `unknown` with the supplied requestId.
  - `task-writer.settle.spec.ts`: new test. A held (cold) notification: create returns within 2 s with
    the carrier on disk, and the write stays in flight with no settle event until the notification is
    released.

## Tests

Run from the worktree root. Output is in `.ptah/tmp/tc-*.log`.
- `npx jest --config libs/backend/vscode-lm-tools/jest.config.ts --runInBand --coverage=false --runTestsByPath .../tasks-namespace.builder.readiness.spec.ts` -> 4 passed / 4
- same for `tasks-namespace.builder.spec.ts` -> 121 passed / 121
- `libs/backend/task-specs`, one at a time: `task-writer.settle.spec.ts` 14/14 (with the new test; the
  first run failed because fake timers also faked `setImmediate`, which `waitForPending` uses; fixed
  with `doNotFake: ['setImmediate']`), `task-writer.service.spec.ts` 19/19,
  `task-writer.create-race.spec.ts` 6/6, `task-writer.conflict.integration.spec.ts` 10/10,
  `task-writer.metadata.spec.ts` 38/38.
- `npx tsc --noEmit` passed with exit 0 for `task-specs/tsconfig.lib.json`, `task-specs/tsconfig.spec.json`,
  `vscode-lm-tools/tsconfig.lib.json` and `vscode-lm-tools/tsconfig.spec.json`.
- `npx eslint` on the 5 changed files: 0 errors and 2 warnings. Both are `max-lines` warnings in files
  that were already over 700 lines (1055 and 1029 lines). `@nx/enforce-module-boundaries` was skipped
  ("No cached ProjectGraph"), so CI must check it.
- NOT run: degradation audit, `task-index.service.spec.ts` (index unchanged), nx/verify (forbidden).
  A live Electron repro was not done.

## Decisions

- Bound the index wait instead of removing it (1 s in readiness, 2 s in the writer after the write).
  Options were no await, a bounded await, or a fix to the index cold start only. Evidence: a warm index
  answers in about 300 ms of debounce plus a few ms of rebuild (`DEBOUNCE_MS = 300`, warm `folders`
  rebuilds of 4-50 ms in the log), so an immediate `ptah_task_list` still sees the new task in the
  normal case. A cold start can no longer fail a create. Reversible: change the constants.
- Keep the create's write-settle tracking until the notification finishes. The settle contract
  (`task-writer.settle.spec.ts` header) is relied on by the task-end detector.
- Name the step as `phase: 'readiness:<step>'` and do not add a new field. Only tests compared
  `phase === 'readiness'` (grep over libs/apps). Reversible.
- Keep `git worktree list` for validation, with no filesystem re-implementation. The log proves it was
  fast. It runs on the reserved interactive lane, and when it is slow the result now names it.

## Follow-ups

- `TaskIndexService.captureFingerprints` (`task-index.service.ts:1044`): a full rebuild serially
  fingerprints up to 512 folders and reads every file in each. That is the inferred source of the
  30-40 s cold start per new worktree root, and it also delays every board and list for that root.
  Suggest bounded concurrency, or fingerprints from stat (size/mtime) only, plus timing of
  `fingerprintMs` in `logRebuildTiming`. Out of scope here (index internals).
- Every new worktree adds an index root and a watcher (`activeRoots` grows to 7). Consider releasing
  roots of removed worktrees (the log shows ENOENT rebuild retries for deleted worktrees).
- The `[task-specs] watcher echoes suppressed` INFO line twice a second is log noise. Consider debug
  level or aggregation.
