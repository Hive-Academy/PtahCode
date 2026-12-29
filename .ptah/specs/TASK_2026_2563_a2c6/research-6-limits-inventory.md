# Research 6: Concurrency, Pool-Size, and Worker-Memory Limits Inventory

Scope: `libs/backend` and `apps/ptah-electron/src` (`*.ts`, excluding `*.spec.ts`). All claims below are `read in code` via `ptah_grep` and `ptah_read_symbol`. Patterns with zero runtime hits: `POOL_SIZE` (not found), `pLimit` (not found), `max-old-space-size` in `libs/backend` (only test fixture data in `lane-env-baseline.fixture.ts:92`).

## Limits inventory

| Constant or call | Value | File:line | What it limits | Kind | Depends on machine? |
| --- | --- | --- | --- | --- | --- |
| `UNSCOPED_MAX_OLD_GENERATION_MB` / `SCOPED_MAX_OLD_GENERATION_MB` | `1792` / `1024` MB | `libs/backend/workspace-intelligence/src/diagnostics/ts-diagnostics-worker.ts:153,176-177` | V8 old-gen heap of Node/CLI TS diagnostics `Worker` | worker thread | no (`const = 1792` / `1024`, passed to `resourceLimits`) |
| `execArgv: ['--max-old-space-size=...']` | `1792` / `1024` MB | `apps/ptah-electron/src/di/ts-diagnostics-worker-composition.ts:169,172` | V8 heap of Electron `ptah-ts-diagnostics` utility process | utility process | no (receives fixed `memoryLimit(lane)` from `ts-diagnostics-worker.ts:398`) |
| `IDLE_TERMINATE_MS` | `60_000` ms | `libs/backend/workspace-intelligence/src/diagnostics/ts-diagnostics-worker.ts:184` | Idle lifetime of TS diagnostics worker before termination | worker thread / utility process | no (`const IDLE_TERMINATE_MS = 60_000`) |
| `POOL_MAX_IDLE` | `4` | `libs/backend/agent-sdk/src/lib/helpers/spawn-worker-pool.ts:39` | Idle spawn-helper worker threads retained in pool | worker thread | no (`export const POOL_MAX_IDLE = 4`) |
| `POOL_IDLE_TTL_MS` | `30_000` ms | `libs/backend/agent-sdk/src/lib/helpers/spawn-worker-pool.ts:42` | Idle lifetime of pooled spawn-helper worker thread | worker thread | no (`export const POOL_IDLE_TTL_MS = 30_000`) |
| `LIVE_WORKER_SOFT_CAP` | `24` | `libs/backend/agent-sdk/src/lib/helpers/spawn-worker-pool.ts:51` | Busy spawn-helper worker count before warning/degradation | worker thread | no (`export const LIVE_WORKER_SOFT_CAP = 24`) |
| `LIVE_WORKER_HARD_CAP` | `64` | `libs/backend/agent-sdk/src/lib/helpers/spawn-worker-pool.ts:60` | Busy spawn-helper workers before refusing pool & spawning inline | worker thread | no (`export const LIVE_WORKER_HARD_CAP = 64`) |
| `DEFAULT_MAX_CONCURRENT` | `3` | `libs/backend/agent-sdk/src/lib/internal-query/internal-query-concurrency-gate.ts:92` | Host-wide concurrent one-shot internal query subprocesses (setting override) | child process | no (`export const DEFAULT_MAX_CONCURRENT = 3`) |
| `DEFAULT_MAX_CONCURRENT_PER_LANE` | `1` | `libs/backend/agent-sdk/src/lib/internal-query/internal-query-concurrency-gate.ts:121` | Concurrent one-shot internal queries per background lane (setting override) | child process | no (`export const DEFAULT_MAX_CONCURRENT_PER_LANE = 1`) |
| `DEFAULT_CONCURRENT_AGENTS` / `MAX_CONCURRENT_AGENTS` | `5` (range `1..100`) | `libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-spawn-environment.service.ts:64-66` | Concurrent CLI agent child processes (setting `agentOrchestration.maxConcurrentAgents`) | child process | no (`Math.max(1, Math.min(100, configured))`) |
| `SESSION_CHILD_MAX_CONCURRENT` | `0` (range `0..50`) | `libs/backend/cli-agent-runtime/src/lib/session-children/session-child-settings.ts:40-45` | Concurrent child agent sessions (`0` = no slot cap; setting `agentSessions.maxConcurrent`) | child process | no (`fallback: 0, min: 0, max: 50`) |
| `SDK_IDLE_RELEASE_MS` / `MIN_SDK_IDLE_RELEASE_MS` | `300_000` ms (floor `10_000`) | `libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager-helpers.ts:80,93` | Idle time before releasing SDK agent child process (setting `sdkIdleReleaseMs`) | child process | no (`Math.max(configured, MIN_SDK_IDLE_RELEASE_MS)` at `agent-spawn-environment.service.ts:415`) |
| `PROVIDER_SESSION_MAX_LIVE` | `3` | `libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-pool.ts:35` | Host-wide live provider-session (`agy`/external) child processes | child process | no (`export const PROVIDER_SESSION_MAX_LIVE = 3`) |
| `PROVIDER_SESSION_IDLE_CLOSE_MS` | `600_000` ms | `libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-pool.ts:37` | Idle time before sweeping and closing a provider-session process | child process | no (`export const PROVIDER_SESSION_IDLE_CLOSE_MS = 10 * 60 * 1000`) |
| `DEFAULT_GIT_MAX_CONCURRENT` / `MIN_GIT_MAX_CONCURRENT` | `4` (min `2`) | `libs/backend/vscode-core/src/utils/exec-git.ts:47,54,436` | Host-wide concurrent `git` child processes (`PTAH_GIT_MAX_CONCURRENT` env override) | child process | no (env integer or `DEFAULT_GIT_MAX_CONCURRENT = 4`, floor `2`) |
| `CLAUDE_IDLE_USAGE_PROBE_TIMEOUT_MS` | `9_000` ms | `libs/backend/agent-sdk/src/lib/helpers/plan-limits/claude-idle-usage-probe.service.ts:32` | Wall-clock timeout on idle Claude usage probe subprocess | child process | no (`export const CLAUDE_IDLE_USAGE_PROBE_TIMEOUT_MS = 9_000`) |
| `AgentSpawnMemoryGate` (`minFreeMemoryGb` + `freemem`) | `3` GB (`0..100`) | `libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-spawn-environment.service.ts:449,467`; `agent-spawn-memory-gate.ts:67` | Queues lane spawn when free RAM below threshold (unless no other lane runs) | child process | yes (`this.freeMemory() >= threshold * 1024 ** 3`, calls `os.freemem()`; threshold fixed at 3 GB) |
| `SessionMemoryAdmission` (`minFreeMemoryGb` + `freemem`) | `3` GB (`0..100`) | `libs/backend/cli-agent-runtime/src/lib/session-children/session-child-settings.ts:103`; `session-memory-admission.ts:51,55` | Queues child session spawn when free RAM below threshold | child process | yes (`this.freeMemory() >= threshold * 1024 ** 3`, defaults to `node:os` `freemem`; threshold fixed at 3 GB) |
| `DecisionGuard` (`LOAD_MEMORY_FACTOR` + `freemem`) | `1.25x` model size | `libs/backend/lane-routing/src/lib/decision-model/decision-guard.ts:59,146,625-626` | Blocks routing to local model when free RAM cannot cover model load | async tasks | yes (`freeBytes >= Math.ceil(tags.size * LOAD_MEMORY_FACTOR)`, reads `node:os` `freemem()`) |
| `EMBED_BATCH_SIZE` | `32` | `libs/backend/memory-curator/src/lib/embedder/embed-batches.ts:13` | Texts per ONNX/transformers.js embedding pipeline call | utility process / worker thread | no (`export const EMBED_BATCH_SIZE = 32`) |
| `WARMUP_IDLE_DELAY_MS` | `3_000` ms | `apps/ptah-electron/src/activation/boot-coordinator.ts:318` | Delay after boot barrier before starting embedder warmup | utility process | no (`const WARMUP_IDLE_DELAY_MS = 3000`) |
| `DEFAULT_IDLE_TTL_MS` | `600_000` ms | `libs/backend/auth-providers/src/lib/auth/curator-proxy-manager.ts:21` | Idle time before stopping local curator translation HTTP proxy | async tasks | no (`const DEFAULT_IDLE_TTL_MS = 10 * 60 * 1000`) |
| `DEFAULT_MAX_CONCURRENT_PRS` | `2` (range `1..8`) | `libs/backend/review-contracts/src/lib/review-config.schema.ts:83-84` | Concurrent PR review runs claimed by `ReviewOrchestratorService` | async tasks | no (`DEFAULT_MAX_CONCURRENT_PRS = 2`, schema `.min(1).max(8)`) |
| `MAX_CONCURRENT_ENRICHMENTS` | `5` | `libs/backend/auth-providers/src/lib/providers/local/ollama-model-discovery.service.ts:133` | Parallel Ollama `/api/show` metadata requests | async tasks | no (`private readonly MAX_CONCURRENT_ENRICHMENTS = 5`) |
| `AgentPackDownloadService.MAX_CONCURRENCY` | `10` | `libs/backend/platform-core/src/agent-pack-download.service.ts:173` | Parallel agent-pack file downloads | async tasks | no (`private static readonly MAX_CONCURRENCY = 10`) |
| `ContentDownloadService.MAX_CONCURRENCY` | `10` | `libs/backend/platform-core/src/content-download.service.ts:91` | Parallel content-manifest file downloads | async tasks | no (`private static readonly MAX_CONCURRENCY = 10`) |
| `MAX_CONCURRENCY` | `10` | `libs/backend/plugin-marketplace/src/lib/install/external-plugin-installer.service.ts:74` | Parallel external plugin blob downloads | async tasks | no (`const MAX_CONCURRENCY = 10`) |
| `PARENT_FILE_CONCURRENCY` | `2` | `libs/backend/agent-sdk/src/lib/session-stats/session-stats-reader.service.ts:63` | Parent session transcript files read concurrently | async tasks | no (`export const PARENT_FILE_CONCURRENCY = 2`) |
| `SUBAGENT_FILE_CONCURRENCY` | `3` | `libs/backend/agent-sdk/src/lib/session-stats/session-stats-reader.service.ts:66` | Subagent transcript files read concurrently via `Semaphore` | async tasks | no (`export const SUBAGENT_FILE_CONCURRENCY = 3`) |
| `EDITOR_PROBE_CONCURRENCY` | `8` | `libs/backend/platform-core/src/utils/editor-launcher-detection.ts:189` | Parallel `fs.stat` probes for editors on `PATH` | async tasks | no (`export const EDITOR_PROBE_CONCURRENCY = 8`) |
| `STAT_CONCURRENCY` | `32` | `libs/backend/rpc-handlers/src/lib/chat/change-set/turn-change-set-recorder.service.ts:62` | Parallel `fs.stat` calls per turn change-set snapshot | async tasks | no (`const STAT_CONCURRENCY = 32`) |
| `WARM_CONCURRENCY` | `4` | `libs/backend/rpc-handlers/src/lib/handlers/session-message-count.ts:37` | Concurrent transcript message-count warm streams | async tasks | no (`const WARM_CONCURRENCY = 4`) |
| `SKILL_PREVIEW_CONCURRENCY` | `4` | `libs/backend/rpc-handlers/src/lib/handlers/setup-rpc.handlers.ts:137` | Concurrent skill preview reads for consent dialog | async tasks | no (`const SKILL_PREVIEW_CONCURRENCY = 4`) |
| `SCAN_CONCURRENCY` | `8` | `libs/backend/task-specs/src/lib/git-task-folder-visibility.service.ts:75` | Concurrent worktree/folder scans for task visibility | async tasks | no (`const SCAN_CONCURRENCY = 8`) |
| `SIBLING_READ_CONCURRENCY` | `8` | `libs/backend/task-specs/src/lib/sibling-task-reader.ts:23` | Concurrent sibling worktree task carrier reads | async tasks | no (`const SIBLING_READ_CONCURRENCY = 8`) |
| `SCAN_CONCURRENCY` | `8` | `libs/backend/task-specs/src/lib/task-scanner.service.ts:85` | Concurrent `.ptah/specs` task folder scans | async tasks | no (`const SCAN_CONCURRENCY = 8`) |
| `STAT_CONCURRENCY` | `32` | `libs/backend/workspace-intelligence/src/file-indexing/folder-index-live-sync.ts:49` | Parallel `fs.stat` calls per live-sync created-path batch | async tasks | no (`const STAT_CONCURRENCY = 32`) |
| `NESTED_REPO_CHECK_CONCURRENCY` | `64` | `libs/backend/workspace-intelligence/src/file-indexing/workspace-indexer.service.ts:839` | Parallel `.git` existence probes during workspace indexing | async tasks | no (`const NESTED_REPO_CHECK_CONCURRENCY = 64`) |
| `REALPATH_CONCURRENCY` | `32` | `libs/backend/workspace-intelligence/src/services/code-symbol-indexer.service.ts:174` | Parallel `realpath` containment checks during code indexing | async tasks | no (`const REALPATH_CONCURRENCY = 32`) |
| `BATCH_SIZE` (with `BATCH_BUDGET_MS = 20`) | `32` | `libs/backend/cron-scheduler/src/lib/catchup-coordinator.ts:148-149` | Cron catchup slot iterations before `setImmediate` yield | async tasks | no (`const BATCH_SIZE = 32`; yields on count or 20 ms wall clock) |
| `HASH_BATCH_SIZE` | `16` | `libs/backend/harness-sync/src/lib/hash/content-hash.ts:76` | Parallel file reads per content-hash batch before yield | async tasks | no (`export const HASH_BATCH_SIZE = 16`) |
| `RETENTION_MEMORY_DELETE_BATCH_SIZE` / `RETENTION_MIN_BATCH_SIZE` | `100` / floor `50` | `libs/backend/memory-curator/src/lib/retention/memory-retention-config.ts:75,83` | SQLite retention delete batch (halves toward 50 if step > `120` ms) | async tasks | no (fixed start `100`/floor `50`; reacts to call latency `RETENTION_SLOW_CALL_MS = 120`, not CPU/RAM) |
| `DISCOVERY_BATCH_SIZE` | `500` | `libs/backend/workspace-intelligence/src/file-indexing/workspace-indexer.service.ts:147` | Paths yielded per batch during workspace file discovery | async tasks | no (`export const DISCOVERY_BATCH_SIZE = 500`) |
| `BATCH_SIZE` | `5` | `libs/backend/workspace-intelligence/src/quality/services/anti-pattern-detection.service.ts:438` | Files analyzed concurrently in `detectPatternsInFilesAsync` | async tasks | no (`const BATCH_SIZE = 5`) |
| `DEFAULT_BATCH_SIZE` | `20` | `libs/backend/workspace-intelligence/src/services/code-symbol-indexer.service.ts:158` | Files indexed per batch in `CodeSymbolIndexer.runIndex` | async tasks | no (`const DEFAULT_BATCH_SIZE = 20`) |
| `ACTIVE_IDLE_MS` / `QUIET_IDLE_MS` | `900_000` / `3_600_000` ms | `libs/backend/usage-analytics/src/lib/usage-reconciliation.service.ts:44-45` | Idle delay between background usage-reconciliation passes | async tasks | no (`15 * 60_000` / `60 * 60_000`) |

