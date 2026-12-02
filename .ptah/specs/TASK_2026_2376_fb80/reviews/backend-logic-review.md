# Backend logic review - TASK_2026_2376_fb80 (801b825b94..c0e94e2c90)

Verdict: REVISE (0 blockers, 3 major, 6 minor). Tests were not run; findings come from reading the code.

Scope read in full or near-full: tunnel-key-core.cjs (lines 1-780; the install rollback tail and remove path were not read),
ssh-host-trust.ts, ssh-tunnel-key.ts, ssh-worker-commands.ts, ssh-stdio-transport.ts, ssh-alias.ts (to line 200),
machine-enrollment.ts, machine-token-store.ts, machine-security-store.ts, electron-secret-storage.ts,
machine-connection.ts (open/exchange/closed), machines-service.ts (gate, requirements, pairWith, remove, drafts, trust,
tunnel), machines-rpc.handlers.ts, wire-runtime boot and headless-exclusion manifest tests.
Not reviewed: shared zod schemas, frontend files, spec quality in detail.

No defect found in: host-key pinning (strict known_hosts, GlobalKnownHostsFile=/dev/null, HostKeyAlias, strength check against
policy, rename-based commit with baseline re-check), helper request canonicalisation (exact JSON, ed25519 blob length check),
remote script quoting, RPC error mapping (unclassified errors collapse to a fixed code, no stderr passthrough),
pairing code never logged, headless exclusion (manifest spec asserts exact set for cli/tui).

## Major

### M1. Pending credential journal is never recovered; machine stays blocked forever
- Severity: major. Confidence: medium-high.
- File: libs/backend/remote-machines/src/lib/machines-service.ts:797-810 (list), machine-security-store.ts:137-153 (reconcile).
- Scenario: the app exits or commitCredential/cleanup fails after machine-enrollment.ts:~262 set credential.pending
  (journal written, staged secret possibly stored). On next boot list() calls security.reconcile() and discards the returned
  pending map. gate() (machines-service.ts:365) then throws "Machine cleanup is pending" for every action except cleanup/remove;
  enrollment returns cleanup-pending (machine-enrollment.ts enrollLocked). wire-runtime skips retry for these machines.
  Nothing deletes the staged slot or clears credential.pending, so Re-pair, profile save and host-key actions are all blocked.
  Only Remove works, which deletes the machine. implementation-plan.md:122 promises "Boot reconciles pending slots and performs allowed cleanup".
- Fix: in list() (or a dedicated boot step) iterate the reconcile result; for each record with credential.pending call
  tokens.deletePending(machineId, slot) and clear the pending journal (keep committedSlot), then surface a re-pair prompt;
  revoke on the worker is impossible offline, so report remoteRevocation unknown. Add a test that simulates restart with a pending journal.

### M2. ElectronSecretStorage.delete()/store() mutate memory before the write succeeds
- Severity: major. Confidence: high.
- File: libs/backend/platform-electron/src/implementations/electron-secret-storage.ts (delete: `delete this.secrets[key]` then persist; store: assigns this.secrets then persist). storeProtected is correct (persist next, then assign).
- Scenario: persist() fails (disk full, EACCES). delete() rejects, but memory no longer has the key. A retry (machines remove "Retry removal", enrollment cleanup deletePending) hits `!Object.hasOwn` and returns success without writing. secrets.json still holds the bearer token on disk and returns after restart, while the UI reported removal. store() likewise leaves an unsaved value readable in memory (violates "do not cache a value that was never saved").
- Fix: build `next = {...this.secrets}`, delete/set on the copy, `await persist(next)`, then assign `this.secrets = next`. Add a spec where persist rejects once and the retry still writes.

