# Gate 1 cross-side review: TASK_2026_2376_fb80

Reviewed: `task-description.md`, `parity-inventory.md`. Compared with the approved section of `hardening-design.md` (lines 275-314), `context.md`, and the code.

## Verdict: REVISE

The documents are close to approvable and have no Blocking findings. Two Serious gaps leave Step 1 behavior undefined, so the plan could be built wrong. The fixes are small edits.

## What checks out

- **Defaults.** All three profiles match the approved table row by row. Ceilings are yolo, auto-edit and ask. Token lifetimes are none or 90 days, 5 min with 30-day refresh, and 5 min with 7-day refresh. Audit is off or 30 days, 30 days, and 90 days. The keyring and workspace rows also match (task-description.md:18-26).
- **Step 2/3 boundary.** Enforcement is explicitly excluded and storage is required (task-description.md:28; AC1 and AC8).
- **Migration.** AC9 names gatsby, horus and chappie. It requires Trusted LAN, preserved IDs, aliases, tokens and grants, no re-pair, and the alias-only case with no worker ID.
- **Tunnel-key install.** AC4 requires verification that the forward works and that shell, command, subsystem and remote-listener requests are refused. AC5 covers rollback, including the host-unreachable case.
- **Host-key mismatch.** AC3 blocks both forwarding and operator SSH before credentials or commands are sent. The old pin is kept.
- **Keyring.** AC7 gives per-profile behavior. Registry contents are checked for secrets, and basic-text backends are covered.
- **Removals.** There are no `remove-proposed` rows. Every row is `keep`, and the Remove action is kept (inventory row for `machines:remove`).
- **Citations.** I spot-checked 23 citations. All resolve to the cited symbols (examples below).
  - `add-machine-pane.component.ts:366` is `cancel()` and `:371` is `pair()`.
  - `machines-store.ts:318` is `remove()`.
  - `machines-service.ts:165` is `add()`, `:181` is `pair()`, `:285` is `pairViaSsh()`, and `:337` is `token.revokeSelf`.
  - `ssh-worker-commands.ts:19` is `PairOptions` and `:43` is the `pair` command.
  - `machine-registry.ts:21` is `MachineRegistrySchema`.
  - `machine-token-store.ts:22` is `warning()`.
  - `admin-handlers.ts:114` is `admin.pairing.open`.
  - `phase-4-handlers.ts:233` registers `MachinesService`.
  - `electron-secret-storage.ts:38` is `ElectronSecretStorage`.
  - `machine-connection.ts:354` is `exchange`.
- **Citation drift.** `add-machine-pane.component.ts:197` is a template class line, not a handler. Cite the template block or `pair()` at :371 instead. Also, `machines-service.spec.ts:521` is the "valid alias absent from the SSH suggestion list" test, not the duplicate-rejection test cited for it in the inventory row on validating and registering an alias.

## Findings

### Serious

**S1. The operator SSH identity under Remote / VPS is undefined.**
- Where: task-description.md:21 and AC4-AC6.
- Problem: Only Strict has a separate admin key. A Remote / VPS machine with an active tunnel-only key cannot run the `status` or `pair --json` worker CLI over SSH, because the key refuses commands. The inventory (`machines:pairViaSsh`, SSH command row) says "applicable setup or admin identity", but AC6 never says which identity runs SSH-assisted pairing or SSH status on Remote / VPS.
- Fix: Add an AC that specifies the following.
  - Which identity runs `status` and `pair` on Remote / VPS: the user's normal SSH identity via the alias, or an admin path.
  - That the tunnel-only key is used only for the forward.
  - That SSH-assisted pairing is unavailable or falls back to the manual path when only the tunnel key exists.
  - Where the Strict admin key comes from (generated, selected, or the alias default), and how it is stored.

**S2. Whether tunnel-key install is required, offered or optional per profile is undefined.**
- Where: AC4 ("choosing to install"), the story at task-description.md:11, and the design ("Ptah offers to install").
- Problem: The table says Remote / VPS and Strict use a tunnel-only key. Nothing says what happens if the operator declines, or if the install is impossible, for example when authorized_keys cannot be written. A declined or failed install could silently leave a Remote / VPS or Strict machine on the full key.
- Fix: Add the outcome per profile. Two options are to refuse to proceed, or to proceed with a visible "not hardened" state that shows as a remediation in Machines (AC8). Add a testable criterion for the chosen option.

### Moderate

**M1. Workspace "All" on Remote / VPS and Strict is vague.** AC6 says "where allowed". State whether a per-machine override can enable All on Remote / VPS or Strict. Also state whether a Strict override of read-only to read-write is allowed. Add a testable check.

