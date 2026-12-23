# Code logic review B8b-1, round 2 (after fix batch B8b-1F)

Reviewed-Run: none kept
Reviewer family: Claude (second review, read-only; same family as the B8b-1F author, see AK2)

Paths: `svc` = `libs/frontend/core/src/lib/services/electron-layout.service.ts`, `spec` = its spec,
`host` = `libs/backend/rpc-handlers/src/lib/handlers/workspace-activation.ts`, `hspec` = its spec.

## Open defects

### N1 Minor: a refused switch can stay on the base folder when the follow-up read fails

- Where: `svc:1055-1067` (`restoreHostFolder`) with `svc:665-702` (`readActualWorkspace` returns false on any error).
- Sequence (by reading): host at `/a`. Click `/b`; its RPC is sent and the host switches to `/b`. Click `/c`
  (`certain = false`). `/c` is refused. The list goes back to `/a`, then `workspace:getInfo` has a transport error.
  Nothing tries again. If the `/b` push came while `_pendingOriginRef` still held the `/b` origin, it was ignored.
- Effect: the list shows `/a` while the host is on `/b`, until the next push or sync. It needs two failures in a row.
  Not a regression: the first-round code always went back to the optimistic index and never read the host.
- Small fix (optional): if the read returns false while `certain` is false, run `trackOrdinary(syncFromBackend(null))`
  or retry once.

No Blocking, Serious or Moderate defect found.

## Earlier findings

| Id | Status | Evidence |
| --- | --- | --- |
| D1 host | Fixed | `host:546-558`: `withOrigin` sets the origin before `addFolder` and before `setActiveFolder`, and clears it in `finally`. `host:716-734`: each undo step sets it, runs, and clears it, each in its own `run`, so a failing origin call does not stop the step. The commit body is synchronous (`committingSync`), so no other event can get the origin. `hspec` "both pushes of a new folder" and "each undo step" fail on the first-round host (first push and all undo pushes had `null`). By reading. |
| D1 renderer | Fixed | `svc:161`, `svc:507-508`, `svc:225`: `activationOrigin` is set before the commit RPC is sent and is not cleared by a match. A push with `null` or another origin reaches `svc:234-237` and still supersedes. A host rollback gives terminal `failed`, and the rollback pushes are ignored, so the result is `failed` (`spec:3824`). `spec:3787` fails on the first-round renderer: its pending origin was cleared at the first match, so the second push superseded the attempt. By reading. |
| D1 host/renderer agreement | Holds | Traced: renderer `{ path, activation, origin }` (`svc:565`) -> `workspace-rpc.handlers.ts:589-599` (checks that it is a string) -> `handle`/`handleCommit` `options.origin` (`host:470`) -> `executeCommit` -> `setPendingOrigin` -> `ElectronWorkspaceProvider.pendingOrigin` -> `workspace-restore.ts:156-157,180,191` reads and clears it per event -> `payload.origin` -> `svc:225`. `workspace-restore.ts` is the only sender of `WORKSPACE_CHANGED`. New folder beside an open one: 2 pushes, both tagged. First folder: 1 push (the `setActiveFolder` no-op clears it). Already registered: 1 push. Rollback: 1 push per undo step, all tagged. No push outside these steps carries the origin. A foreign push is never dropped: it supersedes the attempt, the `_switchId` bump discards any read in flight (`svc:677`), and the loop reads again at once (`svc:627`). |
| D2 | Fixed | `svc:390-394` wakes the loop when `ordinarySwitches` drains. `svc:236` wakes it on a foreign push. `activationWake` (`svc:156`, `svc:602`, `svc:627`) keeps a wake that arrives during a round. `readActualWorkspace` ignores `openPickers`, so an open ordinary dialog no longer blocks; `openFolder` still waits for it before `begin` (`svc:422`, AA3). The report says what `whenCommitSettled` waits for. Tests `spec:3865`, `spec:3889`, `spec:3913`. No busy loop: `continue` needs a new wake, and each round awaits an RPC or sleeps. |
| D3 | Fixed | `svc:960-969` records the base when a run starts and marks it uncertain once a switch of the run was sent. `svc:1017-1035` with `restoreHostFolder` goes back to the base and reads `getInfo` when the base is uncertain or after a transport error. `own` is left out correctly: `trackOrdinary` removes the RPC promise before the caller resumes. Tests A, B, C: `spec:3945`, `spec:3960` (2 cases). Residual: N1. |
| D4 | Fixed | `spec:3066-3092` `hostCommit` makes the real pushes: `addFolder` (tagged only if `hostTagsPushes`), `setActiveFolder` (always tagged, as in the first-round host), and both undo steps. `removeFolder` moves the active folder to `folders[0]`, as the provider does. Test pairs: the renderer test fails without the renderer fix; `hspec` fails without the host fix. No single test runs both real sides (libraries cannot import each other); the report says so. |
| D5 | Fixed | `svc:253-257`: `onDestroy` sets `disposed`, supersedes, and calls `finishActivation`, which resolves `settled` and wakes the sleeping loop, so the loop ends. Test `spec:4017`. |
| D6 | Fixed | `svc:694-696`: an empty real state calls `appState.setWorkspaceInfo(null)` and `coordinateWorkspaceCleared()`, as `syncFromBackend` does (`svc:1420-1423`). Test `spec:4034`. |

New tests not reverted by me: the report lists 14 single removals, each failing one named test. I confirmed by
reading which tests guard each fix (above). I did not edit product code to repeat those removals.

## Limits

- Run (each through `scripts/verify.mjs --exec`): `electron-layout.service.spec.ts` 174/174 passed;
  `workspace-activation.spec.ts` + `workspace-rpc.handlers.spec.ts` 63/63 passed.
- `ptah_get_diagnostics` on `svc` and `host`: 0 errors in these files. The 115 errors are in sibling spec files
  and were there before (same count as the report). I did not run tsc or eslint myself.
- `libs/shared/src/lib/types/rpc/rpc-workspace.types.ts`: its only diff re-exports `rpc-github-setup.types`
  (GitHub setup, not B8b-1). It does not affect activation. `services/index.ts`: formatting plus the
  `FolderActivation` type export; no runtime change.
- No real Electron run. The host-to-renderer agreement is traced by hand (see the table). Other hosts (VS Code, CLI)
  have no `setPendingOrigin`, so the optional call does nothing there.
- Not re-checked: rulings AA, AC and AG themselves, and the first-review areas without findings.

Verdict: APPROVED