### M3. register() writes registry before the security record; failure downgrades the chosen profile to legacy
- Severity: major. Confidence: medium-high.
- File: machines-service.ts:825-840.
- Scenario: user picks Strict/Remote profile; registry.write succeeds, then security.update throws (store blocked, disk full) or the app exits between the two awaits. The machine exists with no security record, so every path uses LEGACY_PROFILE (trusted-lan: auto-pin, keyring-preferred, tunnel optional). add() reports an error, but the weaker machine is persisted and listed on next boot and can be paired with TOFU pinning.
- Fix: write the security record first (reconcile already retires orphan records), or roll back the registry entry in a catch; in all cases treat "registry entry without record" as blocked/unconfigured rather than legacy unless it predates this feature (track a migration marker).

## Minor

1. electron-secret-storage.ts persist(): tmp file written without mode 0o600, so plaintext-fallback tokens (plain: marker, acknowledged by the user) are subject to umask (usually 0644). Pre-existing, but this feature now stores plaintext on purpose. Fix: writeFile(..., {mode: 0o600}) and fsync before rename. Confidence medium.
2. machine-token-store.ts get() / electron getValueProtection: legacy tokens written by old store() have no marker and report protection 'unknown'. Under keyring-required they throw, so the machine shows unpaired and the plain Error from readToken (machines-service.ts:325) is mapped to MACHINE_UNREACHABLE rather than a re-pair state. Fail-closed is acceptable, but add a migration (re-store as protected when backend is protected) or a coded error. Confidence medium.
3. machines-service.ts migrate (~460-523): legacy machine with a token but no entry.workerMachineId is auto-pinned (TOFU) and receives the token with no identity check. If workerMachineId is absent, require a confirm approval or defer until identity is known. Confidence medium; may be accepted by D-decisions.
4. machines-service.ts remove() ~1665-1720: after token deletion succeeded and registry.write fails, the finally block disposes the runtime and deletes it from this.machines while the registry entry remains. Machine disappears from actions until restart and has no credential. Keep the runtime on this failure. Confidence medium.
5. ssh-worker-commands.ts close handler: SSH "Host key verification failed" (exit 255) maps to generic 'unreachable'; enrollment reports worker-unreachable instead of trust-required. Confidence medium.
6. machines-service.ts confirmHostKey verify callback ignores the worker machine id returned by verifyWorkerHost, so a pin replacement is not checked against entry.workerMachineId at pin time. Connection.open does check it before auth (machine-connection.ts:429), so no token exposure; informational. Confidence high.

## Residual uncertainty
tunnel-key-core.cjs install rollback tail, remove verb and shared schema parsing were not read; helper tests were not run.

## Addendum: tunnel-key-core.cjs tail

Scope: `apps/ptah-electron/worker-host/tunnel-key-core.cjs` lines 692-823 (install rollback, `remove`, entry point), with `atomicWrite`, `restoreFile`, `withLock`, `accountState`, `readKeys` and `parseRequest` read for data flow. I also read the matching spec (`tunnel-key-core.spec.ts` 605-734) and the TS caller (`ssh-tunnel-key.ts` 360, 725-745, 888-894). I did not run tests.

Checked and found correct:
- Rollback order is sound. The key file is restored first. If that fails, the restrictive policy stays loaded and `rollback-failed` is thrown. Otherwise the drop-in is restored, `sshd -t` runs, and sshd is reloaded.
- `configPublished` is only true when `previous === undefined`, so `restoreFile(dropIn, previous, ...)` always unlinks. That is correct.
- `markPublished` fires before the directory fsync, so a failure after the rename still triggers the key rollback.
- Atomic writes use `O_EXCL|O_NOFOLLOW` with a random 128-bit temp name. They fchown and fchmod the fd before the rename, so the mode is always 0600 and the owner is the account.
- The lock is on the `/var/lib` directory fd. It is released on close, and child commands do not inherit the fd.
- Removing the last key leaves an empty 0600 file with the account and drop-in intact. The spec asserts this.
- Errors reach stderr only as fixed reason codes (`main`, lines 869-877). I found no key material leak.
- The TS caller runs `remove` after `rollback-failed` with the same tag and blob, which closes the stale-key window.

