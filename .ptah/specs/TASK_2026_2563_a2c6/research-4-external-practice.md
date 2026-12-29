# Research 4: External practice for background local inference and indexing

Evidence tags: `documented`, `read in code`, `inferred`, `not found`. Numbers below are from the cited page or code. Formula results are `inferred`.
Installed packages read from the linked dependency tree: `@huggingface/transformers` 3.8.1, `onnxruntime-node` 1.24.3. `read in code`.

## 1. ONNX Runtime threads, affinity, spinning, hybrid CPUs, arena

- Default `intra_op_num_threads` is 0, which means one intra-op thread per physical core. Example in the docs: 6 cores with 12 logical processors uses 6 intra-op threads. Default execution mode is sequential. `documented` https://onnxruntime.ai/docs/performance/tune-performance/threading.html
- Python API: `intra_op_num_threads` and `inter_op_num_threads` default to 0 so the runtime chooses; `enable_cpu_mem_arena` and `enable_mem_pattern` default to true. `documented` https://onnxruntime.ai/docs/api/python/api_summary.html
- Leaving the thread count at the default also enables affinity. The main thread starts on the first core and is not affinitized. Extra threads are created per additional physical core and affinitized to that core (1 or 2 logical processors). An explicit thread count creates no affinity. The docs say it is normally best not to set affinity and to let the OS assign threads for performance and power. `documented` https://onnxruntime.ai/docs/performance/tune-performance/threading.html
- Since 1.14 the pool can use physical cores across NUMA nodes: one extra thread per physical core except the first. `documented` same URL.
- Inter-op pool exists only in parallel mode, and its default is also one thread per physical core. `documented` same URL.
- Spinning: public threading docs say the default is enabled (1). Spinning is faster and uses more CPU and power. Disable with `session.intra_op.allow_spinning` and `session.inter_op.allow_spinning` set to `"0"`. `documented` same URL.
- The 1.24.3 config header says the spinning default is `"0"` when ORT is built with `ORT_CLIENT_PACKAGE_BUILD`, and `"1"` otherwise. Whether the published Node binary uses that build flag: `not found`. `read in code` https://raw.githubusercontent.com/microsoft/onnxruntime/v1.24.3/include/onnxruntime/core/session/onnxruntime_session_options_config_keys.h
- Current public docs also describe `session.intra_op.spin_duration_us` (0 disables spinning) and `session.intra_op.spin_backoff_max` (power of two, default 1). Backoff lowers CPU and power, and the docs call that useful on hybrid P-core/E-core and mobile CPUs. Their benchmarks found `spin_duration_us=1000` with `spin_backoff_max=8` the most consistent. `documented` https://onnxruntime.ai/docs/performance/tune-performance/threading.html
- Those two spin keys are absent from the 1.24.3 header and present on current `main`. Treat them as unavailable on 1.24.3 unless a runtime check shows otherwise. `read in code` 1.24.3 header above; `read in code` https://raw.githubusercontent.com/microsoft/onnxruntime/main/include/onnxruntime/core/session/onnxruntime_session_options_config_keys.h
- Hybrid CPUs: the public threading page does not say the default physical-core count drops E-cores. `not found` on that page. Windows 1.24.3 source is different: on an Intel hybrid CPU it sets the default intra-op count from cores that have last-level cache, excluding cores that have L2 and no LLC. Comment in that file: spreading work onto slower cores lets the slowest core drag the run. Non-hybrid Intel uses the physical-core count. Other Windows CPUs use cores with LLC. `read in code` https://raw.githubusercontent.com/microsoft/onnxruntime/v1.24.3/onnxruntime/core/platform/windows/env.cc and https://raw.githubusercontent.com/microsoft/onnxruntime/v1.24.3/onnxruntime/core/platform/windows/hardware_core_enumerator.cc
- POSIX 1.24.3: physical cores come from cpuinfo when that path is compiled in, except Apple, Android, wasm, and AIX, where cpuinfo is not used. Fallback is `max(1, hardware_concurrency()/2)`. Default affinities come from each cpuinfo core's processor list. Affinity is not applied on Apple. `read in code` https://raw.githubusercontent.com/microsoft/onnxruntime/v1.24.3/onnxruntime/core/platform/posix/env.cc
- Whether the published Linux/macOS Node binary enables cpuinfo: `not found`. If it does not, the POSIX fallback on a 28-logical CPU is 14, which does not match a physical-core count of 20. `inferred` from the fallback formula.
- Arena: official memory page covers a shared arena across sessions and mimalloc. It does not say that turning the CPU arena off reduces memory. `documented` https://onnxruntime.ai/docs/performance/tune-performance/memory.html . Default remains on. `documented` Python API URL above.
- Official CPU-reduction guidance that is documented: set an explicit intra-op thread count; disable spinning; optionally bound spin time and raise spin backoff; prefer OS scheduling over manual affinity; a global intra-op pool avoids contention among sessions. `documented` threading URL.
- Node 1.24.3 binding accepts `intraOpNumThreads`, `interOpNumThreads`, `enableCpuMemArena`, `enableMemPattern`, `executionMode`, and `extra`. Nested `extra` objects become dotted config keys, and values must be strings. `read in code` https://raw.githubusercontent.com/microsoft/onnxruntime/v1.24.3/js/node/src/session_options_helper.cc
- Published JS types still say `extra` is WebAssembly-only and that Node support comes later. The 1.24.3 binding contradicts that comment. `read in code` https://raw.githubusercontent.com/microsoft/onnxruntime/v1.24.3/js/common/lib/inference-session.ts and the binding URL above. Installed `onnxruntime-common` 1.24.3 types carry the same WASM-only comment. `read in code`.
- transformers.js 3.8.1 copies caller `session_options` and fills only `executionProviders` and `freeDimensionOverrides` when those are missing. It then calls `InferenceSession.create(buffer_or_path, session_options)`. Types say that if `session_options` is omitted, suitable defaults are chosen. No thread cap is applied by this library. `read in code` installed `src/models.js`, `src/backends/onnx.js`, `types/utils/hub.d.ts`.
- So Node can set threads directly. Spinning can be passed as `extra: { session: { "intra_op.allow_spinning": "0", "inter_op.allow_spinning": "0" } }` if the binding path is used. That the installed binary honors the key was not executed here. `inferred` from the binding source.

