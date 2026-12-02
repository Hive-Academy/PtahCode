# Gate 2 review: implementation-plan.md (TASK_2026_2376_fb80)

Reviewer: Claude (cross-side). Author: Codex lane. Read-only review. No builds, tests or nx runs.

**Verdict: REVISE.** One Blocking and five Serious findings. All concern the D17 privileged surface, its testability, and one reach regression. Traceability, reuse and decomposition are largely sound.

## 1. AC and GA traceability

The "Acceptance traceability" table maps AC1-13 and GA1-GA20, plus the §14.8 focus item, each to components and a test description. The Keep rows (14-39) and the ten §14.6 backend contracts are also crosswalked. I found no AC or GA without a component. Every GA row names a behavioural case, not just a file.

Gaps:
- **AC10 and AC4/AC5 depend on an integration fixture the plan never specifies.** See S2.
- **AC9 is covered only by "legacy fixtures".** It does not require the three real registry shapes (gatsby/horus/chappie) to be loaded through the new strict schema. See M1.
- **Several GA tests are listed as "Electron visual checks" or "keyboard runs".** Examples are the §14.8 focus item and GA20 tabindex. These are not automated, and the plan says so only for the focus row. State per row which are manual.

## 2. D16 reuse rules

| Rule | Status | Evidence |
| --- | --- | --- |
| 1 Shared settings editor (step 2 and Change profile) | Applied | C12 |
| 2 `--ttl 600` | Applied | GA1, C05/C08/C16 |
| 3 Focus ring in `ptah-tokens.css` | Applied | C20. The cited lines 257-259 exist, and `--ptah-focus-ring-color` is currently `var(--glass-focus, oklch(var(--p)))`. |
| 4 `machines:*` in manifest and `expected-absent.ts` | Applied | C09 |
| 5 Inline `role="alertdialog"` | Applied | C18 and the integration text |
| 6 `ptah-native-tab-group` | Applied | C16 |
| 7 One check-list extracted from `readiness-panel` | Applied | C19, reused by C14 |
| 8 All RPC through `MachinesApi` | Applied | C11 |

New components C13-C17 and C18's `machine-security` are domain steps. Each is justified by a reuse-audit mapping row (reuse-audit.md:35-49, :127). C19's extraction is exactly what the audit required. No unjustified new component.

Two nits:
- **The `expected-absent.ts` wording is imprecise.** The plan says "associate every new method group with the absent capability". In fact `remoteMachines` is already listed, and the explicit method list lives in `rpc-surface.spec.ts`. New methods need adding to that `EXPECTED_ABSENT_METHOD_NAMES` list. They also need adding to `RPC_METHOD_ENTRIES` in `rpc.types.ts`. C09 lists both files, but the decision text should say "add each new method name to the spec's list".
- **C16 edits `native-tab-group`** (a shared `ui` component) for "busy disable". Keep this strictly additive. The `ui` project then needs its own scoped checks, which the handoff does list.

## 3. D17 provisioning and security review of the remote script surface

Present and adequate:
- Fixed narrow helper. The helper accepts no filesystem paths or generic commands.
- argv spawn with `shell:false`. This matches the real runner (ssh-worker-commands.ts:41-69).
- `sshd -t` and `sshd -T` before reload, then restore on failure. Ambiguous rollback stays pending.
- Exact-line key removal. Pending-cleanup persistence.
- Six checks run against the dedicated key with no agent or fallback, with the negative-destination fixtures.
- The operator account is untouched.
- Sudo failure maps to Not hardened (Remote/VPS) or refuse (Strict), per D3.

### Blocking