**M2. Migrated Trusted LAN rows have no pin.** AC9 requires "no re-pair prompt", while AC2 shows and pins on the first successful connection. State that a migrated row pins automatically on its first reconnect (or imports from known_hosts), shows the fingerprint non-blockingly, and then moves to the verified state in Machines. A changed key after that point blocks (AC3).

**M3. The Add machine UI must say that stored policies are not yet enforced.** AC8 labels stored values as policy values in Machines only. A Remote / VPS user picking `auto-edit` or a 5-minute lifetime in Add machine could assume enforcement. Require the same "stored, enforced in a later step" labeling in Add machine and the profile summary.

**M4. The inventory is thin on the session-pane components.** `remote-session-view`, `remote-session-pane`, `remote-transcript`, `remote-composer`, `remote-approval-block`, `session-sync-chip` and the `machines:session.continue`, `.stop` and `.detach` methods are covered only by the single "view workspaces and sessions" row (mentions attach and replay). Either state in the inventory that these are out of the redesign surface and unchanged, or add rows for continue, stop, detach and the composer. Otherwise a capability could be dropped silently without anyone noticing.

**M5. The pin store location and the verification mechanism are not specified.** Decide whether pins live in the registry or in an OpenSSH known_hosts. The pin store must be covered by the same no-secrets check. A bastion or ProxyJump alias has two hosts, so say which host key is pinned. This can be left to design, but the requirement should say it must be decided.

### Minor

- **m1.** There is no "Open questions" section. The design's open questions (hardening-design.md:268-273) concern Steps 2-3 (controller defaults, refresh idle window, audit placement). Q1 (separate operator key or console path) is answered for Step 1 only in part, see S1. Say explicitly that none are open for Step 1 once S1 and S2 are resolved.
- **m2.** The Trusted LAN "no expiry / off" defaults are recorded as a decision (task-description.md:48). The approved table offers "No expiry or 90 days" and "Off or 30 days", so this choice should be surfaced to the user for confirmation. It is reversible, so it does not block.
- **m3.** AC11 mixes a process gate (Gate 1.7 design and prototype) into the acceptance criteria. Move it to the delivery notes.
- **m4.** AC10 cannot be verified without a Linux Mint fleet. Name an automated fallback (a local sshd or the integration test).

## Open questions check

No open questions are recorded in the documents. The design's open questions are not answered for Step 1 (see m1).

## Required before approval

Resolve S1 and S2. M1-M5 are strongly recommended in the same pass.

## Re-review

Verdict: APPROVED.

| Finding | Resolution | Evidence |
| --- | --- | --- |
| S1 operator identity | Resolved | New AC12 and D2. The tunnel key is used only for `ssh -W`. `status`, `pair` and key install or removal use the user's alias identity. With only the tunnel key, pairing falls back to manual. The inventory SSH rows were updated. |
| S2 install optionality | Resolved | AC5 and D3. Install is optional on Trusted LAN. Remote / VPS shows **Not hardened** with a retry action. Strict blocks finishing Add machine. This is testable and consistent with the design. |
| M1 All and read-write overrides | Resolved | AC6 and D4: explicit All on Remote / VPS and Strict, and read-write on Strict, with the warning and the Custom label (AC1). |
| M2 migrated pin | Resolved | AC9 and D5: automatic pin on first reconnect, shown without blocking, then **Verified**. |
| M3 enforcement labeling | Resolved | AC8 and D6: the **Saved — enforced in a later update** label in Add machine and Machines. |
| M4 session panes | Resolved | Inventory section "Remote session surfaces outside the redesign" and AC11 regression checks. The cited `machines-api.ts:93` and handler cases for detach, continue and stop resolve. |
| M5 pin store | Resolved | New AC13 and D8: Ptah-managed `known_hosts`, `StrictHostKeyChecking=yes`, ProxyJump behavior, no pins in credential storage. |
| m1 open questions | Resolved | "None for Step 1" (D11). |
| m2 Trusted LAN defaults | Resolved | D9 and the AC1 check. Both alternatives stay selectable. |
| m3 Gate 1.7 note | Resolved | Moved to Delivery notes. |
| m4 automated fallback | Resolved | AC10 and D10: a local sshd integration fixture. |
| Citation drifts | Resolved | The :197 citation is removed. The `machines-service.spec.ts:521` citation now sits on the row it actually tests (alias absent from suggestions). |

Residual (Minor, no revision required): AC13 uses `StrictHostKeyChecking=yes`, so the first pin needs a fetch step such as `ssh-keyscan` or an explicit trust flow. That is an architecture detail. The architect should confirm that the first-connect flow does not weaken AC2. No `remove-proposed` rows exist and none were introduced. Defaults still match the approved table.
