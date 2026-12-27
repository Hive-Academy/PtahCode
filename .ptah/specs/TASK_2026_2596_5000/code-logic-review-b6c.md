# Code Logic Review (batch B6c) — `TASK_2026_2596_5000`

Reviewed-Run: 5a835d0c-1534-468b-a90b-2fd011b21783

Short names: "activation" = `libs/backend/rpc-handlers/src/lib/handlers/workspace-activation.ts`, "handlers" = `workspace-rpc.handlers.ts` in the same
folder, "manager" = `libs/backend/vscode-core/src/services/workspace-context-manager.ts`, "provider" = `libs/backend/platform-electron/src/implementations/electron-workspace-provider.ts`,
"layout" = `libs/frontend/core/src/lib/services/electron-layout.service.ts`. "Reproduced" = a temporary spec (now deleted) ran the real coordinator, the real manager,
the real storage proxy and the real `ElectronWorkspaceProvider`. All other findings come from reading the code.

## Summary

| Metric | Value |
| --- | --- |
| Overall score | 6/10: fencing, ownership and deduplication hold, but one normal host state refuses every activation, and the rollback misses its own addition |
| Assessment | NEEDS_REVISION (REVISE) |
| Blocking / Serious / Moderate / Minor (open) | 0 / 2 / 5 / 6 |
| Failure modes found | 7 (S1-S2, M1-M5) |

## Serious

### S1. After the active folder is removed, no activation can succeed (reproduced)

- File: activation:743-749 and 485-486 against activation:567 and manager:384-398.
- Sequence: folders A (active) and B. `workspace:removeFolder(A)`: storage active becomes `null`, and the lifecycle provider promotes B (provider `removeFolder`).
  `begin` returns `activePath: B`, because `currentActivePath()` falls back to the lifecycle when storage is `null`. Commit with `expectedActive: B`
  passes the coordinator check, but the manager compares the raw storage value: `null !== B`, so `active-changed`, state `superseded`.
  Commit with `expectedActive: null` fails the coordinator check instead (`failed`). Each new key gives the same result. Reproduced for B, for `null` and for a retry.
- Reach: the present renderer leaves the host in this state. `removeFolder` sends no `workspace:switch` (layout:486-517), only local coordination, and layout:486 supersedes
  the sync that the push started, unless that sync gets its `getInfo` reply first (order inferred, not run). A click on B does not heal it: `switchWorkspace()` returns early for the
  active index with the same root. The failed state of S2 (first folder) has the same effect.
- Impact: from B8b on, "Open it", the attached clone finish and the picker all report "superseded" with no competing action, until an ordinary switch succeeds.
- Fix: one meaning of "active" in both layers. In `executeCommit` pass `expectedActivePath: workspaceContextManager.getActiveWorkspacePath()`; `canCommit` already checks the
  logical path against `expectedActive` in the same turn. Add a test: remove the active folder of two, then begin and commit.

### S2. Rollback leaves the new folder registered when a folder listener throws (reproduced)

- File: activation:586-587 (`addedFolderPath` is set after `addFolder` returns) and activation:594-604 (all undo steps in one sequence), manager:431-435 (swallows the rest).
- Sequence: the real provider changes `folders` and `activeFolder` first and then fires; `createEvent` (`platform-core/src/utils/event-emitter.ts:30-34`) does not catch. A listener
  throws, for example `webContents.send` on a destroyed window in `apps/ptah-electron/src/activation/workspace-restore.ts:155-190`. `addFolder(B)` throws with B already in
  the list, `addedFolderPath` is still `null`, so `onRollback` does not remove B.
- Result, reproduced with no earlier folder: reply `failed`, but folders `[B]`, lifecycle active B, storage active `null`, no storage registration for B. S1 then blocks
  each later activation. Reproduced with an earlier folder A: reply `failed`, folders `[A, B]`.
- Second gap: if `removeFolder` in the rollback also throws from a listener, `setActiveFolder(previous)` does not run.
- Impact: breaks "undo only additions owned by this attempt and report actual state" (§5.1). The user reads "failed" and finds the folder open.
- Fix: set `addedFolderPath = rawPath` before `addFolder` (after the check for `alreadyRegistered`; `removeFolder` ignores unknown paths). Put each undo step in its own `try`.

## Moderate

### M1. `register: false` with an unregistered folder reports `active` without an activation (reproduced)

