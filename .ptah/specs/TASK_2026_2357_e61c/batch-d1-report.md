# Batch D1 report

## Behavior

- Added one structured diagnostic ahead of each of the 19 specified SDK interrupt and abort calls. Logs carry the resolved SDK session ID or its routing ID before initialization, a fixed origin, and epoch milliseconds. The live query retains its eight latest records.
- The hosted Claude SDK stream matches error tool results that begin with the stock cancellation text. The warning includes the session, tool ID, observed tool name, and turn trigger. Correlation uses final hosted permission decisions by tool-use ID and the query's host interrupt history.
- At the SDK result boundary, an eligible turn can queue a visible Ptah continuation. It describes the runtime cancellation and asks Claude to retry through the usual permission flow. The rolling limit is two per SDK session per hour, including across query replacements. Permission denial, host interruption, stopping, and newer human input suppress delivery. The pump checks eligibility again before enqueue and before yield.

## Files changed

All source and test files are in `libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/`.

- `false-cancellation-guard.ts` and `false-cancellation-guard.spec.ts` contain the guard, clock-driven quota, and diagnostic ring coverage.
- `session-control.service.ts` and `session-registry.service.ts` record host lifecycle actions.
- `session-query-executor.service.ts` records admission and provider failures and taps hosted SDK messages and permission decisions.
- `session-stream-pump.service.ts` records input and gates the continuation at the existing queue boundary.
- `session-control.service.spec.ts`, `session-query-executor.service.spec.ts`, `session-query-executor.accounts.spec.ts`, and `session-registry.service.spec.ts` exercise lifecycle wiring and queue behavior.
- `design-note.md` and this report document the implementation. Public library exports were untouched.

## Verification

- Scoped `ptah_get_diagnostics` on the ten changed TypeScript files reported zero errors.
- Ptah source audit paired all 19 interrupt and abort sites with unique origin labels. Jest covered all labels through the logger and ring and verified representative service paths at runtime.
- The focused Jest run passed all five suites and 333 tests. Jest emitted its delayed-exit notice and exited with code 0.
- The library TypeScript check exited with code 0.
- ESLint exited with code 0 and reported 11 warnings in existing code. The Nx module-boundary rule skipped because no cached project graph was available.

```powershell
npx.cmd jest --config libs/backend/agent-sdk/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/false-cancellation-guard.spec.ts libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/session-control.service.spec.ts libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/session-query-executor.service.spec.ts libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/session-query-executor.accounts.spec.ts libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/session-registry.service.spec.ts
npx.cmd tsc --noEmit --project libs/backend/agent-sdk/tsconfig.lib.json
npx.cmd eslint libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/false-cancellation-guard.ts libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/false-cancellation-guard.spec.ts libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/session-control.service.ts libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/session-control.service.spec.ts libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/session-query-executor.service.ts libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/session-query-executor.service.spec.ts libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/session-query-executor.accounts.spec.ts libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/session-registry.service.ts libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/session-registry.service.spec.ts libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/session-stream-pump.service.ts
```

The cause of the original hosted failure remains unknown. Verification exercised the hosted query executor and queue in Jest. Live Electron behavior remains unverified.

## Decisions

- Selected a two-per-hour rolling cap with the resolved SDK ID as the key. The cap survives resume within the current host process. The constant is reversible without persistence changes.
- Used the ordinary visible chat echo with a Ptah label in the message text. The current transformer drops echoed host input with the SDK's dedicated automatic-continuation origin. A future attribution change would require coordinating that renderer-facing path.
- Existing queued input takes priority because the stream pump already holds it for the next turn. This precedence is local to admission and can be changed independently of detection.
