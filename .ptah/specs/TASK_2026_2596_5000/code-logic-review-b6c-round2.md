# Code Logic Review, round 2 (batch B6c-F) — `TASK_2026_2596_5000`

Reviewed-Run: dc56964c-0c1f-493b-a8f7-8cd50a08cced

Short names: "activation" = `libs/backend/rpc-handlers/src/lib/handlers/workspace-activation.ts`, "handlers" = `workspace-rpc.handlers.ts` in the same folder,
"manager" = `libs/backend/vscode-core/src/services/workspace-context-manager.ts`, "storage" = `workspace-aware-state-storage.ts` in the same folder as manager.
"A-spec", "H-spec", "M-spec", "St-spec" = the specs of these four files.

## Summary

| Metric | Value |
| --- | --- |
| Assessment | All 11 points are closed. One new Minor defect and one test gap |
| Blocking / Serious / Moderate / Minor (open) | 0 / 0 / 0 / 2 |
| Score | 8/10. Not 9: the rollback can still remove storage of a registration (N1), and one half of S2 has no test (N2). Not 6: no usual sequence gives a wrong state |

## Status of the first review

"Fails without fix" means: I ran a copy of the spec against a copy of the source with only this fix removed, and the test failed.

| Point | Status | Fix | Proof | Fails without fix |
| --- | --- | --- | --- | --- |
| S1 | Closed | activation:470-471, 515, 519 | A-spec:1009 | Yes |
| S2, folder recorded before `addFolder` | Closed | activation:526-529 | A-spec:1123 | Yes |
| S2, separate undo steps | Closed in code | activation:667-686 | My probe only. A-spec:1123 does not prove it | **No** (N2) |
| M1 | Closed | activation:532-536 | A-spec:1236 | Yes |
| M2 | Closed | manager:460-466, storage:207-209 | M-spec "clears active storage without disposing...", St-spec:166 | Yes (M-spec) |
| M3 | Closed | manager:210-213 | M-spec "marks a shared preparation committed..." | Yes |
| M5 | Closed | handlers:290-295, after the caller check, before the dialog | H-spec:1107 | Yes |
| Minor 1 | Closed (AA4) | activation:106-111, 324-329, before any state change | A-spec:1346 | Yes |
| Minor 2 | Closed for `failed` | activation:412-418, 637 | A-spec:1409 | Yes |
| Minor 3 | Closed | handlers:386-388 | H-spec:1145 | Yes |
| Minor 4 | Closed | activation:577, 638-642, 659-702 | A-spec:1465 | Yes |
| Minor 6 | Closed | The method is gone; a text search finds no other use | H-spec:1174 | Yes |

## New findings

### N1 (Minor). A rollback with no earlier active storage ignores the `committed` mark

- File: manager:454-459. This branch checks only `createdHere`. The same removal in `release()` (manager:263-273) also checks `!committed`.
- Common start: storage active is `null` and lifecycle active is B (the state after the active folder is closed). The preparation of C creates the storage of C.
- Sequence 1 (reproduced, no error in a listener): commit(C, `register: false`) waits for readiness. An ordinary registration of C runs `createWorkspace`, which sets `committed = true`.
  The commit continues in the microtask gap between `createWorkspace` and `addFolder` (handlers:416-427). The M1 check throws, because C is not in the folder list yet, and the rollback removes the storage.
  Then `addFolder(C)` runs and the registration reports success. It occurred at 1 of 30 tested microtask offsets. With `register: true` and one listener error it did not occur at 14 offsets.
- Sequence 2 (reproduced with a simulated listener order): a folder listener that runs before the listener of the coordinator throws during the `addFolder(C)` of the registration.
  Electron has this order: `main.ts:303` (restore listener) runs before `main.ts:424` (RPC registration), found by reading. The event does not reach the coordinator, and the handler goes to its `catch` without `supersedeExternal()` (handlers:427-433). The activation continues, the same listener throws, and the rollback removes the storage.
- Effect: folder C stays in the list without a storage registration. No file on disk is removed, and the next `switchWorkspace(C)` makes the registration again (manager:518-527). Thus Minor.
- Usual sequence (registration completes during the preparation): correct. The key is superseded, `release()` respects `committed`, and folder and storage of C stay (reproduced).
- Fix: use one rule. In the `null` branch always call `clearActiveWorkspace()`. The next `release()` then removes the storage if the preparation created it and nobody committed it.
  Add an M-spec test: prepare C, `createWorkspace(C)`, commit with an `onActivate` that throws, and expect that C stays registered.