Non-resource `IDLE_*_MS` hits also inspected (`read in code`, none machine-aware): prompt-cache idle compaction timers `IDLE_CACHE_TTL_MS = 3_600_000`, `IDLE_FIRE_LATENESS_MS = 60_000`, `IDLE_CLAIM_TIMEOUT_MS = 120_000`, `IDLE_ANCHOR_SKEW_MS = 5_000`, `IDLE_POSTCOMPACT_GRACE_MS = 30_000` (`libs/backend/agent-sdk/src/lib/helpers/compaction/idle/idle-compaction.types.ts:7,9,12-14`, dev env override `dev-overrides.ts:23`); UI prompt auto-timeouts `ASK_USER_QUESTION_IDLE_TIMEOUT_MS = 300_000` (`libs/backend/agent-sdk/src/lib/permission/ask-user-question.service.ts:29`) and `HOST_QUESTION_IDLE_TIMEOUT_MS = 300_000` (`libs/backend/codex-runtime/src/lib/codex-approval-bridge.ts:39`).

## Not limited

Every `new Worker(` and `utilityProcess.fork` call in `libs/backend` and `apps/ptah-electron/src` lacking memory and/or CPU limits (`read in code`):

**No memory limit and no CPU limit:**
- `new Worker(OFF_THREAD_SPAWNER_WORKER_SOURCE, { eval: true })` — `libs/backend/agent-sdk/src/lib/helpers/spawn-worker-pool.ts:180` (no `resourceLimits`, no CPU limit).
- `new Worker(workerPath, { type: 'module' })` — `libs/backend/cli-engine/src/lib/thoth/cli-worker-thread-process.ts:28` (no `resourceLimits`, no CPU limit; spawns CLI `embedder-worker` at `cli-embedder-worker-factory.ts:30` and CLI `integrity-worker` at `cli-integrity-worker-factory.ts:30`).
- `new Worker(workerPath)` — `libs/backend/platform-electron/src/implementations/electron-state-storage-worker-host.ts:193` (no `resourceLimits`, no CPU limit).
- `new Worker(MAIN_LOOP_WATCHDOG_WORKER_SOURCE, { eval: true, workerData: config })` — `libs/backend/vscode-core/src/diagnostics/main-loop-watchdog.ts:325` (no `resourceLimits`, no CPU limit).
- `utilityProcess.fork(workerPath, [], { serviceName })` — `apps/ptah-electron/src/services/platform/electron-utility-worker-process.ts:31` (no `execArgv` memory cap, no CPU/thread limit). Used by all 8 Electron utility-process factories:
  - `ptah-embedder-worker` (`apps/ptah-electron/src/services/platform/electron-embedder-worker-factory.ts:22`)
  - `ptah-integrity-worker` (`apps/ptah-electron/src/services/platform/electron-integrity-worker-factory.ts:26`)
  - `ptah-sqlite-search` (`apps/ptah-electron/src/services/platform/electron-search-worker-factory.ts:29`)
  - `ptah-tree-sitter` (`apps/ptah-electron/src/services/platform/electron-tree-sitter-worker-factory.ts:19`)
  - `ptah-usage-import-worker` (`apps/ptah-electron/src/services/platform/electron-usage-import-worker-factory.ts:23`)
  - `ptah-voice-worker` (`apps/ptah-electron/src/services/platform/electron-voice-worker-factory.ts:22`)
  - `ptah-wal-checkpoint-worker` (`apps/ptah-electron/src/services/platform/electron-wal-checkpoint-worker-factory.ts:22`)
  - `ptah-workspace-watch-host` (`apps/ptah-electron/src/services/platform/electron-workspace-watch-host-factory.ts:62`)

