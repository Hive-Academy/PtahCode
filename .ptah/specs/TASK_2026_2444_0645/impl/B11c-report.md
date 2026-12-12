# B11c implementation report

## Files changed

- `libs/backend/usage-analytics/src/lib/import-worker/usage-import-worker-protocol.ts` and its new spec define and exercise the shared wire schema for `init` and `roots`.
- `libs/backend/usage-analytics/src/lib/import-worker/usage-import-worker-runtime.ts` and its spec cover normalization at both message handlers and account delivery to the Codex collector through the real reconciliation service.
- `libs/backend/usage-analytics/src/lib/import-worker/usage-import-worker-client.ts` and its spec cover change detection when the same path moves to another account and deduplication of equivalent legacy and ambient inputs.

## Schema and signatures

- `UsageImportRoots.codexRoots` and `UsageImportInitPayload.codexRoots` accept `(string | CodexImportRoot)[]`. Each message accepts up to 64 Codex roots, with the existing absolute path rule and 4,096-character limit applied to strings and record paths. Records require a 1–128 character `accountRef` and an empty or lowercase hexadecimal `routeFingerprint`. Unknown record keys are rejected.
- The worker stores `CodexImportRoot[]` and passes record values through its roots holder to reconciliation. The `UsageImportRootsHolder.current(): UsageImportRoots` contract still accepts legacy callers. Legacy strings become absolute ambient records with an empty fingerprint.
- The client compares normalized Codex records when deciding whether to send an update. This includes the path, account reference, and route fingerprint. It sends the original validated wire shape, so string roots stay strings in legacy messages.

## Verification

| Check | Result |
| --- | --- |
| Focused Jest run for the three import-worker specs | 3 suites passed, 0 failed. 61 tests passed, 0 failed. |
| `npx tsc --noEmit --project libs/backend/usage-analytics/tsconfig.lib.json` | Passed. 0 errors. |
| `npx tsc --noEmit --project libs/backend/usage-analytics/tsconfig.spec.json` | Passed. 0 errors. |
| `npx tsc --noEmit --project apps/ptah-electron/tsconfig.app.json` | Passed. 0 errors, including `usage-import-start.ts:85`. |
| `npx eslint` on the six changed TypeScript files | Passed. 0 errors and 0 warnings. |
| Ptah diagnostics on the six changed TypeScript files | 0 errors and 0 warnings. |

## Decisions

- **Wire validation.** Define a strict record schema in the worker protocol. The source schema is private, and its normalizer resolves relative string inputs and strips unknown record fields. Keeping strict validation at the IPC boundary preserves both the worker contract and the existing source behavior. This is reversible if both callers gain a shared schema that supports those distinct contracts.
- **Runtime holder contract.** Keep the existing union-capable holder signature and narrow the runtime's stored state to records. Narrowing the public signature too would force a change to the Electron composition fixtures that supply legacy strings. This can be revisited once those callers use records.
- **Change detection.** Compare all three normalized fields. A key formed only from path and account reference would suppress a fingerprint-only update even though the fingerprint is part of the record passed downstream. The comparison is private to the client and reversible.

## Outstanding work

B11c is complete. Electron activation at `apps/ptah-electron/src/activation/usage-import-start.ts:85` accepts the widened roots directly. The Electron composition at `apps/ptah-electron/src/usage-import/usage-import-worker-composition.ts:73` already forwards holder entries to reconciliation. The remaining B11d work is outside this batch.

## Fix round 1

- The client and runtime specs now build the affected root paths with `node:path.resolve` so legacy roots and expected records use the platform's path format.
- The protocol spec tests that both `init` and `roots` accept 4,096-character absolute paths and reject 4,097-character paths, for both strings and records.
- The client spec verifies a `roots` update when only the route fingerprint changes. The runtime spec verifies that an account reference supplied by a `roots` message reaches the Codex collector through reconciliation.

| Check | Result |
| --- | --- |
| Focused Jest run for the three import-worker specs | 3 suites passed, 0 failed. 67 tests passed, 0 failed. |
| `npx tsc --noEmit --project libs/backend/usage-analytics/tsconfig.spec.json` | Passed. 0 errors. |
| `npx eslint` on the three changed specs | Passed. 0 errors and 0 warnings. |
| Ptah diagnostics on the three changed specs | 0 errors and 0 warnings. |
