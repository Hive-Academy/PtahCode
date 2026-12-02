# B27 — Tunnel and pairing steps

Implemented two standalone OnPush steps with typed signal inputs and action outputs. B28 and B29 can import the files directly from `components/add-machine-pane`. The existing Add pane stays in place for the assembly batch.

## Changed files

| Batch item | File under `libs/frontend/machines-ui/src/lib/components/add-machine-pane` | Change |
| --- | --- | --- |
| B27.1 | `machine-tunnel-key-step.component.ts` | Six host probe rows, effective tunnel policy, verified-tunnel preservation, typed failures and rollback, exact terminal commands, retry focus and Finish later. |
| B27.2 | `machine-tunnel-key-step.component.spec.ts` | Seven DOM tests covering probe identity and verdict, required versus advisory and skipped, saved verification, pending cleanup and navigation, password-required install, unsupported layout and operation-scoped focus. |
| B27.3 | `machine-pairing-step.component.ts` | Native pairing tabs, existing eight-cell entry mechanics, requested grant, storage preflight and acknowledgement, pairing progress and typed compensation. |
| B27.4 | `machine-pairing-step.component.spec.ts` | Nine DOM tests covering code paste, keyboard and incomplete feedback, workspace command and asynchronous clipboard outcomes, rejected/overdue code, operator fallback, busy lock, rejected grant, compensation, plaintext preflight and operation-scoped focus. |

## Frozen presentational contract

### Tunnel key step

Import `MachineTunnelKeyStepComponent`, selector `ptah-machine-tunnel-key-step`.

| Input | Binding |
| --- | --- |
| `state`, `policy` | Required. Pass `flow.tunnel` and `flow.editor.effective.effective.tunnelKey` after effective settings resolve. |
| `savedTunnel`, `savedCleanupOperationId` | Pass the matching saved machine's `tunnelKey` and `cleanupOperationId` from `machineSecurity(id)()`. Defaults are null. A saved verified tunnel is retained. A pending saved state blocks progress even if an operation ID has not arrived. |
| `requirementRelaxed` | Pass the mount's comparison of the required policy against the current effective optional/offered policy. Default false. |
| `operation`, `busy`, `error` | Map pending `tunnel-install` to `'install'` and `tunnel-cleanup` to `'cleanup'`; otherwise pass null. `busy` locks the step for other mount work. `error` is a boolean scoped to a failed tunnel request with no returned domain outcome. Clear it on the next attempt. |
| `continueLabel` | Defaults to `Continue`. |
| `focusIntent`, `consumeFocus` | Pass `store.securityFocusIntent()` and a bound closure around `store.consumeSecurityFocus(intent)`. The child calls the closure immediately before focusing the corresponding mounted Retry button. |

| Output | Mount action |
| --- | --- |
| `installRequested: string \| undefined` | Call `installSecurityTunnel($event)` on the prepared draft. The string is the same pending operation ID from a password-required install. After the operator runs the command, passing this ID runs the host's confirmation and probes instead of starting a new installation. |
| `cleanupRequested: string` | Call `cleanupSecurityTunnel({ target, operationId: $event })`. Use the owned draft reference for the draft operation or the matching saved machine ID and revision for durable row cleanup. Use the orphan target contract only for an operation tracked as orphaned by B20. |
| `skipRequested: void` | Call `skipSecurityTunnel()`. Apply the explicit skip only if accepted. The step exposes Continue when the host-backed flow records an accepted skip or verified tunnel. |
| `continueRequested: void` | Advance the wizard to workspaces, or continue the Fix plan, subject to the current mount and store gates. |
| `backRequested: void` | Call `rollbackSecurityTunnel()` before leaving a draft with an owned install. Advance navigation only after a confirmed `removed` or `not-needed` result. Bind a pending rollback back into the step. Alias edits go through `prepareSecurityDraft(alias, profile)`, which owns rollback against the original endpoint. |
| `cancelRequested`, `finishLaterRequested: void` | Call `closeSecurityFlow()` for draft retirement and host cancellation. Wait for its result and refreshed rows, then route unresolved cleanup to the matching machine's Fix panel. A saved repair/Fix cleanup can still be pending when closing a flow without a draft, so consult the persisted row. Preserve the prior selection and restore shell focus on ordinary cancellation. |