## 2. Node and Electron OS, priority, power, QoS

- `os.availableParallelism()` estimates default parallelism, always returns more than 0, and wraps libuv `uv_available_parallelism()`. `os.cpus().length` must not be used for that estimate. `documented` https://nodejs.org/api/os.html
- libuv docs: on Linux it inspects the calling thread affinity mask; on Windows the value may be under-reported above 64 logical CPUs; elsewhere it reports online CPUs. The docs page does not mention cgroups. `documented` https://docs.libuv.org/en/v1.x/misc.html
- Current libuv `v1.x` Linux source counts the affinity mask, then if a cgroup CPU quota is smaller, uses that quota. cgroup v2 walks `cpu.max` up the hierarchy and keeps the minimum quota/period; v1 reads `cpu.cfs_quota_us` / `cpu.cfs_period_us`. Apple uses `hw.activecpu`, then `hw.logicalcpu`, then `hw.ncpu`. `read in code` https://raw.githubusercontent.com/libuv/libuv/v1.x/src/unix/core.c and https://raw.githubusercontent.com/libuv/libuv/v1.x/src/unix/linux.c
- Neither API reports physical cores, P-cores, or hybrid layout. `inferred` from the sources above. Which libuv revision the installed Electron bundles: `not found` in this lane.
- `os.setPriority([pid,] priority)` defaults pid to the current process. Range is -20..19. Windows maps the value onto six priority classes. `PRIORITY_HIGHEST` needs elevation; otherwise it is silently reduced to `PRIORITY_HIGH`. Constants: LOW is idle / nice 19, BELOW_NORMAL is nice 10, NORMAL is 0. `documented` https://nodejs.org/api/os.html
- POSIX libuv calls `setpriority(PRIO_PROCESS, pid, priority)`. `read in code` https://raw.githubusercontent.com/libuv/libuv/v1.x/src/unix/core.c
- Linux: an unprivileged caller may lower nice only when `RLIMIT_NICE` allows it; otherwise `EACCES` without `CAP_SYS_NICE`. The nice ceiling is `20 - rlim_cur`. After raising nice, an unprivileged process often cannot restore the old lower nice value. `documented` https://man7.org/linux/man-pages/man2/setpriority.2.html and https://man7.org/linux/man-pages/man2/getrlimit.2.html
- Linux NPTL: nice is per thread, even though POSIX describes it as per process. `setpriority(PRIO_PROCESS)` is documented as setting the specified processes. Whether that call changes every already-running thread of the target, including runtime worker threads: `not found` as a measured result. Portable code should not rely on the per-thread behavior. `documented` setpriority man page BUGS.
- macOS man page: only the super-user may lower a priority (give more favorable scheduling). A non-super-user attempt fails with `EACCES`. `PRIO_PROCESS` sets the specified processes. Any thread may put itself in background with `PRIO_DARWIN_THREAD`. `documented` https://developer.apple.com/library/archive/documentation/System/Conceptual/ManPages_iPhoneOS/man2/setpriority.2.html
- Windows: priority class applies to the process and, with each thread priority, sets thread base priority. `SetPriorityClass` needs `PROCESS_SET_INFORMATION`. `PROCESS_MODE_BACKGROUND_BEGIN` is allowed only on the current process and also lowers I/O and memory scheduling. `documented` https://learn.microsoft.com/en-us/windows/win32/api/processthreadsapi/nf-processthreadsapi-setpriorityclass and https://learn.microsoft.com/en-us/windows/win32/procthread/process-security-and-access-rights
- Electron `utilityProcess.fork` options list no priority or nice field. `child.pid` is undefined until the `spawn` event, an integer after spawn, and undefined after exit. `documented` https://www.electronjs.org/docs/latest/api/utility-process
- `powerMonitor` is main-process only. `on-ac` and `on-battery` are macOS and Windows. `thermal-state-change` and `getCurrentThermalState()` are macOS only; states are unknown, nominal, fair, serious, critical. `speed-limit-change` is macOS and Windows; a limit below 100 means the OS is cutting CPU speed for thermal management. `isOnBatteryPower()` has no platform exclusion on the docs page. Linux battery-change events are not listed. `documented` https://www.electronjs.org/docs/latest/api/power-monitor
- Current Electron source registers platform-specific monitors only on macOS and Windows, and still exposes `isOnBatteryPower` through Chromium on every platform. Whether Linux `isOnBatteryPower()` returns a real battery state: `not found` from that source alone. `read in code` https://raw.githubusercontent.com/electron/electron/main/shell/browser/api/electron_api_power_monitor.cc
- macOS QoS Background is the class for indexing, sync, and backups, and it focuses on energy efficiency. pthread QoS is set with `pthread_set_qos_class_self_np`. `documented` https://developer.apple.com/library/archive/documentation/Performance/Conceptual/power_efficiency_guidelines_osx/PrioritizeWorkAtTheTaskLevel.html
- Windows EcoQoS is set with `SetProcessInformation` / `SetThreadInformation` and `PROCESS_POWER_THROTTLING_EXECUTION_SPEED`. EcoQoS always prefers efficient frequency and efficient cores, and the docs say not to use it for foreground work. The handle needs `PROCESS_SET_INFORMATION`. Heuristics may infer a lower QoS from reduced thread priority. `documented` https://learn.microsoft.com/en-us/windows/win32/procthread/quality-of-service and https://learn.microsoft.com/en-us/windows/win32/api/processthreadsapi/nf-processthreadsapi-setprocessinformation
- Node `os` docs list no QoS or EcoQoS API. `documented` by absence on https://nodejs.org/api/os.html . Using those APIs from this stack needs a native binding or a helper the current Node API does not provide. `inferred`.

