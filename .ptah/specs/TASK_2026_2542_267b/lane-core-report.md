# Core fixes A and B

350 of 351 tests passed across the three requested specs. The sole failure belongs to the planned child-lane stop change.

## Changed files

- `libs/shared/src/lib/types/agent-adapter.types.ts`
- `libs/shared/src/lib/types/ai-provider.types.ts`
- `libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/session-stream-pump.service.ts`
- `libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/session-registry.service.ts`
- `libs/backend/agent-sdk/src/lib/helpers/session-lifecycle-manager.ts`
- `libs/backend/agent-sdk/src/lib/sdk-agent-adapter.ts`
- `libs/backend/agent-sdk/src/lib/codex-app-server/routing-agent-adapter.ts`
- `libs/backend/cli-agent-runtime/src/lib/session-children/session-spawner.port.ts`
- `libs/backend/cli-agent-runtime/src/lib/session-children/session-spawner.service.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-notifier.service.ts`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-notifier.service.spec.ts`

The SDK counts all queued input. A queued child turn defers completion until the next eligible turn or the 30-second fallback. New results clear the previous timer, including results that defer to background tasks or running lanes. Failures remain ungated. Stop and resource release clear the timer. Both completion paths use the same settle call and preserve numbering.

The pump renders once after admission checks and before merging continuation text. A stopped child gets the required warning and stop reason at the top of the envelope body. The registry lookup runs at yield. No signal is withdrawn or cancelled. No tombstones, new collections or enqueue checks were added.

## Design and scope notes

The builder is in the notifier module. No additional type export was needed. The optional registry fields fall back to "unknown time" and "unknown" if missing from a stopped record. A pruned record gives no stop annotation. Adapters without the optional hooks keep their previous behavior.

The existing notifier origin test used exact options equality and rejected the required renderAtDelivery callback. The new absent-endState test requires that callback for the same subject. The initial runtime run confirmed this was the only unexpected failure. Under the spec exception I added one renderAtDelivery expectation to the exact comparison and retained every other assertion. No other specs changed. I left child-lane handling in stop and the other lane's drainer untouched.

## Focused verification

Logs are under `.ptah/tmp/`.

- `core-pump.log` — Jest exited 0. All 43 pump tests passed, including human, peer and task counts and once-only rendering with replacement, throw and undefined.
- `core-runtime-final.log` — Jest exited 1 with 307 of 308 passing. All notifier tests passed, including stop after admission and unchanged content for absent or undefined endState. The spawner passed queue drain, separate empty-queue revisions, the 30-second fallback, stop cleanup and all existing cases. Only "stops only live child lanes across both ids even if one stop rejects" failed as expected. The initial result before updating the expectation is in `core-runtime-jest.log`.
- `npx tsc --noEmit --project` exited 0 with no diagnostics for each of `libs/shared/tsconfig.lib.json`, `libs/backend/agent-sdk/tsconfig.lib.json` and `libs/backend/cli-agent-runtime/tsconfig.lib.json` (core-shared.log, core-sdk.log, core-runtime-ts.log).
- `npx eslint` on the ten production files exited 0 with 0 errors and 12 warnings (core-eslint.log). Four max-lines warnings affected the lifecycle manager, SDK adapter, notifier and spawner. Seven no-non-null-assertion warnings affected the pump. One no-useless-assignment warning affected providerId in the SDK adapter. ESLint on the changed spec exited 0 with no findings (core-spec-lint.log). Both runs skipped @nx/enforce-module-boundaries because no cached project graph was available.
