# AB2b reminder roster and record lifetime

## Changes

- Added `RouteDecideService.rankReminderRoster` and `clearRouteRecords`. The reminder ranks six phases through one lane-only gate with an unset caller, returns one route ID, and stores the roster with its session ID and calibration.
- Added session-scoped storage to `RouteRecordRegistry`. Lookup checks pinned routes first. Ordinary routes retain their FIFO lifetime.

## Tests

The reminder, registry, and AB2a spawn-ranking suites passed (14 tests total). Coverage includes ordered phases, shared route ID, a single inventory read, model and rotation spies, at-limit lanes, calibration lookup, FIFO pressure, scoped and global clearing, empty inventory, and deadline expiry.

## Verification

1. Requested four-suite Jest command exited 1. The gate suite could not compile because of the parallel lane's DI constructor call. Output tail:

   ~~~text
   Test Suites: 1 failed, 3 passed, 4 total
   Tests:       14 passed, 14 total
   Snapshots:   0 total
   Time:        7.474 s, estimated 8 s
   ~~~

2. Lane-routing TypeScript check exited 1. Output:

   ~~~text
   libs/backend/lane-routing/src/lib/di/register.ts(132,11): error TS2554: Expected 2-3 arguments, but got 4.
   ~~~

3. ESLint on the four changed TypeScript files exited 0. Output tail for `route-decide.service.ts`:

   ~~~text
   752:1  warning  File has too many lines (761). Maximum allowed is 700  max-lines
   ? 1 problem (0 errors, 1 warning)
   ~~~

## Exports needed

Consumers need the existing service and the Batch 0 contracts `RankReminderInput` and `RouteRef`. AB2b introduces no standalone public symbol.

## Decisions

- An all-at-limit inventory returns six unavailable labels and an empty lane list. A genuinely empty inventory returns null. This preserves the formatter's unavailable-phase behavior.
- Global clearing applies to session-pinned routes. FIFO records continue to expire by capacity. Both choices are local to the service and registry and reversible.

## Not done

Gate regression and project typecheck remain unverified pending the parallel lane's DI fix. Rerun the specified Jest and TypeScript commands after integration. Ptah tools and skill discovery were unavailable in this lane. Used native file access and the requested verification commands.