## 3. Comparable products

- VS Code `search.ripgrep.maxThreads` defaults to 0, meaning the engine chooses the thread count. A nonzero value sets the count. Release notes warn that fixing the value can slow ripgrep. The setting applies to core search and the extension API. `documented` https://code.visualstudio.com/updates/v1_91 and `read in code` https://raw.githubusercontent.com/microsoft/vscode/main/src/vs/workbench/contrib/search/browser/search.common.contribution.ts
- A separate VS Code indexing thread cap: `not found`.
- Current ripgrep man page: `-j` / `--threads` default 0 means heuristics. `RIPGREP_THREADS` sets the default when the flag is absent. `documented` https://manpages.debian.org/testing/ripgrep/rg.1.en.html
- Current ripgrep source default is `available_parallelism`, or 1 if that fails, capped at 12. A single file or sorted output uses 1 thread. `read in code` https://raw.githubusercontent.com/BurntSushi/ripgrep/master/crates/core/flags/hiargs.rs
- llama.cpp CLI: `-t/--threads` default -1; `-tb` defaults to the same value as `--threads`. `documented` https://raw.githubusercontent.com/ggml-org/llama.cpp/master/tools/cli/README.md
- When threads are negative, current llama.cpp uses `common_cpu_get_num_math()`. Linux physical cores are unique `thread_siblings` sets. On x86_64 Linux hybrid CPUs it skips efficiency cores and skips one sibling, because hyperthreads are treated as unhelpful for this math. Apple prefers `hw.perflevel0.physicalcpu`, then `hw.physicalcpu`. Windows counts `RelationProcessorCore` entries. Fallback: all logical CPUs if 4 or fewer, otherwise half, otherwise 4. `read in code` https://raw.githubusercontent.com/ggml-org/llama.cpp/master/common/common.cpp
- Ollama current Modelfile and generate-API pages do not list `num_thread` or a default. `not found` https://docs.ollama.com/modelfile and https://docs.ollama.com/api/generate
- A merged 2024 Ollama change says the default thread count was set to the performance-core count. That is historical project text, not a current user-doc default. `documented` https://github.com/ollama/ollama/pull/7322 . Current Ollama source default: `not found` in the files read.
- LM Studio changelog 0.4.17: CPU Thread Pool Size is a load parameter under Advanced. `documented` https://lmstudio.ai/changelog/lmstudio-v0.4.17
- LM Studio TypeScript docs: `cpuThreads` is optional; higher values can compete with other processes; the example says 4-6 on an 8-core system can leave room for other tasks; if omitted, the system uses a default based on available hardware. The numeric default: `not found`. `documented` https://lmstudio.ai/docs/typescript/api-reference/llm-prediction-config-input . The load-config page read does not list a CPU thread field. `documented` https://lmstudio.ai/docs/typescript/api-reference/llm-load-model-config
- Cursor official blog: embeddings are created asynchronously in the background because that step is expensive; unchanged chunks reuse a content cache. No thread count, CPU cap, or battery rule is stated. `documented` https://cursor.com/blog/secure-codebase-indexing . A numeric indexing limit: `not found`.
- JetBrains IDEA project-analysis docs: analysis can be paused and resumed, not cancelled. Ways to reduce later analysis: exclude files, unload modules, shared indexes. No default indexer thread count. `documented` https://www.jetbrains.com/help/idea/indexing.html . `caches.indexerThreadsCount` appeared only in issue and support comments, not on that help page. Official default: `not found`.
- Windows Search: the first full index pauses during high I/O and user activity. `documented` https://learn.microsoft.com/en-us/windows/win32/search/-search-indexing-process-overview
- Windows Search status text: speed reduced because of user activity; waits when disk or CPU is high; paused to conserve battery, and by policy while on battery; stopped when memory is insufficient. `documented` https://learn.microsoft.com/en-us/troubleshoot/windows-client/shell-experience/windows-search-performance-issues
- Spotlight indexing finishes sooner when the device is unused, on power, and online. No numeric thread cap. `documented` https://support.apple.com/en-us/102321

