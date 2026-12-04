# Round 10 fixes — Codex ledger model lookup

- `libs/backend/usage-analytics/src/lib/sources/codex.source.ts:39,54,61` tracks native IDs whose rollout copy threw during open or read. A readable sibling can still supply a model for the current request. The lookup skips the cache write for that ID so the next request retries the failed copy.
- `libs/backend/usage-analytics/src/lib/sources/codex.source.spec.ts:83` puts two copies of the same native ID in separate day folders and injects a stream error for one copy. Both lookups return the readable sibling's model, and the second lookup opens the failed path again.
- `libs/backend/usage-analytics/src/lib/sources/codex.source.spec.ts:47` reduces the early-stop fixture to 260 KiB to avoid the 128 MiB allocation on NTFS. The assertion at line 56 still requires fewer than 256 KiB read.

## Verification

- Focused Jest run for `codex.source.spec.ts` and `usage-summary.service.spec.ts` passed all 49 tests across 2 suites.
- TypeScript passed with `--noEmit` against `libs/backend/usage-analytics/tsconfig.lib.json`.
- ESLint passed on both changed TypeScript files with no errors or warnings.
