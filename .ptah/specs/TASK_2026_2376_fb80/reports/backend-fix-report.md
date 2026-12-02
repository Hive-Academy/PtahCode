# Machine security profiles backend fix report

| Finding | Disposition | Confirmed behavior and fix |
| --- | --- | --- |
| M1 | Fixed | `MachinesService.list` discarded the journals returned by `MachineSecurityStore.reconcile` while the enrollment gate blocked on them. Boot deletes the staged slot through `MachineTokenStore` before clearing its journal, retains the committed slot, records unknown remote revocation, and surfaces re-pair-required. Electron skips reconnect for machines requiring re-pairing. A failed local delete leaves the journal in place for the next boot. |
| M2 | Fixed | Electron secret storage changed its cache before persisting. Both `store` and `delete` now publish a copy only after persistence succeeds. |
| M3 | Fixed | Registration wrote the registry before writing the profile. The direct add and provisional draft paths now publish a durable security record first. Registry failure leaves a security-only orphan eligible for retirement at boot. |
| F1 | Fixed | The helper returned success whenever the exact key line was missing, including conflicting tag or blob matches. It now raises `key-conflict` for either partial match. The TypeScript provisioner already keeps the cleanup journal for any failed helper result. That path needed only a regression test. |
| Minor 1 | Fixed | The temp file used the default create mode. Persistence now creates a unique exclusive temp file with mode `0o600`, syncs it before rename, and attempts temp cleanup on failure. |
| Minor 2 | Fixed | A legacy token with unknown provenance threw a generic error under keyring-required with a protected backend. The token store now emits a typed protection failure, the service presents re-pair-required and retry returns `MACHINE_RE_PAIR_REQUIRED` with fixed RPC text. The token remains unread. |
| Minor 3 | Accepted residual | D5 retains automatic first-connect pinning for migrated rows, including alias-only rows without a saved worker identity. |
| Minor 4 | Fixed | Registry failure after token deletion disposed and evicted the runtime in a shared finally block. The runtime now remains available for removal retry, with its cached credential and authenticated connection cleared. |
| Minor 5 | Fixed | OpenSSH's host verification failure fell through to unreachable. The command classifies the fixed diagnostic as `trust-required`. Enrollment returns that status and direct RPC errors use `MACHINE_TRUST_REQUIRED` with fixed text. |
| Minor 6 | Accepted residual | The confirmation callback does not compare worker identity during pin replacement. Worker identity is checked by the connection before authentication. |
| F2 | Accepted residual | A noncanonical authorized_keys file continues to block automated removal and can require manual cleanup. |
| F3 | Accepted residual | The helper's temp entry still lives in the account-owned directory. SSH daemon restrictions remain independently enforced by the drop-in. |
| F4 | Fixed | The previous tests exercised rollback to an absent key file and did not inject removal I/O faults. Tests cover restoring prior authorized_keys bytes, mode and owner, plus removal failure before publication and retry after a post-publication sync failure. |
| F5 | Fixed | A failed unlink in `atomicWrite` could replace the failure that prevented publication. Temp cleanup now preserves the original error. |

## Files and regression evidence

- `libs/backend/remote-machines/src/lib/machines-service.ts`, `machine-security-store.ts`, `machine-token-store.ts`, `machine-enrollment.ts`, `machines-rpc.handlers.ts`, `ssh-worker-commands.ts`, `apps/ptah-electron/src/activation/wire-runtime.ts`, and `libs/shared/src/lib/types/rpc/{rpc-machines,rpc-error-codes}.types.ts` implement machine recovery, registration ordering, removal retry, and typed state and errors.
- `machines-service.spec.ts` adds “does not publish a registry row if the security write fails”, “keeps the chosen profile through a registry write failure and retires the orphan at boot”, “recovers a staged credential on restart and requires re-pairing”, “retains the staged journal after a failed boot deletion and recovers it on the next boot”, and “requires re-pairing for an unmarked token under a keyring-required profile”.
- `machines-service.spec.ts` changes two assertions in “leaves an unpaired entry if the registry write fails after token deletion”. Disposal is now expected zero times after the failed registry write, and the connection instance is expected to be the original. Added assertions verify that retry removes the machine and disposes that instance once.
- `machine-enrollment.spec.ts` adds “requires renewed trust when SSH host verification fails during enrollment”. `machines-rpc.handlers.spec.ts` adds trust error code and fixed-message assertions to “uses fixed text for worker errors and maps SSH failures”. `ssh-worker-commands.spec.ts` changes the host verification row of “classifies SSH failures without exposing stderr (%p)” from `unreachable` to `trust-required`.
- `libs/backend/platform-electron/src/implementations/electron-secret-storage.ts` and `electron-secret-storage.spec.ts` cover M2 and minor 1. Added “publishes secrets with owner-only permissions”. Added cache and restart assertions to “store recovers when a previous persist rejected (then-error branch)”. In “delete recovers when a previous persist rejected (then-error branch)” replaced the failed store setup assertion with a failed delete following a successful on-disk store. Added assertions for the cached pre-delete value and durable deletion after retry.
- `apps/ptah-electron/worker-host/tunnel-key-core.cjs` and `tunnel-key-core.spec.ts` cover F1, F4 and F5. In “removes the exact line, preserves other keys, and retains empty account state”, replaced the silent mixed-match invocation with an expected `key-conflict` throw and added blob-only and tag-only conflict assertions. Added “restores prior authorized_keys bytes and ownership after a second install fails after rename”, “preserves keys on a remove rename failure even when temp cleanup also fails”, and “can retry removal after directory fsync fails after rename”.
- `libs/backend/remote-machines/src/lib/ssh-tunnel-key.spec.ts` adds “retains the cleanup journal when the remove helper reports a key conflict”.

