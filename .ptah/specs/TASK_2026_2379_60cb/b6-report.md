# B6 implementation report

## Changed files

- `apps/ptah-electron/src/di/container.smoke.spec.ts`
- `apps/ptah-electron/src/di/expected-resolvable.ts`
- `libs/backend/agent-sdk/src/index.ts`
- `libs/backend/agent-sdk/src/lib/di/register.ts`
- `libs/backend/agent-sdk/src/lib/di/tokens.ts`
- `libs/backend/agent-sdk/src/lib/helpers/next-turn-reminder.queue.spec.ts`
- `libs/backend/agent-sdk/src/lib/helpers/next-turn-reminder.queue.ts`
- `libs/backend/agent-sdk/src/lib/helpers/user-prompt-submit-hook-handler.spec.ts`
- `libs/backend/agent-sdk/src/lib/permission/exit-plan-mode.service.spec.ts`
- `libs/backend/agent-sdk/src/lib/permission/exit-plan-mode.service.ts`
- `libs/backend/agent-sdk/src/lib/sdk-permission-handler.ts`
- `libs/backend/lane-routing/src/lib/route-decide.gate.spec.ts`
- `libs/backend/lane-routing/src/lib/route-decide.service.ts`
- `libs/backend/lane-routing/src/lib/route/route-record.registry.ts`
- `libs/backend/rpc-handlers/src/lib/chat/host-routing/host-routing.coordinator.spec.ts`
- `libs/backend/rpc-handlers/src/lib/chat/host-routing/host-routing.coordinator.ts`
- `libs/backend/rpc-handlers/src/lib/chat/host-routing/routing-reminder.format.spec.ts`
- `libs/backend/rpc-handlers/src/lib/chat/host-routing/routing-reminder.format.ts`
- `libs/backend/task-specs/src/index.ts`
- `libs/backend/task-specs/src/lib/di/register.ts`
- `libs/backend/task-specs/src/lib/di/tokens.ts`
- `libs/backend/task-specs/src/lib/task-writer.service.spec.ts`
- `libs/backend/task-specs/src/lib/task-writer.service.ts`
- `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/protocol-dispatcher.ts`
- `libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/tasks-namespace.builder.spec.ts`
- `libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/tasks-namespace.builder.ts`
- `libs/backend/vscode-lm-tools/src/lib/code-execution/ptah-api-builder.service.ts`
- `libs/backend/agent-sdk/src/lib/helpers/plan-approved-callback-registry.ts`
- `libs/backend/rpc-handlers/src/lib/chat/host-routing/gate01-plan.spec.ts`
- `libs/backend/rpc-handlers/src/lib/chat/host-routing/gate01-plan.ts`
- `libs/backend/rpc-handlers/src/lib/chat/host-routing/gate01.runner.spec.ts`
- `libs/backend/rpc-handlers/src/lib/chat/host-routing/gate01.runner.ts`
- `libs/backend/task-specs/src/lib/task-status-transition.registry.ts`
- `apps/ptah-electron/src/di/host-gate-spawn.spec.ts`
- `libs/backend/agent-sdk/src/lib/helpers/callback-registry.base.ts`
- `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/protocol-dispatcher.spec.ts`
- `.ptah/specs/TASK_2026_2379_60cb/b6-report.md`

## Binding review rows

| Row | Implementation and evidence |
| --- | --- |
| R2-4 | The scheduler keeps one physical invocation slot until its promise settles. The coordinator tracks queued reminders by ticket separately. The scheduler tests “withholds a settled result and an older pending gate during a newer deferred read,” “releases the original result after a deferred invalid or duplicate read,” and “keeps the physical invocation slot across reset until the old gate settles” exercise the race with deferred reads and gates. The reset test that settles the old gate during the new plan read covers the reverse reset ordering. The coordinator deferred T2 read tests exercise both trigger-time pre-flight budget orders. |
| R2-5 | The process-wide mutation queue holds a canonical carrier key from the first content read through commit, with a normalized absolute-path fallback if canonicalization fails. “serializes two host writers through the carrier commit so only one claims the transition” blocks the first write after its pre-write read and proves the second sees the committed status. T2 consumes the returned snapshots. A concurrent external edit between the final read and the write can still be lost. Closing that gap requires filesystem compare-and-swap. |
| R2-6 | The session root and specs directory are canonicalized and compared before canonicalizing any candidate. “rejects %s when the specs base is linked outside the canonical session root” and “rejects %s when the task directory is linked outside the canonical specs base” cover both the trigger file and implementation plan. |
| R2-9 | Path audit found the corrections below. The focused verification sequence includes `cli-engine` and uses its CJS Jest config. |

