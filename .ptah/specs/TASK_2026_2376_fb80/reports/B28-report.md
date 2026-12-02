# B28 — Machine security detail, Fix and Remove

## Changed files

| File under `libs/frontend/machines-ui/src/lib/components` | Change |
| --- | --- |
| `machines-view/machine-security.component.ts` | Security and current workspace grant cards, keyring result focus, and pairing compensation. |
| `machines-view/machine-security.component.spec.ts` | Card and overview DOM tests. The overview tests exercise the real store and leaf components with mocked RPC responses. |
| `machines-view/machine-overview.component.ts` | Mounts Change profile and Fix, gates tunnel actions on trust, and handles typed standard and local-only Remove. |
| `machine-status/machine-status.component.ts` | Adds a Blocked marker to the existing glyph path and renders tunnel advisories independently of connectivity. |
| `machine-status/machine-status.component.spec.ts` | Adds two security-state cases. All existing tests and assertions were kept. |

## B29 mount contract

- `ptah-machine-security` requires `[security]="row"` with the matching `MachineSecurityViewModel`. Optional inputs are `busy`, `storageCheck` (machine ID, flow generation, pending flag, typed result and failure flag), `pairing` (machine ID and typed pairing result), `focusIntent` and `consumeFocus`. The `fix`, `reverify`, `changeProfile` and `checkKeyring` outputs each emit the originating machine ID. The card displays the store's current workspace grant independently of saved preferences and pairing compensation.
- The existing overview mount still takes `machine`, `banners`, `busy`, `confirmingRemove` and `actionError`. It resolves the saved row through `machineSecurity(machineId)`. It opens Fix or Change profile in the detail surface. A shell that needs to return a row to Fix can select that row, open `store.openSecurityFlow({ kind: 'fix', machineId })`, and mount the overview. The overview adopts a matching Fix or editor flow. Add and locked repair keep their own mounts.
- Change profile mounts B22's shared editor with the active `editor`, saved security state, and `MachineSettingsHostKey`. Profile and reset events write to `setSecurityProfile`. The proof controls call `setExpectedFingerprint`, `observeSecurityHostKey`, `checkEditorFingerprint` and `confirmEditorFingerprint`. The store provides `securityEditorNeedsHostKey` and `canApplySecurityProfile`. An accepted `applySecurityProfile` result returns to the overview.
- Fix mounts B23's host-key step first when trust needs attention or Re-verify was requested. The method comes from the effective host-key policy. Fix mounts B27's tunnel step once trust is verified, with effective policy, saved tunnel state and cleanup ID, the matching tracked cleanup outcome, and B20's scoped focus intent. Verified installs are saved with the locked draft. Only the matching operation ID can be promoted when the saved row still reports it as staged cleanup. Cleanup retries use the owning draft reference or the saved machine ID and revision. Closing uses the frozen cancellation path. Plaintext recovery routes through the existing `repair` output. Re-pair is disabled while cleanup is pending.
- Keep the shell's existing `askRemove` and `cancelRemove` bindings and its target-ID confirmation. Overview calls `removeWithProfile` for additive rows, and keeps the `removeMachine` output for the legacy path. Bind `(removed)` in B29 to clear the shell Remove target and retain the typed `MachineRemovalNotice` outside the row subtree. Use the exported `machineRemovalMessage(notice)` for the shell announcement. This matters when the last row is removed and the overview unmounts. The notice names the originating row and carries the exact host outcome. Match pending orphan cleanup through the store's existing map.
- Pass `[pairingOutcome]` with the originating machine ID and typed result if a compensation outcome should remain visible on return from pairing. The card shows it only while that row is selected. The active manual pairing step remains the primary place for immediate rejection and cleanup feedback.

## Reuse and decisions

- Used `SurfaceCardComponent`, description-list rows, `PtahStatusComponent`, badges, alerts and buttons. The header uses the existing `MachineStatusComponent` with additive input. Existing list rows already derive Blocked and tunnel hints. Their presentational adapter still uses the unpaired marker for Blocked.
- Reused the B27 tunnel step and its B24 checklist for all six probes. The approved host-supplied terminal fallback uses `CopyCommandComponent` through the tunnel step or Remove cleanup result. Issued-ID help uses B25's validated `buildRevokeCommand` and the existing copy control. Only the token ID and operator command are shown for a failed self-revoke.
- Kept the labelled and described inline Remove alertdialog, added focus containment, and kept Cancel first with Escape and focus return to More machine actions. Local-only is offered when trust blocks remote removal or tunnel cleanup is pending. It sends only the local-only mode. The confirmation describes the retained account and forwarding policy.
- Reviewed screenshots of the approved Revision 1 prototype's Machines security detail, Fix and Remove at 1280 × 950 through Ptah Browser. The approved inline Remove behavior and the binding acceptance criteria govern the implementation. The prototype uses a scrim and includes obsolete grant-expiry language. Component DOM was verified in Jest. Live Electron design and assistive-technology checks remain for assembly.

## Gate coverage