**B1. Sudo and helper delivery are undefined.**
- Where: plan "D17 provisioning" bullet 1 ("Acquire the operator's one-time sudo authorization for the fixed root-owned helper").
- Problems:
  - Every Ptah operator SSH call uses `BatchMode=yes` and no TTY (ssh-worker-commands.ts:41-47). A sudo password therefore cannot be prompted. The plan does not say how it is supplied.
  - Two options exist. Both have serious consequences, and the plan must choose one.
    - A prior passwordless sudoers entry. Nothing creates it.
    - The password sent over stdin to `sudo -S`. This puts a root-equivalent secret through Ptah, and it collides with the stdin protocol, which already carries the key and the operation id.
  - The root-owned helper must already exist on the remote at a known absolute path. The plan stages `ptah-tunnel-key` only in Electron resources (electron-builder.yml linux `extraResources`, where the filter lists just `ptah-worker` and `ptah-worker.service`). The remote worker host is a separate install of the packaged worker, possibly an older version, possibly user-owned and not under `/opt`. Nothing says how the helper gets there or how it is trusted as root-owned and unmodified. A user-writable helper run under sudo is privilege escalation.
  - Nothing handles version skew: helper absent or older than the controller.
- Fix:
  - Specify the sudo mechanism. Preferred:
    - sudo with a TTY-less `sudo -n`.
    - If that fails, a clearly separate one-time operator action. The action is that Ptah displays one fixed copyable command (`sudo <abs helper path> install`) for the user to run in their own terminal. The helper then prints a result the controller verifies by the six checks. Ptah never handles the password.
  - Specify the helper path and ownership check. The check is root:root, not group or world-writable, on a root-owned path. Refuse to run if it fails.
  - Specify a version handshake (`helper --version`) with a Not hardened or refuse outcome when it is absent or too old.
  - Add tests for password-absent, no sudo, helper missing and helper not root-owned.

### Serious

**S1. Helper input contract is only partly specified.** Pin it down, with tests for each rejection:
- Key type: ed25519 only. Exactly one line, no embedded newline or NUL, no existing options prefix. The helper regenerates the line itself as `restrict,port-forwarding,permitopen="127.0.0.1:41873" <type> <blob> <tag>`.
- Operation id and tag: charset `[A-Za-z0-9_-]{1,64}`. Hard size cap on stdin. Reject a duplicate blob attached to a different tag.
- Account state before use: if `ptah-tunnel` exists, verify uid is non-zero, shell is nologin, no login-shell drift, the home directory and `authorized_keys` are owned by root or the account with correct modes (StrictModes), and they are not symlinks. "Prevents unintended account reuse" is currently just an assertion.
- Config files: published atomically (write temp in same dir, fsync, rename, mode 0644 root).
- Locking: a lock file or flock to serialise concurrent installs.

**S2. The AC4/AC5/AC10 fixture is not feasible as written.**
- The plan relies on `RM/ssh-security.integration.spec.ts` and "real sshd".
- Match User, account creation and `sshd -T` need root. CI and developer machines cannot run it.
- D10 allows a container or temp dir. The plan names neither.
- Any root-prefix or sshd-config-path override in the helper is a production seam. The helper's "no filesystem paths from the caller" rule conflicts with it.
- Fix:
  - Pick the fixture: a container with its own sshd as root (skipped when no container runtime exists), or an unprivileged sshd with a temp config and a compile-time test helper variant.
  - State that the test seam cannot be set through the production helper CLI or environment.
  - Make the rollback tests (install fail, `sshd -t` fail, reload fail) deterministic unit tests of the helper with an injected executor, so they do not rely only on the integration run.

