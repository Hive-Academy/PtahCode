# B07 — Machine credential policy and safeStorage injection

## Changed files and evidence

- **B07.1** `libs/backend/remote-machines/src/lib/machine-token-store.ts` preserves the exact `remote-machine:<id>:token` lookup. Preflight returns the current backend and write status. Inspection reports the entry's recorded protection independently. Required reads check both, and required writes use the provider's protected write after rechecking capability. Preferred writes require an explicit acknowledgment whenever protected writing cannot be confirmed. A protected write failure propagates a sanitized error and bypasses the generic write path. Pending writes and rollback use a machine-and-slot key in a separate namespace.
- **B07.2** `libs/backend/remote-machines/src/lib/machine-token-store.spec.ts` verifies the legacy key with a provider that omits all optional methods, required and preferred behavior for unavailable, basic_text and unknown backends, rejection of indeterminate or plaintext entries even with a keyring, write-time recheck, and rollback isolation across machines and slots. A simulated partial write verifies cleanup with the prior credential preserved.
- **B07.3** `apps/ptah-electron/src/activation/bootstrap.ts` forwards Electron's selected storage backend through the existing adapter. An absent API returns unknown, and the provider handles ambiguous results and detection failures. The existing optional adapter method is compatible with test adapters.

## Verification

| Check | Result | Log |
| --- | --- | --- |
| Scoped B07 Jest command | Pass, 9 tests. Node emitted a Jest config module-loading warning before completing the suite. | `.ptah/tmp/B07-jest.log` |
| `npx tsc --noEmit --project libs/backend/remote-machines/tsconfig.lib.json` | Pass | `.ptah/tmp/B07-tsc.log` |
| `npx eslint` on the three changed TypeScript files | Pass | `.ptah/tmp/B07-eslint.log` |
| `ptah_get_diagnostics` on the three changed TypeScript files | Unavailable, exceeded the compiler tool’s 1,024 MB memory limit | `.ptah/tmp/B07-diagnostics.log` |

## Decisions

- Use the effective shared `tokenStorage` setting at the store boundary. Preset resolution stays with the caller, as the shared resolver already models overrides. Existing one-argument reads use preferred policy for legacy migration. New writes require acknowledgment even when the caller omits the policy and the backend cannot confirm protected writes. This call-site migration is reversible.
- The caller allocates a fresh slot ID before `stage(machineId, slotId, token, policy, acknowledgePlaintext)`, so cleanup can name the exact slot even if the write rejects. This follows the operation journal in the plan and allows atomic publication of the reference by the registry owner. Use `get(machineId, policy, slotId)` after commit and `deletePending(machineId, slotId)` for rollback. The slot API can be revised before integration without migrating the legacy key.

## Handoff and residual risks

- The existing pairing caller still writes the legacy slot and deletes it on any commit failure. The enrollment and service integration must preflight before exchange, make guarded reads with the effective policy, and stage, publish and roll back using the slot reference. The parent was notified.
- Electron composition and live keyring behavior require coordinator verification. The focused checks cover modeled provider states, including absent and unknown capability.
- Token usage unavailable.