### F1. `remove` silently succeeds when the tag differs but the blob matches (major, confidence medium)
- File: `tunnel-key-core.cjs:799-804`. The spec at `tunnel-key-core.spec.ts:720-723` asserts this behavior.
- Scenario: `remove` compares the full line (prefix + blob + tag) by exact match. If the stored key has the same blob under a different tag, `indexOf` returns -1 and the function returns with exit 0. The key stays authorized.
- Impact: `SshTunnelKeyProvisioner.remove` treats `ok` as done and calls `this.clear(...)`, which drops the pending cleanup (`ssh-tunnel-key.ts:729-733`). A revoked machine's key then remains in `authorized_keys` and nothing retries. `install` already treats the same mismatch as `key-conflict`, so the two verbs disagree.
- Fix: when no exact line matches, check whether any entry has the same `blob` or the same `tag`. If so, `throw new HelperError('key-conflict')`. Return silently only when neither is present. Change the spec at line 720 to expect the throw.

### F2. Revocation is blocked by any non-conforming `authorized_keys` (minor, confidence medium)
- File: `tunnel-key-core.cjs:119-139`, reached via `accountState()` at `:815`.
- Scenario: the file is owned by the account, and `readKeys` throws `unsafe-key-file` on any line that is not canonical (including a missing trailing newline or a foreign key). `remove` then fails on every retry, so the machine's cleanup stays pending with a generic failure and the key stays live. This is fail-closed for `install`, but for `remove` it makes revocation impossible without manual root intervention.
- Fix: for `remove`, parse tolerantly. Drop only the exact matching lines and preserve or report the rest. Alternatively return a distinct reason (`unsafe-key-file`) that the TS side surfaces with manual instructions. Today it collapses to `helper-failed`.

### F3. Temp file lives in an account-owned directory and is not re-verified before rename (minor, confidence medium)
- File: `tunnel-key-core.cjs:255-285`. It is used by install, rollback and `remove`.
- Scenario: `.ssh` is owned by the unprivileged account (0700) and the account can list it. Between `fchmod` and `renameSync` it can swap the temp entry, for example for a symlink or another file. `rename` then moves that entry into `authorized_keys`.
- Impact: low. The account can already edit its own `authorized_keys`, and the sshd `Match User` drop-in enforces ForceCommand and PermitOpen independently. The pre-checks (`readFile` with lstat + fstat + dev/ino) protect reads only.
- Fix: for defense in depth, keep `.ssh` root-owned 0755 and make `authorized_keys` root-owned 0644. sshd StrictModes accepts root ownership, so the account cannot touch either.

### F4. Tests do not cover the multi-key rollback path or `remove` under fault (minor, confidence high)
- File: `tunnel-key-core.spec.ts:687-697` and `:711-734`.
- Install-rollback tests restore only the "no prior file" case, which uses `unlink`. The restore-with-prior-contents path (`atomicWrite` of `state.contents`) has no test. In the fsync-fault test, the injected mock throws on every fsync once `keys` exists, so a real restore would also fail. The prior-keys case is therefore untested and probably unreachable under that mock.
- `remove` has no fault tests: no rename failure, no fsync failure after rename (the key is removed but the call reports failure), and no non-canonical file.
- Fix: add a case with one pre-existing key plus an installed second key and a fault that only hits the first post-rename fsync. Assert that the file is restored byte-for-byte with mode 0600 and the account's owner. Add `remove` fault cases.

### F5. `atomicWrite` can mask the original error (minor, confidence high)
- File: `tunnel-key-core.cjs:280-284`.
- If the write or chown throws and `unlinkSync(temp)` then also throws, the unlink error replaces the original. The caller sees a different raw error and the temp file leaks.
- Fix: wrap the cleanup unlink in its own try/catch.

No blockers in this region.
