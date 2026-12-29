# Runtime Resource Model Proposal (Phase 3)

Status: Review proposal (no code edits). Extends PR 1 (embedder budget + paced re-embed) and PR 2 (checkpoint file store) in `implementation-plan.md` without modifying them.
Evidence: `[M]` measured, `[C]` read in code, `[D]` documented, `[I]` inferred.
Rule provenance: `[user-requested]`, `[project-rule]`, `[lane-proposed]`.

## 1. Control Table

| Consumer | Control class | Existing lever (`file:line`) | Missing lever |
| --- | --- | --- | --- |
| Electron main & renderer | Full | `EventLoopMonitor` (`libs/backend/vscode-core/src/diagnostics/event-loop-monitor.ts:98`), `ProcessLifecycleRecorder` (`apps/ptah-electron/src/services/diagnostics/process-lifecycle-recorder.ts:124`) `[C]` | Central `app.getAppMetrics()` sampler; finished-lane heap cap `[C]` |
| Embedder worker (`ptah-embedder-worker`, ~0.95–1.3 GB `[M]`) | Full | `DEFAULT_EMBEDDER_IDLE_MS = 30m` & `teardownWorker()` (`libs/backend/memory-curator/src/lib/embedder/embedder-worker-client.ts:61,316`); PR 1 static thread budget `[C]` | Pressure-shortened idle teardown; skip boot warmup (`boot-coordinator.ts:318`) under pressure `[C]` |
| Tree-sitter worker (`ptah-tree-sitter`, 361s CPU `[M]`) | Full | Foreground/background `DeadlineQueue` (`libs/backend/workspace-intelligence/src/ast/worker/tree-sitter-worker.client.ts:53-59,129`) `[C]` | Idle teardown timer (not found in `tree-sitter-worker.client.ts:103-453`); pressure pacing `[C]` |
| TS diagnostics worker (`ptah-ts-diagnostics`, ~2.5 GB PSS `[M]`) | Full | Heap cap `1792`/`1024` MB, `IDLE_TERMINATE_MS = 60s`, per-lane queue (`libs/backend/workspace-intelligence/src/diagnostics/ts-diagnostics-worker.ts:176-198`; `apps/ptah-electron/src/di/ts-diagnostics-worker-composition.ts:169-172`) `[C]` | Pre-spawn memory admission check; pressure-shortened idle TTL `[C]` |
| Other Ptah workers (voice, search, integrity, wal, usage, watcher) | Full | `VoiceWorkerClient` `DEFAULT_IDLE_MS = 5m` (`voice-worker-client.ts:47`); `WalCheckpointWorkerClient` kill-on-timeout (`wal-checkpoint-worker-client.ts:69,160`); shared `ElectronUtilityWorkerProcess` (`electron-utility-worker-process.ts:26-33`) `[C]` | Unified PID/RSS/CPU attribution via `app.getAppMetrics()` `serviceName` `[C]` |
| Background loops (re-embed, indexer, dep-graph, retention, curator, git) | Full | `BackgroundWorkGovernor` (`background-work-governor.ts:68-72,152-168`); `RetentionRunBudget` pacing (`retention-run-budget.ts:97-109`); `DEFAULT_GIT_MAX_CONCURRENT = 4` + `PRIORITY_BELOW_NORMAL` (`exec-git.ts:47,750-762`) `[C]` | Live CPU load, active-lane count & memory-pressure inputs; batch-size/pause pacing `[C]` |
| Finished CLI lane buffers (in-memory) | Full | Per-lane `MAX_BUFFER_SIZE = 1MB`, `MAX_ACCUMULATED_SEGMENTS = 500`, `MAX_ACCUMULATED_STREAM_EVENTS = 50_000`, `COMPLETED_AGENT_TTL = 30m` (`agent-process-manager-helpers.ts:19,54,122,134`; `agent-process-manager.service.ts:4312-4315,5048-5089`) `[C]` | Immediate post-persist compaction of `accumulatedStreamEvents`; host-wide LRU cap across finished lanes `[C]` |
| Provider CLIs (`claude`, `codex`, `agy`/ACP) & child sessions | Count, start time, idle lifetime only | `DEFAULT_CONCURRENT_AGENTS = 5` (`agent-spawn-environment.service.ts:64`); `AgentSpawnMemoryGate` & `SessionMemoryAdmission` (`agent-spawn-memory-gate.ts:65-69`, `session-memory-admission.ts:50-56`); `SDK_IDLE_RELEASE_MS = 5m` (`agent-process-manager-helpers.ts:80`); `PROVIDER_SESSION_MAX_LIVE = 3`, `IDLE_CLOSE_MS = 10m` (`provider-session-pool.ts:35-37`); `killProcessTree` (`process-tree-reaper.ts:94`) `[C]` | Accurate available-RAM signal; dynamic concurrency cap & faster idle release under pressure; per-workspace live rollup `[C]` |
| MCP server subprocesses | Idle lifetime only | `context.md:87` (1 process, 27 MB PSS `[M]`); idle teardown where Ptah spawns stdio servers (`curator-proxy-manager.ts:21` `10m` `[C]`) | Process-tree owner tagging for visibility `[I]` |
| Tools agents run (`jest`, `tsc`, builds; up to 5.6 GB `[M]`) | None directly | Indirectly reaped only when parent CLI exits via `killProcessTree` (`process-tree-reaper.ts:94-179`) or Windows Job object (`cli-adapter.utils.ts:377`) `[C]` | Attribution in visibility summary (separate from Ptah RSS) and reactive host pressure response `[user-requested]` |

