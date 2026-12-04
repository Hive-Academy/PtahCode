# Batch B-A backend usage attribution

Implemented the backend attribution changes from R2 and D2–D5. The final verification passed 393 tests across 8 focused suites, plus all 4 TypeScript checks.

## Files changed

| Path | Change |
| --- | --- |
| `libs/backend/persistence-sqlite/src/lib/session-store/sqlite-session-usage-sink.ts` | Canonicalizes each live row’s provider using its model ID and writes the shared model sentinel constants. |
| `libs/backend/persistence-sqlite/src/lib/session-store/usage-cursor-repository.ts` | Applies the same attribution and sentinel constants when replay rows are committed with their cursor. |
| `libs/backend/persistence-sqlite/src/lib/session-store/session-stats-repository.ts` | Uses one SQLite provider expression for historical grouping, live/replay coverage in both arrival orders, and Codex overlap lookups. Groups before counting distinct sessions. An accepted event revision can update its provider. Producer totals use the shared unattributed model constant when mapping to a nullable model ID. |
| `libs/backend/persistence-sqlite/src/lib/session-store/session-stats-repository.spec.ts` | Exercises historical Claude and Codex alias grouping, inference for Claude IDs and display names, distinct session counts, overlap in both arrival orders, and canonical live writes. |
| `libs/backend/persistence-sqlite/src/lib/session-store/usage-cursor-repository.spec.ts` | Checks replay writes with a Claude alias and with an unknown provider plus a Claude model. |
| `libs/backend/usage-analytics/src/lib/usage-summary.service.ts` | Canonicalizes provider IDs in ledger facts and top-session output. |
| `libs/backend/usage-analytics/src/lib/sources/codex.source.ts` | Emits provider ID `openai-codex` with source ID `codex` so analytics still checks ledger overlap by native thread. |
| `libs/backend/usage-analytics/src/lib/sources/codex.source.spec.ts` | Checks the canonical provider ID and the stable source ID in parsed disk usage. |
| `libs/backend/usage-analytics/src/lib/usage-summary.service.spec.ts` | Exercises ledger attribution from an unknown provider plus a Claude model and external Codex overlap with the canonical ID. |
| `libs/backend/usage-analytics/src/lib/review-lane-spend.spec.ts` | Checks that a historical Codex alias in SQLite, replay, and a canonical disk contribution yield one billed fact. |
| `libs/backend/agent-sdk/src/lib/sdk-agent-adapter.ts` | Passes the resolved provider to the stats owner for new sessions, cold resumes, and slash-command relaunches. Reused sessions keep the provider stored on the existing run. |
| `libs/backend/agent-sdk/src/lib/session-stats/session-stats-owner.service.ts` | Uses the run’s provider for accepted usage and provisional checkpoints. Results from existing callers can still supply a provider through the result payload. |
| `libs/backend/agent-sdk/src/lib/sdk-agent-adapter.spec.ts` | Covers attribution from an explicit proxy profile without a capacity route and from the capacity route when no profile supplies an ID. |
| `libs/backend/agent-sdk/src/lib/session-stats/session-stats-owner.service.spec.ts` | Covers attribution on accepted turns and nonbillable checkpoints. |
| `libs/backend/rpc-handlers/src/lib/handlers/session-stats-ledger-reader.ts` | Labels synthetic rows via shared helpers and ranks real models for the sidebar. |
| `libs/backend/rpc-handlers/src/lib/handlers/session-stats-ledger-reader.spec.ts` | Verifies both sentinel labels, inclusion of their costs, and exclusion from primary-model ranking. |
| `.ptah/specs/TASK_2026_2401_881a/batch-A-report.md` | Records the implementation, checks, and remaining coverage limits. |

The Claude ledger source already emits `anthropic`. No shared helper API changes were needed.

## Verification

Commands ran sequentially from the worktree root.