## Path audit

- Replaced the plan’s `D:\projects\PtahCode\.claude-worktrees\host-routing-hooks` with the assigned `C:\projects\PtahCode\.claude-worktrees\host-routing-hooks`.
- The dispatcher is `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/protocol-dispatcher.ts`, not the `mcp-handlers` path in the handoff. Before this change its update call was at line 3258 and the plan’s 3279 reference was in the list case.
- The task namespace builder and spec are under `libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/`. The spawn resolver spec is under `mcp-core/`.
- The coordinator, register helper and reminder formatter are under `libs/backend/rpc-handlers/src/lib/chat/host-routing/`. Phase 2 calls task-specs registration at line 759 and phase 4 calls host routing registration at line 120 before this batch.
- The current PostToolUse payload already includes `toolUseId`. Gate admission uses session identity and the tool payload, independently of tool use identity. No production child-container creation in `vscode-lm-tools/src` was found.
- Resolved the plan shorthand `coordinator.ts` to `host-routing.coordinator.ts`. The route golden fixture is under `libs/backend/lane-routing/src/lib/pipeline/__fixtures__/`. The other named source, fixture, configuration and specification paths were checked against this worktree.
- A T3 event establishes the session workspace when it is first learned. Later tool events keep that established workspace as the containment base. Relative trigger paths resolve against the tool's reported workspace before containment validation.

## Acceptance criteria and tests

| Criteria | Coverage |
| --- | --- |
| 3.1, 3.16 | "routes T1 through the live session and suppresses the subsequent per-turn roster" asserts gate arguments, the 8000-character cap and live key. "uses fallback phases and rule labels after reporting a gate rejection without plan text" checks fallback phase order and labels. "reports missing labels without dispatching a gate before scope assessment settles" checks the unavailable-label control. The parser tests cover all three input forms, duplicates and fenced content. |
| 3.2 | "emits only committed start transitions with a caller" covers backlog/blocked, same-status, review, done and absent caller. "surfaces TASK_CONFLICT as a retryable coded failure" checks no transition on conflict. The writer interleaving verifies returned snapshots. The dispatcher spec checks caller forwarding. |
| 3.3–3.5 | "filters T3 writes, retries a missing plan and attributes subagent edits to the parent session" checks both carriers, a foreign root, missing plan and invalid writes. Both linked-path controls test canonical containment. |
| 3.6 | "normalizes BOM, line endings and trailing whitespace for deduplication" and "releases the original result after a deferred invalid or duplicate read" cover normalization and in-flight duplicates. T2 and an overlapping T3 edit of the same plan both report duplicate. The failed-revision runner test checks replay after reset. |
| 3.7, 3.18 | "withholds a settled result and an older pending gate during a newer deferred read" verifies that the original result never publishes and the replaced revision never invokes the gate. "discards the older gate ticket when a newer approval starts and keeps the new window until delivery" covers a superseded undelivered reminder. |
| 3.8, 3.9 | "formats the approved plan’s route and keeps all rows that fit" and "clips lane labels and keeps the omitted row count within the reminder budget." The real-queue prompt test checks first main-thread delivery. |
| 3.10 | Queue priority tests exercise both write orders and both alias merge directions. "discards a ranked roster that resolves after a gate route becomes active" covers the coordinator’s post-await guard. |
| 3.11–3.13 | "ignores disabled approvals and releases the hold when a gate returns an empty roster" covers disable and empty output. The gate rejection test checks class-only diagnostics, no reminder and recovery. The approval notification failure test covers approval isolation. The T1 fixture asserts no synchronous gate invocation. The timeout provider test checks fallback without retry. |
| 3.14 | "drops work and reservations when the live session ends mid-gate" exercises teardown during a deferred result. The live-session routing test exercises rekey while awaiting the gate. |
| 3.15 | "spawns from the gate route delivered by the Electron prompt hook and audits a routed start" drives T1 through the real hook queue, then uses the delivered route and phase in the production dispatcher. It asserts a routed audit event, absence of a bypass and route record cleanup. The spawn resolver specs cover validation. |
| 3.17 | "host Gate 0.1 shares budget %i across both passes and defers route publication" counts provider requests across implementation and review on a fresh harness. "spends the host dispatch on a timeout and ranks the review pass without retrying" counts one request. "holds pre-flight during a deferred T2 plan read (already in flight: %s)" exercises both orders with budgets 0 and 1. "defers a pre-flight while a gate invocation or its undrained reminder holds the window" covers the rest of the hold. |
| Finding 29 | The T3 coordinator fixture checks same-task suppression and roster resumption after a task switch while preserving the delivered route. The late-ranked-roster fixture checks that an in-flight roster is cleared by route ID. |