## 2. Runtime Resource State Model

### Dependency placement `[project-rule]`
`libs/backend/platform-core` (`scope:shared, type:util`) and `libs/backend/vscode-core` (`scope:extension, type:util`) cannot import `type:feature` libs (`eslint.config.mjs:290-296,399-401` `[C]`). Following `BackgroundWorkGovernor` + `ForegroundActivitySource` (`background-work-governor.ts:80-90`, wired by `libs/backend/agent-sdk/src/lib/di/register.ts:927-928` `[C]`), `RuntimeResourceMonitor` lives in `libs/backend/vscode-core/src/diagnostics/` and defines minimal contributor ports (`SystemMetricsPort`, `ProcessMetricsPort`, `WorkloadCounterPort`). Electron (`apps/ptah-electron`, `scope:electron`), `agent-sdk`, `cli-agent-runtime`, and `rpc-handlers` register contributors at boot (`armDiagnostics`, `arm-diagnostics.ts:86` `[C]`). Zero new libraries, zero `electron` imports in shared libs.

### Minimal typed snapshot (every field feeds D1–D4 or visibility V1)

```ts
export type MemoryPressureLevel = 'normal' | 'elevated' | 'critical' | 'unknown';
export type ResourceOwner = 'ptah' | 'provider-cli' | 'mcp' | 'agent-tool';

export interface WorkspaceWorkload {
  readonly workspaceRoot: string;            // V1
  readonly liveSessions: number;             // V1 (SessionRegistry)
  readonly generatingSessions: number;       // D1, V1 (SessionTurnStateRegistry)
  readonly activeLanes: number;              // D1, D3, V1 (AgentProcessManager + SessionChildRegistry)
  readonly queuedLanes: number;              // D3, V1 (SharedMemoryGate)
  readonly finishedBufferedLanes: number;    // D4, V1 (AgentProcessManager)
}

export interface ProcessUsageEntry {
  readonly pid: number;                      // V1 (dedupe)
  readonly owner: ResourceOwner;             // V1 ("Ptah / provider CLIs / agent tools")
  readonly role: string;                     // D2, D3, V1 (serviceName / cli type / comm)
  readonly workspaceRoot: string | null;     // V1 (null for host-global workers)
  readonly memoryBytes: number;              // V1 (workingSetSize or PSS)
  readonly cpuPercent: number | null;        // V1 (null when unavailable)
  readonly idleSinceMs: number | null;       // D2, D3 (embedder / idle CLIs)
}

export interface RuntimeResourceSnapshot {
  readonly sampledAtMs: number;              // D3 staleness guard (>15s fallback)
  readonly logicalCpus: number;              // D1, D3 (os.availableParallelism())
  readonly totalMemBytes: number;            // D1, D2, D3 (ratio thresholds)
  readonly availMemBytes: number;            // D1, D2, D3, V1 (available RAM, not MemFree)
  readonly memPressure: MemoryPressureLevel; // D1, D2, D3, D4, V1
  readonly loadAvg1m: number | null;         // D1 (null on win32 where os.loadavg() is [0,0,0])
  readonly eventLoopState: BackgroundWorkState; // D1 (existing BackgroundWorkGovernor.state)
  readonly workspaces: readonly WorkspaceWorkload[]; // D1, D3, D4, V1
  readonly processes: readonly ProcessUsageEntry[];  // D2, D3, V1 (extended with child tools only on demand)
}
```

