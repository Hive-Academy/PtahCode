## Changes

- Serious 2. `host-routing.coordinator.ts:520` passes the selected task type and depth, optional model proposals, and overall confidence to roster ranking for storage with the route.
- Moderate 3. `host-routing.coordinator.ts:512` captures the ranking key. If the key changes during ranking, the coordinator clears records under the old key and skips delivery for that turn. At session end, `host-routing.coordinator.ts:187` clears the tab key and its known aliases and discards their reminders.

## Tests

- `host-routing.coordinator.spec.ts:370` exercises unavailable scope, model-cold, and low-confidence fallbacks through the ranking double's stored calibration. The low-confidence fixture has different proposed and rule-selected values for both labels.
- `host-routing.coordinator.spec.ts:427` resolves a session ID during a deferred rank, checks that the provisional record is gone and the reminder is withheld, then verifies cleanup across two resolved IDs and the tab key.

## Verification

- The requested coordinator, multi-turn, and reminder formatting Jest suites passed. All 59 tests passed.
- The rpc-handlers library TypeScript check and ESLint on the two edited TypeScript files both exited 0.
- Encoding checker output for the source write set follows.

```text
libs/backend/rpc-handlers/src/lib/chat/host-routing/host-routing.coordinator.ts head non-ascii lines 2 missing now 0 new non-ascii lines 0
libs/backend/rpc-handlers/src/lib/chat/host-routing/host-routing.coordinator.spec.ts head non-ascii lines 2 missing now 0 new non-ascii lines 0
```

## Not done

No outstanding F3 work. Ptah tooling and skill discovery were unavailable in this lane. Native search and reads provided repository context.
