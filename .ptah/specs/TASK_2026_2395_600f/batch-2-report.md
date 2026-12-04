# Batch 2. Preserve work during session handoff

## Changes

- `libs/backend/cli-agent-runtime/src/lib/session-children/session-handoff.service.ts` checks the same predecessor at start and retirement, retries and verifies provisional adoption against live ownership, and keeps the acknowledgement in `closePending` during deferral. The status response includes `retirementDeferred`. Deferral and eventual retirement logs contain IDs and a reason code.
- `session-handoff-ack.store.ts` persists the predecessor runtime and SDK query registration token in new records. The acknowledgement reader still accepts older records.
- `handoff-sdk-work.ts` reads the inventory from the predecessor's SDK registration and renders retry instructions. `session-handoff.port.ts` adds the `live-work` refusal and the optional status field. The existing MCP formatter renders this refusal as a normal tool result.
- `session-spawner.service.ts` and `session-spawner.port.ts` apply the query guard to explicit child-session handoffs, including the child's independently managed retirement. SDK children use query tokens, and provider-native children keep the bound runtime and session ID from the existing live resolver.
- `session-handoff.service.spec.ts`, `session-handoff-ack.service.spec.ts`, `session-spawner.service.spec.ts`, and `session-spawner.succession.spec.ts` cover guarded admission, retries, ownership, status, and the closer boundary.
- The only source and test files changed outside cli-agent-runtime are `libs/backend/agent-sdk/src/lib/helpers/no-activity-watchdog.ts` and `libs/backend/agent-sdk/src/lib/helpers/no-activity-watchdog.spec.ts`.

## Live-work source

- `libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/session-query-executor.service.ts:1692` constructs a watchdog per query and attaches it to that session's registration at line 1722. `libs/backend/agent-sdk/src/lib/helpers/sdk-query-options-builder.ts:2775` installs its hooks. `libs/backend/agent-sdk/src/lib/helpers/stream-transformer.ts:672` feeds it the SDK stream before transformation.
- `libs/backend/agent-sdk/src/lib/helpers/no-activity-watchdog.ts:217` reads active task IDs, starting tool IDs, background launches awaiting task IDs, and wakeups. It uses query-scoped tool and Stop hooks at lines 327–371, plus the SDK background snapshots and task lifecycle events at lines 459–499. Foreground work remains tracked across background-only snapshots. Terminal notifications remove task IDs. Wakeup IDs from the latest Stop snapshot persist across turns until a newer snapshot clears them.
- `libs/backend/cli-agent-runtime/src/lib/session-children/handoff-sdk-work.ts:3` treats a missing query or reader, an ending registration, a stopped or faulted watchdog, and read errors as unknown. The service verifies runtime and query ownership before acting, and uses `endSessionIfTokenMatches` to atomically end the bound SDK query. For other providers it uses the existing live runtime and session ID binding.
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.ts:3131` provides the provisional adoption receipt. Retirement reads current running and starting lane ownership from `listTrackedAgents` at line 2902, and reads live children and held child completions from `SessionChildRegistry.childrenOf` at line 475.

## Tests

Each Jest command used `npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <spec>`, with the project and spec paths below relative to the worktree root. Each output was saved and its tail checked under `.ptah/tmp/`.

| Project | Spec relative to project | Passed | Failed | Log |
| --- | --- | ---: | ---: | --- |
| `libs/backend/cli-agent-runtime` | `src/lib/session-children/session-handoff.service.spec.ts` | 95 | 0 | `sh2-handoff-jest.log` |
| `libs/backend/cli-agent-runtime` | `src/lib/session-children/session-handoff-ack.service.spec.ts` | 18 | 0 | `sh2-ack-jest.log` |
| `libs/backend/cli-agent-runtime` | `src/lib/session-children/session-spawner.service.spec.ts` | 167 | 0 | `sh2-spawner-jest.log` |
| `libs/backend/cli-agent-runtime` | `src/lib/session-children/session-spawner.succession.spec.ts` | 223 | 0 | `sh2-succession-jest.log` |
| `libs/backend/agent-sdk` | `src/lib/helpers/no-activity-watchdog.spec.ts` | 69 | 0 | `sh2-sdk-jest.log` |

The succession suite imports the spawner harness from its spec, so its count includes the tests registered by that import. Jest emitted a Node warning about loading the TypeScript config and completed all five runs.

- `npx tsc --noEmit --project libs/backend/agent-sdk/tsconfig.lib.json` exited 0 with no diagnostics. See `sh2-sdk-tsc.log`.
- `npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.lib.json` exited 0 with no diagnostics. See `sh2-runtime-tsc.log`.
- `npx eslint <all source and spec files listed under Changes>` exited 0 with 0 errors and 13 warnings for file length and existing non-null assertions. The Nx module-boundary rule was skipped because no cached project graph was available. See `sh2-eslint.log`.

## Decisions

- Use the query-owned SDK watchdog and its installed hook and stream feeds. The turn-state registry resets display snapshots as the next turn begins, and subagent records alone miss shell tasks and wakeups. The existing SDK lifecycle dependency carries the read-only accessor, so registration and host wiring continue to use the existing dependency. This is reversible within the affected libraries.
- Reuse the acknowledgement state machine and the existing provisional adoption flow. The service keeps one unref'ed recheck timer for all deferred top-level predecessors, and the child spawner keeps one for its deferred retirements. It logs a deferral when its reason or work IDs change. Both the check interval and the optional status field are reversible.
- Preserve older acknowledgement records. They use their existing tab and SDK binding with a token-checked end when the matching SDK registration is live. New records pin the original query across delayed acknowledgements.

## Follow-ups

- The backend `status()` returns `retirementDeferred`. The current `session:handoffStatus` RPC forwards the `closePending` state and successor ID, so the reason is available in the backend and acknowledgement response. The separate RPC and frontend batch owns forwarding the optional reason to the renderer if needed.
- Verify the slash-command entry path with the separate batch that owns that earlier teardown boundary. The scope of this report is the handoff tool and its retirement paths.
- If the SDK stops publishing terminal evidence or a wakeup remains scheduled, the service keeps the predecessor open with its deferred status. A later snapshot, explicit stop, or task completion can clear that state.

## Extra reads

- `CLAUDE.md`, the task carrier, and the specified ranges of `research-report.md`.
- The handoff acknowledgement store and specs, child spawner and registry, lane adoption implementation, SDK turn-state registry and Stop handler, query executor, stream transformer, and token-checked session control.
- The subagent registry, MCP handoff reply formatter, Electron live runtime resolver registration, and child host and status RPC wiring. The closer spec is in the out-of-scope RPC handlers project. The updated acknowledgement and handoff specs assert that the closer is called only after safe runtime retirement.
- `ptah_search_files` returned zero hits for the hidden task folder, so a native directory listing confirmed the task carrier and available reports. `ptah_inspect` could not read the SDK declaration through the worktree's external `node_modules` link, so native reads checked the installed declarations. `ptah_get_diagnostics` timed out on both requests. The focused TypeScript commands above completed successfully.