### Field sources, sampling cost, and host matrix

| Field | Electron (Linux / macOS / Windows) | CLI & VS Code hosts | Sampling interval & cost |
| --- | --- | --- | --- |
| `logicalCpus`, `totalMemBytes`, `loadAvg1m` | `os.availableParallelism()`, `os.totalmem()` (cached once); `os.loadavg()[0]` (`null` on `win32`) `[D]` | Same (`node:os`) `[D]` | 5 s tick; <0.05 ms `[I]` |
| `availMemBytes` | `process.getSystemMemoryInfo()` (`node_modules/electron/electron.d.ts:23996-24034` `[C]`): Linux `available * 1024` (`/proc/meminfo` `MemAvailable`); Win `free * 1024` (`GlobalMemoryStatusEx.ullAvailPhys`); macOS `(free + purgeable) * 1024` (conservative; see Open questions) | Linux: parse `MemAvailable` from `/proc/meminfo` (fallback `os.freemem()`); Win: `os.freemem()`; macOS: `os.freemem()` (conservative floor) | 5 s tick; ~0.1 ms in-process `[I]` |
| `memPressure` | Linux: `/proc/pressure/memory` PSI (`some`/`full` `avg10`, verified present on host `[M]`) + `availMemBytes` ratio; Win/macOS: derived from `availMemBytes / totalMemBytes` + `swapFree` (Electron 44 exposes no OS pressure event — grep `electron.d.ts` = 0 hits `[C]`) | Same Linux PSI + ratio fallback (`'unknown'` if unreadable) | 5 s tick; ~0.1 ms `[I]` |
| `workspaces` & `idleSinceMs` | In-memory counters from `SessionRegistry` (`session-registry.service.ts:77-99`), `SessionTurnStateRegistry` (`session-turn-state.registry.ts:334`), `AgentProcessManager`, `SessionChildRegistry`, `ProviderSessionPool` `[C]` | Same registries (VS Code / CLI omit unavailable subsystems) | 5 s tick; O(live records), <0.1 ms `[I]` |
| `processes` (Ptah own) | Single central caller of `app.getAppMetrics()` (`electron.d.ts:1161-1166,11403-11440` `[C]`) mapping `serviceName` (`ptah-embedder-worker`, `ptah-tree-sitter`, `ptah-ts-diagnostics`, etc.) -> `workingSetSize` & `cpu.percentCPUUsage` | `process.memoryUsage().rss` for self (no Chromium utility metrics in CLI/VS Code) | 5 s tick (`unref()`-ed); ~0.5–1.5 ms, 0 subprocesses `[I]` |
| `processes` (CLIs, MCP, agent tools) | Background tick tracks known root PIDs (`TrackedAgent.sdkHandle.getPid()` `cli-adapter.interface.ts:401`, `ProviderSessionPidLedger` `provider-session-pid-ledger.ts:26` `[C]`) with no shell-out. Per-PID RSS/PSS & descendant tool attribution runs **only on demand** while visibility UI is open (Linux `/proc/<pid>/smaps_rollup` + PPID walk; macOS/Win single bounded `ps`/CIM query, 15 s TTL) | CLI/VS Code: root PID counts only (on-demand Linux `/proc` walk if requested) | Background: 0 ms. UI open: every 15 s `[lane-proposed]` |