### Pairing step

Import `MachinePairingStepComponent` and `MachinePairingRequest`, selector `ptah-machine-pairing-step`.

| Input | Binding |
| --- | --- |
| `selection`, `storage`, `cleanupPending` | Required. Pass `flow.workspaces.selection`, `flow.storage`, and the combined draft/persisted cleanup gate. Validate and save the draft before enrollment. Run `checkSecurityStorage()` after a successful save so the preflight uses the current saved revision. |
| `result`, `error` | Pass `flow.pairing` and the relevant `flow.error` when an operation returns a transport failure. The component reads only the typed error code and renders fixed messages. Clear or retire stale transport failure state as mount actions change. |
| `checkingStorage`, `pairing`, `busy` | Map `flow.pending.includes('storage')` and `flow.pending.includes('pairing')`. Use `busy` for other mount work such as saving. Also lock shell step/navigation actions during pairing. |
| `generation`, `operatorAvailable` | Pass `flow.generation` to scope code entry and acknowledgement to the current flow. `operatorAvailable` defaults true. Pass false when the mount has an explicit unavailable-operator result. A pairing result of `operator-unavailable` also gives manual fallback and disables repeat SSH submission. |
| `focusIntent`, `consumeFocus` | Same binding as the tunnel step. This step consumes only `storage-result` and focuses the current storage result after the check settles. |

| Output | Mount action |
| --- | --- |
| `enrollRequested: MachinePairingRequest` | The code branch carries `{ method: 'code', code, acknowledgePlaintext }` and calls `enroll('code', code, acknowledgePlaintext)`. The SSH branch carries `{ method: 'ssh', acknowledgePlaintext }` and calls `enroll('ssh', undefined, acknowledgePlaintext)`. Use the bound result and `flow.summary` for the Summary transition. Keep inventory-change recovery on the workspace step and require reconfirmation. |
| `checkStorageRequested: void` | Call `checkSecurityStorage()`. The store owns the single flight and exact revision binding. |
| `backRequested`, `cancelRequested: void` | Return to Workspaces or call `closeSecurityFlow()` and restore shell focus, respectively. Both outputs are locked during pairing. |

## Reuse and implementation decisions

- D16 uses B24's `MachineCheckListComponent` for all six rows. Missing probes use its warning visual with explicit “No probe result” text. True and false map to Pass and Fail. A new verified state requires the host's verified variant and all six successful probes. A saved verified tunnel has its own wording and supplies no fabricated per-probe results.
- The tunnel copy follows D17's dedicated forwarding-only account. Under D18 and D26, the typed `installed.terminalCommand` and `cleanup.terminalCommand` pass unchanged to B25's `CopyCommandComponent`. Multiline display preserves here-document line breaks. Install instructions appear only for the typed password-required result. Removal remains pending through manual execution until a host retry confirms removal, as required by D24.
- Pairing reuses B26's native `[busy]` tabs, B25's command builders and copy feedback, design-system buttons, alerts, checkbox and actions, and the existing readiness spinner idiom with reduced motion. Storage and the requested grant apply to both methods and sit above the tabs.
- The scoped extraction carries the existing code-cell handlers, ASCII paste normalization, protocol normalizer, selection, arrow and Backspace navigation into the new step. The legacy pane remains available to its existing callers. A submitted code is cleared from the new input cells, and the code reaches only the manual enrollment event. No code, bearer, private key or raw SSH output is interpolated into a command, a status message or logs.
- The frozen store exposes preflight and pairing pending operations plus the final typed result. The step presents that progress and the returned outcome. It has no source for per-exchange or per-commit callbacks.

## Gate coverage

