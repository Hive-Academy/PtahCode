# PR 4 coordinator, registration and host integration

Implemented the local coordinator and both status projections. No changes to retrieval, workers or MemoryStore. Used the worktree typescript-advanced-types skill.

## Changed files

- `libs/backend/memory-curator/src/lib/reembed-coordinator.ts`
- `libs/backend/memory-curator/src/lib/reembed-coordinator.spec.ts`
- `libs/backend/memory-curator/src/lib/di/register.ts`
- `libs/backend/memory-curator/src/lib/di/register.spec.ts`
- `libs/backend/memory-curator/src/lib/di/tokens.ts`
- `libs/backend/memory-curator/src/lib/retention/memory-bot-retention.participant.spec.ts`
- `libs/backend/memory-curator/src/index.ts`
- `libs/backend/thoth-runtime/src/lib/boot-thoth-runtime.ts`
- `libs/backend/thoth-runtime/src/lib/diagnostics.ts`
- `libs/backend/thoth-runtime/src/lib/reembed-bridge.spec.ts`
- `libs/backend/cli-engine/src/lib/bootstrap/wire-thoth-push-bridges.ts`
- `libs/backend/thoth-runtime/src/lib/diagnostics.spec.ts`

## Contracts and decisions

- The barrel exports ReembedCoordinator. MEMORY_TOKENS.REEMBED_COORDINATOR uses Symbol.for('PtahReembedCoordinator'). The two string tokens memory.reembedCoordinator and memory.codeQueryResolver alias that singleton. The dependency graph resolves both stores and EmbedderStatusService together. The coordinator imports only their types.
- start() installs one recovery subscription and schedules background discovery. It skips closed, query-only, read-only and unavailable-worker connections. Shared runtime starts it after openAndMigrate with a factory present. The newest workspace owns abort and teardown. Electron registers the factory in phase 2. Hosts without it keep the status bridge.
- ensure('memory','manual') coalesces and waits for committed memory publication. retry() emits preparing synchronously. snapshot() and on('change', listener) expose immutable per-index counts. A new job following ready advances generation. The status service already throttles intermediate broadcasts. query(scope,'code',text,deadlineMs?) pins and checks the local route around query inference. Scope filtering stays with the caller.
- One scheduled continuation handles pages, governor deferrals and idle discovery. The coordinator renews a 120 s lease before each page and discards stale publications. Recovery uses the persisted job stage and cursor. A missing vector or unreferenced code key goes back through dirty processing before ready. A manual rebuild can run independently of startup. Automatic work observes the same combined pause settings as Electron warmup.
- The retention failure was a fixture gap. MemoryStore intentionally rejects an available-vec manual rebuild without a coordinator. The production RPC awaits it. The old fixture omitted the seventh argument and synchronously tried to release an embedder that had never started, leaving the rejection unobserved. The updated tests await actual parked inference, race a purge, and check the replacement row's own vector. The partial SQLite harness adds migrations 13, 77 and 98 and migration bookkeeping for these cases.
- Both bridges use projectEmbedderStatus. The parent expanded scope to include diagnostics.spec.ts. The Electron warmup catch in apps/ptah-electron/src/activation/wire-runtime.ts (runEmbedderWarmup, lines 914–918) already logs the original exception message locally. That path calls the local worker without provider credentials. It does not explicitly redact arbitrary error text, so this is not a guarantee about third-party messages. The new coordinator logs only recognized causes, stage, index kind and reason. Neither bridge forwards arbitrary error text. RPC retry logging is generic.

## Checks

All checks ran serially. Jest used a disposable HOME. No build, Nx, verify wrapper or git operations.

- Passed 74 tests across 4 suites with `npx jest --config libs/backend/memory-curator/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/memory-curator/src/lib/reembed-coordinator.spec.ts libs/backend/memory-curator/src/lib/di/register.spec.ts libs/backend/memory-curator/src/lib/retention/memory-bot-retention.participant.spec.ts libs/backend/memory-curator/src/lib/embedder/embedder-status.service.spec.ts`. Includes restart after durable transitions, duplicate startup, empty indexes, stale and missing work, dirty writes, contention and expiry, governor timeout, abort, query-only mode, offline recovery, retry, registration, status and retention.
- Passed 41 tests across 3 suites with `npx jest --config libs/backend/thoth-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/thoth-runtime/src/lib/reembed-bridge.spec.ts libs/backend/thoth-runtime/src/lib/boot-thoth-runtime.spec.ts libs/backend/thoth-runtime/src/lib/diagnostics.spec.ts`. Includes duplicate boots, stale disposal, abort, migration failure, absent factory and projected status.
- Passed `npx tsc --noEmit --project libs/backend/cli-engine/tsconfig.lib.json`.
- Passed `npx tsc --noEmit --project libs/backend/thoth-runtime/tsconfig.lib.json`.
- Passed `npx eslint` on all 12 TypeScript files above.
- ptah_get_diagnostics exceeded its 1024 MB cap for all 12 files together. Retrying on the seven memory-curator files returned zero errors or warnings. The host checks above passed.
- Standalone `npx tsc --noEmit --project libs/backend/memory-curator/tsconfig.lib.json` — coordinator runs it, per concurrent search-lane instructions.

## Deviations and remaining evidence

- PR 4 uses the fixed local space. Hosted selection and consent changes belong to PR 5. Search cache keys are in the other lane's write set. The parent relayed the generation and sequence requirement to that lane.
- Ready-state discovery polls every 30 seconds because source writers enqueue dirty rows without a notification hook. Preflight reserves database backup size, WAL headroom, 320 MiB of weights and estimated destination space. It samples free space and WAL growth during work and defers on consecutive high and increasing WAL readings above 512 MiB. These are reversible estimates, not measurements from a production profile.
- Restart tests replace the coordinator over the same migrated SQLite database at durable transitions. No process kill, large pre-upgrade copy, retirement timing, low-disk simulation, packaged Electron smoke test or UI verification was run in this lane. The worker warmup API takes no signal. Disposal cancels page inference and fences warmup completion, while worker shutdown remains host-owned.
