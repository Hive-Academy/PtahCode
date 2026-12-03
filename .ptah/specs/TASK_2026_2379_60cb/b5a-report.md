# TASK_2026_2379_60cb B5a report

## Files changed

- `libs/backend/persistence-sqlite/src/lib/migrations/` adds `0084_routing_bypass_events.ts` and its spec and appends 0084 in `index.ts`. Migration 0083 remains in place.
- `libs/shared/src/` adds `lib/types/routing-bypass.types.ts` and re-exports it from `index.ts`.
- `libs/backend/lane-outcomes/src/` adds `lib/bypass/sqlite-routing-bypass.store.ts`, `routing-bypass-recorder.service.ts`, `routing-bypass-reader.service.ts`, `subscribe-routing-bypass.ts`, the store and recorder specs, and `lib/di/register-routing-bypass.ts`. Updates `lib/di/start.ts`, `lib/di/tokens.ts`, and `index.ts`.
- `libs/backend/agent-sdk/src/` adds `lib/helpers/subagent-tool-start-callback-registry.ts` and `lib/helpers/session-lifecycle/subagent-start-tap.ts` with its spec. Updates the PostToolUse hook and registry and their specs, `session-lifecycle-manager.ts`, `session-query-executor.service.ts`, `lib/di/register.ts`, `lib/di/tokens.ts`, and both barrels.
- `apps/ptah-electron/src/di/` updates `phase-2-libraries.ts` and adds `routing-bypass-composition.ts` and its spec.

## Review evidence

| Row | Evidence |
| --- | --- |
| R2-2 | `wires optional audit ports and SDK subscriptions in Electron phase order (SQLite: %s)` checks production source order and executes the corresponding registration and startup sequence with and without SQLite. With SQLite both port aliases resolve and both SDK registries subscribe. The test also checks Agent start and completion dedupe, Task completion fallback, deepest open-folder attribution, parent-session attribution, ignored calls and shutdown drain. |
| R2-3 | `reopens a database migrated to 0084 with audit services disabled and rejects an older migration bundle` upgrades a file DB from 0082, reopens it with both migrations bundled and no audit services, reads the retained lane outcome, then verifies the 0083-only bundle rejects it. `migrates a fresh database through 0084 and ignores duplicate event IDs` checks fresh application, schema columns, and PK dedupe. |
| R2-8 | `reports lifetime degradation through the reader on saturation and drains every admitted event` forces saturation, checks `degraded: true, droppedCount: 0`, and proves both writes complete while degradation stays set. `counts failed writes without logging event data and keeps processing` proves a failed insert increments `droppedCount` and later writes continue. The queue uses 1000 as a saturation threshold and batch size, with overflow retained until the next flush. The count of dropped events therefore stays zero when saturation alone occurs. Part c owns the RPC assertion. |

The SQLite store tests cover inclusive boundaries, exact normalized owning-folder scope, policy and pin-reason buckets, tie ordering, the 50-session cap, totals across all rows, and refusal replay across database reopen.

## API for parts b and c

- Shared `RoutingBypassEvent` is `{ readonly eventId: string; readonly kind: 'pinned' | 'routed' | 'refusal' | 'subagent'; readonly sessionId: string; readonly workspaceRoot: string; readonly laneId?: string; readonly policy?: 'off' | 'advise' | 'enforce'; readonly hasPinReason?: boolean; readonly occurredAt: number }`.
- `RoutingBypassRecorderPort.record(event: RoutingBypassEvent): void`. The concrete recorder also exposes `drain(): Promise<void>` and `status(): { readonly degraded: boolean; readonly droppedCount: number }`.
- `RoutingBypassReaderPort.readBypass(window: { readonly sinceMs: number }): Promise<AgentRoutingBypass>`. It throws `WorkspaceUnresolved` with the same error name when workspace scope is unavailable. SQLite errors propagate. Part c owns the timed evidence read and the `bypass: null` fallback.
- Shared `AgentRoutingBypass` is `{ readonly totals: AgentRoutingBypassCounts; readonly sessions: readonly AgentRoutingBypassSession[]; readonly degraded: boolean; readonly droppedCount: number }`. Counts expose `routedSpawns`, `pinnedWithoutRoute`, `enforceRefusals`, `unroutedSubagentRuns`, `pinnedByPolicy: { off; advise; enforce }`, and `pinnedByPinReason: { withPinReason; withoutPinReason }`. Session counts add `sessionId` and `latestAt`.
- `SqliteRoutingBypassStore.insertIfAbsent(event: RoutingBypassEvent): Promise<void>` and `aggregate(window: { readonly sinceMs: number; readonly workspaceRoot: string }): Promise<{ readonly totals: AgentRoutingBypassCounts; readonly sessions: readonly AgentRoutingBypassSession[] }>`. The store accepts the opaque event ID verbatim. Part b owns stable refusal key derivation and validated spawn attribution.
- Electron aliases `Symbol.for('PtahRoutingBypassRecorder')` and `Symbol.for('PtahRoutingBypassReader')` to `LANE_OUTCOME_TOKENS.BYPASS_RECORDER` and `LANE_OUTCOME_TOKENS.BYPASS_READER`. Part b/c should define `LANE_ROUTING_TOKENS.ROUTING_BYPASS_RECORDER` and `LANE_ROUTING_TOKENS.ROUTING_BYPASS_READER` with those exact global symbol keys. Registration is conditional on the SQLite connection token.
- SDK `SDK_TOKENS.SDK_SUBAGENT_TOOL_START_CALLBACK_REGISTRY` resolves `SubagentToolStartCallbackRegistry` with payload `{ readonly toolUseId: string; readonly sessionId: string; readonly workspaceRoot: string; readonly timestamp: number }`. `PostToolUsePayload.toolUseId` is a required string.

