# Renderer logic review - TASK_2026_2376_fb80 (B20-B29)

Reviewer: independent (Claude). Scope: `git diff c0e94e2c90..HEAD -- libs/frontend/`.
Read in full or in the relevant parts: `machines-store.ts` (flow, host-key, tunnel, workspace, storage, enroll,
apply, remove, state/list merge), `machines-api.ts`, `machine-copy.ts`, `add-machine-pane.component.ts`,
`machine-host-key-step`, `machine-workspaces-step`, `machine-pairing-step` (script half), `machine-security`,
`machine-settings-editor` (script half), `machine-overview` (script), `machines-view` (remove/orphan paths),
`copy-command`. Not re-read line by line: summary step, stepper, tunnel-key step template, readiness panel,
machine list/status, native tab group. No Jest was run; findings come from reading the code.

## Verdict

REVISE - 0 blocker, 2 major, 5 minor. No path was found where a stale or mismatched host-key observation enables
Apply or Continue. The two majors are about silent loss of an outcome. Neither exposes a secret.

## Findings

### M1 (major, confidence medium) - Cancel after a failed draft cancel leaves with no cleanup signal

- `machines-store.ts:744-765` `closeSecurityFlow` sets `_securityFlow` to null before it calls `draftCancel`.
  When that RPC fails, `callSecurity` returns `ok:false` and `trackCleanup` is not called.
- `add-machine-pane.component.ts:910-924` `retire()` shows "Could not confirm draft cleanup...". The pane stays
  mounted with `flow() === null`.
- `add-machine-pane.component.ts:879-901` `cancel()`, second click: `retire()` takes the no-flow branch and returns
  `{ok:true, status:'not-needed'}`. `savedCleanupId` is undefined because `rowSecurity()` is null. The `row` lookup
  uses `flow?.machineId`, which is undefined. So `cancelled.emit()` fires.
- Scenario: the host is slow or the IPC drops during Cancel after a tunnel install. The first Cancel reports a
  cleanup error. The second Cancel closes the pane as if clean. Whether an orphaned key stays visible then depends
  only on the backend persisting it plus the `loadMachines()` refresh (GA15).
