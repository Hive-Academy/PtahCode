# B22 · Shared machine settings editor

Implemented B22.1 and B22.2 and wired the B20a host-key contract into the renderer. The shared, standalone OnPush editor serves Add step 2 and Change profile through one typed interface. The renderer requests changes through `MachinesStore`, which delegates transport to `MachinesApi`.

## Changed files

| File | Change |
| --- | --- |
| `libs/frontend/machines-ui/src/lib/components/machine-settings-editor/machine-settings-editor.component.ts` | Shared profile cards, effective-settings diff, overrides and reset controls, required-action preview, and editor host-key proof UI. |
| `libs/frontend/machines-ui/src/lib/components/machine-settings-editor/machine-settings-editor.component.spec.ts` | Five DOM tests covering both mount contracts, edits and resets, field errors, gate previews, exact labels and proof output. |
| `libs/frontend/machines-ui/src/lib/services/machines-api.ts` | Explicit shared parameter and result types for observe and apply. Existing parameter validation and transport handle the B20a fields and result. |
| `libs/frontend/machines-ui/src/lib/services/machines-api.spec.ts` | Three new cases for proposed-profile observation, valid paste proof and typed mismatch, and rejection of paste proof outside the paste policy. |
| `libs/frontend/machines-ui/src/lib/services/machines-store.ts` | Proposed-policy binding, trimmed paste proof, explicit renderer confirmation, Apply readiness, and retirement of editor observations and responses. |
| `libs/frontend/machines-ui/src/lib/services/machines-store.spec.ts` | Four new cases for LAN-to-Remote confirmation, trimmed paste and distinct host outcomes, delayed checks on edit/restore/re-read, and retaining the saved pin for an unchanged effective policy. |
| `.ptah/specs/TASK_2026_2376_fb80/reports/B22-report.md` | Renderer handoff and check evidence. |

Existing tests and assertions were preserved. The store test harness gained a `profileApply` mock.

## Mount contract for B23, B28 and B29

Import `MachineSettingsEditorComponent` from `components/machine-settings-editor/machine-settings-editor.component.ts`. Its selector is `ptah-machine-settings-editor`. The mount owns the draft and writes back every accepted edit, so changes can synchronously retire earlier proof.

| Input or output | Binding |
| --- | --- |
| `mode`, `editor` | Required. Use `'add'` or `'change-profile'` and a `MachineSecurityEditorViewModel`. The editor reads `saved`, `draft`, `effective`, `changed` and `applyResult`. Add can start with a null draft and keep the selected profile in the wizard until Continue. Resolve its effective settings with `resolveMachineSecurityProfile`. Change profile passes `securityFlow().editor` from the active editor flow. |
| `machineSecurity` | Optional saved `MachineSecurityViewModel` for required-action preview. The preview reads host trust, tunnel verification and cleanup, credential protection and keyring availability. |
| `hostKey` | Change profile supplies `MachineSettingsHostKey`. Map `state` to the active `flow.hostKey`, `required` to `store.securityEditorNeedsHostKey()`, `reading` to `flow.pending.includes('host-key-observe')`, and `canApply` to `store.canApplySecurityProfile()`. Add leaves this empty and uses the B23 host-key step. Re-reads and editing remain available during an observation. |
| `busy`, `fieldErrors`, `error` | `busy` defaults to false and locks editing and actions during a commit or validation the mount must finish before editing. A host-key read has its own `reading` state. Pass display-safe per-field messages keyed by `MachineSecurityField` and a display-safe general error, such as `flow.error?.message`, when available. |
| `recommendedPreset` | Defaults to `'remote-vps'` and can be overridden. The badge leaves selection in the mount's control. |
| `profileChange`, `resetRequested` | `profileChange` emits a complete profile. `resetRequested` emits `{ field, profile }` with a field or `'all'` and the reset profile. Both update the wizard draft in Add or call `setSecurityProfile(profile)` in Change profile. Keep the form and field-error state in sync with the edit. |
| `apply`, `cancelRequested` | `apply` emits the current profile. Add uses `prepareSecurityDraft(alias, profile)` and advances after success. Change profile calls `applySecurityProfile()` and uses the typed result. `cancelRequested` emits void. The mount closes the flow and owns return focus. |
| `expectedFingerprintChange`, `readHostKey`, `checkFingerprint`, `confirmFingerprint` | Wire Change profile to `setExpectedFingerprint(text)`, `observeSecurityHostKey()`, `checkEditorFingerprint()` and `confirmEditorFingerprint()`, respectively. The editor uses Apply for host-side verification and persistence. |

## Reuse and acceptance