**Audit of `os.freemem()` in existing gates `[M][C]`:** `AgentSpawnEnvironment.freeMemory()` (`agent-spawn-environment.service.ts:467`), `SessionMemoryAdmission` (`session-memory-admission.ts:1,51`), and `DecisionGuard` (`decision-guard.ts:146,625`) all call `os.freemem()`. Measured on this Linux host under Node `v26.15.0`: `os.freemem()` = 17.62 GiB (`18,784,636,928` B) == `/proc/meminfo` `MemAvailable` (`delta = 0`), while `MemFree` = 3.89 GiB (`[M]`). Newer libuv reads `MemAvailable` on Linux, but older Node/VS Code hosts fall back to `MemFree` and macOS `os.freemem()` excludes reclaimable cache/purgeable pages `[D]`. Routing all gates through `RuntimeResourceMonitor.readAvailableMemoryBytes()` unifies behavior across OSes and Electron/CLI/VS Code hosts.

## 3. Adaptive Decisions Fed by the Snapshot

**Hard invariant `[user-requested][project-rule]`:** Interactive user turns (`SessionLifecycleManager`, `ProviderSessionPool` interactive send) are **never** blocked, throttled, or killed by any rule below.

### D1. Thread budget & pacing of background work `[user-requested][lane-proposed]`
- **Rule:** Keep PR 1's static ONNX cap `clamp(floor(logicalCpus/4), 1, 4)` at worker spawn. Extend `BackgroundWorkGovernor` with derived `paceMode: 'normal' | 'paced' | 'paused'`:
  - `paced` when `eventLoopState !== 'clear'` OR `activeLanes >= max(2, floor(logicalCpus / 8))` OR (`loadAvg1m !== null && loadAvg1m > 0.75 * logicalCpus`) OR `memPressure === 'elevated'`. Adopters (`memory-reembed`, `code-symbol-indexer`, `dependency-graph`, `memory-retention`) run 1 small unit per `10 s` and release DB leases between units (`code-symbol-indexer` scales `DEFAULT_BATCH_SIZE` 20 -> 5, `code-symbol-indexer.service.ts:158` `[C]`).
  - `paused` when `memPressure === 'critical'` (`availMemBytes < max(2 GiB, 0.10 * totalMemBytes)` or Linux PSI `full avg10 >= 10`): background indexing/re-embed pauses and re-checks every `30 s` rather than timing out into an unpaced burst.
- **Hysteresis:** Enter `paced` immediately on `generatingSessions > 0`/`lagging` or after 2 consecutive 5 s ticks (10 s) on load/pressure; exit `paced` after 3 clear ticks (15 s) with `loadAvg1m < 0.55 * logicalCpus`. Enter `critical` after 2 ticks (10 s); exit when `availMemBytes > max(3 GiB, 0.15 * totalMemBytes)` and PSI `full avg10 < 2` for 4 ticks (20 s).
- **Failure mode:** Unreadable OS metrics fail open to PR 1's static cap + existing foreground/lag governor; critical pause logs once per episode so stalls are visible.