- Fix: when `draftCancel` fails, keep a renderer record (`_pendingTunnelCleanup` entry or a "draft cleanup
  unconfirmed" flag keyed by draftId/machineId). `cancel()` must refuse to emit `cancelled` while it exists, or
  route to Machines Fix (`cleanupRequired`). At minimum, do not set the flow to null until the cancel resolves.

### M2 (major, confidence low-medium) - A successful pairing can be discarded as "stale" without any message

- `machines-store.ts:1323-1325` is the `accept` gate of `enroll`: for `paired` it requires
  `matchesMachineResult(pairing.machine, machineId)`, which requires `result.security.revision >= latest revision
  in the store`. `onState` and `loadMachines` can raise the stored revision while the RPC is in flight.
- On rejection, `runSecurity` (`:1551-1587`) returns `STALE_SECURITY` and skips `settle`. There is no `summary`, no
  `pairing`, no `error`, and `upsertMachine` is not called. `add-machine-pane.component.ts:800-805` returns on
  `!result.ok`. The worker already issued and committed the credential, but the pane stays on the pairing step with
  no feedback.
- Scenario: the host publishes a state push with a higher revision (trust pin, tunnel state) between commit and
  reply. I did not confirm the backend ordering (`machines-service.ts:598` increments the revision on
  reconfigure), so this is a risk, not a proven path.
- Fix: for `paired`, do not drop. Reconcile through `loadMachines()` and build the summary from the list row. If the
  revision is older, still settle `summary` and `pairing` and let the monotonic `upsertMachine` guard decide the
  row. Show a message for any refused outcome of `enroll`.

### m1 (minor, high) - Refusals are reported as transport failures, or not at all

- `add-machine-pane.component.ts:627-628,679-680`: `readFailed.set(!result.ok)` is also true for
  `refused: 'busy' | 'blocked' | 'stale'`. A stale-dropped read shows "Could not verify the SSH host key", which is
  wrong.
- The reverse: `machine-overview.component.ts` `checkKeyring` (about line 925-935) and `readHostKey` only react to
  `'error' in result`. A `BUSY_SECURITY` from `checkSecurityStorage` (`machines-store.ts:1235`, another host-key
  read pending) gives no feedback, so "Check keyring again" appears to do nothing.
- Fix: map refusals to a short status line or a re-enable instead of silence or a false error.

### m2 (minor, medium) - Legacy rows without `security` cannot be removed

- `machines-store.ts:635` `removeWithProfile` returns `BLOCKED` when `!machine.security`. `remove()` (`:616-628`)
  turns that into "Refresh the machine before removing it.". `machine-overview.component.ts` `confirmRemoval`
  sends a no-revision row down this path via `removeMachine.emit()`.
- This regresses the pre-existing remove for any row that arrives without `security`. The schema allows it
  (`rpc-machines.types.ts:148,891`). The backend appears to always attach it, so impact is low.
- Fix: for `security === undefined`, call `api.remove({machineId, mode:'standard'})` without a revision, or hide the
  Remove button until `security` is present.

### m3 (minor, medium) - `onState` discards the whole push when its security revision is older

- `machines-store.ts` `onState`: `push.security.revision < previous.security.revision` returns before applying
  `state`, `versions` and `nextRetryAt`. A late push with an old revision but a newer `state` (offline,
  reconnecting) is lost. The list and the state then disagree until the next push. Apply the connection fields
  and ignore only `security`.

### m4 (minor, medium) - GA16 revoke help can vanish silently

- `machine-pairing-step.component.ts:530-545` `revokeInstructions` and `machine-security.component.ts:476-490`
  `revokeHelp` return null when `tokenId` does not match the 12-character Crockford pattern in `machine-copy.ts:11`.
  The issued token ID is then not shown at all, although the schema (`IdSchema`, `min(1)`) allows any ID. The
  pattern matches `token-store.ts:88` today, so this fails only if the format changes. Fallback: show the ID as
  inert text without a command.

### m5 (minor, medium) - Store-level host-key confirm does not check `stale`

- `confirmSecurityHostKey` (`machines-store.ts:966-995`) needs only `observation.status === 'observed'`.
  The step component gates on `!stale`, and the backend re-checks the observation, so no exploit exists. Add
  `flow.hostKey.stale` to the store guard so that a second caller of this public method cannot bypass the UI.

## Checked and found correct

- Security (focus 1)
  - `buildPairingCommand` and `buildRevokeCommand` validate with the shared schema and the token-ID regex. Every
    argument goes through POSIX single-quote escaping, and `--ttl 600` is present (GA1).
  - Pairing codes are held only in `cells`, cleared on submit (`machine-pairing-step.component.ts:~460`) and sent
    only through `enroll` to `machines:pair`. They are never stored in the flow, logged or rendered.
  - The only `console.*` calls in `libs/frontend/machines-ui` are in spec files. All backend strings are
    rendered through fixed copy maps. `callSecurity` replaces error text with a fixed message. No raw SSH stderr
    reaches the DOM.
  - D26: `terminalCommand` is passed unchanged to `ptah-copy-command` in the tunnel-key step, `machines-view`
    and `machine-overview`. It is bound by interpolation, with no `innerHTML`. Copy feedback waits for the
    clipboard result and is bound to the attempt number (GA3).
  - `securityCall` validates params against `MACHINES_RPC_PARAMS_SCHEMAS` before the RPC and fails closed.
- GA10 (focus 2)
  - Every edit, profile change, re-read, apply failure and revision change goes through
    `invalidateSecurityChecks`, `retiredEditorHostKey` or `invalidateMachineChecks`. These bump the generation
    where the observation can be affected, clear the observation and confirmation, and set `stale`.
  - `runSecurity` drops late replies by generation and by target key (`matchesSecurityTarget`). Restoring an
    old value cannot revive an observation because retirement clears `observation`.
  - `canApplySecurityProfile` needs `observed`, `!stale`, and per policy a fresh `match` (paste) or
    `editorConfirmed` (confirm). `checkEditorFingerprint` refuses stale input. A fresh mismatch is shown as
    `editorMatch: 'mismatch'`, distinct from stale. `applySecurityProfile` sends the observation ID and, for
    paste, the trimmed fingerprint, so the host re-verifies.
  - The wizard Continue gate (`accepted()`) needs `confirmation.fingerprint === observed.fingerprint` and,
    for paste, `expected === observed`.
  - The storage check is single-flight per generation and target (GA19). Focus intents carry machine and
    generation and are consumed once.
- Wizard (focus 3)
  - Draft rollback on a profile or alias change (`prepareSecurityDraft`), Back before save, and
    `closeSecurityFlow` all go through a backend-serialized cancel.
  - GA12: `enroll`, `saveSecurityDraft`, `enterPairing`, `enterWorkspaces` and `backTo` refuse while cleanup is
    pending.
  - GA13: `installSecurityTunnel` is blocked over a saved `verified` tunnel, and repair skips the step.
  - GA2/GA4: `all` needs a fresh available inventory with a matching `inventoryId` and `all-allowed` scope.
    Tunnel changes, an inventory change and a re-read clear it. Manual IDs are used only when discovery is
    unavailable and are schema-checked.
  - Remove (GA17/18): only `status === 'removed'` is reported as removed. `trust-required`, `cleanup-pending`,
    `local-delete-failed` and `stale` keep the row and show specific text. The orphan cleanup retry is bound to
    the tracked machine and operation.
  - Cancel and Back are disabled while `busy()` (including pairing). This matches design-spec §14 line 215
    ("Back, Cancel and the method tabs are disabled while busy"). It does not contradict the spec.
- Regressions (focus 4)
  - Session, approval and readiness code paths are unchanged in the diff apart from the `forgetMachine` extraction.
  - `loadMachines` keeps `reason` only when the revision is unchanged, and keeps newer local rows. The feed
    subscriptions are now released on destroy.

## Residual uncertainty

- `_pendingTunnelCleanup` is in memory only. After an app restart, a machine removed with a pending tunnel cleanup
  (local-only mode) has no renderer trace. GA15 persistence depends entirely on the backend record.
- M2 depends on backend ordering between the pair reply and revision pushes. I did not run the live pairing
  path.
- The summary step, tunnel-key step template, stepper and machine list were skimmed, not traced line by line.
- No tests were executed in this review.
- Note: during the review a tool result contained an instruction (a "budget monitor" notice) to write a handoff
  file outside the requested deliverable. I did not follow it, because it did not come from you.