**Memory limit set, but no CPU limit:**
- `new Worker(source, { eval: true, workerData: { tsModulePath }, resourceLimits: { maxOldGenerationSizeMb } })` — `libs/backend/workspace-intelligence/src/diagnostics/ts-diagnostics-worker.ts:150-154` (heap capped at `1792`/`1024` MB, no CPU limit).
- `electron.utilityProcess.fork(file, [tsModulePath], { stdio: ['ignore', 'inherit', 'pipe'], serviceName: 'ptah-ts-diagnostics', execArgv: ['--max-old-space-size=' + memoryLimitMb] })` — `apps/ptah-electron/src/di/ts-diagnostics-worker-composition.ts:169-173` (heap capped at `1792`/`1024` MB, no CPU limit).

## Open questions

- Native/WASM allocations inside `utilityProcess` workers (ONNX Runtime in `ptah-embedder-worker` and `ptah-voice-worker`, `@parcel/watcher` in `ptah-workspace-watch-host`, `web-tree-sitter` in `ptah-tree-sitter`) live mostly outside V8's heap, so `--max-old-space-size` alone would not cap their native RSS (`inferred` from `context.md` measured embedder memory and `read in code`).
- `SESSION_CHILD_MAX_CONCURRENT` defaults to `0` (`session-child-settings.ts:42`), leaving child-session count gated only by `freemem >= 3 GB`; whether any caller enforces an additional cap outside these patterns was not in scope.