### D2. Idle teardown of the 1 GB embedder (and tree-sitter worker) under memory pressure `[user-requested][lane-proposed]`
- **Rule:** `EmbedderWorkerClient` keeps `DEFAULT_EMBEDDER_IDLE_MS = 30m` (`embedder-worker-client.ts:61` `[C]`) during `normal`. Under `elevated` (`availMemBytes < max(4 GiB, 0.15 * totalMemBytes)` or PSI `some avg10 >= 10`), arm a `120 s` idle timer; under `critical`, call existing `teardownWorker()` (`embedder-worker-client.ts:316-332` `[C]`) `15 s` after `pending.size === 0`. Add the same pattern to `TreeSitterWorkerClient` (`tree-sitter-worker.client.ts:103` `[C]`): `5m` normal / `30 s` pressure idle teardown when `!inFlight && queue.size === 0`. Skip `BootCoordinator`'s eager warmup (`boot-coordinator.ts:318` `[C]`) when `memPressure !== 'normal'`.
- **Hysteresis:** Require 2 consecutive elevated/critical ticks (10 s) before shortening timers, plus a `120 s` post-respawn cooldown so active user searches do not thrash spawn/teardown.
- **Failure mode:** Next user search pays one cold worker reload (~2–5 s `[I]`) or falls back to BM25 (`embedder-worker-client.ts:17-18` `[C]`); never aborts an in-flight request.

### D3. Start admission for CLI lanes, child sessions, and TS diagnostics `[user-requested][project-rule][lane-proposed]`
- **Rule:**
  - `AgentSpawnMemoryGate` & `SessionMemoryAdmission` read `snapshot.availMemBytes` instead of `os.freemem()`. Under `elevated`, cap new concurrent lanes at `max(1, min(configured, floor(logicalCpus / 6)))`; under `critical`, hold new spawns unless `!otherActiveLanes` (preserving `agent-spawn-memory-gate.ts:68` `[C]`). Under `elevated`/`critical`, shorten idle release of already-finished provider CLIs (`SDK_IDLE_RELEASE_MS = 5m`, `agent-process-manager-helpers.ts:80`; `PROVIDER_SESSION_IDLE_CLOSE_MS = 10m`, `provider-session-pool.ts:37` `[C]`) to `60 s` (never releasing `running` or `isRootBusy()`).
  - `TsDiagnosticsWorker.run()` (`ts-diagnostics-worker.ts:245` `[C]`): before spawning a new worker, require `availMemBytes >= (lane === 'unscoped' ? 3.5 GiB : 2.0 GiB)`; otherwise join the existing lane queue (`:198,265`) and reject after `30 s` with actionable guidance ("retry with `files`"). Shorten `IDLE_TERMINATE_MS` (`:184`) from `60 s` to `15 s` under pressure.
- **Hysteresis:** Admission reads `min(last 2 samples)` on entry and requires 2 ticks above `threshold + 512 MiB` before releasing queued tickets, combined with `SharedMemoryGate`'s 1-at-a-time release (`shared-memory-gate.ts:68-80` `[C]`) to prevent spawn stampedes.
- **Failure mode:** Stale snapshot (> 15 s) falls back to direct `readAvailableMemoryBytes()`. Queue timeouts return a clear refusal error without disturbing active sessions or lanes.

### D4. Caps on in-memory buffers of finished lanes `[user-requested][lane-proposed]`
- **Rule:** After a lane reaches terminal state, `GRACEFUL_EXIT_DELAY_MS` (3 s, `agent-process-manager-helpers.ts:119` `[C]`) elapses, and PR 2's exit checkpoint is persisted, drop `accumulatedStreamEvents` (currently up to 55,000 objects for 30 min, `agent-process-manager-helpers.ts:54,134,150` `[C]`), trim `stdoutBuffer`/`stderrBuffer` to `MAX_STDOUT_PERSISTENCE_SIZE` (100 KB, `:153`), and keep `toolCallSummary`, `outcomeUsage`, and <= 100 tail `accumulatedSegments`. Enforce a host-wide finished-lane buffer LRU cap of `20` lanes (`5` under `elevated`/`critical`); evicted lanes still serve `ptah_agent_read` from PR 2's `<userData>/agent-output/<id>.json` file.
- **Hysteresis:** Never compact a `running`/`starting` lane or one with `holdsQueuedWork` (`agent-process-manager.service.ts:5057` `[C]`). Pressure-triggered LRU shrink waits 2 pressure ticks (10 s) and restores after 3 clear ticks (15 s).
- **Failure mode:** Missing/unreadable checkpoint file falls back to the retained metadata + truncated summary notice rather than failing `ptah_agent_read`.

