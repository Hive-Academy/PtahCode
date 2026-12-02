# B03 — Protected-storage provider contract

Implemented B03.1–B03.4. The scoped Jest suite passed all 47 tests. Both library typechecks and changed-file ESLint passed.

## Changed files and evidence

| Task | File | Evidence |
| --- | --- | --- |
| B03.1 | `libs/backend/platform-core/src/interfaces/secret-storage.interface.ts` | Added optional `getStorageBackend()`, `getValueProtection(key)` and `storeProtected(key, value)` to the existing port. Existing CLI implementations require no changes. |
| B03.2 | `libs/backend/platform-core/src/testing/contracts/run-secret-storage-contract.ts` | Extended the shared runner to check successful protected writes, unavailable-backend rejection with generic fallback, and generic round-trips when the optional members are absent. Existing runner call sites retain their original signature. |
| B03.3 | `libs/backend/platform-electron/src/implementations/electron-secret-storage.ts` | Added optional Electron backend detection. Protected writes recheck inside the write queue before and after encryption, bypass the generic fallback, and publish the new representation only after persistence. Decrypt failure logs omit keys and dependency error details. |
| B03.4 | `libs/backend/platform-electron/src/implementations/electron-secret-storage.spec.ts` | Ran the shared contract for available, fallback and capability-absent fixtures. Added coverage for Linux basic_text, ambiguous or missing selection, legacy representations, restart, and backend change between preflight and write. The downgrade regression verifies unchanged disk contents, prior value and change events. |

## Machines storage handoff

- `getStorageBackend()` returns `protected`, `basic_text`, `unavailable` or `unknown`. Missing support means unknown to Machines.
- `getValueProtection(key)` returns `protected`, `plaintext`, `unknown` or `missing`, independently of the current backend. Required reads need a protected backend and a protected stored representation before attempting decryption.
- `storeProtected(key, value)` rejects when protection cannot be established and has no generic fallback. The caller should handle rejection even after a successful preflight.

## Decisions

- Unmarked values report unknown and remain readable through the generic API. Inferring historic protection from the active backend would misclassify entries written through Linux basic_text. Only confirmed protected writes receive a marker. This is a conservative, reversible classification policy if trustworthy historical metadata becomes available.
- Linux recognizes the installed Electron API's explicit keyring selections. Treating every available or unfamiliar Linux backend as protected would permit basic_text or ambiguous selections. The allowlist can be updated as Electron adds verified selections.

## Verification

| Check | Result | Log |
| --- | --- | --- |
| Batch Electron Jest command | PASS, 47 tests in one suite | `.ptah/tmp/B03-jest.log` |
| Initial Electron Jest invocation | FAIL, Jest's property restoration could not assign to read-only `process.platform`. The fixture now restores it with `Object.defineProperty` and the rerun passed. | `.ptah/tmp/B03-jest-initial.log` |
| `npx tsc --noEmit --project libs/backend/platform-core/tsconfig.lib.json` | PASS | `.ptah/tmp/B03-tsc-core.log` |
| `npx tsc --noEmit --project libs/backend/platform-electron/tsconfig.lib.json` | PASS | `.ptah/tmp/B03-tsc-electron.log` |
| `npx eslint <four changed TypeScript files>` | PASS | `.ptah/tmp/B03-eslint.log` |
| Changed-file Ptah diagnostics | PASS, zero errors and warnings | Ptah diagnostic response |

## Residual risks

- The suite uses injected SafeStorage and temp files. Native Electron keychain behavior and the CLI suite were outside scoped verification.
- Older application versions may be unable to read newly marked protected entries after a binary downgrade. Existing legacy representations retain their generic read path.

Token usage: unavailable.