- The profile cards follow the provider wizard's native radio and bordered label pattern. The editor reuses `ptahBadge`, `ptah-disclosure`, `ptah-setting-row` with `ptahSelect`, `ptahButton`, `ptah-form-actions`, `ptah-description-list`, and `ptah-alert`. The ordered requirement list follows Machines Intro. Proof uses `ptah-field`, `ptahInput`, and the existing `CopyCommandComponent` for the observed fingerprint. The editor adds no animation.
- **GA7** The preview identifies a changed SSH host-key, tunnel-key or token-storage requirement and explains revalidation and reconnect before Connected. LAN to Remote requires a proposed-policy read and explicit confirmation before Apply. The store consumes the host's resulting machine state. Connection revalidation and reconnect remain host-owned.
- **GA8** Preset changes keep every explicit override. Advanced distinguishes following a preset from expressly choosing the same value. Per-field Reset uses the shared reset helper. Reset all clears overrides. The preview shows explicit equal values, saved-to-draft changes, weaker fields, the Custom label, and when an override drops the required tunnel-key gate.
- **GA9** SSH host key, SSH tunnel key and token storage are marked “Current connection.” Workspace access mode, permission ceiling, token lifetime and audit retention use the exact “Saved — enforced in a later update” label. Workspace scope is marked for future enrollment. Change profile previews the current grant separately in its copy.
- **GA10** Editor profile edits, fingerprint edits, and re-reads retire the observation and advance the existing generation so delayed results cannot restore proof. Returning to an old value leaves the earlier check retired. Effective paste requires a fresh local match, then sends the observation ID and the trimmed expected fingerprint. Effective confirm requires explicit acknowledgement of the displayed observation. The auto-pin policy uses a fresh observed candidate when required. Fresh local and host mismatches have different messages from stale proof. A host mismatch retires the candidate and disables Apply until a fresh observation and match.

## Store contract additions

- `securityEditorNeedsHostKey` is a computed signal. It covers effective policy changes and proof flows with an observation or retired check.
- `canApplySecurityProfile` is a computed signal and the store's submission gate. It permits a profile edit with the same effective host-key policy to retain the saved pin if no editor check needs renewal.
- `confirmEditorFingerprint()` returns whether the renderer recorded acknowledgement of the current observation under effective `confirm`. Optional `hostKey.editorConfirmed` carries that acknowledgement and is reset with proof. The existing saved/draft `confirmSecurityHostKey()` action remains available for the other flows.
- Existing editor model fields, profile setters, paste comparison and reset helper names are preserved. The B20a additions are sourced from the shared types. The renderer supplies `proposedProfile` only for a saved-machine editor read whose effective host-key policy differs from the saved policy. The `fingerprint-mismatch` apply result stays in `editor.applyResult` until an edit or re-read. RPC payloads add only the approved profile and proof data.

## Verification

Ran the following from the assigned worktree root, sequentially.

```sh
npx jest --config libs/frontend/machines-ui/jest.config.ts --runInBand --coverage=false --runTestsByPath \
  libs/frontend/machines-ui/src/lib/components/machine-settings-editor/machine-settings-editor.component.spec.ts \
  libs/frontend/machines-ui/src/lib/services/machines-api.spec.ts \
  libs/frontend/machines-ui/src/lib/services/machines-store.spec.ts

npx tsc --noEmit --project libs/frontend/machines-ui/tsconfig.lib.json

npx eslint \
  libs/frontend/machines-ui/src/lib/components/machine-settings-editor/machine-settings-editor.component.ts \
  libs/frontend/machines-ui/src/lib/components/machine-settings-editor/machine-settings-editor.component.spec.ts \
  libs/frontend/machines-ui/src/lib/services/machines-api.ts \
  libs/frontend/machines-ui/src/lib/services/machines-api.spec.ts \
  libs/frontend/machines-ui/src/lib/services/machines-store.ts \
  libs/frontend/machines-ui/src/lib/services/machines-store.spec.ts
```

| Check | Result |
| --- | --- |
| Focused Jest | Exit 0. All 69 tests passed across three suites. |
| Library TypeScript check | Exit 0. |
| ESLint on six changed TypeScript files | Exit 0 with zero errors. Two `max-lines` warnings for the new inline-template editor and the existing store. |
| Ptah diagnostics on the same six paths | Zero diagnostics in the requested files. Reported the eight existing TS2737 BigInt diagnostics in `capability-id-codec.ts`, `attention-identity.ts` and `pairing-code.ts` under the tool's inferred target. The explicit project typecheck passed. |

Inspected the rendered approved prototype for Add step 2 with Advanced open and the Machines Change profile panel using Ptah browser screenshots. Jest rendered the Angular component in both modes and exercised the interaction contract. Electron visual review, actual assistive technology behavior, live SSH and host integration remain for mount and integration batches. The B22 scope provides the shared component and store contract. The wizard and Machines mounts belong to later batches.

All work is in the assigned worktree. No commit, push, batch manifest update, Nx, build, serve, e2e or package target.