## Decisions

- M1 stores the recovery outcome beside the committed slot. An in-memory marker would be lost on a second restart. The optional field is cleared by a successful credential commit and can be removed in a later security-store schema revision if needed.
- M3 uses security-first publication and the existing orphan reconciliation. Registry-first rollback leaves a window where a newly registered row has no profile. The legacy registry format stays compatible with D19. The two files contain no provenance that can reliably classify a pre-existing profile-less row written by a prior defective implementation.
- F1 retains the provisioner's existing generic helper-failure cleanup handling. Adding another public cleanup reason is optional because any nonzero helper result already keeps the operation pending.

## Verification

```sh
npx jest --config libs/backend/remote-machines/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/remote-machines/src/lib/machines-service.spec.ts libs/backend/remote-machines/src/lib/machine-security-store.spec.ts libs/backend/remote-machines/src/lib/machine-token-store.spec.ts libs/backend/remote-machines/src/lib/machine-enrollment.spec.ts libs/backend/remote-machines/src/lib/machines-rpc.handlers.spec.ts libs/backend/remote-machines/src/lib/ssh-worker-commands.spec.ts libs/backend/remote-machines/src/lib/ssh-tunnel-key.spec.ts
```

Exit 0. Seven suites, 187 tests passed. An initial run failed one new regression test because the fixture overrode Strict to keyring-preferred. The corrected fixture uses the required policy. Node printed a Jest configuration module warning.

```sh
npx jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/worker-host/tunnel-key-core.spec.ts
```

Exit 0. One suite, 84 tests passed.

```sh
npx jest --config libs/backend/platform-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/platform-electron/src/implementations/electron-secret-storage.spec.ts
```

Exit 0. One suite, 48 tests passed. The suite emitted its expected fallback and decrypt-failure diagnostics.

```sh
npx jest --config libs/shared/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/shared/src/lib/types/rpc/rpc-machines.types.spec.ts
```

Exit 0. One suite, 29 tests passed. Node printed a Jest configuration module warning.

```sh
npx tsc --noEmit --project libs/backend/remote-machines/tsconfig.spec.json
```

Exit 0. No diagnostics.

```sh
npx tsc --noEmit --project libs/backend/platform-electron/tsconfig.spec.json
```

Exit 0. No diagnostics.

```sh
npx tsc --noEmit --project apps/ptah-electron/tsconfig.app.json
```

Exit 0. No diagnostics.

```sh
npx eslint libs/backend/remote-machines/src/lib/machine-security-store.ts libs/backend/remote-machines/src/lib/machine-token-store.ts libs/backend/remote-machines/src/lib/machine-enrollment.ts libs/backend/remote-machines/src/lib/machine-enrollment.spec.ts libs/backend/remote-machines/src/lib/machines-service.ts libs/backend/remote-machines/src/lib/machines-service.spec.ts libs/backend/remote-machines/src/lib/machines-rpc.handlers.ts libs/backend/remote-machines/src/lib/ssh-worker-commands.ts libs/backend/remote-machines/src/lib/ssh-worker-commands.spec.ts libs/backend/remote-machines/src/lib/ssh-tunnel-key.spec.ts libs/backend/platform-electron/src/implementations/electron-secret-storage.ts libs/backend/platform-electron/src/implementations/electron-secret-storage.spec.ts apps/ptah-electron/worker-host/tunnel-key-core.cjs apps/ptah-electron/worker-host/tunnel-key-core.spec.ts apps/ptah-electron/src/activation/wire-runtime.ts libs/shared/src/lib/types/rpc/rpc-error-codes.types.ts libs/shared/src/lib/types/rpc/rpc-machines.types.ts libs/backend/remote-machines/src/lib/machines-rpc.handlers.spec.ts
```

Exit 0. Zero errors and four existing warnings for two file-length limits, one non-null assertion, and one empty mock method.

Ptah diagnostics exceeded its 1,024 MB memory cap. The project-scoped TypeScript commands above completed successfully.

## Residual gaps

- Boot has no live worker exchange through which to revoke a staged remote grant. It reports the remote outcome as unknown. If the secret provider rejects staged deletion or the recovery journal cannot be persisted, the journal remains pending until the next boot can recover it.
- The focused helper tests use a sandboxed fixture. Real-sshd integration and in-app renderer interaction were outside this backend run.
- A failed helper temp unlink can leave its temp file behind. The operation returns the original failure.

Token usage is `unavailable`.
