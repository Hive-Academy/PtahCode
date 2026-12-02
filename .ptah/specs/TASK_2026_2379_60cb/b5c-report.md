# B5c routing evidence and pool display

## Changed files

- `libs/shared/src/lib/types/rpc/rpc-routing-evidence.types.ts` adds the required nullable bypass section and optional per-lane pools to the existing shared export. `libs/shared/src/lib/types/routing-bypass.types.ts` documents process-lifetime degradation and loss counts.
- `libs/shared/src/lib/utils/plan-limits/{lane-state.ts,index.ts}` and `libs/shared/src/lib/utils/index.ts` export the per-pool classifications while retaining the existing worst-pool lane state.
- `libs/backend/lane-routing/src/lib/di/register.ts`, `libs/backend/lane-routing/src/lib/routing-constants.ts` and `libs/backend/lane-routing/src/lib/evidence/routing-evidence.service{,.spec}.ts` wire and exercise the optional two-second bypass read.
- `libs/backend/rpc-handlers/src/lib/handlers/routing-evidence-rpc.handlers{,.spec}.ts` add bounded runtime quota evidence to the existing registered RPC and cover SQLite audit status through that RPC.
- `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/agent-limit.formatter{,.spec}.ts` show and test every classified model pool in limit text, the plan-limits table and grouped alternatives. `mcp-response-formatter.ts` emits a distinct roster row per pool while retaining the lane count.
- `apps/ptah-electron/src/di/{expected-resolvable.ts,rpc-surface.spec.ts}` cover the Electron handler and service registration.
- `libs/frontend/chat/src/lib/settings/ptah-ai/decision-matrix-dashboard.fixtures.ts`, `libs/frontend/webview-e2e-harness/src/lib/scenarios/settings/{settings-decision-matrix.fixtures.ts,settings.fixtures.ts}` and `apps/ptah-electron-e2e/src/design-preview/settings-overlays.shot.ts` supply the required nullable field in existing fixtures.

## Acceptance mapping

| Criterion | Evidence |
| --- | --- |
| F section 5, R6, F 2.8 | `returns lanes and null bypass when no bypass reader is registered`, `retains outcome evidence when the bypass reader rejects and logs only the error name`, and `bounds an unresolved bypass read at two seconds and retains the catalog`. The failure test also checks the outcome-window cutoff passed to the reader. |
| F 2.5, 2.6, 2.11, 2.12, 2.13 | `scopes the inclusive window, fills policy and reason buckets, and totals beyond the sorted 50-session cap` covers aggregation and scope. `returns pool evidence and saturated audit status together with sorted sessions and zero-filled counts` covers the empty and populated RPC results, integer counts and session-ID ties. The existing reader resolves the primary workspace root. |
| F 2.14, R6, R2-8 | `returns pool evidence and saturated audit status together with sorted sessions and zero-filled counts` uses an actual saturated recorder and SQLite. It checks the sticky flag and zero losses before and after drain, both committed rows, and the increment on an invalid write. The existing `validates writes and defers store calls to a later turn` and `reports lifetime degradation through the reader on saturation and drains every admitted event` cover queue timing. |
| R2-2, B5 Electron wiring | `wires optional audit ports and SDK subscriptions in Electron phase order (SQLite: %s)` covers conditional composition and shutdown drain. `serves the routing evidence RPC on Electron` covers Electron RPC exposure and the service token inventory. |
| I8 pool RPC and single-pool omission | `returns pool evidence and saturated audit status together with sorted sessions and zero-filled counts` covers distinct pool values and selects the highest current Gemini window with its corresponding reset. `omits single-pool DTO fields and retains multiple pools only for their own lane` covers service mapping and omission. |
| I8 independent quota degradation | `retains the catalog and outcome funnel when the quota lookup reports a timeout` covers RPC behavior. `F41: a reader slower than the deadline times out only its own lane` exercises the actual runtime deadline the RPC uses. |
| I8 formatter and I6 compatibility | `shows both model pools with independent resets and groups each pool by its own state` covers the actual roster status rows, window detail and grouped alternatives. Existing verbatim assertions cover single-pool text, and the pinned refusal specs exercise same-lane alternatives. |
| F 2.9 / renderer | Part F section 5 excludes renderer display of the bypass DTO. I8 exposes pools via RPC and the agent-tool formatter. The existing dashboard receives fixture compatibility updates only. There is no new rendered feature to screenshot. |
| R2-9 | Focused TypeScript checks cover the Electron app, both CLI hosts, affected library and spec projects, and the webview app. The command results are below. |
| R2-1, R2-7 and F 2.1-2.3 / 2.15 | B5b owns the writers. See `attributes a nested spawn from the generated authenticated lane URL only to that lane` and `uses stable refusal IDs across fresh clients and changed request IDs, with fresh IDs for force and unkeyed calls` in the B5b report. |
| R2-3 and F 2.4, 2.7, 2.10 | B5a owns the producer and migrations. See `reopens a database migrated to 0084 with audit services disabled and rejects an older migration bundle`, `deduplicates a refusal across database reopen independently of a matching start suffix`, `migrates a fresh database through 0084 and ignores duplicate event IDs`, and the Electron SDK subscription fixture. |
| R2-4 through R2-6 | Part C, assigned to B6. |