## Focused check results

Each result describes the worktree snapshot used by that invocation.

- `npx jest --config libs/backend/task-specs/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/task-specs/src/lib/task-writer.service.spec.ts` — exit 0, 1 suite and 19 tests passed.
- `npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/chat/host-routing/gate01-plan.spec.ts libs/backend/rpc-handlers/src/lib/chat/host-routing/gate01.runner.spec.ts` — first run exit 1, scheduler suite passed 4 tests and plan suite failed to initialize without reflect metadata. Second run exit 0, 2 suites and 11 tests passed.
- `npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/chat/host-routing/gate01-plan.spec.ts libs/backend/rpc-handlers/src/lib/chat/host-routing/gate01.runner.spec.ts libs/backend/rpc-handlers/src/lib/chat/host-routing/host-routing.coordinator.spec.ts libs/backend/rpc-handlers/src/lib/chat/host-routing/host-routing.multi-turn.spec.ts libs/backend/rpc-handlers/src/lib/chat/host-routing/routing-reminder.format.spec.ts` — first run exit 1, 2 passed and 3 failed to compile, 11 tests passed. Second run exit 1, 4 passed and 1 failed, 73 tests passed and 1 failed because the live key was cleared twice. Corrected and reran in the batch below.
- `npx jest --config libs/backend/agent-sdk/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/agent-sdk/src/lib/helpers/next-turn-reminder.queue.spec.ts libs/backend/agent-sdk/src/lib/permission/exit-plan-mode.service.spec.ts` — exit 1, 1 suite passed and 1 failed, 18 tests passed and 1 failed because the invalid-input warning now omits its input argument. Updated the assertion and reran in the batch below.
- `npx jest --config libs/backend/lane-routing/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/lane-routing/src/lib/route-decide.gate.spec.ts libs/backend/lane-routing/src/lib/route/route-record.registry.spec.ts libs/backend/lane-routing/src/lib/pipeline/route-off-golden.spec.ts` — earlier run exit 0, 3 suites and 119 tests passed. Batch below also includes both host-gate cases.

| Focused check | Result |
| --- | --- |
| `npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/chat/host-routing/gate01-plan.spec.ts libs/backend/rpc-handlers/src/lib/chat/host-routing/gate01.runner.spec.ts libs/backend/rpc-handlers/src/lib/chat/host-routing/host-routing.coordinator.spec.ts libs/backend/rpc-handlers/src/lib/chat/host-routing/host-routing.multi-turn.spec.ts libs/backend/rpc-handlers/src/lib/chat/host-routing/routing-reminder.format.spec.ts` | Exit 0, 5 suites, 74 tests passed. |
| `npx jest --config libs/backend/agent-sdk/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/agent-sdk/src/lib/helpers/next-turn-reminder.queue.spec.ts libs/backend/agent-sdk/src/lib/helpers/user-prompt-submit-hook-handler.spec.ts libs/backend/agent-sdk/src/lib/permission/exit-plan-mode.service.spec.ts` | Exit 0, 3 suites, 50 tests passed. |
| `npx jest --config libs/backend/task-specs/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/task-specs/src/lib/task-writer.service.spec.ts libs/backend/task-specs/src/lib/task-writer.metadata.spec.ts libs/backend/task-specs/src/lib/task-writer.conflict.integration.spec.ts` | Exit 0, 3 suites, 67 tests passed. |
| `npx jest --config libs/backend/lane-routing/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/lane-routing/src/lib/route-decide.gate.spec.ts libs/backend/lane-routing/src/lib/route/route-record.registry.spec.ts libs/backend/lane-routing/src/lib/pipeline/route-off-golden.spec.ts` | Exit 0, 3 suites, 121 tests passed. |
| `npx jest --config libs/backend/vscode-lm-tools/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/tasks-namespace.builder.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/spawn-route-resolver.spec.ts` | Exit 0, 2 suites, 151 tests passed. |
| `npx jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/di/container.smoke.spec.ts` | Exit 1, 70 passed and 2 failed. The fixtures lacked CLI detection and a lane model listing dependency. Added test bindings. |
| `npx jest --config libs/backend/cli-engine/jest.config.cjs --runInBand --coverage=false --runTestsByPath libs/backend/cli-engine/src/lib/container-attention.spec.ts` | Exit 134, Node heap exhaustion before test execution. |