## 4. Physical cores and P-cores without a native dependency

- Node has no physical-core or P-core API. `documented` by absence on https://nodejs.org/api/os.html
- Linux physical cores without a native addon: read `/sys/devices/system/cpu/cpuN/topology/thread_siblings` (or `core_id`) with `fs`. Unique sibling sets are physical cores. `documented` https://docs.kernel.org/admin-guide/cputopology.html . llama.cpp uses that method. `read in code` llama.cpp URL above.
- Linux P-core versus E-core without a native addon: the topology page does not document a portable P/E file. Kernel ABI text mentions `cpu_core` and `cpu_atom` as perf PMU names, which is not a documented CPU-count API. A portable sysfs P-core count: `not found`. https://docs.kernel.org/admin-guide/cputopology.html and https://docs.kernel.org/admin-guide/abi-testing.html
- macOS without a native addon: spawn `sysctl` or call nothing in Node itself. `hw.physicalcpu` is enabled physical cores. `hw.nperflevels` is the number of core types. `hw.perflevel0.physicalcpu` is the highest-performance physical cores. Apple's example is to size a worker pool from the highest-performing cores. `documented` https://developer.apple.com/documentation/kernel/1387446-sysctlbyname/determining_system_capabilities
- Windows physical cores and `EfficiencyClass` require `GetLogicalProcessorInformationEx`. EfficiencyClass is nonzero only on heterogeneous cores; a higher class means more performance and less efficiency. Node does not expose this call. `documented` https://learn.microsoft.com/en-us/windows/win32/api/winnt/ns-winnt-processor_relationship
- Worth doing: `inferred`. On SMT and hybrid machines, logical CPU count overstates useful math threads. ORT's documented default and llama.cpp's math-CPU count both avoid one thread per logical CPU. `os.availableParallelism()` is still required, because a container or affinity mask can be smaller than the host. Physical or P-core detection is worth it on macOS and Linux, where files or `sysctl` are enough. On Windows it needs a native call or a helper process. Until that exists, `floor(availableParallelism/2)` matches the documented ORT and llama.cpp fallback when the count is above 4, and it stays inside the CPU budget.