| Gate | Evidence or owner |
| --- | --- |
| GA1 | The manual command calls B25's builder with the validated canonical workspace IDs. Scoped test checks repeated quoted flags and `--ttl 600`. The B20 enrollment path owns SSH command execution. |
| GA2 | B23 owns manual discovery fallback. The pairing step validates the exact selection before use and rejects raw paths without reflecting them. |
| GA3 | Both steps use B25 CopyCommand. Scoped clipboard test observes no early success, then actual failure and successful retry. |
| GA4 | Pairing renders an explicit selection-time All grant and the typed inventory-change result. B23, B29 and the host own reconfirmation and race detection. |
| GA5 | Manual overgrant test shows expected and issued workspace IDs and the actual compensation result. Host validation precedes credential commit. |
| GA6 | The steps consume effective tunnel policy, pending state and typed trust/storage/tunnel failures. Common host enforcement and remote removal retain their existing owners. |
| GA7–GA11 | Editor/host-key proof, profile state, migration and reconnect remain in their owning batches. B27 accepts their resolved policy and verified state. |
| GA12 | Pending draft or saved cleanup hides the tunnel Continue/Skip controls and blocks pairing. Store enrollment retains its cleanup gate. |
| GA13 | The saved verified tunnel renders independently of new install probes and can continue without a new install or skip. |
| GA14 | Back/Cancel/Finish later emit requests to the mount. B20 owns original-endpoint rollback and stale-save protection. B29 owns actually wiring the navigation and alias edits to those actions. |
| GA15 | A pending cleanup keeps Retry and Finish later available with the host operation ID. The host journal and B20 pending map own persistence and refresh. |
| GA16 | Failed remote revoke shows the validated issued ID and B25's exact packaged worker revoke command. Copy explicitly says issued tokens have no expiry. |
| GA17 | Offline removal belongs to B28 and the host. |
| GA18 | Rejection, commit failure and uncertain exchange render the reported remote revoke and local cleanup independently. Tests cover revoked, failed and unknown remote outcomes and not-needed, removed and failed local outcomes. Prior credential preservation remains host-owned. |
| GA19 | Uses B20's single-flight preflight and focus intent; the component focuses only when the mount consumes the exact current intent. Tests reject stale focus and confirm the current target. |
| GA20 | Code entry tests cover full paste, normalization, arrows, Backspace, incomplete feedback and focus. B24 owns shared readiness copy and report, and the Machines list owns filtered-selection tabindex. |

## Scoped checks

| Command run from the assigned worktree | Result |
| --- | --- |
| `npx jest --config libs/frontend/machines-ui/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/machines-ui/src/lib/components/add-machine-pane/machine-tunnel-key-step.component.spec.ts libs/frontend/machines-ui/src/lib/components/add-machine-pane/machine-pairing-step.component.spec.ts` | Passed, 16 tests in two suites. |
| `npx ngc --noEmit --project libs/frontend/machines-ui/tsconfig.lib.json` | Passed, exit 0. Two NG8107 warnings in existing files at `ui/src/lib/patterns/settings-layout/settings-layout.component.ts:200` and `machines-ui/src/lib/components/machine-settings-editor/machine-settings-editor.component.ts:443`. No diagnostics in the new steps. |
| `npx eslint libs/frontend/machines-ui/src/lib/components/add-machine-pane/machine-tunnel-key-step.component.ts libs/frontend/machines-ui/src/lib/components/add-machine-pane/machine-tunnel-key-step.component.spec.ts libs/frontend/machines-ui/src/lib/components/add-machine-pane/machine-pairing-step.component.ts libs/frontend/machines-ui/src/lib/components/add-machine-pane/machine-pairing-step.component.spec.ts` | Passed, exit 0 with no output. |

## Design reference and remaining verification

Reviewed Ptah browser screenshots of the approved Revision 1 prototype at 1280 × 900 on Tunnel-only key and Manual pairing. The implementation follows §14.8 for the sixth probe, TTL seconds and token lifetime, plus D17/D18/D24/D26 for tunnel setup and cleanup. Jest verifies rendered component DOM. Live Electron visual, keyboard and clipboard verification awaits the B28/B29 mounts. Real-SSH verification, persistence across application exit, and both CLI hosts remain coordinator integration coverage. A lost transport reply may expose only a generic error until the host journal or refreshed machine row yields a durable operation ID.
