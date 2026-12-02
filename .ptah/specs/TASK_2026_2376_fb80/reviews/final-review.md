# Final pre-push review - TASK_2026_2376_fb80 (branch feat/machine-security-profiles)

Verdict: APPROVE (0 blocking, 0 serious, 0 moderate, 3 minor). Two focused Jest runs passed
(machines-rpc.handlers.spec.ts 17 tests, rpc-machines.types.spec.ts 31 tests). Everything else
was read, not run. Docker, nx and build were not run, as instructed.

## Findings

### m1. Renderer has no dedicated mapping for MACHINE_RE_PAIR_REQUIRED / MACHINE_TRUST_REQUIRED (minor, confidence medium)
- Files: libs/backend/remote-machines/src/lib/machines-rpc.handlers.ts:37-38, 59; libs/frontend/machines-ui/src/lib/services/machines-store.ts:297-303.
- No frontend file reads either code. `toError()` copies `errorCode`, and the user sees the fixed backend text ("Pair the machine again...", "Verify the SSH host key before retrying.") as an error message.
- The re-pair state itself does not depend on the RPC code. `machines-service.ts:337,617` surfaces `re-pair-required` as a machine state/security payload, and the renderer reviewed that path. So this is text-only, not a broken state machine.
- Fix (optional): when a call fails with one of these codes, route to the machine's Fix/Re-pair action instead of showing the message only.

### m2. Stream-local refusal assertion is looser than before (minor, confidence high)
- File: libs/backend/remote-machines/src/lib/ssh-security.integration.spec.ts (the `allowed === false` branch of the stream-local probe, about lines 790-870).
- Before: `/open failed: administratively prohibited/`. Now: `/channel \d+: open failed: connect failed: open failed/` plus `effective('ptah-tunnel')` matching `^allowstreamlocalforwarding no$`.
- The regex alone would also match an ordinary connect failure to a missing socket. The pair is still discriminating, because the `allowed` run on the same socket must return 'fixture destination\n' and the effective-config check pins the policy. This is the intended OpenSSH 9.2 change and nothing else was weakened. I compared 53f5b2edce with 67ff85c5dd.
- Fix (optional): add a comment tying the text to OpenSSH 9.2, or assert the exact channel-open-failure reason code.

### m3. Invalid RPC params surface as "The machine is unreachable" (minor, confidence medium)
- File: machines-rpc.handlers.ts:80-85.
- A ZodError from `.parse(params)` goes through `mapMachineError`, which logs a fixed string and returns `MACHINE_UNREACHABLE`. The same flow existed on main.
- This is safe because nothing leaks. It is misleading in diagnostics for a contract drift between renderer and backend.
- Fix (optional): map ZodError to a distinct coded error.

## Scope 1: contract seams (checked, correct)
- All 11 new methods (draft.create/update/cancel/save, hostKey.observe/confirm, tunnel.install/cleanup, inventory, storage.preflight, profile.apply) appear in `RPC_METHOD_ENTRIES` (rpc.types.ts:4340-4350), in `MACHINES_RPC_PARAMS_SCHEMAS` (rpc-machines.types.ts:1094-1104), in the handler switch, and in `machines-api.ts`.
- All of them are excluded from the headless CLI engine (expected-absent.ts, rpc-surface.spec.ts).
- B20a contract (74503cf5b2):
  - The renderer sends `proposedProfile` on hostKey.observe only for a saved machine whose policy changed (machines-store.ts:972-977).
  - The backend threads it through `trustTarget`, so the observation request carries the proposed policy (machines-service.ts:1123-1157). It checks staleness before and after the probe.
  - `profile.apply` rebuilds the request from the proposed profile (:1099). It rejects a policy change without an observation (:1100-1102) and passes `expectedFingerprint` to `confirmHostKey` (:1189-1196). That makes a paste approval.
  - `SshHostTrust.confirm` enforces `approvalStrength >= policy` (ssh-host-trust.ts:364-366). It throws `fingerprint-mismatch` on a bad paste and always discards the candidate (:362).
  - The handler maps `SshHostTrustError` to `stale`, `fingerprint-mismatch` or `trust-required` (handlers.ts:~455-470). The shared result enum matches (rpc-machines.types.ts:916).
  - The renderer retires the observation on `fingerprint-mismatch`, `stale` and `trust-required` (machines-store.ts:1459-1470).
  - The schema refine ties `expectedFingerprint` to paste policy plus an observation (:807-815). The renderer sends it only when `paste && observationId`.
- A paste-policy `confirm` without `expectedFingerprint` fails closed through the strength check. I found no path that downgrades the policy.
- Error codes: both new codes are in the shared `RPC_USER_ERROR_CODES` union (rpc-error-codes.types.ts:97-98). The backend raises them through `RpcUserError` with fixed text.