## 5. Thread formulas for named machines

All counts in this section are `inferred`. Inputs that are documented: use `os.availableParallelism()`, not `os.cpus().length`; leave CPU for the UI; background indexers pause or slow down on battery, user activity, high CPU, and low memory; search tools cap threads well below a large CPU count.

Definitions, `inferred`:
- `A` = `os.availableParallelism()`.
- `C` = physical cores if known, else P-cores on Apple when `hw.perflevel0.physicalcpu` is known, else `A` when `A <= 4`, else `floor(A/2)`.
- Background threads `B = max(1, min(C - 1, floor(A/2), 8))`, and `B = 1` when `A <= 2`.
- User-facing query threads `Q = max(1, min(C, A - 1, 12))`. The 12 cap matches current ripgrep's default ceiling, used here only as a documented upper bound for bursty search-like work.
- If battery, Windows Search-style pause is the model: do not start new background batches; if a batch is already required, use `B = 1`. If macOS thermal state is serious or critical, or speed limit is below 100, use `B = 1`.
- On 8 GB, keep one embed session and do not raise `B` to chase throughput. Arena stays at the runtime default unless a measurement shows memory pressure.

| Machine | A used | C used | Background B | Query Q | Why |
| --- | --- | --- | --- | --- | --- |
| 4 logical, 8 GB laptop, battery | 4 | 2 if SMT unknown, else physical | 1 | 2 | Battery rule forces B=1. Q leaves one logical CPU. 8 GB argues against a second session. |
| 8 logical, 16 GB | 8 | 4 | 2 | 4 | Half the logical CPUs, minus the rule that B stays at most C-1. |
| 12 logical Apple Silicon | 12 | P-cores if sysctl works; else 6 | 4 if C>=6; else C-1, at least 1 | min(C, 11, 12) | Prefer P-cores. Do not size from efficiency cores. |
| 28 logical hybrid desktop | 28 | 20 only if physical count is measured; else 14 | 8 | 12 | Default ORT physical-core pools can occupy most of the machine. Cap background at 8 and queries at 12. |
| 64 logical workstation | 64 | 32 if SMT and physical count unknown | 8 | 12 | Extra cores above the cap do not help a desktop stay responsive. Windows `availableParallelism` may under-report above 64, so do not use `cpus().length` to "correct" it. |
| 2-CPU container | 2, from availableParallelism | 2 | 1 | 1 | Host `cpus().length` can be far larger. cgroup quota and affinity are why A is the input. |

