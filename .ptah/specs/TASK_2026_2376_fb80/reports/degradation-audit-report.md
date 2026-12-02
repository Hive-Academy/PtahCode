# Degradation audit for PR #1612

The audit reproduced all 18 findings for TASK_2026_2376_fb80. Twelve sites now have a `reported` marker documenting an existing failure path. Six sites now emit fixed diagnostics for failed temporary-file cleanup or renderer delivery.

## Site decisions

Line numbers refer to the original audit. The evidence column names the relevant code paths.

| Site | Decision | Justification and evidence |
| --- | --- | --- |
| `wire-runtime.ts:312` | `reported` | `reconnectRemoteMachines` emits a fixed boot warning if resolving `MachinesService` fails and stops the reconnect pass before listing or retrying machines. |
| `electron-secret-storage.ts:66` | `reported` | `getStorageBackend` exposes a probe exception as the typed backend `unknown`. `storeProtected` requires `protected`, and required-keyring preflight and reads treat the unknown backend as blocked. |
| `electron-secret-storage.ts:210` | Fix | `persist` can leave a mode-0600 temporary secrets snapshot if a write or rename fails and unlink also fails. It now logs a fixed cleanup error for unlink failures other than `ENOENT` and rethrows the original persistence failure. |
| `machine-connection.ts:372` | `reported` | `setRequirements` invalidates the old attempt and waits for the exchange to settle before reconnecting. `exchange` independently returns the operation to its caller with the rejection intact. Enrollment converts that result into an operator-facing outcome. |
| `machine-connection.ts:446` | `reported` | `open` removes the failed cursor on the active attempt and emits `session-reattach-failed` in the connected state. The renderer handles the reason and can retry log attachment. A superseded attempt exits without publishing stale state. |
| `machine-enrollment.ts:334` | `reported` | `finalize` skips credential commit when it cannot reverify the full inventory. It returns `inventory-changed` together with the issued grant's remote revocation and local cleanup outcomes. |
| `machine-enrollment.ts:433` | `reported` | If `cleanLocal` cannot persist clearing the matching pending slot, it returns `failed` in `compensation.localCleanup`. The existing journal entry remains available for recovery. |
| `machine-security-store.ts:234` | Fix | `writeRecords` can leave a mode-0600 temporary security snapshot after an interrupted replacement. It now logs a fixed cleanup error for unlink failures other than `ENOENT` and rethrows the original persistence failure. |
| `machines-service.ts:314` | `reported` | `serialize` returns `next` to the mutation caller with its rejection intact. The separate queue tail recovers so later operations can run. |
| `machines-service.ts:417` | Fix | `gate` rethrows the typed trust failure, but a rejected push could leave other renderers unaware that host trust changed. It now reports the failed push via the existing background logger. The original trust error still blocks transport preparation, and `list` exposes changed trust. |
| `machines-service.ts:607` | Fix | `publish` schedules a push for the new security revision. The push can fail independently of the mutation response, so the service now logs that failure through the background logger. |
| `machines-service.ts:659` | Fix | The `onEvent` callback could lose a live session event on a rejected broadcast. It now logs the failed delivery with a fixed message through the background logger. |
| `machines-service.ts:665` | Fix | The `onState` callback could lose a connection and security update if state assembly or delivery rejected. It now logs the rejection with a fixed message through the background logger. |
| `machine-token-store.ts:46` | `reported` | `backend` reports `unknown` when the provider probe throws. `preflight` exposes that backend and blocks required-keyring use. Preferred storage requires acknowledgment before using the fallback. |
| `machine-token-store.ts:54` | `reported` | `protection` reports `unknown` when inspection throws. `inspect` exposes the result, and strict `get` rejects with `MachineCredentialProtectionError` before reading a credential whose protection is unknown. |
| `ssh-host-trust.ts:786` | `reported` | `commit` returns the original `write` promise to the pin publisher, including a publication rejection. The recovered `writes` tail allows later pin operations. |
| `ssh-tunnel-key.ts:626` | `reported` | Each `serialize` caller receives its own action result or rejection through `current.finally`. Waiting on the previous action absorbs its rejection only to let the queued action run. |
| `machines-store.ts:517` | `reported` | On a rejected `list` call, the current `loadMachines` request clears loading and puts a fixed refresh failure in the store's error signal. A newer request owns loading and error state if the failed request has become stale. |

## Code fixes and focused tests

- `ElectronSecretStorage.persist` and `MachineSecurityStore.writeRecords` report failed cleanup with fixed console messages. Each storage spec forces rename and unlink to reject and verifies that the caller receives the original write error, the attempted change is unpublished, and the cleanup diagnostic contains only fixed text.
- `MachinesService.gate`, `publish`, and the connection `onEvent` and `onState` callbacks use the service's existing background logger, which Electron wires in `phase-4-handlers.ts`. The existing L13 test now checks both diagnostic messages. Two new tests verify that a failed trust push still leaves transport preparation blocked and changed trust visible, and that a failed profile push still returns the saved revision.
- The new diagnostics use fixed strings without interpolating errors, payloads, filesystem paths, or credential data. No baseline update was needed.

## Final audit output

Command `npx ts-node --transpile-only tools/degradation-audit/check-degradation.ts` exited 0. The output contained zero unsuppressed sites, including zero bare or orphaned suppressions.

```text
degradation-audit: scanned 4804 file(s)

degradation-audit: per-directory totals

degradation-audit: TOTAL 0 unsuppressed site(s)
```

## Check results

| Check | Result |
| --- | --- |
| Focused Jest with `libs/backend/platform-electron/jest.config.ts` for `electron-secret-storage.spec.ts` | 1 suite passed, 49 tests passed. |
| Focused Jest with `libs/backend/remote-machines/jest.config.ts` for `machine-security-store.spec.ts` and `machines-service.spec.ts` | 2 suites passed, 65 tests passed. Node emitted a config module-loading warning and Jest completed. |
| `npx eslint` on all 13 changed TypeScript files | Exit 0 with 0 errors and 4 `max-lines` warnings on `machines-service.ts`, `ssh-host-trust.ts`, `ssh-tunnel-key.ts`, and `machines-store.ts`. |
