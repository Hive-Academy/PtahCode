# B11j Codex account deduplication

Implemented D-20(c) for TASK_2026_2444_0645 and GitHub #1733.

## Changes

All source references below are under `libs/backend/persistence-sqlite/src/lib/session-store/`.

| Location                                         | Change                                                                                                                                                                                                                  |
| ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1a, `session-stats-repository.ts:395`            | The affected live-session query uses the current event's stored account after matching the thread.                                                                                                                      |
| 1b, `session-stats-repository.ts:401`            | Lane updates stay within that account. A lane compares its account with the overlapping checkpoint's account.                                                                                                           |
| 1c, `session-stats-repository.ts:420` and `:425` | The replay-session query and update stay within that account. The update requires replay and live checkpoint or lane accounts to match.                                                                                 |
| 1d, `session-stats-repository.ts:459` and `:465` | The live write's overlap query and update bind the stored account for Codex thread ownership.                                                                                                                           |
| 2, `usage-analytics-sql.ts:124` and `:143`       | The Codex native-thread and checkpoint run-id probes compare accounts. The analytics billable filter and the incoming replay update use the shared predicate. The four indexed probes still use their original indexes. |

Each lookup uses `(session_id, producer, event_key)` and defaults to `ambient` when the account row is absent. See `usage-analytics-sql.ts:91`. The live write reads its event account in the same transaction after the first-write insert. See `session-stats-repository.ts:378` and `:389`. A revision uses the account fixed by the first write, including legacy ambient. Native-id and session ownership branches retain their existing rules.

## Tests

- The new repository spec checks checkpoint/replay and checkpoint/lane in both write orders. Each pair covers the same named account, different named accounts, two legacy ambient events, named versus legacy ambient, and legacy versus scoped ambient. The spec checks stored billable values and workspace analytics totals.
- Revision cases cover named and legacy ambient checkpoints that extend coverage, and a replay revision with a different incoming account.
- The analytics SQL spec forces historical replay rows to be billable before running the filter. It checks the checkpoint native-thread probe, checkpoint run-id fallback, and lane native-thread probe. It covers stored provider aliases, legacy ambient matching, and native-id provider matching across different accounts. The existing query plan assertions passed.
- The eight focused functional suites passed with 217 tests. This includes the unchanged `session-stats-repository.spec.ts`.

## Performance

The opt-in spec passed all three tests before and after. Each measurement uses 10 runs on a 100,000-row ledger with 1 MiB chunks.

| Provider | Before p50 / p95 |  Final p50 / p95 |
| -------- | ---------------: | ---------------: |
| Claude   |  89.6 / 104.4 ms |  88.8 / 103.4 ms |
| Codex    | 116.4 / 120.6 ms | 119.3 / 121.6 ms |

The Codex sample ranges overlap. Final Codex p95 is 1.0 ms higher. Both runs demoted 8,860 Codex rows and 5,900 Claude rows. The intermediate run measured Codex at 123.4 / 124.5 ms. The final account guard uses the shared provider aliases and normalized provider id to avoid a second full canonical-provider check.

## Commands and results

Run from the assigned worktree. Logs are under `.ptah/tmp/`.

```sh
mkdir -p .ptah/tmp && PTAH_PERF_SPECS=1 npx jest --config libs/backend/persistence-sqlite/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/persistence-sqlite/src/lib/session-store/usage-import-commit.perf.spec.ts > .ptah/tmp/b11j-perf-before.log 2>&1
PTAH_PERF_SPECS=1 npx jest --config libs/backend/persistence-sqlite/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/persistence-sqlite/src/lib/session-store/usage-import-commit.perf.spec.ts > .ptah/tmp/b11j-perf-after.log 2>&1
PTAH_PERF_SPECS=1 npx jest --config libs/backend/persistence-sqlite/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/persistence-sqlite/src/lib/session-store/usage-import-commit.perf.spec.ts > .ptah/tmp/b11j-perf-after-optimized.log 2>&1
npx jest --config libs/backend/persistence-sqlite/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/persistence-sqlite/src/lib/session-store/session-stats-repository.account-dedup.spec.ts libs/backend/persistence-sqlite/src/lib/session-store/usage-analytics-sql.spec.ts libs/backend/persistence-sqlite/src/lib/session-store/session-stats-repository.spec.ts libs/backend/persistence-sqlite/src/lib/session-store/session-stats-repository.account-ref.spec.ts libs/backend/persistence-sqlite/src/lib/session-store/sqlite-session-usage-sink.account-ref.spec.ts libs/backend/persistence-sqlite/src/lib/session-store/usage-cursor-repository.spec.ts libs/backend/persistence-sqlite/src/lib/session-store/session-aggregate-rebuild.spec.ts libs/backend/persistence-sqlite/src/lib/session-store/provider-turn-queries.spec.ts > .ptah/tmp/b11j-jest.log 2>&1
npx tsc --noEmit --project libs/backend/persistence-sqlite/tsconfig.lib.json > .ptah/tmp/b11j-tsc-lib.log 2>&1
npx tsc --noEmit --project libs/backend/persistence-sqlite/tsconfig.spec.json > .ptah/tmp/b11j-tsc-spec.log 2>&1
npx eslint libs/backend/persistence-sqlite/src/lib/session-store/session-stats-repository.ts libs/backend/persistence-sqlite/src/lib/session-store/usage-analytics-sql.ts libs/backend/persistence-sqlite/src/lib/session-store/usage-analytics-sql.spec.ts libs/backend/persistence-sqlite/src/lib/session-store/session-stats-repository.account-dedup.spec.ts > .ptah/tmp/b11j-eslint.log 2>&1
npx prettier --check libs/backend/persistence-sqlite/src/lib/session-store/session-stats-repository.account-dedup.spec.ts > .ptah/tmp/b11j-prettier.log 2>&1
npx prettier --write libs/backend/persistence-sqlite/src/lib/session-store/session-stats-repository.account-dedup.spec.ts > .ptah/tmp/b11j-format.log 2>&1
npx prettier --check libs/backend/persistence-sqlite/src/lib/session-store/session-stats-repository.account-dedup.spec.ts .ptah/specs/TASK_2026_2444_0645/impl/B11j-report.md > .ptah/tmp/b11j-prettier.log 2>&1
```

- Jest passed all eight functional suites. Jest also passed all three tests in each opt-in performance run. A first invocation without the opt-in variable skipped all three performance tests. It used the baseline command above without `PTAH_PERF_SPECS=1`.
- Both TypeScript projects and ESLint passed. Prettier flagged the new spec on its first run. The formatter command fixed it.
- The final Prettier check passed for the new spec and this report.

## Checks outside this lane

All requested focused checks ran. The coordinator owns broader verification and delivery. Open questions are none.