```powershell
npx jest --config libs/backend/persistence-sqlite/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/persistence-sqlite/src/lib/session-store/session-stats-repository.spec.ts libs/backend/persistence-sqlite/src/lib/session-store/usage-cursor-repository.spec.ts
```

2 suites passed, 67 tests passed, 0 failed.

```powershell
npx jest --config libs/backend/usage-analytics/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/usage-analytics/src/lib/usage-summary.service.spec.ts libs/backend/usage-analytics/src/lib/review-lane-spend.spec.ts libs/backend/usage-analytics/src/lib/sources/codex.source.spec.ts
```

3 suites passed, 42 tests passed, 0 failed on rerun.

```powershell
npx jest --config libs/backend/agent-sdk/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/agent-sdk/src/lib/sdk-agent-adapter.spec.ts libs/backend/agent-sdk/src/lib/session-stats/session-stats-owner.service.spec.ts
```

2 suites passed, 283 tests passed, 0 failed.

```powershell
npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/handlers/session-stats-ledger-reader.spec.ts
```

1 suite passed, 1 test passed, 0 failed.

```powershell
npx tsc --noEmit --project libs/backend/persistence-sqlite/tsconfig.lib.json
```

Passed, 0 TypeScript errors.

```powershell
npx tsc --noEmit --project libs/backend/usage-analytics/tsconfig.lib.json
```

Passed, 0 TypeScript errors.

```powershell
npx tsc --noEmit --project libs/backend/agent-sdk/tsconfig.lib.json
```

Passed, 0 TypeScript errors.

```powershell
npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.lib.json
```

Passed, 0 TypeScript errors.

```powershell
npx eslint libs/backend/agent-sdk/src/lib/sdk-agent-adapter.spec.ts libs/backend/agent-sdk/src/lib/sdk-agent-adapter.ts libs/backend/agent-sdk/src/lib/session-stats/session-stats-owner.service.spec.ts libs/backend/agent-sdk/src/lib/session-stats/session-stats-owner.service.ts libs/backend/persistence-sqlite/src/lib/session-store/session-stats-repository.spec.ts libs/backend/persistence-sqlite/src/lib/session-store/session-stats-repository.ts libs/backend/persistence-sqlite/src/lib/session-store/sqlite-session-usage-sink.ts libs/backend/persistence-sqlite/src/lib/session-store/usage-cursor-repository.spec.ts libs/backend/persistence-sqlite/src/lib/session-store/usage-cursor-repository.ts libs/backend/rpc-handlers/src/lib/handlers/session-stats-ledger-reader.spec.ts libs/backend/rpc-handlers/src/lib/handlers/session-stats-ledger-reader.ts libs/backend/usage-analytics/src/lib/review-lane-spend.spec.ts libs/backend/usage-analytics/src/lib/sources/codex.source.spec.ts libs/backend/usage-analytics/src/lib/sources/codex.source.ts libs/backend/usage-analytics/src/lib/usage-summary.service.spec.ts libs/backend/usage-analytics/src/lib/usage-summary.service.ts
```

Exit 0 on 16 files. ESLint reported 0 errors and 5 warnings (3 `max-lines` and 2 `no-useless-assignment`). The Nx module-boundary rule skipped checks because no cached project graph was available.

The first analytics command exited 1 with 2 suites failing to load on TS2322 and 4 tests passing in the Codex source suite. The adapter now converts a nullable capacity-route ID to `undefined` at the optional field boundary. The same command passed on rerun as listed above. Jest also emitted nonfatal setup or config-loader warnings in the SQLite, SDK, and RPC projects.

## Remaining coverage limits

- Historical rows merge under canonical providers at query time. Both replay/live arrival paths compare canonical IDs when processing events. Previously persisted overlaps with both rows already marked billable can still contribute both amounts until those events are processed again. This batch performs no migration or bulk recalculation.
- Unknown-provider rows with synthetic or unrecognized model IDs still lack evidence for inferring a provider.
- Focused backend specs cover the SQLite and RPC paths. A running Electron app and a real user ledger were outside the requested checks.
