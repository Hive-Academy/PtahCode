VERDICT: REVISE

Scope: `git diff 0d34f742fb..HEAD` over libs/backend, libs/shared, apps/ptah-electron/src/di (40 files). `npx eslint` on usage-analytics, session-store and the Electron di folder: 0 errors, 8 warnings, 3 of them in changed files (findings 3 and 8). I did not review behaviour.

Passes with no finding:
- No `eslint-disable`, `as any` or `@ts-ignore` in the new production code.
- Cross-lib imports use the `@ptah-extension/*` barrels.
- Both new tokens sit in the existing `USAGE_RECONCILIATION_TOKENS` object, use `Symbol.for`, and are bound in `phase-2-libraries.ts` and `cli-engine/container.ts`.
- `expected-resolvable.ts` is updated.
- The new collectors carry `degradation-audit:` markers with reasons.
- Collector filenames are kebab-case with a role suffix.

1. Serious — `libs/backend/persistence-sqlite/src/lib/session-store/session-stats-repository.ts:1043` and `:1076`. Dead code.
   - `hasWorkspaceKimiTurn` and `findWorkspaceGrokTurn` have no production caller. At the base commit `usage-summary.service.ts` called them. The new summary no longer does, and only `session-stats-repository.spec.ts` (lines 812-833 and others) still exercises them.
   - About 70 lines of SQL are kept alive only by their own tests, in a file already well over the limit.
   - Fix: delete both methods and their spec blocks. Keep the `WorkspaceGrokTurnMatch` type, which `usage-summary.service.ts:660` and `GrokReplayCostEvidence.liveTurn` (repository `:154`) still use.
   - Also check that the `ANALYTICS_VALUATION_LIMIT`-style helpers they used are not left unused.

2. Serious — `session-stats-repository.ts` size (1388 lines in the file, 1247 counted by `max-lines`; limit 700, lint warning at 783:1).
   - This change added about 272 lines, and the file mixes several responsibilities: ledger writes, valuation, repository and worktree totals, Grok replay evidence, and import-status reads.
   - The additions have clean seams: the repository and worktree totals queries (`getRepositoryWorktreeTotals`, `REPOSITORY_WORKTREE_LIMIT`, the `RepositoryWorktree*` types) and the Grok replay cost evidence (`GrokReplayCost*`).
   - Fix: move the totals queries into a `repository-usage-queries.ts` that takes the store, and move the Grok replay evidence into its own module. `SessionStatsRepository` keeps thin delegating methods, so the public API and the barrel stay unchanged. At minimum, do not grow the file further.

3. Serious — import-status row schema and type duplicated three times.
   - `session-stats-repository.ts` (about line 330, the comment "Mirrors the cursor repository's row schema; that module imports this one, so it cannot be shared") has a zod `importStatusRowSchema`.
   - `usage-cursor-repository.ts:65-80` has the same `importStateSchema`, `importStatusRowSchema` and `UsageImportStatus`.
   - `usage-reconciliation.service.ts:44-66` has a third structural copy, `ReconciliationImportState`, `ReconciliationImportStatus` and `ReconciliationImportStatusPatch`.
   - The state enum literal `'importing' | 'caught-up' | 'missing' | 'error'` appears four times. A new state must be edited in all of them, and nothing fails the typecheck if one is missed. The two zod copies are not compared at compile time at all; the stats-repository copy is only annotated `z.ZodType<UsageImportStatus>`.
   - The "cycle" is between two files of the same lib, so it is fixable. Extract `usage-import-status.ts` in `session-store/` holding the schemas and types, and import it from both repositories.
   - The usage-analytics copy is justified only if `usage-analytics` must not import `persistence-sqlite` in this file. But `usage-summary.service.ts:4` already imports `UsageImportStatus` from it, so that excuse does not apply. Import the barrel type instead of copying it.

4. Moderate — TS/SQL twin of the path key, `worktree-path-key.ts:11-26`, and a third independent normaliser at `libs/backend/usage-analytics/src/lib/sources/file-facts.ts:56`.
   - The twin (`worktreePathKey` and `worktreePathKeySql`) is documented, but nothing links the two implementations. The comment concedes they differ on non-ASCII Windows paths.
   - `workspaceMatches` in `file-facts.ts` is a third trim-and-fold implementation. It folds case for every path, while the new key keeps case for POSIX paths. The two rules disagree for `/a/Repo` vs `/a/repo`.
   - Fix: add one table-driven spec that runs the same inputs through `worktreePathKey` and through SQLite via `worktreePathKeySql`, and asserts equality. Either route `workspaceMatches` through `worktreePathKey` (export it from the barrel, which already happens) or comment why it deliberately differs.

5. Moderate — `libs/backend/usage-analytics/src/index.ts:6-19`. The barrel is inconsistent.
   - It exports `ImportCollector` and `CollectResult`, but not `ImportCollectorId`, `IMPORT_STATUS_PROVIDER_IDS`, the four collector classes or `createImportCollectors`.
   - Composition roots cannot build or extend the collector list without a deep import. Only `registerUsageAnalytics` assembles it.
   - If that is intended, say so in a comment. If not, export `createImportCollectors`.
   - Also, `collectors/index.ts` re-exports `SourceUnreadableError`, `readJsonlChunk`, `MAX_JSONL_LINE_BYTES` and the chunk types, with no consumer outside the folder. Trim the barrel to what other files import, or drop the file in favour of direct imports.

