# B02 — Versioned security persistence

Implemented B02. All 18 focused tests, the project TypeScript check, and ESLint passed.

## Changed files and evidence

| Task | File | Evidence |
| --- | --- | --- |
| B02.1 | `libs/backend/remote-machines/src/lib/machine-security-store.ts` | Version 1 stores per-machine profiles, endpoint-bound pin references, exact public tunnel-key cleanup intents, and pending and committed credential slot references in `~/.ptah/machine-security.json`. It rejects malformed or unsupported data before replacement. Writes use a private exclusive temp file, file sync, atomic rename and best-effort directory sync. |
| B02.2 | `libs/backend/remote-machines/src/lib/machine-security-store.spec.ts` | Tests cover legacy absence versus a saved unpaired profile, private modes, concurrent updates to different machine IDs, failed rename preserving old bytes, a crash leaving an unpublished temp file, corruption blocking reads and writes, stale credential commits, pending versus committed slot recovery, and orphan cleanup retaining the original endpoint and key. |
| B02.3 | `libs/backend/remote-machines/src/lib/machine-registry.spec.ts` | Exercises the gatsby, horus and chappie aliases with present and absent worker IDs from the task prototype. Writes sibling metadata and round-trips the registry through its existing strict schema. The rewritten JSON exactly matches the legacy fixture. |

## Journal handoff

- `read(machineId)` returns `undefined` for a missing record. `MachineSecurityStoreBlockedError` signals that security data could not be read safely.
- `update(machineId, change)` applies a synchronous change to the latest record. Before remote mutation, publish `pendingCleanup` with the original endpoint, pin reference, operation ID, tag and exact public key. Retain any previously verified `tunnelKey` across unrelated updates.
- Use `credential.pending` to record a staged slot and the issued ID when available. Keep `credential.committedSlot` until `commitCredential(machineId, slot)` promotes the matching staged slot after the secret write succeeds. A missing issued ID leaves remote issuance unresolved.
- `reconcile(liveMachineIds)` retires clean orphans and returns pending records for the controller, including orphaned cleanup intents. The caller performs cleanup and clears the matching intent when confirmed.

## Decisions

- Serialize read–modify–write operations per store instance. This follows the plan's existing service ownership and prevents lost updates across machine IDs without adding cross-process locking. The policy is internal and can be revised without changing the file format.
- Treat the renamed sibling file as authoritative. An interrupted temp file could contain a partial or abandoned operation, so startup uses the last published version. The behavior can be revised internally if temp-file scavenging is needed.

## Checks

| Check | Result | Log |
| --- | --- | --- |
| Batch Jest command | PASS, 18 tests across 2 suites. Jest emitted a config-loading warning and completed. An earlier run caught a Zod typing error that was corrected before the passing run. | `.ptah/tmp/B02-jest.log` |
| `npx tsc --noEmit --project libs/backend/remote-machines/tsconfig.lib.json` | PASS | `.ptah/tmp/B02-tsc.log` |
| `npx eslint <three changed files>` | PASS | `.ptah/tmp/B02-eslint.log` |
| Ptah diagnostics for the three changed files | UNAVAILABLE, the TypeScript compiler check exceeded the 45-second response window. | `.ptah/tmp/B02-diagnostics.log` |

## Residual risks

Service integration must maintain a single writer across the sibling and legacy registry, preserve the existing legacy token lookup, and act on journal entries only after matching their saved endpoint and operation. Independent store instances writing concurrently are outside the batch contract. Power-loss durability after rename depends on directory sync support. Tests use local files and injected failures.

Token usage: unavailable.
