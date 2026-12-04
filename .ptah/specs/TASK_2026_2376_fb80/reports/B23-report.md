# B23 — Host key, workspace and summary steps

Implemented three standalone Angular OnPush steps and their DOM tests in the assigned worktree. The steps take typed signal inputs and emit user actions. The Add, repair and Fix mounts own navigation, focus, flow identity and store calls.

## Changed files

All six TypeScript files are under `libs/frontend/machines-ui/src/lib/components/add-machine-pane`.

| Batch item | File | Behavior |
| --- | --- | --- |
| B23.1 | `machine-host-key-step.component.ts` | Renders the final SSH endpoint, observed fingerprint, effective-policy proof and typed failure states. Gates advancement on accepted active proof. |
| B23.2 | `machine-host-key-step.component.spec.ts` | Six DOM cases cover Remote, LAN, Strict, stale edit and re-read, changed observation, mismatch and two kinds of SSH read failure. |
| B23.3 | `machine-workspaces-step.component.ts` | Renders discovery and manual ID entry, exact grant review and explicit All bound to the inventory ID. |
| B23.4 | `machine-workspaces-step.component.spec.ts` | Six DOM cases cover exact subset selection, empty and untouched selection, All reconfirmation after an addition, preset overrides, manual ID validation, and distinct discovery states. |
| B23.5 | `machine-summary-step.component.ts` | Presents the accepted machine's reported grant, independent status values, fingerprint, effective settings and advisories. |
| B23.6 | `machine-summary-step.component.spec.ts` | Three DOM cases cover the accepted row ID, independent status updates, grant states, Remote advisory, TTL and future-enforcement copy. |

The seventh deliverable is this report. Loaded the worktree skills `angular-developer`, `angular-frontend-patterns`, `nx-workspace-architect` and `ui-ux-designer`.

## Frozen mount contract for B28 and B29

Import each component directly from its file in `components/add-machine-pane`. Required inputs have no default. Unspecified optional booleans default to false.

| Component and selector | Inputs | Outputs and wire-up |
| --- | --- | --- |
| `MachineHostKeyStepComponent` / `ptah-machine-host-key-step` | Required `alias: string`, `state: MachineSecurityFlowViewModel['hostKey']` and `policy: MachineSecuritySettings['hostKey']`. Bind the effective draft or saved host-key policy for this target. Bind `reading` and `confirming` to the matching entries in `flow.pending`. `busy` locks the step during unrelated operations. `readFailed` and `confirmFailed` represent scoped transport errors from the corresponding actions. `continueLabel` defaults to “Continue”. | `expectedFingerprintChange: string` → `setExpectedFingerprint(text)`. `readHostKey: void` → `observeSecurityHostKey()`. `confirmHostKey: void` → `confirmSecurityHostKey()`. `continueRequested: void` → advance Add or repair, or finish the host-key stage in Fix. |
| `MachineWorkspacesStepComponent` / `ptah-machine-workspaces-step` | Required `state: MachineSecurityFlowViewModel['workspaces']`, `scope: MachineSecuritySettings['workspaceScope']` and `accessMode: MachineSecuritySettings['workspaceAccess']`. Use the effective settings. Bind `loading` to the pending inventory read and `busy` to any unrelated lock. `inventoryChanged` maps to `flow.pairing?.status === 'inventory-changed'` for the cleared-inventory case. `discoveryFailed` represents a scoped transport read failure when the inventory result is absent. | `refreshRequested: void` → `loadSecurityInventory()`. `selectionChange: MachinePairingSelection \| null` → `setSecurityWorkspaceSelection(selection)`. `continueRequested: void` → advance with the current accepted selection. |
| `MachineSummaryStepComponent` / `ptah-machine-summary-step` | Required `summary: RemoteMachine`, from the active flow's successful `summary`. Supply `security: MachineSecurityViewModel \| null` from `machineSecurity(summary.machineId)()` for live status and the worker grant. Defaults to null. A view model with a different machine ID is ignored. | `openInMachines: string` → select the emitted accepted machine ID through the existing Machines completion or selection path. |

Start reads on step entry in the mount when appropriate. Bind the store state after each action and retire scoped transport-failure flags when starting a new attempt. Back, Cancel and step-heading focus live in the surrounding pane. The host-key field stays mounted across reads and stale notices. The workspace step owns transient manual text and field errors.

## Reuse and acceptance

