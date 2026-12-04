## Changes

- Serious 1. `host-routing.coordinator.ts:536` clears displaced route records and ranks once more under the current key. A second displacement or failed guard suppresses delivery. At `host-routing.coordinator.ts:489`, successful queueing commits the revision and reuse entry. An interrupted attempt releases the revision for the next turn.
- Serious 3, reminder calibration. `host-routing.coordinator.ts:520` takes the minimum recorded proposal confidence, using the sole value when only one exists and null when neither exists.
- Moderate 1. `host-routing.coordinator.ts:189` restricts tab teardown to the latest session key. A displaced session end removes its coordinator alias and route records. The reminder queue resolves aliases to the current key, so discarding by the old alias would remove the replacement reminder.

## Tests

All file references above and below are relative to `libs/backend/rpc-handlers/src/lib/chat/host-routing/`.

- `host-routing.coordinator.spec.ts:428` checks the two ranking keys, delivery of the replacement route and removal of the old record.
- `host-routing.coordinator.spec.ts:454` changes keys during both attempts, observes empty queues, then routes a continuation of the same revision.
- `host-routing.coordinator.spec.ts:393` supplies null overall confidence and checks that proposals scored 0.4 and 0.3 produce calibration confidence 0.3.
- `host-routing.coordinator.spec.ts:478` ends the displaced alias and verifies the replacement record, queued reminder and already-routed revision survive.

## Verification

- Requested Jest command passed all 65 tests across the four named suites.
- RPC handlers TypeScript library check passed with exit code 0.
- ESLint passed on both changed TypeScript files with exit code 0.
- Both encoding checks passed. Output follows.

```text
libs/backend/rpc-handlers/src/lib/chat/host-routing/host-routing.coordinator.ts head non-ascii lines 2 missing now 0 new non-ascii lines 0
libs/backend/rpc-handlers/src/lib/chat/host-routing/host-routing.coordinator.spec.ts head non-ascii lines 2 missing now 0 new non-ascii lines 0
```

## Not done

No outstanding G2 work. Ptah tools and skill discovery were unavailable in this lane. Repository reads used PowerShell and ripgrep.
