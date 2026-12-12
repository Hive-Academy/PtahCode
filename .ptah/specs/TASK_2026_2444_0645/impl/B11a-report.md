# B11a implementation report

## Files changed

- `libs/backend/usage-analytics/src/lib/usage-reconciliation.types.ts` exports the root record and widens the root discovery and collector ports.
- `libs/backend/usage-analytics/src/lib/usage-reconciliation.service.ts` validates and deduplicates the configured roots before listing files. The scan carries the account reference through discovery, per-file deduplication, collector calls and pending-file resumption.
- `libs/backend/usage-analytics/src/lib/usage-reconciliation.spec.ts` covers legacy strings, named accounts, matching rollout thread IDs across homes, duplicate roots, conflicting physical aliases, invalid entries and pending file resumption.
- `libs/backend/usage-analytics/src/lib/sources/codex.source.ts` defines the root normalization and validation helper.
- `libs/backend/usage-analytics/src/lib/sources/codex.source.spec.ts` covers normalization, invalid records and account-reference length limits.

## Types and signatures

- `CodexImportRoot = { root: string; accountRef: string; routeFingerprint: string }`.
- `ReconciliationSources.listCodexRoots(): Promise<readonly (string | CodexImportRoot)[]>`. Existing root providers returning strings still satisfy the port.
- `ReconciliationCollector.collect(path, cursor, budgetBytes, options?: { accountRef?: string }): Promise<CollectResult>`. Reconciliation passes the fourth argument for every Codex file and supplies `accountRef: 'ambient'` for legacy strings.
- `normalizeCodexImportRoot(value: unknown): CodexImportRoot | undefined` validates native absolute paths, account references of 1–128 characters and fingerprints that are empty or lowercase hexadecimal.

## Verification

| Check | Result |
| --- | --- |
| Focused Jest | 2 suites passed, 0 failed. 69 tests passed, 0 failed. |
| TypeScript, usage-analytics library | Passed |
| TypeScript, usage-analytics specs | Passed |
| TypeScript, cli-engine library | Passed |
| ESLint, five changed source and spec files | Passed |
| Ptah diagnostics, five changed source and spec files | 0 errors, 0 warnings |

## Decisions

- Resolve each valid root with the existing `realpath` port before deduplicating. Comparing configured strings alone would miss symlink aliases. Keep the first record in configuration order and use its configured path for listing and discovery order. Missing roots use the normalized path for deduplication. A conflict logs once per physical root while it remains present in the configuration. This policy is local to reconciliation and reversible without stored data changes.
- Recover a pending Codex file's account from the current validated root list. The persisted discovery key already stores the configured root, so the existing key format suffices and a removed root's pending file can be skipped. Persisting the account would require reconciling saved attribution with the current root list. This is reversible within reconciliation.
- Keep the host file-listing API path-based and attach the account reference within reconciliation. This preserves the existing Electron and CLI source bindings. The account is delivered as optional collector input so the three-argument collector remains compatible until B11b.

## Remaining work

- The usage-analytics barrel uses named exports at `libs/backend/usage-analytics/src/index.ts:6` and `:8–20`. The new type is exported from the types module only. Public barrel exposure would need an explicit out-of-set export.
- Electron startup needs the B11c protocol update for type compatibility. `apps/ptah-electron/src/activation/usage-import-start.ts:85` forwards the widened array to the still-string-only `libs/backend/usage-analytics/src/lib/import-worker/usage-import-worker-protocol.ts:25`. This mismatch was identified from source. Electron type checking was outside the authorized commands.
- End-to-end account-scoped event keys and ledger rows depend on the B11b collector and downstream batches. The current collector at `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/codex/codex-rollout-usage.reader.ts:112` still uses its three-argument signature. B11a verifies separate inputs to that boundary.

## Fix round 1

- **Defect 2.** Each Codex scan entry retains the root realpath (`usage-reconciliation.service.ts:548`). Discovery deduplicates by canonical file path (`usage-reconciliation.service.ts:408`). Discovery and pending resume both use the containment check at `usage-reconciliation.service.ts:560`, which skips an escaping rollout and emits a path-free warning. Tests are “imports a cross-home rollout alias only through its owning root” (`usage-reconciliation.spec.ts:105`) and “skips a pending Codex file that now resolves outside its root” (`usage-reconciliation.spec.ts:231`).
- **Defect 3.** Legacy string roots resolve against the working directory before validation (`sources/codex.source.ts:29`). Records continue to require an absolute path (`sources/codex.source.ts:24`). Tests are “resolves a relative legacy string against the working directory” (`sources/codex.source.spec.ts:22`) and the relative-record case of “rejects an invalid root entry” (`sources/codex.source.spec.ts:31`).
- **Defect 5.** Added “clears pending from the saved position for a removed Codex root” (`usage-reconciliation.spec.ts:215`), “lists a missing root at its configured path and skips an unresolvable root” (`usage-reconciliation.spec.ts:159`), and “keeps file order and the saved discovery key format for a single legacy string root” (`usage-reconciliation.spec.ts:176`). The cases cover the pending-root lookup and key rewrite (`usage-reconciliation.service.ts:333`, `:369`), the root realpath failure branches (`usage-reconciliation.service.ts:537`), and the existing resume order and on-disk key fields (`usage-reconciliation.service.ts:385`, `:419`).
- Defect 1 remains part of the coordinator's B11c integration. The coordinator owns the decision record for defect 4.

### Verification

| Check | Result |
| --- | --- |
| Focused Jest | 2 suites passed, 0 failed. 74 tests passed, 0 failed. |
| TypeScript, usage-analytics library | Passed |
| TypeScript, usage-analytics specs | Passed |
| TypeScript, cli-engine library | Passed |
| ESLint, four files edited in this round | Passed |
| Ptah diagnostics, four files edited in this round | 0 errors, 0 warnings |
