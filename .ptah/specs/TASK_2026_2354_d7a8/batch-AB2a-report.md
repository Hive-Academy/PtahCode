## Changes

- Added `RouteDecideService.rankForSpawn(input, source)`. It validates a single spawn phase, defaults to implement, and runs shared gate assembly with an unset caller. Only the ordinary gate queues rotation writes.
- Threaded the lane-only option through phase planning so the inventory, ranking and candidate trace contain lanes only.
- Added registry calibration options. Each stored record carries supplied calibration or explicit null. Spawn results return the facts read from the same record.

## Tests

Six spawn tests cover the default kind, all four preferred-order boosts, absence of model calls and rotation writes, lane-only trace, record identity, held and unknown pins, all lanes at limit, explicit calibration, source override and caller-keyed cache lookup. Four registry tests cover record lookup, calibration, decision-model identity and eviction.

## Verification

The prescribed Jest invocation exited 1. Both present suites passed. The third path is absent from the worktree.

```text
FAIL lane-routing libs/backend/lane-routing/src/lib/route-decide.service.spec.ts
ENOENT: no such file or directory
Test Suites: 1 failed, 2 passed, 3 total
Tests:       10 passed, 10 total
Snapshots:   0 total
Time:        5.584 s, estimated 9 s
```

The prescribed TypeScript command exited 0 with no output. ESLint on the five TypeScript files exited 0 with this tail.

```text
pipeline/phase-plan.ts
  761:1  warning  File has too many lines (706). Maximum allowed is 700  max-lines
route-decide.service.ts
  760:1  warning  File has too many lines (725). Maximum allowed is 700  max-lines
2 problems (0 errors, 2 warnings)
```

## Exports needed

The coordinator should expose the types `RankForSpawnInput` and `RankForSpawnResult` from `./lib/route-spawn.types` through the public library entry point if not already exported.

## Decisions

- Applied the pin after independent ranking. Passing a gate pin into the planner promotes it to first place and makes the required ranked-lower outcome unreachable. This internal choice preserves the spawn API.
- Allowed the registry roster argument to accept the subset of chosen-row fields it persists. This lets the service record a held pin even when gate assembly produced an unavailable row, without manufacturing a score or confidence. Existing full gate rows remain accepted.
- Explicit source overrides take precedence. A supplied pin otherwise sets the source to pin. Explicit null calibration bypasses cache lookup.

## Not done

The specified service regression suite could not run. The worktree contains `route-decide.gate.spec.ts` and `route-decide.preflight.spec.ts`; the verification restriction excludes both paths. The named plan file ends at Revision 1 resolution. No Revision 2 section was available there. Ptah tools and skill discovery were unavailable in this lane, so native PowerShell and file tools were used.