## Scope 2: Electron wiring and packaging (checked, correct)
- `reconnectRemoteMachines` (wire-runtime.ts) is fire-and-forget, honours the abort signal, and skips `cleanup-pending` and `re-pair-required` machines. It logs `machineId` only and no error object.
- DI (phase-4-handlers.ts): `MachineSecurityStore`, `SshHostTrust` and `SshTunnelKeyProvisioner` are registered before `MachinesService` and share controllerRoot `~/.ptah`.
- The reporter resolves to `process.resourcesPath/ssh-host-key-candidate.cjs` when packaged. electron-builder.yml ships it via extraResources. The dev path is repo-relative.
- The reporter validates handle, reason, key type and base64 and the key blob. It requires a private 0700 own-uid directory named `probe-<handle>`, and it never prints.
- Helper packaging: `ptah-tunnel-key` is git mode 100755. Linux extraResources ship `ptah-tunnel-key` and `tunnel-key-core.cjs` into resources/bin. `deb.fpm --deb-user root --deb-group root` gives root ownership. The wrapper uses `env -i`, pinned paths under /opt/Ptah, and umask 077.
- The `/opt/Ptah/...` paths match the existing `ptah-worker` launcher convention (worker-command.ts:2). The `runAsNode` fuse is asserted not false in worker-host-packaging.spec.ts:118.
- platform-cli compiles against the new `ISecretStorage` members, because all three are optional. cli-engine only gained exclusions. No CLI-side implementation is required.

## Scope 3: security posture (checked, correct)
- `mapMachineError` returns fixed text for every class. The unknown-error branch logs a constant string (handlers.ts:84). The RpcHandler generic path never sees a raw error from these handlers, because everything is mapped first.
- SSH stderr is truncated to 4 KB and is only pattern-matched. It goes into no RPC payload, log line or UI text. The one exception is the `stderr` property on the transport error (ssh-stdio-transport.ts:179). No consumer reads it (grep of machines-service.ts and machine-connection.ts).
- Tunnel failure reasons are fixed enums. `terminalCommand` appears only for `sudo-password-required` and carries the public key (D26, accepted).
- Tokens go through `storeProtected` and `delete` with persist-then-publish (electron-secret-storage.ts:129-180). I confirmed the M2 fix is real, and the file is written with 0600 plus fsync and an atomic rename.
- The handler spec checks `JSON.stringify(result)` for a known secret (spec :351) and logs for private values (:541).

## Scope 4: Docker fixture (checked, correct)
- jest.config.ts `testPathIgnorePatterns` excludes `/ssh-security\.integration\.spec\.ts$`. The opt-in Nx target `ssh-security-integration` overrides the pattern and runs only that file. CI runs `lint test typecheck build validate-deps`, none of which runs the opt-in target.
- tsconfig.lib.json excludes `*.spec.ts`. The fixture self-skips (`describe.skip`) when Docker is not a local Unix socket.
- Only the stream-local refusal assertion changed (see m2). The other changes are fixture mechanics (reverse TCP relay, probing from inside the container, Debian archive and group fixes).

## Scope 5: test deletions (checked, none lost)
I compared `it`/`describe` titles of every modified `*.spec.ts` against main. Removed titles were all renamed or replaced by a stricter equivalent in the same file:
- Pairing and removal: `persists the token only after authenticated connect succeeds` and the revoke/delete/registry tests are now `persists only after the verified exchange...`, `revokes before deleting the token...`, `disposes the connection and keeps the registry entry...`.
- Pairing concurrency: `rejects a concurrent SSH pairing...` is now `rejects a concurrent assisted pair...`. The `L9` tests were reworded.
- Worker mismatch: the two worker-mismatch tests are now `rejects an exact stored worker mismatch and compensates...` and `rejects a grant whose worker ID differs from hello without persisting it` (enrollment spec).
- Transport and argv: `spawns SSH forwarding...` became `uses the pinned route...`. `adds pair options in order...` became the `passes repeated workspace flags...` test.
- Token hygiene: the `renderer result hygiene` secret check lives in `dispatches every registered method...` (spec :351). The plaintext-warning test is `stores machine tokens only through secret storage and warns on plaintext`, kept as the `plain text` warning assertion (token-store spec :65).
- Shared types: `accepts any bounded pairing code...` gained `with an explicit selection`.
- No `.skip`, `.only` or `xit` was added in the unit specs.

## Residual uncertainty
- I did not run the renderer specs, the packaged .deb, or real sshd. The ownership and mode claims for the .deb rest on the FPM flag and the packaging spec, not on an inspected package.
- Accepted residuals from the backend fix report (Minor 3, Minor 6, F2, F3) are not re-argued.
- `m1` cannot be fully confirmed without exercising a re-pair-required retry in the UI.