## Deviations and follow-up

- The foreground start path is covered with a synthetic SDK stream fixture. The existing SDK executor fixture represents a foreground `task_started` with `tool_use_id`. No recorded foreground stream was found in the worktree search, so the real-stream implementation gate remains unverified. Decision 34 authorizes completion-time PostToolUse for SDK builds that omit the ID.
- Out-of-scope PostToolUse fakes were left for the parent lane. Search hits include `memory-curator/src/lib/triggers/memory-trigger.service.spec.ts`, `session-organization/src/lib/session-auto-link.service.spec.ts`, `session-organization-capture.service.spec.ts`, and `session-todo-progress.service.spec.ts`, and `skill-synthesis/src/lib/triggers/skill-trigger.service.spec.ts`. The parent session received the handoff.
- SQLite aliases are optional and validated by the focused composition spec. They are omitted from the unconditional Electron expected-resolvable list.

## Checks

`npx.cmd --no-install jest --config libs/backend/persistence-sqlite/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/persistence-sqlite/src/lib/migrations/0084_routing_bypass_events.spec.ts`

Passed, 2 tests.

`npx.cmd --no-install jest --config libs/backend/agent-sdk/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/agent-sdk/src/lib/helpers/post-tool-use-callback-registry.spec.ts libs/backend/agent-sdk/src/lib/helpers/post-tool-use-hook-handler.spec.ts libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/subagent-start-tap.spec.ts`

Passed, 40 tests.

`npx.cmd --no-install jest --config libs/backend/lane-outcomes/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/lane-outcomes/src/lib/bypass/sqlite-routing-bypass.store.spec.ts libs/backend/lane-outcomes/src/lib/bypass/routing-bypass-recorder.service.spec.ts`

First attempt failed because the Jest matcher was unsupported. Replaced it with a mock call assertion.

`npx.cmd --no-install jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/di/routing-bypass-composition.spec.ts`

First attempt failed because the fixture omitted the DB path token. Added the same prerequisite as phase 2.

`npx.cmd --no-install tsc --noEmit --project libs/backend/agent-sdk/tsconfig.lib.json`

Passed.

`npx.cmd --no-install tsc --noEmit --project libs/backend/agent-sdk/tsconfig.spec.json`

Passed.

`npx.cmd --no-install tsc --noEmit --project libs/backend/lane-outcomes/tsconfig.lib.json`

Passed.

`npx.cmd --no-install tsc --noEmit --project libs/backend/lane-outcomes/tsconfig.spec.json`

Passed.

`npx.cmd --no-install tsc --noEmit --project libs/backend/persistence-sqlite/tsconfig.lib.json`

Passed.

`npx.cmd --no-install tsc --noEmit --project libs/backend/persistence-sqlite/tsconfig.spec.json`

Passed.

`npx.cmd --no-install tsc --noEmit --project libs/shared/tsconfig.lib.json`

Passed.

`npx.cmd --no-install tsc --noEmit --project libs/shared/tsconfig.spec.json`

Passed.

`npx.cmd --no-install tsc --noEmit --project apps/ptah-electron/tsconfig.spec.json`

Default Node heap exhausted. Retried with a larger heap.

`npx.cmd --no-install tsc --noEmit --project libs/backend/platform-cli/tsconfig.lib.json`

Passed.

`npx.cmd --no-install tsc --noEmit --project libs/backend/cli-engine/tsconfig.lib.json`

Passed.

`npx.cmd --no-install tsc --noEmit --project apps/ptah-electron/tsconfig.app.json`

Passed.

### Follow-up checks