## Heap-adjusted checks

The following commands used `$env:NODE_OPTIONS='--max-old-space-size=4096'`.

- `npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/chat/host-routing/gate01-plan.spec.ts libs/backend/rpc-handlers/src/lib/chat/host-routing/gate01.runner.spec.ts libs/backend/rpc-handlers/src/lib/chat/host-routing/host-routing.coordinator.spec.ts libs/backend/rpc-handlers/src/lib/chat/host-routing/host-routing.multi-turn.spec.ts libs/backend/rpc-handlers/src/lib/chat/host-routing/routing-reminder.format.spec.ts` — exit 1, 2 suites passed and 3 failed to compile, 16 tests passed. Corrected the runner’s widened budget type.
- `npx jest --config libs/backend/agent-sdk/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/agent-sdk/src/lib/helpers/next-turn-reminder.queue.spec.ts libs/backend/agent-sdk/src/lib/helpers/user-prompt-submit-hook-handler.spec.ts libs/backend/agent-sdk/src/lib/permission/exit-plan-mode.service.spec.ts` — exit 0.
- `npx jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/di/container.smoke.spec.ts` — exit 1, suite failed to compile at the runner budget type, 0 tests executed.
- `npx jest --config libs/backend/cli-engine/jest.config.cjs --runInBand --coverage=false --runTestsByPath libs/backend/cli-engine/src/lib/container-attention.spec.ts` — exit 1, suite failed to compile at the runner budget type, 0 tests executed.
- `npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.lib.json` — exit 2, runner budget type errors before the correction.
- `npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.spec.json` — exit 0.
- `npx tsc --noEmit --project libs/backend/agent-sdk/tsconfig.lib.json` — exit 0.
- `npx tsc --noEmit --project libs/backend/agent-sdk/tsconfig.spec.json` — exit 0.
- `npx tsc --noEmit --project libs/backend/task-specs/tsconfig.lib.json` — exit 0.
- `npx tsc --noEmit --project libs/backend/task-specs/tsconfig.spec.json` — exit 0.
- `npx tsc --noEmit --project libs/backend/lane-routing/tsconfig.lib.json` — exit 0.
- `npx tsc --noEmit --project libs/backend/lane-routing/tsconfig.spec.json` — exit 0.
- `npx tsc --noEmit --project libs/backend/vscode-lm-tools/tsconfig.lib.json` — exit 0.
- `npx tsc --noEmit --project libs/backend/vscode-lm-tools/tsconfig.spec.json` — exit 0.

## Continuation verification

All commands in this section used `$env:NODE_OPTIONS='--max-old-space-size=4096'`. Logs are under `.ptah/tmp/`.

On the final B6 snapshot, 22 focused Jest suites passed with 1,018 passing tests and one existing POSIX-only skip on Windows. All 16 project typecheck configurations passed. ESLint exited 0 with 86 warnings and reported that the Nx project graph was unavailable for its module boundary rule.

### First continuation pass

