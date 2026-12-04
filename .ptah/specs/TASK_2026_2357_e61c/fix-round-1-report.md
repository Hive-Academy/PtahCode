# False cancellation guard review fixes

Task TASK_2026_2357_e61c, round 1.

| Finding | Outcome | Evidence |
| --- | --- | --- |
| Coordinator failures and diagnostic safety | Fixed. The preflight registry mock now supplies `recordAbort`. All instrumented SDK interrupt and abort sites guard the recorder call and log recorder failures at debug. Even a failure in the debug logger leaves the host operation reachable. | `session-query-executor.harness-preflight.spec.ts:96`, `false-cancellation-guard.ts:56`, `session-control.service.ts:145`, `session-query-executor.service.ts:897` and `:1952`, `session-registry.service.ts:605`. The ordering regression is in `session-control.service.spec.ts:320`. |
| S1 | Fixed. Child assistant and user messages with a parent tool-use ID are excluded. An explicit `stopTask` and each bulk subagent interruption mark the host turn interrupted before processing the stop. | `false-cancellation-guard.ts:156`, `subagent-message-dispatcher.ts:290`, `session-lifecycle-manager.ts:705`, `session-control.service.ts:299`, `:451`, `:562`. Regression cases are in `false-cancellation-guard.spec.ts:65` and `subagent-message-dispatcher.spec.ts:74`. |
| S2 | Fixed. Every SDK result closes the observation window. A continuation requires a successful subtype and no error flag. | `false-cancellation-guard.ts:112`, `false-cancellation-guard.spec.ts:72`. |
| M1 | Fixed. The permission wrapper records explicit denials, rejected callbacks, and aborted permission signals and preserves the original callback outcome. | `session-query-executor.service.ts:1826`, `session-query-executor.service.spec.ts:297`. |
| M2 | Documented. SDK hook, settings, and mode denials that bypass the callback and return the same cancellation text remain ambiguous. The hosted incident had no callback for that tool ID. A callback requirement would exclude it, and the standalone runs did not reproduce it. | `false-cancellation-guard.ts:170`, `repro-report.md:55` and `:63`. |
| M3 | Fixed. Any recorded deny or other errored tool result blocks continuation for the whole turn. The first stock cancellation ID serves as the diagnostic label. Late denies invalidate pending admission regardless of tool ID. | `false-cancellation-guard.ts:120`, `:135`, `:165`, `false-cancellation-guard.spec.ts:85`. |
| M4 | Deferred. The current visible label uses the human message path because the renderer drops non-human host echoes. Follow-up for the coordinator is to carry an explicit Ptah-generated origin through renderer display, persistence, replay, and exports. This crosses the agent-sdk write set. | `false-cancellation-guard.ts:14`, `design-note.md`. |
| m1 | Documented. The process-local quota survives query replacement and resets on host restart. | `false-cancellation-guard.ts:70`, `false-cancellation-guard.spec.ts:29`. |
| m2 | Fixed. The queue entry is built before admission reserves quota. The pump checks ownership, abort state, and queued input immediately before admission and push. Human steering during an active turn suppresses continuation even when it precedes the cancellation. | `session-stream-pump.service.ts:468` and `:562`, `false-cancellation-guard.ts:95`, `false-cancellation-guard.spec.ts:85`. |
| Additional coverage | Added hosted stream cases for a human turn, AskUserQuestion decline, callback rejection, an aborted permission signal, and a non-native route. | `session-query-executor.service.spec.ts:297`. |

File names in the table refer to `libs/backend/agent-sdk/src/lib/helpers` and its `session-lifecycle` directory, or to this task folder for the design and repro notes.

## Decisions

- Kept the stock-prefix heuristic with a documented limitation and turn-wide vetoes. Requiring a permission callback was the alternative. The hosted trace rules it out for this incident. The heuristic can be tightened if a runtime field becomes available to identify the cancellation cause.
- Treated competing errored tool results as reasons to suppress continuation. Successful sibling results carry no evidence of a denial. The filter is local to the guard and reversible.

## Verification

```powershell
npx.cmd jest --config libs/backend/agent-sdk/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/session-control.service.spec.ts libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/session-follow-up-queue.spec.ts libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/session-query-executor.accounts.spec.ts libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/session-query-executor.harness-preflight.spec.ts libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/session-query-executor.idle-signals.spec.ts libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/session-query-executor.input-channel-failure.spec.ts libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/session-query-executor.overdue-notice.spec.ts libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/session-query-executor.service.spec.ts libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/session-query-executor.slash-persistence.spec.ts libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/session-registry-eviction.spec.ts libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/session-registry-restart-identity.spec.ts libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/session-registry.service.spec.ts libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/session-stream-pump.service.spec.ts libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/false-cancellation-guard.spec.ts libs/backend/agent-sdk/src/lib/helpers/subagent-message-dispatcher.spec.ts
npx.cmd tsc --noEmit --project libs/backend/agent-sdk/tsconfig.lib.json
npx.cmd eslint libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/false-cancellation-guard.ts libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/false-cancellation-guard.spec.ts libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/session-control.service.ts libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/session-control.service.spec.ts libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/session-query-executor.service.ts libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/session-query-executor.service.spec.ts libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/session-query-executor.harness-preflight.spec.ts libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/session-registry.service.ts libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/session-stream-pump.service.ts libs/backend/agent-sdk/src/lib/helpers/session-lifecycle-manager.ts libs/backend/agent-sdk/src/lib/helpers/subagent-message-dispatcher.ts libs/backend/agent-sdk/src/lib/helpers/subagent-message-dispatcher.spec.ts
```

- Jest passed with 15 suites and 465 tests. The initial run caught a missing import and a test fixture cast. Both were corrected before the passing runs. The final rerun after removing an unused type import also passed all 465 tests. Jest emitted an open-handle warning and exited with code 0.
- TypeScript exited with code 0.
- ESLint exited with code 0 and reported 11 warnings for file length, an unused fixture variable, and non-null assertions.
- `ptah_get_diagnostics` was scoped to the same 12 files as ESLint. Both calls returned unavailable after 45 seconds with all 12 files unchecked. The direct TypeScript check completed successfully.

Live Electron and provider CLI sessions were outside the authorized verification scope.