## Implementation notes and deviations

- The shared DTO file, RPC registration and Electron SQLite port binding already existed. B5c extends those registration paths and resolves the optional port from the lane-routing factory. The existing Electron composition test covers the conditional port aliases.
- The bypass timeout bounds waiting for the asynchronous port. The SQLite reader uses the existing synchronous SQLite implementation internally, so the timer cannot interrupt SQL executing on the host thread.
- The formatter follows the existing tool-text design section 5.1 and its verbatim fixtures. The existing single-pool assertions and snapshots were preserved.
- The worktree skill catalog has no dedicated CLI implementation skill. The NestJS backend patterns, UI/UX designer and Angular frontend patterns skills were available.

## Focused checks

The final focused Jest runs passed 461 tests across 15 suites. ESLint passed with warnings. The requested backend, Electron and CLI typechecks passed. The chat and webview harness spec typechecks reported the diagnostics listed below.

Test counts are shown for Jest. TypeScript and ESLint are static checks. The two spec typecheck retries and the formatter retry used `NODE_OPTIONS=--max-old-space-size=4096`.

| Command | Exit | Result |
| --- | --- | --- |
| `npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/handlers/routing-evidence-rpc.handlers.spec.ts` | 1 | 0 tests. The initial compile detected the missing pool-state barrel export. |
| `npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/handlers/routing-evidence-rpc.handlers.spec.ts` | 0 | 1 suite, 14 tests passed. |
| `npx jest --config libs/backend/vscode-lm-tools/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/agent-limit.formatter.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/agent-spawn-limit-gate.spec.ts` | 1 | 1 suite passed, 1 failed. 94 tests passed, 1 failed. PowerShell had changed the pool separator to a question mark, which broke the regular expression. The source and test now use the intended separator. |
| `npx jest --config libs/backend/lane-routing/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/lane-routing/src/lib/evidence/routing-evidence.service.spec.ts` | 0 | Suites 1 passed, 1 total. Tests 9 passed, 9 total. Snapshots 0 total. |
| `npx jest --config libs/shared/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/shared/src/lib/utils/plan-limits/lane-state.spec.ts libs/shared/src/lib/utils/plan-limits/window-state.spec.ts` | 0 | Suites 2 passed, 2 total. Tests 90 passed, 90 total. Snapshots 0 total. |
| `npx jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/di/routing-bypass-composition.spec.ts apps/ptah-electron/src/di/rpc-surface.spec.ts` | 0 | Suites 2 passed, 2 total. Tests 21 passed, 21 total. Snapshots 0 total. |
| `npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-limit-lookup.service.spec.ts` | 0 | Suites 1 passed, 1 total. Tests 30 passed, 30 total. Snapshots 0 total. |
| `npx jest --config libs/backend/lane-outcomes/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/lane-outcomes/src/lib/bypass/sqlite-routing-bypass.store.spec.ts libs/backend/lane-outcomes/src/lib/bypass/routing-bypass-recorder.service.spec.ts` | 0 | Suites 2 passed, 2 total. Tests 6 passed, 6 total. Snapshots 0 total. |
| `npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.lib.json` | 0 | No diagnostics. |
| `npx tsc --noEmit --project libs/backend/lane-routing/tsconfig.lib.json` | 0 | No diagnostics. |
| `npx tsc --noEmit --project libs/backend/platform-cli/tsconfig.lib.json` | 0 | No diagnostics. |
| `npx tsc --noEmit --project libs/backend/cli-engine/tsconfig.lib.json` | 0 | No diagnostics. |
| `npx tsc --noEmit --project libs/backend/vscode-lm-tools/tsconfig.lib.json` | 0 | No diagnostics. |
| `npx tsc --noEmit --project libs/shared/tsconfig.lib.json` | 0 | No diagnostics. |
| `npx tsc --noEmit --project apps/ptah-electron/tsconfig.app.json` | 0 | No diagnostics. |
| `npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.spec.json` | 134 | Node ran out of heap at its default limit. Retried below. |
| `npx tsc --noEmit --project libs/backend/lane-routing/tsconfig.spec.json` | 0 | No diagnostics. |
| `npx tsc --noEmit --project libs/backend/vscode-lm-tools/tsconfig.spec.json` | 0 | No diagnostics. |
| `npx tsc --noEmit --project libs/backend/platform-cli/tsconfig.spec.json` | 0 | No diagnostics. |
| `npx tsc --noEmit --project libs/backend/cli-engine/tsconfig.spec.json` | 0 | No diagnostics. |
| `npx tsc --noEmit --project libs/shared/tsconfig.spec.json` | 0 | No diagnostics. |
| `npx tsc --noEmit --project apps/ptah-electron/tsconfig.spec.json` | 134 | Node ran out of heap at its default limit. Retried below. |
| `npx tsc --noEmit --project libs/frontend/chat/tsconfig.spec.json` | 2 | Spec diagnostics in existing fixtures and mocks, including mock RPC union typing, Angular CDK event casts and the target for BigInt literals. The dashboard model suite and webview app typecheck passed. |
| `npx tsc --noEmit --project libs/frontend/webview-e2e-harness/tsconfig.spec.json` | 2 | Six diagnostics in existing harness files, including CommonJS `import.meta` restrictions and a Playwright option type. The harness library typecheck passed. |
| `npx tsc --noEmit --project apps/ptah-electron-e2e/tsconfig.spec.json` | 0 | No diagnostics. |
| `npx tsc --noEmit --project apps/ptah-extension-webview/tsconfig.app.json` | 0 | No diagnostics. |
| `npx jest --config libs/backend/vscode-lm-tools/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/agent-limit.formatter.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/agent-spawn-limit-gate.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/mcp-response-formatter.spec.ts` | 134 | Node ran out of heap at its default limit before Jest finished. Retried below. |
| `npx jest --config libs/backend/platform-cli/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/platform-cli/src/implementations/spawn-routing-compat.spec.ts` | 0 | Suites 1 passed, 1 total. Tests 1 passed, 1 total. Snapshots 0 total. |
| `npx jest --config libs/backend/cli-engine/jest.config.cjs --runInBand --coverage=false --runTestsByPath libs/backend/cli-engine/src/lib/bootstrap/harness-boot.spec.ts` | 0 | Suites 1 passed, 1 total. Tests 15 passed, 15 total. Snapshots 0 total. |
| `npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/settings/ptah-ai/decision-matrix-dashboard.model.spec.ts` | 0 | Suites 1 passed, 1 total. Tests 5 passed, 5 total. Snapshots 0 total. |
| `npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.spec.json` | 0 | No diagnostics. |
| `npx tsc --noEmit --project apps/ptah-electron/tsconfig.spec.json` | 0 | No diagnostics. |
| `npx tsc --noEmit --project libs/frontend/webview-e2e-harness/tsconfig.lib.json` | 0 | No diagnostics. |
| `npx eslint apps/ptah-electron-e2e/src/design-preview/settings-overlays.shot.ts apps/ptah-electron/src/di/expected-resolvable.ts apps/ptah-electron/src/di/rpc-surface.spec.ts libs/backend/lane-routing/src/lib/di/register.ts libs/backend/lane-routing/src/lib/evidence/routing-evidence.service.spec.ts libs/backend/lane-routing/src/lib/evidence/routing-evidence.service.ts libs/backend/lane-routing/src/lib/routing-constants.ts libs/backend/rpc-handlers/src/lib/handlers/routing-evidence-rpc.handlers.spec.ts libs/backend/rpc-handlers/src/lib/handlers/routing-evidence-rpc.handlers.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/agent-limit.formatter.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/agent-limit.formatter.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/mcp-response-formatter.ts libs/frontend/chat/src/lib/settings/ptah-ai/decision-matrix-dashboard.fixtures.ts libs/frontend/webview-e2e-harness/src/lib/scenarios/settings/settings-decision-matrix.fixtures.ts libs/frontend/webview-e2e-harness/src/lib/scenarios/settings/settings.fixtures.ts libs/shared/src/lib/types/routing-bypass.types.ts libs/shared/src/lib/types/rpc/rpc-routing-evidence.types.ts libs/shared/src/lib/utils/index.ts libs/shared/src/lib/utils/plan-limits/index.ts libs/shared/src/lib/utils/plan-limits/lane-state.ts` | 0 | 0 errors and 9 warnings. The module-boundaries rule skipped because the project graph was unavailable. |
| `npx jest --config libs/backend/vscode-lm-tools/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/agent-limit.formatter.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/agent-spawn-limit-gate.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/mcp-response-formatter.spec.ts` | 0 | Suites 3 passed, 3 total. Tests 270 passed, 270 total. Snapshots 0 total. |