| Gate | B28 evidence and integration owner |
| --- | --- |
| GA1 | Pairing command and TTL are owned by the existing host and B25/B27 builders. B28 consumes the typed enrollment outcome. |
| GA2 | Workspace canonicalization stays in discovery/manual enrollment. The card reads the authoritative current grant. |
| GA3 | B25's copy control handles confirmation and failure for revoke and terminal commands. |
| GA4 | The profile scope is a future-enrollment setting. Explicit All and inventory revalidation stay in Add/repair and the host. |
| GA5 | A scoped rejected-grant result shows expected and returned workspace IDs plus both compensation results. B27 owns display during manual enrollment. B29 owns the wizard mount. |
| GA6 | The header and session gate honor store connectivity. Fix gates tunnel setup and cleanup on verified trust and uses effective policy. Readiness retains the existing host-gated worker and local-only checks. Remove tests cover trust blocking standard Remove and dispatching local-only. |
| GA7 | The editor requires fresh Remote confirmation when changing from LAN. The overview follows the accepted Reconnecting result and subsequent Connected push. The test uses mocked host replies. |
| GA8 | The shared editor retains explicit overrides until reset. The card shows the effective profile and weaker overrides. |
| GA9 | Host-key, tunnel-key and credential-storage settings are marked Current connection. Other settings retain their future-enrollment or deferred-enforcement labels. |
| GA10 | The editor and host-key step use their respective frozen store proof and invalidation contracts. B22/B23 own mismatch, re-read and edit coverage. |
| GA11 | The overview renders pending first connection and uses the store's reported connection state. Automatic migration, worker ID and credential continuity are host-owned. |
| GA12 | Pending cleanup is visible, re-pair is disabled, and Fix retries the recorded operation. B20 and B27 own enrollment rejection while cleanup remains pending. |
| GA13 | Fix keeps a verified saved tunnel outside the install path. Re-pair uses the locked repair path, whose verified-key preservation is owned by B20/B27 and mounted by B29. |
| GA14 | Fix prepares against the locked alias, saves only an accepted verified draft, and uses frozen rollback/cancellation on Back, Cancel and row switches. Wizard alias edits belong to B29. |
| GA15 | Fix reads the saved cleanup ID and matching pending entry. The host owns restart persistence and recovery when a reply is lost. |
| GA16 | A failed self-revoke uses the issued ID and the exact B25 command in CopyCommand. The test asserts the complete copy text. |
| GA17 | The notice distinguishes credential existence, revoke attempt, confirmation and tunnel cleanup. Tests cover local-only, no credential, no attempt, unknown after attempt and confirmed revoke. Ordinary cleanup failure keeps the row. |
| GA18 | Pairing compensation renders local cleanup and remote revocation independently, including confirmed revocation with failed local cleanup. Secret and registry rollback behavior remains host-owned. |
| GA19 | The overview uses the real store's single flight. The card checks row ID and generation, then consumes the intent before focusing the result. The test switches rows during a check and verifies that only the new row's own completion can focus its result. The polite keyring announcement clears after four seconds. |
| GA20 | Readiness, retry and version handling stay on their existing paths. Fix shares the checklist used by readiness. B24 owns copy-fix and full readiness report coverage. B27 owns code normalization and B21 owns list focus. B29 and the coordinator own assembled Electron keyboard and clipboard verification. |

## Tests and verification

The new security suite covers independent states and current grant, deferred enforcement, rejected grant and exact revoke help, independent compensation, single-flight keyring focus across a row switch, LAN-to-Remote revalidation, local-only Remove, pending Remove cleanup and Escape, staged Fix installation and save, and three revocation message cases. The status suite adds both tunnel advisory cases with a stale Connected label. No existing test was removed, renamed or reasserted. Ptah file search found no standalone overview spec. The new security spec exercises the overview directly.

```sh
npx jest --config libs/frontend/machines-ui/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/machines-ui/src/lib/components/machines-view/machine-security.component.spec.ts libs/frontend/machines-ui/src/lib/components/machine-status/machine-status.component.spec.ts
npx ngc --noEmit --project libs/frontend/machines-ui/tsconfig.lib.json
npx eslint libs/frontend/machines-ui/src/lib/components/machines-view/machine-security.component.ts libs/frontend/machines-ui/src/lib/components/machines-view/machine-security.component.spec.ts libs/frontend/machines-ui/src/lib/components/machines-view/machine-overview.component.ts libs/frontend/machines-ui/src/lib/components/machine-status/machine-status.component.ts libs/frontend/machines-ui/src/lib/components/machine-status/machine-status.component.spec.ts
```

| Check | Result |
| --- | --- |
| Scoped Jest | Pass. 22 tests across 2 suites. |
| Angular template typecheck | Exit 0. Existing NG8107 warnings at `settings-layout.component.ts:200` and `machine-settings-editor.component.ts:443`. |
| ESLint on five changed TypeScript files | Exit 0, zero errors. One `max-lines` warning for `machine-overview.component.ts` (1,106 counted lines against a limit of 700). |

## Residual risks

- B29 needs to retain the Remove notice in the shell after the last row disappears and bind any persisted return-to-detail pairing outcome. The existing Machines view spec is in B29's write set.
- Keyring preflight reports current availability and protection. Host state and connection updates continue to govern Connected. There is no credential transfer operation.
- The shared light-theme focus token is outside B28's write set. Its contrast and the live Electron behavior need coordinator visual review. Real SSH, persistence, and platform CLI and CLI engine runtime checks remain outside the scoped commands.