6. Moderate — `libs/backend/usage-analytics/src/lib/usage-reconciliation.service.ts:1-5` and `:90-97`.
   - The file mixes four things: the port interfaces (`ImportCollector`, `UsageReconciliationRefresh`, `CollectResult`), the token object, the status DTO copies and a 533-line service.
   - `usage-summary.service.ts:15` imports the token and port from the service file, which couples the two services.
   - Move the ports and tokens to `usage-reconciliation.types.ts` or to `di/tokens.ts`. `USAGE_ANALYTICS_TOKENS` already exists there, and `Symbol.for` makes the move non-breaking. Keep re-exports so the barrel stays unchanged.
   - `Logger` and `TOKENS` come from `@ptah-extension/vscode-core` (line 4). That is old drift, but the new collectors and refresh path add to it. Do not add more imports of `vscode-core` here, and prefer the platform-core ports.

7. Moderate — `libs/backend/usage-analytics/src/lib/di/registration.ts:21-32`. `createImportCollectors()` is invoked at registration with `useValue`.
   - Collectors are constructed with `new`, not tsyringe-resolved, while the Claude and Codex collectors are bound through tokens. The collectors take no dependencies today, so this works.
   - Each collector gets a different construction path from its siblings, and tests cannot substitute one through the container.
   - Fix: register the four collector classes as singletons and make the `IMPORT_COLLECTORS` `useFactory` resolve them, or note in the doc comment that they are dependency-free by design.

8. Minor — `usage-summary.service.ts:341`. ESLint `no-useless-assignment` on `sourceAborted = false`. Declare it without the initial value or restructure the branch. The file is also 740 lines (limit 700 excluding comments), so it is close to the cap. Extract the status and valuation helpers (`coversGrokTurn` and similar, around `:660`) to a sibling file.

9. Minor — `libs/backend/usage-analytics/src/lib/collectors/index.ts:1-21` mixes the `IMPORT_STATUS_PROVIDER_IDS` data and types with re-exports. The table is the single collector-id to provider-id mapping, so a dedicated `import-collector-ids.ts` reads better, and `collectors/index.ts` would then only re-export. This is also why a collector that imports the id type must go through the barrel and risks an import cycle.

10. Minor — `libs/shared/src/lib/types/rpc/rpc-analytics.types.ts:42-72`. The repository-totals contract grows by `worktrees`, `worktreeCount` and `worktreeTotalsUnavailableReason`.
    - Three optional fields express one state: available, or unavailable with a reason.
    - Consider `worktreeTotals: { status: 'ok'; rows; count } | { status: 'unavailable'; reason }`. It avoids contradictory combinations (rows present together with a reason).
    - If the flat shape stays, add a refinement or a doc line saying which combinations are valid.
    - Also, rpc types in this file are still appended rather than split by domain, as the repository rule asks. This is borderline given the file's existing size.

11. Minor — test structure.
    - `usage-summary.service.spec.ts` was rewritten (530 changed lines). Check that setup helpers, such as the stats-repository mock, are shared and not copied per test. It reads as one large file.
    - `registration.spec.ts` is a good small spec.
    - Collector specs are a consistent one-per-collector, matching the sibling `sources/` layout.
    - The Antigravity collector has a separate `antigravity-workspace-map.ts` with no `.spec.ts` of its own. It is covered through the collector spec, but its logic is complex enough for a direct spec.

12. Minor — doc comments.
    - `ReconciliationImportStatus` says "Structural copy" without saying why a copy is needed. Item 3 shows it is not.
    - `createImportCollectors` states the order but not why it matters. The collector index (`FIRST_IMPORT_INDEX = 2` at `usage-reconciliation.service.ts`) depends on it. The discovery key schema `source` field is bounded by collector count, so reordering invalidates stored discovery keys. Say so.

Pattern compliance:

| Rule | Status | Evidence |
| --- | --- | --- |
| No `eslint-disable` of module boundaries | PASS | none found in the diff |
| Barrel imports across libs | PASS | all cross-lib imports use `@ptah-extension/*` |
| Tokens use `Symbol.for` in a token object | PASS | `usage-reconciliation.service.ts:90` |
| Electron DI binding and `expected-resolvable` updated | PASS | `phase-2-libraries.ts:318`, `expected-resolvable.ts:182` |
| Agnostic libs avoid `vscode-core` | FAIL (old) | `usage-reconciliation.service.ts:4`; not new, but not reduced |
| File within `max-lines` | FAIL | `session-stats-repository.ts` 1247; `usage-summary.service.ts` near the limit |
| No dead code | FAIL | finding 1 |
| No duplicated contracts | FAIL | finding 3 |
| `degradation-audit` markers on swallowed errors | PASS | collectors and `usage-deadline.ts` |
| zod validation at boundaries | PASS | `usage-cursor-repository.ts:65-80`, `rpc-analytics.types.ts` |

Net: the new code follows the repository's patterns. The revisions required are removing the dead repository methods, de-duplicating the import-status contract, and splitting the repository file (findings 1-3).