## 4. User Visibility Surface

Reuse the existing **Thoth -> Memory Health & Diagnostics** pane (`libs/frontend/memory-curator-ui/src/lib/components/memory-health-pane.component.ts:42-45`, `memory-diagnostics-accordion.component.ts:211-213` `[C]`) by adding one read-only **Runtime resources** block alongside `ptah-db-health-panel` and `ptah-storage-health-panel`.
When opened, it calls one on-demand RPC (`diagnostics:getRuntimeResources`) returning machine headroom (`availMemBytes`, `memPressure`, `loadAvg1m`) plus a table of **Ptah / Provider CLIs / Agent tools** (process count, RAM, CPU) grouped by open workspace.
No background polling runs for external child tools while the pane is closed (`0 ms` idle cost).
When `memPressure` enters `elevated`/`critical` and triggers throttling or teardown, emit one coalesced notice to the existing `BackOfficeActivityService` (`libs/frontend/core/src/lib/services/back-office-activity.service.ts:106` `[C]`) linking to that diagnostics view.

## 5. Rejected Alternatives and Incremental PR Split

**Rejected alternatives:**
1. *General resource-scheduler / policy framework:* Duplicates `BackgroundWorkGovernor` and `SharedMemoryGate`, adds indirection across libraries, and violates the minimal-architecture goal.
2. *OS cgroups / Windows Job Object hard memory limits on provider CLIs or agent tools:* Would OOM-kill user-requested builds, test suites, or provider CLIs mid-turn, violating the interactive-turn invariant `[user-requested]`.
3. *Periodic shell-outs (`ps`, `vm_stat`, `wmic`) on the 5 s loop:* Fork overhead and stdout parsing risk main-loop stalls (`EventLoopMonitor`), defeating the responsiveness goal.
4. *Live ONNX thread-count resizing:* `onnxruntime-node` fixes intra-op thread count at session creation; PR 1's static cap + D2 idle teardown achieves the same bound with no runtime rebuild complexity.

**Incremental PR split (Phase 3):**
- **PR 3a — `RuntimeResourceMonitor` + `readAvailableMemoryBytes()` (`vscode-core`, Electron/CLI wiring, existing memory gates):** Adds snapshot sampler + replaces raw `os.freemem()` in `AgentSpawnMemoryGate`, `SessionMemoryAdmission`, `DecisionGuard`. *Proves effect:* `availMemBytes` matches `/proc/meminfo` `MemAvailable` on Linux and `free+purgeable` on macOS; 5 s tick adds < 2 ms CPU and 0 ms `EventLoopMonitor` p99 delta.
- **PR 3b — Finished-lane buffer compaction & host LRU cap (`cli-agent-runtime`):** Drops `accumulatedStreamEvents` post-persist and enforces finished-lane LRU cap with PR 2 file fallback. *Proves effect:* measure `process.memoryUsage().heapUsed` in Electron main before/after 20 finished multi-tool lanes.
- **PR 3c — Pressure-aware idle teardown for Embedder, Tree-Sitter & idle Provider CLIs (`memory-curator`, `workspace-intelligence`, `cli-agent-runtime`, `rpc-handlers`):** Shortens idle TTLs under `elevated`/`critical` pressure and adds idle teardown to `TreeSitterWorkerClient`. *Proves effect:* under `PTAH_VERIFY_FAKE_FREE_GB=1.5`, embedder + tree-sitter + idle CLI RSS drops by >= 1 GB within 120 s with 0 aborted active turns.
- **PR 3d — Live `paceMode` in `BackgroundWorkGovernor` + `TsDiagnosticsWorker` admission (`vscode-core`, `memory-curator`, `workspace-intelligence`):** Feeds load/lanes/pressure into pacing and adds pre-spawn memory guard to TS diagnostics. *Proves effect:* concurrent 4 active lanes + re-embed + unscoped diagnostics stays OOM-free, `EventLoopMonitor` p99 < 100 ms, and re-embed advances monotonically.
- **PR 3e — On-demand Runtime Resources diagnostics section (`rpc-handlers`, `shared`, `memory-curator-ui`):** Adds `diagnostics:getRuntimeResources` RPC and per-workspace Ptah / provider CLI / agent tool summary in Thoth Diagnostics. *Proves effect:* 0 ms polling cost when closed; when open, attributes >= 95 % of Electron process-tree PSS vs `smaps_rollup` on Linux.