- `npx jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/di/container.smoke.spec.ts apps/ptah-electron/src/di/host-gate-spawn.spec.ts` — exit 0. 2 suites and 73 tests passed.
- `npx ts-node --transpile-only tools/degradation-audit/check-degradation.ts` — exit 1. libs/backend/review-github: 1 FAIL (baseline 0). The sole finding was `libs/backend/review-github/src/lib/github-review-publication.adapter.ts:148 [promise-catch-sentinel]`.
- `npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/chat/host-routing/gate01-plan.spec.ts libs/backend/rpc-handlers/src/lib/chat/host-routing/gate01.runner.spec.ts libs/backend/rpc-handlers/src/lib/chat/host-routing/host-routing.coordinator.spec.ts libs/backend/rpc-handlers/src/lib/chat/host-routing/host-routing.multi-turn.spec.ts libs/backend/rpc-handlers/src/lib/chat/host-routing/routing-reminder.format.spec.ts` — exit 1. FAIL rpc-handlers libs/backend/rpc-handlers/src/lib/chat/host-routing/host-routing.coordinator.spec.ts / Test Suites: 1 failed, 4 passed, 5 total / Tests: 1 failed, 84 passed, 85 total / Snapshots: 0 total. The T3 missing-plan assertion timed out before the filesystem error classification fix.
- `npx jest --config libs/backend/agent-sdk/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/agent-sdk/src/lib/helpers/next-turn-reminder.queue.spec.ts libs/backend/agent-sdk/src/lib/helpers/user-prompt-submit-hook-handler.spec.ts libs/backend/agent-sdk/src/lib/permission/exit-plan-mode.service.spec.ts` — exit 0. Test Suites: 3 passed, 3 total / Tests: 51 passed, 51 total / Snapshots: 0 total.
- `npx jest --config libs/backend/task-specs/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/task-specs/src/lib/task-writer.service.spec.ts libs/backend/task-specs/src/lib/task-writer.metadata.spec.ts libs/backend/task-specs/src/lib/task-writer.conflict.integration.spec.ts` — exit 0. Test Suites: 3 passed, 3 total / Tests: 67 passed, 67 total / Snapshots: 0 total.
- `npx jest --config libs/backend/lane-routing/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/lane-routing/src/lib/route-decide.gate.spec.ts libs/backend/lane-routing/src/lib/route/route-record.registry.spec.ts libs/backend/lane-routing/src/lib/pipeline/route-off-golden.spec.ts` — exit 0. Test Suites: 3 passed, 3 total / Tests: 122 passed, 122 total / Snapshots: 0 total.
- `npx jest --config libs/backend/vscode-lm-tools/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/tasks-namespace.builder.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/spawn-route-resolver.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/protocol-dispatcher.spec.ts` — exit 0. Test Suites: 3 passed, 3 total / Tests: 1 skipped, 611 passed, 612 total / Snapshots: 0 total. The dispatcher suite's existing POSIX-only case was skipped on Windows.
- `npx jest --config libs/backend/cli-engine/jest.config.cjs --runInBand --coverage=false --runTestsByPath libs/backend/cli-engine/src/lib/container-attention.spec.ts` — exit 0. Tests: 3 passed, 3 total / Snapshots: 0 total. One suite passed.
- `npx jest --config libs/backend/platform-cli/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/platform-cli/src/implementations/spawn-routing-compat.spec.ts libs/backend/platform-cli/src/registration.spec.ts` — exit 0. Test Suites: 2 passed, 2 total / Tests: 2 passed, 2 total / Snapshots: 0 total.
- `npx tsc --noEmit --project apps/ptah-electron/tsconfig.app.json` — exit 0.
- `npx tsc --noEmit --project apps/ptah-electron/tsconfig.spec.json` — exit 0.
- `npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.lib.json` — exit 0.
- `npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.spec.json` — exit 0.
- `npx tsc --noEmit --project libs/backend/agent-sdk/tsconfig.lib.json` — exit 0.
- `npx tsc --noEmit --project libs/backend/agent-sdk/tsconfig.spec.json` — exit 0.
- `npx tsc --noEmit --project libs/backend/task-specs/tsconfig.lib.json` — exit 0.
- `npx tsc --noEmit --project libs/backend/task-specs/tsconfig.spec.json` — exit 0.
- `npx tsc --noEmit --project libs/backend/lane-routing/tsconfig.lib.json` — exit 0.
- `npx tsc --noEmit --project libs/backend/lane-routing/tsconfig.spec.json` — exit 0.
- `npx tsc --noEmit --project libs/backend/vscode-lm-tools/tsconfig.lib.json` — exit 0.
- `npx tsc --noEmit --project libs/backend/vscode-lm-tools/tsconfig.spec.json` — exit 0.
- `npx tsc --noEmit --project libs/backend/cli-engine/tsconfig.lib.json` — exit 0.
- `npx tsc --noEmit --project libs/backend/cli-engine/tsconfig.spec.json` — exit 0.
- `npx tsc --noEmit --project libs/backend/platform-cli/tsconfig.lib.json` — exit 0.
- `npx tsc --noEmit --project libs/backend/platform-cli/tsconfig.spec.json` — exit 0.
- `npx eslint apps/ptah-electron/src/di/container.smoke.spec.ts apps/ptah-electron/src/di/expected-resolvable.ts libs/backend/agent-sdk/src/index.ts libs/backend/agent-sdk/src/lib/di/register.ts libs/backend/agent-sdk/src/lib/di/tokens.ts libs/backend/agent-sdk/src/lib/helpers/next-turn-reminder.queue.spec.ts libs/backend/agent-sdk/src/lib/helpers/next-turn-reminder.queue.ts libs/backend/agent-sdk/src/lib/helpers/user-prompt-submit-hook-handler.spec.ts libs/backend/agent-sdk/src/lib/permission/exit-plan-mode.service.spec.ts libs/backend/agent-sdk/src/lib/permission/exit-plan-mode.service.ts libs/backend/agent-sdk/src/lib/sdk-permission-handler.ts libs/backend/lane-routing/src/lib/route-decide.gate.spec.ts libs/backend/lane-routing/src/lib/route-decide.service.ts libs/backend/lane-routing/src/lib/route/route-record.registry.ts libs/backend/rpc-handlers/src/lib/chat/host-routing/host-routing.coordinator.spec.ts libs/backend/rpc-handlers/src/lib/chat/host-routing/host-routing.coordinator.ts libs/backend/rpc-handlers/src/lib/chat/host-routing/routing-reminder.format.spec.ts libs/backend/rpc-handlers/src/lib/chat/host-routing/routing-reminder.format.ts libs/backend/task-specs/src/index.ts libs/backend/task-specs/src/lib/di/register.ts libs/backend/task-specs/src/lib/di/tokens.ts libs/backend/task-specs/src/lib/task-writer.service.spec.ts libs/backend/task-specs/src/lib/task-writer.service.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/protocol-dispatcher.ts libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/tasks-namespace.builder.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/tasks-namespace.builder.ts libs/backend/vscode-lm-tools/src/lib/code-execution/ptah-api-builder.service.ts libs/backend/agent-sdk/src/lib/helpers/plan-approved-callback-registry.ts libs/backend/rpc-handlers/src/lib/chat/host-routing/gate01-plan.spec.ts libs/backend/rpc-handlers/src/lib/chat/host-routing/gate01-plan.ts libs/backend/rpc-handlers/src/lib/chat/host-routing/gate01.runner.spec.ts libs/backend/rpc-handlers/src/lib/chat/host-routing/gate01.runner.ts libs/backend/task-specs/src/lib/task-status-transition.registry.ts apps/ptah-electron/src/di/host-gate-spawn.spec.ts libs/backend/agent-sdk/src/lib/helpers/callback-registry.base.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/protocol-dispatcher.spec.ts` — exit 1. 87 problems (1 error, 86 warnings). ESLint treated a session ID literal at `route-decide.gate.spec.ts:333` as an event name. The fixture now passes a named session key.

