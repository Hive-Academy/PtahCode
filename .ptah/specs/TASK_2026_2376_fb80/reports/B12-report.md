# B12 Controller tunnel provisioning and safe sudo fallback

## Changed files

- `libs/backend/remote-machines/src/lib/ssh-tunnel-key.ts`
- `libs/backend/remote-machines/src/lib/ssh-tunnel-key.spec.ts`

## Per-task evidence

- **B12.1** The controller stages a local Ed25519 identity using argument-array `ssh-keygen`, mode 0600, and a private per-operation directory. Before opening the operator SSH session it writes the exact public key, operation ID, tag, alias, host, port, user and pin reference to `pendingCleanup`. The fixed, bounded operator command checks package path metadata and protocol version, then invokes the noninteractive sudo helper in that same session. Helper stdin contains one canonical public JSON line. A non-default worker port fails before staging a key.
- **B12.1** The dedicated identity opens a worker WebSocket and performs a bearer-free Worker Protocol `hello`. Fresh SSH processes then try a shell, command, subsystem, dynamically allocated remote listener, alternate port and alternate host. A negative check passes only with the staged fingerprint, public-key authentication and the expected SSH refusal. The alternate port and host results combine into one check. The runner closes accepted channels and listeners, bounds all probes and discards raw diagnostics.
- **B12.1** Sudo password-required returns the fixed here-document for the validated request and retains the journal. Install Done repeats pinned preflight, derives the public key from the staged private file and runs fresh probes. Cleanup and compensation use the same original pin and request. Remote/VPS can proceed as Not hardened when cleanup is resolved. A required tunnel or unresolved cleanup refuses enrollment.
- **B12.2** The focused Jest suite covers exact install/remove fallback text, rejected malformed fields for both verbs, journal-before-SSH, bounded pinned operator invocation, exact credential routing, hello without bearer, typed privilege and helper preflight errors, unsupported port, explicit refusals versus authentication/transport failure, wrong jump identity, exact rollback, and durable retries after restart or changed trust.

## Handoff

- C07 should pass a stable machine ID and the verified C03 invocation to `SshTunnelKeyProvisioner.install`. On terminal Done, call `confirmInstall` with the original operation ID after checking the draft revision. A verified result includes the exact intent, controller-local identity file and six check values. The staged intent remains in `pendingCleanup` until C07 accepts save and promotes it to `tunnelKey`. `identityFile(machineId, operationId)` resolves the same private path after restart. Keep this path in the host.
- Use `cleanup` for cancellation, compensation retry and committed removal, with the original bound invocation and operation ID. A pending result can carry the exact remove terminal command. C07/C14 should retain the unpaired cleanup state and route manual removal Done through the same pinned retry.
- Preserve internal typed failure reasons at this boundary. C07/C14 own projection to the current shared RPC reason set and UI. C03 already reports unsupported OpenSSH versions before producing a pinned invocation.

## Decisions

- **D24 exact removal proof.** The coordinator chose pinned idempotent helper acknowledgement over inference from SSH authentication failure. The existing helper has version/install/remove verbs and returns success after removing the exact tagged line or confirming that line is already absent. The controller keeps the journal pending across manual remove and clears it after an exit-0 helper acknowledgement. This decision is reversible if a later helper adds an exact read-back contract.
- **D24 stream-local coverage.** The controller reports the six live protocol capabilities assigned to B12. B10 verifies effective stream-local policy through `sshd -T`, and B19 owns fixture coverage. The coordinator selected this split to retain the existing helper contract.

## Security notes and residual risks

- The operator SSH process receives public data only. The terminal owns any password interaction. Controller checks use a dedicated final-host identity with no agent, default identities, password, keyboard-interactive or certificate authentication. The launch path uses argument arrays and the remote command text is fixed by verb.
- AC4, AC5 and AC10 against real sshd are pending the B19 Docker fixture. In this batch the SSH process boundary is simulated and the hello request is exercised through the real WorkerClient over a test WebSocket. No real host was contacted and no sudo ran. Refusal parsing was checked against the [OpenSSH session handler](https://github.com/openssh/openssh-portable/blob/master/serverloop.c), [OpenSSH channel handler](https://github.com/openssh/openssh-portable/blob/V_9_6_P1/channels.c) and [OpenSSH reverse-forward result handler](https://github.com/openssh/openssh-portable/blob/V_9_6_P1/ssh.c).
- The on-disk journal can recover an interrupted SSH mutation after publication. A process crash during local key staging, before publication, can leave an unused private identity in restricted storage.
- A helper `rollback-failed` leaves the journal pending even if the immediate exact-key compensation succeeds. A later acknowledgement proves the tagged key's absence. It provides no evidence for restoration of other worker sshd state.

## Verification

| Check | Result | Evidence |
| --- | --- | --- |
| `npx jest --config libs/backend/remote-machines/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/remote-machines/src/lib/ssh-tunnel-key.spec.ts` | **PASS** | 36/36 tests. Node emitted a Jest config module-format warning. `.ptah/tmp/B12-jest.log` |
| `npx tsc --noEmit --project libs/backend/remote-machines/tsconfig.lib.json` | **PASS** | Exit 0. `.ptah/tmp/B12-tsc.log` |
| `npx eslint libs/backend/remote-machines/src/lib/ssh-tunnel-key.ts libs/backend/remote-machines/src/lib/ssh-tunnel-key.spec.ts` | **PASS** | Exit 0. `.ptah/tmp/B12-eslint.log` |
| Scoped Ptah diagnostics | **Unavailable** | Two-file check exceeded the compiler's 1,024 MB limit. The source-only retry returned pending at the 45-second tool limit. The direct project typecheck passed. |
| Real Docker sshd fixture | **Not run** | AC4, AC5 and AC10 live evidence is assigned to B19. |

Token usage unavailable.