The 28-logical row does not assume the measured 20 busy threads. That measurement is context, not a result of this lane. If the runtime default really is one thread per physical core, an uncapped session on that desktop can take about 20 threads. `inferred`.

## Recommendations

1. Set explicit `session_options.intraOpNumThreads` for background embedding, and keep `interOpNumThreads` at 1 while execution stays sequential. Evidence: ORT default is one intra-op thread per physical core, and transformers.js passes session options through. Expected effect: background CPU stops tracking the whole machine. Risk: embedding throughput falls; measure batch time.
2. Size that count from `os.availableParallelism()` and the formula in section 5, never from `os.cpus().length`. Evidence: Node docs and libuv affinity plus cgroup quota. Expected effect: a 2-CPU container stays inside its budget. Risk: a stale libuv in the host could miss a quota; log `A` at session start.
3. Disable intra-op and inter-op spinning for the background session through Node `extra`, after a one-process check that 1.24.3 accepts the keys. Evidence: spinning trades CPU and power for latency; the Node binding applies `extra` even though the types say otherwise. Expected effect: idle worker threads stop burning CPU between batches. Risk: the published binary may ignore unknown keys, or spinning may already be off in that build.
4. Run background embed work in the utility process, then lower that pid with `os.setPriority` after `spawn`. Do not expect this to replace a thread cap. Evidence: utilityProcess exposes pid and no priority option; nice is per thread on Linux; an unprivileged process may be unable to undo a nice increase. Expected effect: the UI wins scheduling when both are runnable. Risk: Linux may not lower every existing worker thread; measure thread nice values.
5. On Electron, reduce or pause background batches on battery where the signal exists, and on macOS thermal serious/critical or speed limit below 100. Evidence: Windows Search and Spotlight back off for battery, idle, and load; Electron documents those events with the platform limits in section 2. Expected effect: laptops stay usable on battery. Risk: Linux battery events are not documented, so Linux needs a different signal.
6. Detect physical cores on Linux from sysfs and P-cores on macOS from `sysctl`, without a native addon. Defer Windows P-core detection until a native helper exists; use `floor(A/2)` until then. Evidence: section 4. Expected effect: hybrid and SMT machines stop being sized as if every logical CPU were a full core. Risk: sysfs or sysctl can be missing in a sandbox; fall back to the formula's `C`.
7. Keep query threads higher than background threads, and cap both. Evidence: LM Studio docs say inference threads compete with other processes; ripgrep caps its default at 12. Expected effect: a user search stays responsive while indexing continues slowly. Risk: the caps are inferred and need a latency measurement.

## Open questions

- Does the published `onnxruntime-node` 1.24.3 binary enable cpuinfo on Linux, and was it built with `ORT_CLIENT_PACKAGE_BUILD`? That decides whether the default thread count is physical cores and whether spinning starts on.
- Does `os.setPriority(childPid, nice)` change nice on every existing thread of a Linux utility process, or only the thread-group leader?
- What does Electron `isOnBatteryPower()` return on Linux when the machine is on battery?
- What is the current Ollama default thread count in source, given that current user docs do not state it?
- Do the section 5 caps keep UI latency acceptable on the 28-logical hybrid desktop while a re-embed runs? That needs a measurement, which this lane did not run.

## Sources