`npx.cmd --no-install jest --config libs/backend/lane-outcomes/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/lane-outcomes/src/lib/bypass/sqlite-routing-bypass.store.spec.ts libs/backend/lane-outcomes/src/lib/bypass/routing-bypass-recorder.service.spec.ts`

Rerun passed, 6 tests.

`npx.cmd --no-install jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/di/routing-bypass-composition.spec.ts`

The first retry exposed an incomplete SQLite fixture that left the outcome pipeline retrying. That run was canceled. After giving the fixture the lane outcome tables and the connection's listener and transaction interfaces, the rerun passed, 2 tests.

```powershell
npx.cmd --no-install jest --config libs/backend/agent-sdk/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/agent-sdk/src/lib/helpers/post-tool-use-callback-registry.spec.ts libs/backend/agent-sdk/src/lib/helpers/post-tool-use-hook-handler.spec.ts libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/subagent-start-tap.spec.ts libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/session-query-executor.service.spec.ts
```

Passed, 105 tests. Node emitted a Jest config module-format warning.

```powershell
npx.cmd --no-install tsc --noEmit --project libs/backend/agent-sdk/tsconfig.lib.json
```

Passed.

```powershell
npx.cmd --no-install tsc --noEmit --project libs/backend/agent-sdk/tsconfig.spec.json
```

Passed.

```powershell
npx.cmd --no-install tsc --noEmit --project libs/backend/lane-outcomes/tsconfig.lib.json
```

Passed.

```powershell
npx.cmd --no-install tsc --noEmit --project libs/backend/lane-outcomes/tsconfig.spec.json
```

Passed.

```powershell
npx.cmd --no-install eslint apps/ptah-electron/src/di/phase-2-libraries.ts libs/backend/agent-sdk/src/index.ts libs/backend/agent-sdk/src/lib/di/register.ts libs/backend/agent-sdk/src/lib/di/tokens.ts libs/backend/agent-sdk/src/lib/helpers/index.ts libs/backend/agent-sdk/src/lib/helpers/post-tool-use-callback-registry.spec.ts libs/backend/agent-sdk/src/lib/helpers/post-tool-use-callback-registry.ts libs/backend/agent-sdk/src/lib/helpers/post-tool-use-hook-handler.spec.ts libs/backend/agent-sdk/src/lib/helpers/post-tool-use-hook-handler.ts libs/backend/agent-sdk/src/lib/helpers/session-lifecycle-manager.ts libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/session-query-executor.service.ts libs/backend/lane-outcomes/src/index.ts libs/backend/lane-outcomes/src/lib/di/start.ts libs/backend/lane-outcomes/src/lib/di/tokens.ts libs/backend/persistence-sqlite/src/lib/migrations/index.ts libs/shared/src/index.ts apps/ptah-electron/src/di/routing-bypass-composition.spec.ts apps/ptah-electron/src/di/routing-bypass-composition.ts libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/subagent-start-tap.spec.ts libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/subagent-start-tap.ts libs/backend/agent-sdk/src/lib/helpers/subagent-tool-start-callback-registry.ts libs/backend/lane-outcomes/src/lib/di/register-routing-bypass.ts libs/backend/persistence-sqlite/src/lib/migrations/0084_routing_bypass_events.spec.ts libs/backend/persistence-sqlite/src/lib/migrations/0084_routing_bypass_events.ts libs/shared/src/lib/types/routing-bypass.types.ts libs/backend/lane-outcomes/src/lib/bypass/routing-bypass-reader.service.ts libs/backend/lane-outcomes/src/lib/bypass/routing-bypass-recorder.service.spec.ts libs/backend/lane-outcomes/src/lib/bypass/routing-bypass-recorder.service.ts libs/backend/lane-outcomes/src/lib/bypass/sqlite-routing-bypass.store.spec.ts libs/backend/lane-outcomes/src/lib/bypass/sqlite-routing-bypass.store.ts libs/backend/lane-outcomes/src/lib/bypass/subscribe-routing-bypass.ts
```

Passed with 0 errors and 3 existing max-lines warnings. The module-boundary rule skipped its checks because a cached project graph was unavailable.

```powershell
$env:NODE_OPTIONS='--max-old-space-size=6144'
npx.cmd --no-install tsc --noEmit --project apps/ptah-electron/tsconfig.spec.json
```

Passed.

### Final host type checks

`npx.cmd --no-install tsc --noEmit --project libs/backend/platform-cli/tsconfig.lib.json`

Passed on the final worktree.

`npx.cmd --no-install tsc --noEmit --project libs/backend/cli-engine/tsconfig.lib.json`

Passed on the final worktree.

`npx.cmd --no-install tsc --noEmit --project apps/ptah-electron/tsconfig.app.json`

Passed on the final worktree.