- **D16 and §14.1** Host key uses the existing field/input, alerts, form actions and `CopyCommandComponent`. Workspace inventory uses the skeleton, state panel, native labelled checkboxes with `ptahCheckbox`, and form section. Summary uses description-list rows, `PtahStatusComponent`, badges and alerts. The layout wraps long endpoints and stable IDs, and the loading skeleton suppresses animation under reduced motion.
- **AC2 and GA10** LAN displays the candidate and requests first-connection pinning. Remote requires explicit confirmation, and Strict requires valid expected fingerprint text and a host-confirmed match. The frozen store retires the operation on text edits and re-reads. The step gates confirmation and Continue on those states and distinguishes stale proof from a fresh mismatch, unreachable SSH and an OpenSSH version too old for the route. Tests model the store updates, including restoring prior text and re-reading the same fingerprint with a new observation ID. The final endpoint includes the resolved port, and the copy identifies the SSH config as the source of bastion trust. AC3, AC10 and AC13 wire and persistence guarantees are host-owned.
- **AC6, GA2 and GA4** A valid subset has at least one unique canonical ID. Undiscovered and stale inventory cannot qualify for All. Manual fallback emits only stable `ws_` IDs validated through the shared selection schema, with no raw paths. Trusted LAN allows explicit All, Remote and Strict require the effective override, and the selected mode stays explicit even if all individual rows are checked. All binds to the exact inventory ID and complete ID set. A change clears or invalidates the selection and requires a fresh choice. The worker-set comparison and any revocation on rejected exchange belong to the host enrollment flow.
- **GA9 and AC8** Summary separates current connection settings, future enrollment scope and saved preferences. The read-only preference carries the current read/write notice. Grant membership comes from the worker workspace list. The 10-minute pairing-code window is separate from issued-grant lifetime. The summary surfaces Remote “Not hardened” with the Machines Fix path and a Strict override that makes a verified tunnel key optional or offered.
- **AC11** DOM checks cover controls, labels, emitted events and status text. Ptah browser screenshots were reviewed for the approved Revision 1 prototype's Host key, Workspaces and Summary states. The assembled Electron keyboard, focus, screen-reader and narrow-layout review remains part of B28/B29 integration.
- GA1, GA3, GA5–GA8 and GA11–GA20 relate to pairing, storage, host operations, editor behavior, readiness, theme or mount work outside these leaf components.

## Decisions and residual risks

- The LAN pin action emits the same confirmation event as Remote and Strict. The frozen store and host select the policy-specific behavior. Continue requires a typed accepted result and an active observation. The confirmation result carries a fingerprint and the store owns operation and revision binding.
- All uses a native checkbox with a separate mode from individually selected rows. Changing an individual row after All emits an explicit subset. Inventory refresh clears the store's prior selection.
- The frozen inventory model carries state and revision without an observed timestamp. The stale panel gives the required refresh and reconfirmation action. Inventory age display would require a timestamp from the mount or store.
- A successful summary can precede the worker-grant fetch. The summary displays “Current grant unavailable” during that interval and updates when the live store view supplies the grant.
- Live SSH, pairing exchange, the desktop renderer mounts and shell focus remain integration verification. All changes were confined to the assigned worktree.

## Verification

Commands ran sequentially from the worktree root.

```sh
npx jest --config libs/frontend/machines-ui/jest.config.ts --runInBand --coverage=false --runTestsByPath \
  libs/frontend/machines-ui/src/lib/components/add-machine-pane/machine-host-key-step.component.spec.ts \
  libs/frontend/machines-ui/src/lib/components/add-machine-pane/machine-workspaces-step.component.spec.ts \
  libs/frontend/machines-ui/src/lib/components/add-machine-pane/machine-summary-step.component.spec.ts
npx tsc --noEmit --project libs/frontend/machines-ui/tsconfig.lib.json
npx eslint \
  libs/frontend/machines-ui/src/lib/components/add-machine-pane/machine-host-key-step.component.ts \
  libs/frontend/machines-ui/src/lib/components/add-machine-pane/machine-host-key-step.component.spec.ts \
  libs/frontend/machines-ui/src/lib/components/add-machine-pane/machine-workspaces-step.component.ts \
  libs/frontend/machines-ui/src/lib/components/add-machine-pane/machine-workspaces-step.component.spec.ts \
  libs/frontend/machines-ui/src/lib/components/add-machine-pane/machine-summary-step.component.ts \
  libs/frontend/machines-ui/src/lib/components/add-machine-pane/machine-summary-step.component.spec.ts
```

| Check | Result |
| --- | --- |
| Scoped Jest | Exit 0. Three suites, 15 tests passed. |
| Machines UI library typecheck | Exit 0. |
| ESLint on six changed TypeScript files | Exit 0 with zero warnings. |