## Recommendations

1. **Ship PR 3a (`RuntimeResourceMonitor` + `readAvailableMemoryBytes`) first** — *Evidence:* all 3 existing memory gates call `os.freemem()` (`agent-spawn-environment.service.ts:467`, `session-memory-admission.ts:51`, `decision-guard.ts:146` `[C]`) and `app.getAppMetrics()` is unused (`0` repo hits `[C]`). *Expected effect:* single low-cost (< 2 ms / 5 s) source of truth for machine + workspace + process state. *Risk:* low; fail-open fallback keeps current behavior if a metric source throws.
2. **Ship PR 3b (finished-lane compaction) and PR 3c (pressure idle teardown) next** — *Evidence:* embedder holds 0.95–1.3 GB for 30 m (`context.md:25` `[M]`, `embedder-worker-client.ts:61` `[C]`), idle `claude` children hold 781 MB (`context.md:84` `[M]`), tree-sitter has no idle timer (`tree-sitter-worker.client.ts:103` `[C]`), finished lanes retain 50k stream events for 30 m (`agent-process-manager-helpers.ts:54,134` `[C]`). *Expected effect:* reclaims 1.5–2.5 GB under pressure without touching active turns `[I]`. *Risk:* low; cold embedder respawn adds ~2–5 s on next search.
3. **Ship PR 3d (live pacing + TS diagnostics admission)** — *Evidence:* TS diagnostics hit 2.5 GB PSS with no start admission (`implementation-plan.md:97` `[M]`, `ts-diagnostics-worker.ts:245` `[C]`), and governor ignores CPU load/RAM (`background-work-governor.ts:24-33` `[C]`). *Expected effect:* prevents multi-lane OOM spikes and keeps UI responsive under load. *Risk:* medium; mis-tuned thresholds could delay unscoped TS checks (mitigated by 30 s queue + clear scoped-files hint).
4. **Ship PR 3e (on-demand visibility in Thoth Diagnostics)** — *Evidence:* `MemoryHealthPaneComponent` already hosts DB/storage health (`memory-diagnostics-accordion.component.ts:211-213` `[C]`) and users cannot currently separate Ptah vs provider CLI vs tool RAM (`context.md:76-88` `[M]`). *Expected effect:* clear owner attribution by workspace with 0 background overhead. *Risk:* low; non-Linux child-tool attribution needs platform check.

## Open questions

1. **macOS `availMemBytes` formula:** In Electron `process.getSystemMemoryInfo()`, should macOS use conservative `free + purgeable` or include a fraction of `fileBacked` (`electron.d.ts:24015-24025`)? Needs one macOS measurement comparing against Activity Monitor "Memory Pressure".
2. **External child-tool attribution on Windows/macOS:** When the Thoth Diagnostics panel is open, is a 15 s bounded `ps -o pid,ppid,rss,pcpu,comm` (macOS) / PowerShell CIM query (Windows) acceptable, or should v1 show full child-tool RSS on Linux only and root-process counts on macOS/Windows?
3. **Battery / thermal pacing:** `ElectronPowerMonitor.isOnBattery()` already exists (`apps/ptah-electron/src/services/platform/electron-power-monitor.ts:48-50` `[C]`). Should D1 treat `onBattery === true` as an automatic `paced` input in PR 3d, or keep battery pacing in its own follow-up as listed in `implementation-plan.md:99`?
4. **Renderer visibility placement:** Should the Runtime Resources summary live strictly inside Thoth -> Health/Diagnostics (`memory-health-pane.component.ts`), or also expose a one-line link from Settings -> Advanced?