- https://onnxruntime.ai/docs/performance/tune-performance/threading.html
- https://onnxruntime.ai/docs/performance/tune-performance/memory.html
- https://onnxruntime.ai/docs/api/python/api_summary.html
- https://raw.githubusercontent.com/microsoft/onnxruntime/v1.24.3/js/node/src/session_options_helper.cc
- https://raw.githubusercontent.com/microsoft/onnxruntime/v1.24.3/js/common/lib/inference-session.ts
- https://raw.githubusercontent.com/microsoft/onnxruntime/v1.24.3/include/onnxruntime/core/session/onnxruntime_session_options_config_keys.h
- https://raw.githubusercontent.com/microsoft/onnxruntime/main/include/onnxruntime/core/session/onnxruntime_session_options_config_keys.h
- https://raw.githubusercontent.com/microsoft/onnxruntime/v1.24.3/onnxruntime/core/platform/posix/env.cc
- https://raw.githubusercontent.com/microsoft/onnxruntime/v1.24.3/onnxruntime/core/platform/windows/env.cc
- https://raw.githubusercontent.com/microsoft/onnxruntime/v1.24.3/onnxruntime/core/platform/windows/hardware_core_enumerator.cc
- https://nodejs.org/api/os.html
- https://docs.libuv.org/en/v1.x/misc.html
- https://raw.githubusercontent.com/libuv/libuv/v1.x/src/unix/core.c
- https://raw.githubusercontent.com/libuv/libuv/v1.x/src/unix/linux.c
- https://man7.org/linux/man-pages/man2/setpriority.2.html
- https://man7.org/linux/man-pages/man2/getrlimit.2.html
- https://developer.apple.com/library/archive/documentation/System/Conceptual/ManPages_iPhoneOS/man2/setpriority.2.html
- https://learn.microsoft.com/en-us/windows/win32/api/processthreadsapi/nf-processthreadsapi-setpriorityclass
- https://learn.microsoft.com/en-us/windows/win32/procthread/process-security-and-access-rights
- https://www.electronjs.org/docs/latest/api/utility-process
- https://www.electronjs.org/docs/latest/api/power-monitor
- https://raw.githubusercontent.com/electron/electron/main/shell/browser/api/electron_api_power_monitor.cc
- https://developer.apple.com/library/archive/documentation/Performance/Conceptual/power_efficiency_guidelines_osx/PrioritizeWorkAtTheTaskLevel.html
- https://learn.microsoft.com/en-us/windows/win32/procthread/quality-of-service
- https://learn.microsoft.com/en-us/windows/win32/api/processthreadsapi/nf-processthreadsapi-setprocessinformation
- https://code.visualstudio.com/updates/v1_91
- https://raw.githubusercontent.com/microsoft/vscode/main/src/vs/workbench/contrib/search/browser/search.common.contribution.ts
- https://manpages.debian.org/testing/ripgrep/rg.1.en.html
- https://raw.githubusercontent.com/BurntSushi/ripgrep/master/crates/core/flags/hiargs.rs
- https://raw.githubusercontent.com/ggml-org/llama.cpp/master/tools/cli/README.md
- https://raw.githubusercontent.com/ggml-org/llama.cpp/master/common/common.cpp
- https://docs.ollama.com/modelfile
- https://docs.ollama.com/api/generate
- https://github.com/ollama/ollama/pull/7322
- https://lmstudio.ai/changelog/lmstudio-v0.4.17
- https://lmstudio.ai/docs/typescript/api-reference/llm-prediction-config-input
- https://lmstudio.ai/docs/typescript/api-reference/llm-load-model-config
- https://cursor.com/blog/secure-codebase-indexing
- https://www.jetbrains.com/help/idea/indexing.html
- https://learn.microsoft.com/en-us/windows/win32/search/-search-indexing-process-overview
- https://learn.microsoft.com/en-us/troubleshoot/windows-client/shell-experience/windows-search-performance-issues
- https://support.apple.com/en-us/102321
- https://docs.kernel.org/admin-guide/cputopology.html
- https://docs.kernel.org/admin-guide/abi-testing.html
- https://developer.apple.com/documentation/kernel/1387446-sysctlbyname/determining_system_capabilities
- https://learn.microsoft.com/en-us/windows/win32/api/winnt/ns-winnt-processor_relationship