**S3. sshd configuration landing zone is unspecified.**
- Where does the `Match User` block go? It could be a drop-in under `sshd_config.d`, or appended to `sshd_config`. A drop-in only works if there is an `Include` and a Match block is not shadowed. A top-level append is order-sensitive. Match blocks also interact with `AllowUsers`/`AllowGroups` and `AuthorizedKeysFile` (and AuthorizedKeysCommand), which could silently exclude or include the new account.
- The service name differs (`ssh` vs `sshd`). Reload mechanism and its failure are unspecified.
- Fix:
  - Specify drop-in file name and mode.
  - Require an `Include` precondition. If the Include is missing, report a typed "unsupported sshd layout" and map to Not hardened or refuse.
  - Run `sshd -T -C user=ptah-tunnel,...` and assert the effective values for the six capabilities.
  - Compare `sshd -T` for the operator user and one unrelated sample user before and after (the plan's vague "operator policy still matches" should name the compared keys).
  - Name the reload command order (`systemctl reload ssh` or `sshd`, fallback `kill -HUP`) and tests for each unavailable case.
  - Also set `PermitTTY no`, `X11Forwarding no`, `AllowAgentForwarding no`, `PermitTunnel no`, `GatewayPorts no`, `PermitUserRC no`, `ForceCommand /usr/sbin/nologin` as a defence in depth. The plan lists several but not `ForceCommand` or `GatewayPorts`.

**S4. ProxyJump probe has no fallback on older OpenSSH, so existing bastion aliases could lose reach.**
- The ProxyJump first-use flow depends on `KnownHostsCommand` (OpenSSH 8.5+) plus a conditional Include. The plan only says "fail closed and report if unavailable".
- AC10 requires existing bastion and overlay aliases to retain reach. Any controller on older OpenSSH, or a legacy migrated Trusted LAN row behind a bastion (D5), would become unconnectable after upgrade.
- Fix:
  - Add a fallback for the observation step: run the routed probe with `-o StrictHostKeyChecking=accept-new -o PreferredAuthentications=none -o UserKnownHostsFile=<private temp file>` to a temporary file. Read the observed bytes from that file. Delete the file and never reuse it as trust. No credentials are sent.
  - The probe stays observation-only.
  - Alternatively, require the 8.5+ minimum and state a distinct "OpenSSH too old" message with the manual path. That would be a behaviour change, so it needs a user decision.

**S5. Registry schema downgrade and mixed-version safety (reported as Serious because rollback of the app can brick all machines).**
- MachineRegistrySchema is `.strict()` (machine-registry.ts:21-42).
- New fields written by this version make the previous app version reject the file. The entire registry (including gatsby/horus/chappie) would then be unreadable after a rollback.
- Fix:
  - State the decision. Either keep new data in a sibling versioned file (e.g. `machine-security.json`) so the legacy registry stays readable by the old strict schema, or accept the break and document it.
  - Add a test that the old-shape registry file loads and that rewriting it preserves the legacy fields.

### Moderate

- **M1. The legacy fixture.** AC9/GA11 should use the exact legacy registry shape (alias-only rows, with and without `workerMachineId`, matching today's schema) and assert the old secret key `remote-machine:<id>:token` (machine-token-store.ts:9) still resolves. State this explicitly.
- **M2. Worker port.** `PermitOpen 127.0.0.1:41873` is fixed. The transport accepts a port parameter (ssh-stdio-transport.ts:8). The worker `--port` is configurable. Say that a non-default port means Not hardened or unsupported, with a typed reason.
- **M3. Removal path for account and Match block.** The plan removes only the key line and "preserves dedicated policy". Say explicitly that the account and drop-in are retained when other keys exist, and either retained or removed (user-visible choice) when the last key is removed.
- **M4. Partial-failure ordering.** The plan's "reload and only then enable the key" order is good. Add a test that a crash between config publish and key enable leaves a state the next idempotent run converges from.

### Minor

- **m1.** Pair workspace args: the existing validator accepts `/` `.` `:` (ssh-worker-commands.ts:56-59). C05 should tighten the pair path to `^ws_[0-9a-f]{12}$` to match GA2. The plan says "canonical IDs" but does not name this regex change.
- **m2.** `worker.md:28`: the loopback statement is at about that line. Verified, not exact.

## 4. Verified citations (all checked against the worktree)

| Citation | Result |
| --- | --- |
| ssh-worker-commands.ts:19-68 allow-list: `command: 'status' \| 'pair'`, argv array, BatchMode, `shell:false` | Exact. `workspace list` is not there yet, so C05 must add it. |
| dispatch.ts: `--ttl` integer 60-900, default 300; repeated `--workspace` | Exact (lines 35-45, 84-106). |
| `workspace list --json` shape `{workspaceId,name,path}[]` | Exact (workspace.ts:9-27, admin-handlers.ts summary). |
| machine-token-store.ts:2-25 key `remote-machine:<id>:token` and `warning()` | Exact. |
| machine-registry.ts:21-42 strict alias-only schema | Exact. It drives S5. |
| rpc-machines.types.ts:53-73 method list; rpc.types.ts exhaustive registry | Exact. |
| manifest.ts:605-613 `host.remoteMachines` with `remoteMachines` capability | Exact. |
| rpc-host-profile.ts:57-62 `remoteMachines: true`, `host.remoteMachines` handler | Exact. |
| expected-absent.ts:18-40 and `rpc-surface.spec.ts:44-79` explicit method list | Exact. The spec's list needs the new methods. |
| machines-api.ts:21-73 thin wrapper over `ClaudeRpcService` | Exact. |
| readiness-panel.component.ts:133-187 check rows | Exact. |
| native-tab-group.component.ts:73 selector `ptah-native-tab-group` | Exact. |
| ptah-tokens.css:257-259 focus ring | Exact (path under `libs/frontend/ui/src/lib/tokens`, matching the DS prefix). |
| ssh-stdio-transport.ts `-W 127.0.0.1:<port>` | Exact. |
| electron-builder.yml:203 worker resource staging | Exact. The filter lists only the worker and the unit, so C10 must add the helper. |
| machine-connection.ts exchange with `validate`/`revoke` hook (~353) | Exact. The pre-commit hook C08 needs already exists. |
| ISecretStorage interface | `storageMode?(): 'encrypted' \| 'plaintext'` only. See finding below. |

Secret-storage finding (Moderate): C06 wants a `basic_text`/unknown backend and per-value representation. The port today exposes only `'encrypted' | 'plaintext'`. There are two implementers (electron and `platform-cli/.../cli-secret-storage.ts`). The shared contract suite is `platform-core/src/testing/contracts/run-secret-storage-contract.ts` (exported at contracts/index.ts:15). C06's file list omits the contract suite. Fix:
- Make every new member optional so `platform-cli` and the benchmarks stay compiling.
- Add the contract-suite file to C06 ownership.
- Run the contract suite against both implementers.

## 5. Trust boundaries and architecture

- **D12 and AC2/AC3.** The first-pin flow does not weaken AC2:
  - The staged exact key is bound to alias, endpoint, effective policy and draft generation. The proof is one-use and retired on every edit.
  - A single-entry candidate known_hosts view is written before first strict use.
  - A cancel, refusal or mismatch starts no target operation.
  - The plan adds the swap-between-probe-and-use test. This is sound.
- **Replacement.** Old pins persist until verified and atomically replaced (AC3). Good.
- **Legacy migration.** Boot resumes legacy credentials and grants, then pins automatically and fetches the worker ID before Connected. A failed policy check never deletes a legacy credential. This matches D5 and AC9. The residual risk is S5 (registry shape).
- **Keep operator and tunnel identity separate (D2/AC12).** Controller-generated `-F` config isolates the final IdentityFile/agent/certs, and the bastion keeps the user's own config. Sound, but only the verification fixture (S2) proves the multi-key case.
- **Electron first.** All new code is in Electron main, `remote-machines`, `machines-ui` and `ui`. `platform-cli` and `cli-engine` are touched only by the manifest and expected-absent lists, and by the optional `ISecretStorage` members flagged above. Acceptable once the optionality is stated.
- **Dependency direction.** `shared` holds the pure profile resolver (C01) with no Angular, Electron or Node imports. `remote-machines` imports `shared` and `platform-core`. `machines-ui` imports `shared` and `ui`. `ui` gets only token and tab-group changes. I see no new circular edge. The helper's source location, `apps/ptah-electron/worker-host`, sits under the app. `worker-host`'s `docs/worker.md` is a doc edit only. Run `validate-deps`/di-lint in CI, as normal.
- **DI.** `@inject` registration is handled by C10 (phase-4-handlers). State that any new injectable gets its registration in the same batch, so the pre-push di-lint passes.

## 6. Decomposition handoff

The handoff gives an order (contracts C01/C09, then persistence C02, then C06/C03, then C04/C05, with C07 as sole editor of service and connection). Ownership lists are file-level and mostly disjoint. Gaps:

1. **No explicit batch or critical-path list.** C07 is a single serialised lane that depends on C02, C03, C06 and C08, and every UI step depends on C11's store. Say: C01+C09 -> C02/C06/C03 -> C08/C05/C04 -> C07 -> C10 -> UI (C11 first, then C12-C19 in parallel) with C20 independent.
2. **C08 extracts code from `machines-service.ts:197-283` while C07 owns that file.** Sequence C08's new file before C07's edit, or define the interface first. The plan says the interfaces are agreed beforehand. Restate it as a hard ordering rule.
3. **C04's remote operator runner needs stdin.** `runSshWorkerCommand` uses `stdio: ['ignore',...]`. C04 gets its own runner in `ssh-tunnel-key.ts`. Say so, and route it through C03's invocation context (pins, `UserKnownHostsFile`), so no unpinned spawn exists.
4. **File list gaps.** Add: `platform-core/src/testing/contracts/run-secret-storage-contract.ts` (and its call sites), `libs/backend/platform-cli/src/implementations/cli-secret-storage.ts` (only if the interface change is not optional), the `rpc.types.ts` RPC_METHOD_ENTRIES entries in `rpc-surface.spec.ts`, and the sshd drop-in template if it ships as a file.
5. **Scoped checks are listed per project.** They are fine. Add `platform-core` and `platform-electron` contract-suite runs, and `ptah-extension-webview` `typecheck-templates` after template changes (the plan mentions "repo-coordinated template typecheck").
6. **Heavy-check discipline.** The plan says one heavy check at a time. Restate that lanes use focused jest/tsc/eslint only, and the coordinator runs `npm run verify`.

## Required before approval

1. B1: sudo/helper delivery and trust mechanism, with tests.
2. S1-S3: helper input contract, test-fixture design, sshd layout and landing zone.
3. S4: ProxyJump probe fallback (or an explicit user decision to require OpenSSH 8.5+).
4. S5: registry downgrade decision.
5. Moderate items M1-M4, the secret-port optionality, and the decomposition gaps may be folded into the same revision.

Verdict: **REVISE**

## Re-review

Scope: the revised implementation-plan.md (now D1-D20, 232 lines), decisions D18-D20, the "Gate 2 regression coverage" table (plan lines ~214-224) and the traceability tables.

**Verdict: APPROVED.** The Blocking and all Serious findings are resolved with testable criteria. Three Moderate and one Minor follow-ups remain. They are implementation-time conditions and not a reason for a further design round.

### Resolution of earlier findings

| Finding | Status | Evidence in the revised plan |
| --- | --- | --- |
| B1 sudo and helper delivery | Resolved | The helper ships in the .deb at `/opt/Ptah/resources/bin/ptah-tunnel-key` (root:root 0755, tracked 100755). C10 verifies path, owner and mode in the .deb payload. A read-only metadata sequence checks the helper, its companion files and parent directories (regular files, no symlinks, root:root, no group/world write). A `--version` protocol check follows. The install runs as `sudo -n` with BatchMode and no TTY. When a password is needed, the plan shows the exact one-time here-document command for the user's own terminal. The plan never uses `sudo -S`, and no password crosses IPC or SSH stdin. The "Done" state needs the six probes to pass, and terminal output is not proof. Tests: the B1 row of the regression table. |
| S1 helper input contract | Resolved | The input is one canonical JSON line with only operationId, tag and publicKey. The cap is 1 KiB. The key is a bare ed25519 key with a strict blob and length check. The tag and operationId charset is `^[A-Za-z0-9_-]{1,64}$`. The helper generates the options prefix itself. Duplicate-blob and tag-collision rules, account checks (UID, nologin shell, home, modes, symlinks), a root-owned lock and atomic publication are all specified. Every rejection has its own listed test, with an assertion of zero mutation. |
| S2 fixture feasibility | Resolved | D20 supplies an opt-in Docker target with its own root sshd, separate from default `test`. The path/executor-injectable core is reachable only through the test module. The production entry hard-codes paths and has no env/argv override, and a test asserts the override is rejected. The rollback, crash and reload-failure cases are deterministic helper unit tests. |
| S3 sshd layout | Resolved | The drop-in is `/etc/ssh/sshd_config.d/60-ptah-tunnel.conf`, root:root 0644, ending with `Match all`. It requires an `Include` precondition and never amends the main file or an unmanaged drop-in. The result is a typed `unsupported-sshd-layout` plus D3 when the layout is wrong. The full directive list is required, including ForceCommand, GatewayPorts and PermitTunnel. The operator and an unrelated user's effective values are compared before and after (`sshd -T -C`). The reload order is systemctl `ssh`, then `sshd`, then a verified-PID HUP, and reload completion must be confirmed. |
| S4 older-OpenSSH probe | Resolved | An accept-new fallback runs in a private 0700 temporary directory with PreferredAuthentications=none and every credential method off, no session and no forwarding. The probe extracts the public record, deletes the file even on timeout, and never reuses it as trust. A connection error is not evidence of an old client. |
| S5 registry downgrade | Resolved (D19) | The legacy registry schema is unchanged. New data lives in a versioned `machine-security.json`. An unknown version or corrupt record blocks conservatively and preserves both files. A strict old-shape regression test is added. Interruptions between the two writes are tested. |
| M1 | Resolved | The S5/M1 row requires three exact legacy rows, with and without `workerMachineId`, plus legacy secret-key resolution. |
| M2 | Resolved | A non-default port returns `unsupported-tunnel-port` before key install, with D3 outcomes. PermitOpen is not broadened. |
| M3 | Resolved | The account and drop-in are retained after the last key is removed, and the Remove text says so. |
| M4 | Resolved | The retry converges after a crash between config publication and key enable, with a listed test. |
| Secret port | Resolved | New `ISecretStorage` members are optional. The shared contract suite is in C06 ownership and runs for both Electron and CLI. |
| m1 pair regex | Resolved | C05 tightens the controller pair path to `^ws_[0-9a-f]{12}$` and keeps the standalone CLI semantics. |
| Decomposition gaps | Resolved | An explicit critical path is given. C08 and the helper come before C07's edit. C04 owns its stdin-capable runner over C03's pinned context. C09 names the exact RPC registries and absent-method list. The contract suite is added to the file list. |

### Regression check

- **Traceability.** AC1-AC13 and all 20 GA rows are still present. AC4, AC5 and AC10 are now labelled automated vs opt-in Docker. The plan states manual Electron checks per row.
- **D16 reuse rules.** All eight are intact. The C12-C19 reuse mappings are unchanged, and the C09 manifest and `expected-absent` rule is now more precise.
- **Dependency direction and Electron-first.** Nothing new. The `platform-cli` impact is limited to the optional interface members and contract fixtures.

### New observations (no new Blocking or Serious defect)

1. **Moderate: the Docker fixture is the only real evidence for AC4, AC5 and AC10 live behaviour, and it is opt-in.** "Run the D20 Docker target separately when available" is soft. Fix: the coordinator must run it at least once before the PR is opened and record the result in the PR test plan. If Docker is unavailable, the PR reports AC4/AC5/AC10 live checks as not run, not as passed.
2. **Moderate: confirm the packaging claim during implementation.** The plan relies on electron-builder's .deb output producing root:root 0755 for the helper and its core. The C10 payload test covers this. If the test cannot inspect the built .deb without a `package` target, specify what it inspects (the builder config and staged files), and state the residual gap in the PR.
3. **Moderate: sudo fallback and policy prompts.** The here-document fallback command embeds only validated public data, so delimiter injection is not possible. Keep a test that the rendered command is built from the validated canonical request, and that the operator text never includes an unvalidated tag.
4. **Minor: OpenSSH below 7.6.** Neither `KnownHostsCommand` (8.5) nor `accept-new` (7.6) exists. The plan's fail-closed text should name the typed "OpenSSH too old" message and offer manual pairing. This is also a case for the C03 spec.

No other new defects found. Files read: implementation-plan.md (component, integration, regression and handoff sections), decisions.md D18-D20.

Re-review verdict: **APPROVED**
