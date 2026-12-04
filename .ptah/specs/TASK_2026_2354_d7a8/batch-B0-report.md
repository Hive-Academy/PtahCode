## Changes

- `libs/shared/src/lib/types/agent-process.types.ts` lines 503–526 and 661 add calibration, spawn facts calibration and the optional routing summary on the spawn result.
- `libs/shared/src/lib/types/rpc/rpc-agents.types.ts` lines 323–336 and 339 add the routing status DTOs and optional decision-model status field.
- `libs/backend/lane-routing/src/lib/route-spawn.types.ts` lines 1–59 define the spawn input, pick and result union, reminder phases, reminder input and route reference.
- `libs/backend/lane-routing/src/lib/decision-model/decision-model.types.ts` lines 82–95 and 97 mirror the DTOs and optional field.
- `libs/backend/lane-routing/src/index.ts` lines 54–56 and 58–65 expose the contracts and reminder phase data.

## Exported names

`DecisionRoutingStatusKind`, `DecisionRoutingTarget`, `DecisionRoutingStatus`, `RouteCalibration`, `RouteSpawnFacts`, `SpawnRoutingSummary`, `REMINDER_PHASES`, `RankForSpawnInput`, `RankForSpawnResult`, `RankReminderInput`, `RouteRef`.

## Verification

`npx tsc --noEmit --project libs/shared/tsconfig.lib.json` exited 0. The command produced no output.

`npx tsc --noEmit --project libs/backend/lane-routing/tsconfig.lib.json` exited 0. The command produced no output.

`npx eslint libs/shared/src/lib/types/agent-process.types.ts libs/shared/src/lib/types/rpc/rpc-agents.types.ts libs/backend/lane-routing/src/lib/route-spawn.types.ts libs/backend/lane-routing/src/lib/decision-model/decision-model.types.ts libs/backend/lane-routing/src/index.ts` exited 0. ESLint skipped the Nx module-boundary rule. Output tail follows.

```text
warning No cached ProjectGraph is available. The rule will be skipped.
          If you encounter this error as part of running standard `nx` commands then please open an issue on https://github.com/nrwl/nx
          @nx/enforce-module-boundaries
```

## Decisions

The backend already declares `DecisionModelStatusDto` at `decision-model.types.ts:96`. Adding the optional field to that interface preserves the existing API. The three new backend routing status names follow the suffix-free plan. `SpawnPick` stays module-local as specified in `plan-part-ab.md`.

## Not done

Nx module-boundary enforcement was skipped because ESLint could not access a cached project graph. Ptah agent reporting and skill discovery were unavailable in this lane. Native file reads, search and edits were used.