### N2 (Minor, test gap). The S2 test passes when the undo steps are not separate

- File: A-spec:1123, part 2. The listener throws in `addFolder`, thus the active folder never changes and `setActiveFolder(previous)` has nothing to restore.
  I made each failed undo step stop the next steps: all tests in A-spec passed.
- The code is correct. Probe: folders A and B, B active, commit(C), the listener throws from the moment C is active, also during the rollback. Real code: lifecycle B, storage B.
  Code without separate steps: lifecycle A, storage B, and the reply says B.
- Fix: add this case. The previous folder must not be the first folder in the list.

## Answers to the four regression questions

1. **Rollback that removes the storage.** Yes, but only in the two narrow sequences of N1.
2. **Storage value read before the preparation.** No wrong result found.
   - activation:443-471 runs in one turn: the check of the logical path and the read of the storage value cannot see different states.
   - After the wait, three guards apply: generation, logical path, and raw storage value (activation:483, 517-519; manager:400).
   - Reproduced from the state "storage `null`, lifecycle B", all `superseded` with the newer state kept: switch to B (the logical path does not change), registration of another folder, removal of the active folder,
     removal of the target, second `begin`. A direct storage change without an event is also refused (last part of A-spec:1009).
   - A folder event that a listener error hides from the coordinator is the only gap in the generation (N1, sequence 2). An active change is then still found by the path checks.
3. **No earlier lifecycle folder, and replay.**
   - Empty folder list: correct. `removeFolder` of the added folder sets the active folder back to none (A-spec:1123, part 1).
   - Folders exist but none is active: the rollback cannot restore "none" (activation:682), so the lifecycle stays on the target. The reply is honest: `failed` with the target as `activePath` (reproduced).
     Electron does not reach this state: `workspace-restore.ts:80-106` sets an active folder after each `setWorkspaceFolders`, and a removal promotes the first folder. Not a finding.
   - Replay: a second commit, `status` and `begin` with a settled key all return the `activePath` from the time of the failure (reproduced: A, while B is active). The value was also stored before the fix, thus no regression.
     It cannot cause a wrong commit, because a settled key never commits again and a new `begin` gives the real path. B8b must not show this value as the present folder; it must read the real state (same rule as AA4).
   - A second commit for a failed key with other parameters now gets "Conflicting commit parameters" without `activation`. The caller can use `status`. Same behavior as for an active key.
4. **Path in log entries.** None. `logEvent` (activation:689-702) writes only fixed messages, `activationId`, `state` and a fixed `reason`. Error text and rollback errors, which can contain a path, are not written.
   A-spec:1465 searches all calls for the paths. The older entries after a commit (`schedulePostSwitchWork`) can contain a path, but they are the entries of an ordinary switch and not new.

## Five logic questions

1. Silent failure: N1 (the registration reports success, the storage registration is gone).
2. Unexpected behavior from a user action: none found in usual sequences.
3. Wrong answer from input: none found. M1 and M5 are closed.
4. Dependency failure: a listener that throws gives a complete rollback, also when it throws again in the rollback.
5. Missing in the requirements: §5.1 does not say that the `activePath` of a settled key is old. Give this to B8b.

## What I ran

- Repository specs without change: A-spec, H-spec, M-spec, St-spec: all passed.
- 12 mutation runs, each with one fix removed (the two halves of S2 are separate runs). Only "S2, separate undo steps" stayed green.
- Probes with the real coordinator, manager and storage proxy: registration during a preparation (4 forms), 5 ordinary changes, lifecycle without an active folder, replay, undo steps, 30 microtask offsets.
- All `zz-review-*` files are deleted. No source file changed.

## Not proven

- The probes use the provider double of A-spec. I compared its folder logic with `electron-workspace-provider.ts` by reading.
- N1, sequence 2 in a running Electron app, Windows path case, and the packaged app.
- Type check and lint: not run by me. The results in `reports/B6c.md` are not verified here.

## Decisions

- N1 is Minor and does not block: it needs a gap of one microtask or a listener error, and the next switch repairs it. A fix of a few lines is recommended with the next change of manager.

Verdict: APPROVED