- File: activation:592, 626-641. `setActiveFolder` ignores an unknown path (provider, CLI and interface contract). Result: `success: true`, state `active`, `activePath: B`,
  while the folders are `[A]`, the lifecycle active folder is A and storage routes to B. The origin token also stays set and goes to the next unrelated folder event.
- An ordinary switch does the same on `main`, but here the terminal state is the proof that the renderer must trust. Fix: after `setActiveFolder`, throw in `onActivate`
  when `getActiveFolder()` is not `normalizedPath`, so that the normal rollback runs.

### M2. Rollback cannot restore "no active storage" for a context that existed before (reproduced)

- File: manager:436-446. With `previousStorageActive === null` and `createdHere === false`, no branch runs, and storage stays on the target of the failed attempt.
  This state exists after a removal (S1) or after `workspace:registerFolder` without a switch. The lifecycle can go back to B while storage writes go to the failed folder.
- Fix: add an operation to the storage proxy that clears the active path only, and call it in this case.

### M3. A cancelled preparation deletes storage that an ordinary registration uses (reproduced, 30 of 30)

- File: manager:192-208. `createWorkspace` marks a shared preparation as committed only in its first branch. If it starts while the preparation still awaits `pathExists`,
  `addWorkspace` is later a silent no-op and nothing marks the entry.
- Sequence: activation commit(A) starts, `workspace:registerFolder(A)` starts in the same window. Registration succeeds and supersedes the activation; `release()` (manager:255-264)
  removes and disposes the storage of A. A stays in the folder list with no storage registration. The next `switchWorkspace(A)` creates it again, so the loss is temporary.
- Fix: after the second await, before `addWorkspace`, repeat the lookup in `activePreparations` and set `committed = true`.

### M4. An ordinary switch that started before `begin` can overwrite a finished activation (reproduced)

- File: handlers:590-603, manager:509-515. Ordinary switch(B) waits for readiness. Then begin, commit(C) gives `active`. Then B becomes ready, and storage and lifecycle move to B.
  The older request wins. On `main` two ordinary switches have the same race, so this is not a regression, but §5.1 orders work by generation.
- Fix: give ordinary switches a sequence number too and drop an older one after its await, or record the limit in decisions.md so that B8b waits for its own pending switches before `begin`.

### M5. `workspace:addFolder` with an activation key but without `pickOnly` can register late

- File: handlers:336-370. After the last key check the handler awaits `rememberOpenedTaskWorktree` and `createWorkspace`, then calls `addFolder` with no new check. An invalidation or
  window destruction in these awaits does not stop the registration, and `addFolder` also supersedes the same key. This breaks "zero late registration" for a caller that omits one flag.
- Fix: refuse `activation` without `pickOnly: true` with `INVALID_PARAMS`, before the dialog.

## Minor

1. activation:95-106: when 64 records are pending or in flight, the loop ends and the store grows past 64. Only preparations that never settle (hung storage) cause it.
   Refuse a new `begin` in that case. Terminal answers are also evicted without having been observed; the caller then gets "Unknown activation key", which proves nothing.
2. activation:451-465: a repeated commit after `failed` returns only "Activation failed". The first error text is lost with a lost reply. Keep the terminal outcome for failures too.
3. handlers:336-347 and the outer `catch`: when the main window changes while the dialog is open, `REMOTE_FORBIDDEN` becomes plain error text instead of a coded error. Nothing leaks.
4. activation:610-643: no log line for commit, failure or rollback. The ordinary path logs both. manager:433 hides rollback errors completely.
5. handlers:443-445: `workspace:removeFolder` or registration started synchronously by a listener inside the commit is not refused and does not supersede. Only `workspace:switch` has the guard
   (handlers:577). No present listener does this.
6. handlers:161: `invalidateActivationForWindow()` has no caller and duplicates `onWindowDestroyed`. B5b must bind one of them, not both.

## Five logic questions

1. **Silent failure.** M1 (false `active`), M2 (failed attempt keeps the storage), manager:431-446 (hidden rollback errors).
2. **Unexpected behaviour from a user action.** S1: close the active folder, then open a repository.
3. **Wrong answer from input.** M1 (`register: false`), M5 (missing `pickOnly`).
4. **Dependency failure.** Listener throws: S2. Readiness rejects: clean failure, new storage removed. No window host: fails closed (Z2).
5. **Missing in the requirements.** §5.1 does not define "active path" when storage and lifecycle differ (S1), and does not order ordinary switches that already run (M4).

