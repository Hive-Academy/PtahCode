# Batch B1 — Shared lane failure class and health breaker

## Files changed

- `libs/shared/src/lib/types/lane-outcome.types.ts` adds `infrastructure` to the classifier tuple and documents the transport, quality-rate, and quota semantics. The stored tuple inherits the new class and retains `user-stop`.
- `libs/shared/src/lib/utils/lane-health.ts` maps infrastructure failures to the existing `crash` breaker cause before the non-null guard.
- `libs/shared/src/lib/types/lane-outcome.types.spec.ts` verifies classifier membership and the composition of the stored tuple.
- `libs/shared/src/lib/utils/lane-health.spec.ts` verifies that failed and no-deliverable infrastructure outcomes count toward the configured threshold, usage-limit stays skipped, and a delivery or cooldown restores health.

## Verification

Commands ran from the worktree root.

```sh
npx jest --config libs/shared/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/shared/src/lib/types/lane-outcome.types.spec.ts libs/shared/src/lib/utils/lane-health.spec.ts
```

Passed with exit code 0. Node emitted an ES module loading warning for the TypeScript Jest config. Output tail follows.

```text
Test Suites: 2 passed, 2 total
Tests:       16 passed, 16 total
Snapshots:   0 total
Time:        0.591 s
Ran all test suites within paths "libs/shared/src/lib/types/lane-outcome.types.spec.ts", "libs/shared/src/lib/utils/lane-health.spec.ts".
```

```sh
npx tsc --noEmit --project libs/shared/tsconfig.lib.json
```

Passed with exit code 0 and empty output.

```sh
npx eslint libs/shared/src/lib/types/lane-outcome.types.ts libs/shared/src/lib/utils/lane-health.ts libs/shared/src/lib/types/lane-outcome.types.spec.ts libs/shared/src/lib/utils/lane-health.spec.ts
```

Passed with exit code 0. ESLint skipped the Nx module-boundaries rule because the ProjectGraph cache was unavailable. The same warning appeared four times. Output tail follows.

```text
warning No cached ProjectGraph is available. The rule will be skipped.
          If you encounter this error as part of running standard `nx` commands then please open an issue on https://github.com/nrwl/nx
          @nx/enforce-module-boundaries
```

Ptah diagnostics on the four changed TypeScript files returned zero errors and zero warnings. The `typescript-advanced-types` skill was listed only as a non-invocable marketplace entry. The host had no installed copy to load.

## Consumer follow-ups

- The lane-routing batch owns the classifier criterion and exclusion of infrastructure from routing quality rates. Its classifier choices already derive from the shared tuple. The routing recent-outcomes path uses the shared breaker, so the challenger-selection behavior can be verified there.
- The lane-outcomes schema derives its accepted values from the stored tuple. The plan assigns the SQLite round-trip check to the separate record batch.
- `libs/backend/lane-outcomes/src/lib/agent-signals.ts` currently excludes only caller stops before computing the Agents tab delivery and review rates. Infrastructure rows will enter the verified delivery denominator and will enter the review denominator when reviewed. If the PR1 quality-rate exclusion covers the Agents tab, this consumer needs its own test and follow-up.

## Decisions

- The health regression uses a mix of both requested verdicts and interleaves a usage-limit row. Separate verdict fixtures were an option, but the mixed streak directly verifies that both verdicts increment the configured threshold and quota does not increment or reset it. This choice is local to the spec and reversible.