### RPC, Electron and audit reruns

- `npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/chat/host-routing/gate01-plan.spec.ts libs/backend/rpc-handlers/src/lib/chat/host-routing/gate01.runner.spec.ts libs/backend/rpc-handlers/src/lib/chat/host-routing/host-routing.coordinator.spec.ts libs/backend/rpc-handlers/src/lib/chat/host-routing/host-routing.multi-turn.spec.ts libs/backend/rpc-handlers/src/lib/chat/host-routing/routing-reminder.format.spec.ts` — exit 0. Test Suites: 5 passed, 5 total / Tests: 89 passed, 89 total / Snapshots: 0 total.
- `npx jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/di/container.smoke.spec.ts apps/ptah-electron/src/di/host-gate-spawn.spec.ts` — exit 0. Test Suites: 2 passed, 2 total / Tests: 73 passed, 73 total / Snapshots: 0 total.
- `npx ts-node --transpile-only tools/degradation-audit/check-degradation.ts` — exit 1. libs/backend/review-github: 1 FAIL (baseline 0). Same sole `review-github` finding.

### Final lint and affected project reruns

- `npx eslint apps/ptah-electron/src/di/container.smoke.spec.ts apps/ptah-electron/src/di/expected-resolvable.ts libs/backend/agent-sdk/src/index.ts libs/backend/agent-sdk/src/lib/di/register.ts libs/backend/agent-sdk/src/lib/di/tokens.ts libs/backend/agent-sdk/src/lib/helpers/next-turn-reminder.queue.spec.ts libs/backend/agent-sdk/src/lib/helpers/next-turn-reminder.queue.ts libs/backend/agent-sdk/src/lib/helpers/user-prompt-submit-hook-handler.spec.ts libs/backend/agent-sdk/src/lib/permission/exit-plan-mode.service.spec.ts libs/backend/agent-sdk/src/lib/permission/exit-plan-mode.service.ts libs/backend/agent-sdk/src/lib/sdk-permission-handler.ts libs/backend/lane-routing/src/lib/route-decide.gate.spec.ts libs/backend/lane-routing/src/lib/route-decide.service.ts libs/backend/lane-routing/src/lib/route/route-record.registry.ts libs/backend/rpc-handlers/src/lib/chat/host-routing/host-routing.coordinator.spec.ts libs/backend/rpc-handlers/src/lib/chat/host-routing/host-routing.coordinator.ts libs/backend/rpc-handlers/src/lib/chat/host-routing/routing-reminder.format.spec.ts libs/backend/rpc-handlers/src/lib/chat/host-routing/routing-reminder.format.ts libs/backend/task-specs/src/index.ts libs/backend/task-specs/src/lib/di/register.ts libs/backend/task-specs/src/lib/di/tokens.ts libs/backend/task-specs/src/lib/task-writer.service.spec.ts libs/backend/task-specs/src/lib/task-writer.service.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/protocol-dispatcher.ts libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/tasks-namespace.builder.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/tasks-namespace.builder.ts libs/backend/vscode-lm-tools/src/lib/code-execution/ptah-api-builder.service.ts libs/backend/agent-sdk/src/lib/helpers/plan-approved-callback-registry.ts libs/backend/rpc-handlers/src/lib/chat/host-routing/gate01-plan.spec.ts libs/backend/rpc-handlers/src/lib/chat/host-routing/gate01-plan.ts libs/backend/rpc-handlers/src/lib/chat/host-routing/gate01.runner.spec.ts libs/backend/rpc-handlers/src/lib/chat/host-routing/gate01.runner.ts libs/backend/task-specs/src/lib/task-status-transition.registry.ts apps/ptah-electron/src/di/host-gate-spawn.spec.ts libs/backend/agent-sdk/src/lib/helpers/callback-registry.base.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/protocol-dispatcher.spec.ts` — exit 0. 86 problems (0 errors, 86 warnings). ESLint skipped `@nx/enforce-module-boundaries` because the project graph cache was unavailable.
- `npx jest --config libs/backend/lane-routing/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/lane-routing/src/lib/route-decide.gate.spec.ts libs/backend/lane-routing/src/lib/route/route-record.registry.spec.ts libs/backend/lane-routing/src/lib/pipeline/route-off-golden.spec.ts` — exit 0. Test Suites: 3 passed, 3 total / Tests: 122 passed, 122 total / Snapshots: 0 total.
- `npx tsc --noEmit --project libs/backend/lane-routing/tsconfig.spec.json` — exit 0.
- `npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.spec.json` — exit 0.

## Open issues

- The repository degradation audit exits 1 because `review-github` has one `[promise-catch-sentinel]` above its baseline of zero. Host routing has zero findings. The coordinator received the site for follow-up outside this lane.
- Carrier commits are serialized within the process. An external process can still edit between the writer's final comparison and filesystem write.
- No dedicated CLI skill was available in the worktree skill catalog. `ptah_inspect` could not decode the UTF-16 redirected Jest failure log, so the relevant range was read with PowerShell.
