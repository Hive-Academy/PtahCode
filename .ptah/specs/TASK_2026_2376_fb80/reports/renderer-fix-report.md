# Renderer fix report for TASK_2026_2376_fb80

| Finding | Disposition | Confirmed behavior and fix |
| --- | --- | --- |
| M1 · Draft cancellation loses cleanup obligation (GA15) | Fixed | The store retains the original draft reference during cancellation and after a failed reply. Cancellation is single-flight and retires outstanding callbacks. Add, repair and Fix show **Retry cleanup** after failure and retry the same reference. A confirmed pending tunnel outcome goes through the existing `pendingTunnelCleanup` tracking and saved-row handoff. The store blocks replacement of a draft-owning flow until it is closed. |
| M2 · A newer state push can suppress paired success | Fixed | A paired reply settles only for the original generation, machine, and draft ID/revision. Its machine and security revision must match the request's identity and minimum revision. The monotonic row merge keeps newer security and supplies that row to Summary. Replies from retired flows remain stale. |
| Minor 1 · Refusals show transport errors or disappear | Fixed | Add/repair and Fix display fixed messages for `busy`, `blocked` and `stale`. Host-key, tunnel and inventory transport indicators are driven by the `error` arm. Pairing refusals now render in the pane. |
| Minor 2 · Legacy rows cannot be removed | Fixed when the host returns a revision | The standard remove entry point refreshes a row that lacks security and uses the revision returned for that same machine. The existing typed `removed` result gates row deletion. If the refresh still omits security, the active RPC contract blocks removal. |
| Minor 3 · Older security revisions suppress connection pushes | Fixed | The reducer preserves the newest security snapshot and applies the push's connection state, retry time, version information, last-seen time and session reattach behavior. |
| Minor 4 · Invalid issued ID hides revoke help (GA16) | Fixed | Both pairing and Machines show fixed guidance to list worker grants, identify the grant and revoke it on the machine. The invalid value stays out of the DOM and the copy command is absent. Valid public IDs still produce the exact validated command. |
| Minor 5 · Store accepts stale host-key confirmation | Fixed | `confirmSecurityHostKey` refuses stale observations before sending an RPC, including after the user restores the previous fingerprint text. |

## M2 backend ordering

