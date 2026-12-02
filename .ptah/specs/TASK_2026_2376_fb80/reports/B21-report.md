# B21 — Wizard stepper and Machines list parity

## Changes

| File under `libs/frontend/machines-ui/src/lib/components/` | Change |
| --- | --- |
| `add-machine-pane/machine-stepper.component.ts` | Added the standalone OnPush progress navigation. It follows the provider setup wizard’s ordered list, current-step semantics and completed-step buttons, and uses the existing Ptah button and badge directives. |
| `add-machine-pane/machine-stepper.component.spec.ts` | Added coverage for the seven steps, current/completed/skipped labels, decorative marker semantics, valid revisits, busy controls and the reduced-motion class. |
| `machine-list/machine-list.component.ts` | Kept the shared inbox row, status marker, search control and loading/empty/error/retry surfaces. Added frozen-store profile and risk metadata, wrapping for narrow panes, a no-match status announcement and a stable roving focus target. |
| `machine-list/machine-list.component.spec.ts` | Added two regressions covering filtered-selection focus and reactive security data with narrow-pane wrapping classes. Existing tests and assertions are intact. |
| `machines-view/machines-page-header.component.ts` | Matched the wrapping title/action layout in the prototype while retaining the approval count and existing Add action. |

## Acceptance and contract

- B21.1–B21.2 and §14.1. The progress landmark contains Machine, Profile, Host key, Tunnel key, Workspaces, Pairing and Summary in order. Exactly one step exposes `aria-current="step"`. Completed and skipped steps have screen-reader text. At `md` the host is an 11-rem rail and the steps stack. Below `md` they wrap across rows. Completed earlier steps are native buttons. Busy state disables them, and the component also guards the emitted event. The stepper introduces no animation, and its buttons suppress transitions under reduced motion.
- B21.3–B21.4 and GA20 row 23. An edited query resets the roving target. If matches remain, the selected row is the Tab entry when visible and the first result is the entry when selection is hidden. Arrow Up, Arrow Down, Home and End move actual DOM focus and transfer the single `tabindex="0"` within visible results. The regression leaves a stale prior focus position before searching by alias and verifies that navigation leaves selection untouched. Native button activation still selects a row. Clearing search restores the visible selection as the Tab entry.
- §14.2 and §14.5 rows 22–23. Rows still show sanitized identity, search by name or SSH alias, preserve existing status and last-seen wording, and retain loading, empty, error and retry behavior. Security-aware rows read `MachinesStore.machineSecurity(machineId)()` for saved profile, effective custom status, connectivity and risk hints. The store’s Blocked state replaces the displayed Connected label even when the legacy state is connected. Legacy rows without a security snapshot retain their old state. Row content wraps, including long unbroken machine names. Loading skeletons respect reduced motion.
- B21.5 and §14.5 rows 14 and 29. The existing Add button has a visible accessible name, emits `add`, and retains `data-testid="machines-add"` for shell focus restoration. The title and existing approvals/action group wrap at narrow widths.
- GA6, GA7 and GA11 have a display boundary here. B21 renders the connectivity and pending first-connect state reported by the store. Revalidation, reconnect and migration behavior belong to the host and store. GA12–GA15 have a stepper boundary here. The stepper reflects the pane’s skipped and busy inputs, and emits a navigation request for the pane to validate and handle. Cleanup, verified-key preservation and rollback remain with the owning pane and services. GA1–GA5, GA8–GA10 and GA16–GA19 exercise other surfaces or host/store behavior. GA20 rows 18 and 27 belong to pairing and readiness respectively. The shared light focus-ring token and its contrast verification belong to the theme work.
- D15/D16 reuse follows the existing inbox row and search, provider wizard semantics, Ptah controls and Machines store. The production files in this batch have no RPC traffic, credential handling or logging. The services and host contracts are untouched.

## Assembly handoff

| Binding | Contract |
| --- | --- |
| `ptah-machine-stepper` / `MachineStepperComponent` | Import from `add-machine-pane/machine-stepper.component.ts`. Exported `MachineWizardStep` values are `alias`, `profile`, `host-key`, `tunnel-key`, `workspaces`, `pairing` and `summary`. |
| `currentStep` | Required `MachineWizardStep`. The current step takes precedence over any stale completion or skip entry. |
| `completedSteps`, `skippedSteps` | Readonly step arrays, each defaulting to empty. Skipped takes precedence over completed. Only completed, unskipped steps before the current one can be revisited. |
| `busy`, `label` | `busy` defaults to false. `label` names the navigation landmark and defaults to “Add machine progress”. A repair pane can supply its own accessible label. |
| `stepRequested` | Emits the requested `MachineWizardStep`. The pane owns validated transitions, any rollback, and moving focus to the new step heading. |
| `ptah-machines-page-header` | Existing `pendingApprovals` input defaults to 0. `add` emits void. The shell can still focus the Add button via `[data-testid="machines-add"]`. |

## Decisions and residual risks

- The pane supplies explicit completed and skipped arrays so going back does not infer that intervening prerequisites are satisfied. The stepper is ready for assembly in the existing wizard host.
- Blocked uses the existing red error marker and its label override. The marker’s internal state remains `unpaired` in the DOM, while its visible and accessible text is “Blocked”. This keeps the state component and shared connection union outside this batch’s write set.
- Inspected rendered screenshots of the approved `prototype/index.html` Add and Machines screens at 400 px and 1280 px, using the B21 read set for the rail, wrapped header and row hierarchy. Jest verifies structural wrapping classes. Electron layout, keyboard behavior in the fully assembled wizard and screen-reader output remain for renderer integration review.

## Verification

| Command | Result |
| --- | --- |
| `npx jest --config libs/frontend/machines-ui/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/machines-ui/src/lib/components/add-machine-pane/machine-stepper.component.spec.ts libs/frontend/machines-ui/src/lib/components/machine-list/machine-list.component.spec.ts` | Exit 0. Two suites, 12 tests passed. |
| `npx tsc --noEmit --project libs/frontend/machines-ui/tsconfig.lib.json` | Exit 0. |
| `npx eslint libs/frontend/machines-ui/src/lib/components/add-machine-pane/machine-stepper.component.ts libs/frontend/machines-ui/src/lib/components/add-machine-pane/machine-stepper.component.spec.ts libs/frontend/machines-ui/src/lib/components/machine-list/machine-list.component.ts libs/frontend/machines-ui/src/lib/components/machine-list/machine-list.component.spec.ts libs/frontend/machines-ui/src/lib/components/machines-view/machines-page-header.component.ts` | Exit 0, zero errors. One pre-existing `@typescript-eslint/no-non-null-assertion` warning in the list test’s search helper. |
| `ptah_get_diagnostics` on the five changed source/spec files | Zero diagnostics in requested files. Reported the eight existing TS2737 diagnostics noted in B20 for BigInt literals in `capability-id-codec.ts`, `attention-identity.ts` and `pairing-code.ts` under its inferred target. The explicit project typecheck passed. |