## Data flow and rules of §5.1

| Step or rule | Result |
| --- | --- |
| Begin before the picker, key check before and after the dialog | OK with `pickOnly` (M5 without it) |
| Ordinary switch, registration, removal, remote switch during each await | OK: provider event, manager event or direct call moves the generation; both awaits have a check after them |
| A to B to A | OK: the generation decides, not the path |
| Invalidate against commit | OK: synchronous; commit first gives the `active` outcome, invalidate first fences the key |
| Repeated or reordered begin, commit, status, invalidate | OK while the record is retained; a fenced key does not reopen; conflicting parameters are refused |
| Window destruction | OK: records purged, commit in flight stops, a successor gets "unknown" |
| Window reload | The key survives, because the web contents ID stays. §4.10 names destruction only for activation keys. A commit in flight can finish after a reload; the push informs the page |
| Storage and lifecycle in one turn, self-supersession | OK on success. The first registration that activates by itself is OK, and the origin token is cleared |
| Rollback | GAP: S2, M2 |
| Terminal outcome before import and index work | OK |

## No regression

- Compared with `git show main:` for handlers and manager. Results, errors and order of effects of calls without the new fields are equal. New effects are only
  `supersedeExternal()` (no-op without a pending key, does not throw) and the manager event (listener errors caught).
- The new throw in `switchWorkspace` (manager:492, 510) needs `isCommittingSync`, which only an activation sets. Without a window host (CLI, worker, VS Code) no activation starts, so it is unreachable there.
  VS Code has no `IWorkspaceLifecycleProvider` and skips these handlers. The CLI provider fires also for the same active path; the commit flag covers that event.
- Callers checked (reference scan plus text search): handlers, `workspace-restore.ts:76-101`, `cli-engine/src/lib/container.ts:616`. None depends on a changed result.

## Security

- `assertDesktopMainCaller()` runs before parsing and before each effect for `workspace:switch` and `workspace:addFolder`. Remote, internal, missing window ID, other window and unbound host
  get `REMOTE_FORBIDDEN`. `activation: null` is refused too. A record of another window is refused.
- The path has the same handling as today (`path.resolve`, exists on disk), plus type and length limits. No new exposure found.

## Requirements fulfilment and tests

| Accept point | Status | Gap |
| --- | --- | --- |
| No earlier folder, already registered, two calls at once, dialog cancelled, remote refused | COMPLETE | |
| Active folder changed during preparation, A to B to A | COMPLETE | Change before `begin` through removal is not tested (S1) |
| Router failure, storage rollback | PARTIAL | `workspace-activation.spec.ts:647` throws at the start of the fake `setActiveFolder`, before any change or event. No test throws from a folder listener or inside `addFolder` (S2) |
| Context creation failure | PARTIAL | Manager spec only; no coordinator test of the `failed` record |
| Lost acknowledgment | PARTIAL | Repeated success is tested; a repeated commit after `failed` is not (minor 2) |
| Zero late registration | PARTIAL | Tested with `pickOnly` only (M5). No test invalidates during `rememberOpenedTaskWorktree` |
| Bound of 64 (`workspace-activation.spec.ts:743`) | PARTIAL | Uses only invalidated records; the case with in-flight records is not covered |
| Shared preparations (`workspace-context-manager.spec.ts:245`) | PARTIAL | Two preparations only; no ordinary `createWorkspace` or removal during `pathExists` (M3) |

The fake provider copies the real event order, but the suites never use the real one.

## What I ran and what is not proven

- Temporary spec: 7 cases (S1, S2 in three forms, M1-M4). Deleted; `git status` is the same as before.
- `workspace-activation.spec.ts` and `workspace-rpc.handlers.spec.ts`: 48 passed. `workspace-context-manager.spec.ts`: 9 passed. Not run: shared spec, type check, lint.
- Not proven: Windows path case, real worker storage that is disposed before it is ready, the exact order of push and reply in S1, a real throwing listener in the packaged app, reload in Electron.

## Verdict

- Recommendation: REVISE. Confidence: HIGH for S1, S2 and M1-M4 (reproduced), MEDIUM for M5 (read only).
- Top risk: after the user closes the active folder, every activation is refused as "superseded".

REVISE