- [machine-enrollment.ts:367–378](../../../../libs/backend/remote-machines/src/lib/machine-enrollment.ts#L367) checks the enrollment binding, commits the credential, then returns `paired`.
- [machines-service.ts:1544–1549](../../../../libs/backend/remote-machines/src/lib/machines-service.ts#L1544) binds the backend enrollment to the machine generation, machine revision, and draft. After enrollment returns, the successful branch updates the connection credential, calls `publish(machine)` and awaits `profileSummary(machine)`. [machines-service.ts:1582–1605](../../../../libs/backend/remote-machines/src/lib/machines-service.ts#L1582)
- `publish` increments the revision synchronously before starting the state broadcast. The broadcast obtains the revisioned security snapshot and sends `MACHINES_STATE`. The RPC handler waits for the service result before wrapping it in `status: 'paired'`. The enrollment-induced revision can therefore reach the renderer before the reply. A push with the same revision as the reply fit the old comparison. The regression covers the stricter case where renderer state has advanced beyond the reply's snapshot by delivery time. [machines-service.ts:594–604](../../../../libs/backend/remote-machines/src/lib/machines-service.ts#L594), [machines-service.ts:780–813](../../../../libs/backend/remote-machines/src/lib/machines-service.ts#L780), [machines-rpc.handlers.ts:479–485](../../../../libs/backend/remote-machines/src/lib/machines-rpc.handlers.ts#L479)

## Files and contract additions

Paths below are relative to `libs/frontend/machines-ui/src/lib/`.

| Files | Changes |
| --- | --- |
| `services/machines-store.ts` and `services/machines-store.spec.ts` | Draft cancellation and retry, pairing acceptance, legacy standard removal, stale security merge and host-key guard. A rejected list refresh reports a fixed error and cannot strand the cancellation in flight. |
| `components/add-machine-pane/add-machine-pane.component.ts` and `add-machine-pane.component.spec.ts` in the same directory | Retry action and outcome feedback in Add and repair. |
| `components/machines-view/machine-overview.component.ts` | Fix retry action and typed outcome feedback. |
| `components/add-machine-pane/machine-pairing-step.component.ts` and `machine-pairing-step.component.spec.ts` in the same directory | Fixed GA16 recovery instructions in the pairing step. |
| `components/machines-view/machine-security.component.ts` and `machine-security.component.spec.ts` in the same directory | GA16 recovery instructions in Machines and the Fix refusal regression through the real overview mount. |
| `utils/machine-copy.ts` | Shared renderer-owned refusal, draft retry and revoke fallback copy. |

The B20 store contract adds `MachineSecurityOperation = … | 'draft-cancel'` and optional `MachineSecurityFlowViewModel.draftCancelFailed`. The existing `closeSecurityFlow` method returns the same `MachineSecurityOutcome<MachinesTunnelCleanupResult>` union. A failed attempt retains the draft and sets the failure field. Host-confirmed pending outcomes continue to use the existing `MachineSecurityCleanupViewModel`. Every existing contract name and field is preserved. The RPC shapes and shared types are unchanged.

## Regression tests

| Spec | Added or extended coverage |
| --- | --- |
| `machines-store.spec.ts` | Added **keeps the draft until cancellation is confirmed and retries the same reference**, including a concurrent close refusal. Added **settles a paired reply behind a newer push only for a current flow**, with current and retired cases. Added **refreshes a legacy row to obtain the revision for standard removal**, covering both an unresolved refresh and a successful retry. Added **applies connection and session changes from a push with an older security revision**. Extended **retires a confirmation immediately when the fingerprint text is edited and restored** with assertions for the blocked result and zero extra confirm RPCs. |
| `add-machine-pane.component.spec.ts` | Added **keeps the pane open until draft cleanup is confirmed on retry**, covering rejected RPC and failed transport result before success. Added **shows a %s host-key read refusal with fixed copy**, covering busy, blocked and stale. Updated the existing assertion in **keeps Profile open when the host echoes a stale draft** from “Could not prepare” to “The machine security settings changed.” The stale refusal now gets its own copy. |
| `machine-pairing-step.component.spec.ts` | Added **shows manual revoke guidance when an issued ID cannot be validated**. |
| `machine-security.component.spec.ts` | Added **shows manual revoke guidance in Machines without rendering an invalid ID** and **shows a busy keyring refusal in Fix while a host-key read is pending**. |

## Legacy removal contract

The active shared schema requires `revision` for both removal modes and the host parses it before dispatch. The service normally supplies a revisioned profile summary, including for legacy registry entries, and can fall back to a connection-only row if building that summary fails. The refresh uses the existing list API to recover the revision without changing the Electron and CLI contract. [rpc-machines.types.ts:833–842](../../../../libs/shared/src/lib/types/rpc/rpc-machines.types.ts#L833), [machines-rpc.handlers.ts:203–207](../../../../libs/backend/remote-machines/src/lib/machines-rpc.handlers.ts#L203), [machines-service.ts:845–853](../../../../libs/backend/remote-machines/src/lib/machines-service.ts#L845)

## Checks

Commands ran from the worktree root, one heavy check at a time. The `machine-security.component.spec.ts` suite exercises the overview and the security card.

- Jest passed all 121 tests across five suites. The first run exposed a regression-test timing issue. The Fix test now dispatches the click in the same turn as the new pending read, before Angular disables the already-rendered control, so the store's busy refusal is exercised.
- Angular compilation passed with two NG8107 optional-chain warnings in untouched files, `settings-layout.component.ts:200` and `machine-settings-editor.component.ts:443`. The initial run caught the required removal revision missed by the mocked RPC. The final implementation refreshes legacy rows and uses the existing strict RPC shape.
- ESLint passed with zero errors and three `max-lines` warnings in files already over the limit, `add-machine-pane.component.ts`, `machine-overview.component.ts` and `machines-store.ts`.

```sh
npx jest --config libs/frontend/machines-ui/jest.config.ts --runInBand --coverage=false --runTestsByPath \
  libs/frontend/machines-ui/src/lib/services/machines-store.spec.ts \
  libs/frontend/machines-ui/src/lib/components/add-machine-pane/add-machine-pane.component.spec.ts \
  libs/frontend/machines-ui/src/lib/components/add-machine-pane/machine-pairing-step.component.spec.ts \
  libs/frontend/machines-ui/src/lib/components/machines-view/machines-view.component.spec.ts \
  libs/frontend/machines-ui/src/lib/components/machines-view/machine-security.component.spec.ts
npx ngc --noEmit --project libs/frontend/machines-ui/tsconfig.lib.json
npx eslint \
  libs/frontend/machines-ui/src/lib/components/add-machine-pane/add-machine-pane.component.ts \
  libs/frontend/machines-ui/src/lib/components/add-machine-pane/add-machine-pane.component.spec.ts \
  libs/frontend/machines-ui/src/lib/components/add-machine-pane/machine-pairing-step.component.ts \
  libs/frontend/machines-ui/src/lib/components/add-machine-pane/machine-pairing-step.component.spec.ts \
  libs/frontend/machines-ui/src/lib/components/machines-view/machine-overview.component.ts \
  libs/frontend/machines-ui/src/lib/components/machines-view/machine-security.component.ts \
  libs/frontend/machines-ui/src/lib/components/machines-view/machine-security.component.spec.ts \
  libs/frontend/machines-ui/src/lib/services/machines-store.ts \
  libs/frontend/machines-ui/src/lib/services/machines-store.spec.ts \
  libs/frontend/machines-ui/src/lib/utils/machine-copy.ts
```

The component tests exercise rendered Angular DOM. I checked the Gate 1.7 revision 1 prototype in a 1280 × 850 headless browser screenshot. [Design prototype](../prototype/index.html)

Live Electron and CLI integration, including live SSH, were outside the requested checks.

## Residual risks

- A host that persistently supplies a revisionless row cannot process standard removal under the existing RPC schema. Supporting that case requires a host and shared-contract change outside the renderer scope.
- A lost reply after a host-committed cancellation is ambiguous. The host deletes the draft before cleanup and a repeated cancel can return stale. The renderer retains the obligation and refuses a clean exit in that case. Durable tunnel recovery still relies on the host cleanup record, and the renderer's unconfirmed-draft flag lasts for the store lifetime. [machines-service.ts:904–908](../../../../libs/backend/remote-machines/src/lib/machines-service.ts#L904), [machines-service.ts:980–1009](../../../../libs/backend/remote-machines/src/lib/machines-service.ts#L980)
- Backend ordering was established by reading the service and RPC handler. The regression uses a simulated revisioned push and delayed reply, so real transport scheduling remains unmeasured.
