# Batch E — Jest disk cache

Worktrees now share a cache root while Jest keeps worktree-specific entries. The preset selects the highest numbered real generation, creating `gen-1` for a fresh root. The preset remembers its choice across project loads in the same coordinator. Selection reads directory metadata without walking cache entries. An unusable location falls back to Jest's default. The coordinator writes the reason and the `PTAH_JEST_CACHE_DIR` remedy to stderr once. CI and workers stay silent.

Direct Jest coordinators, Nx test projects using the preset, and the verify callback share an exclusive file claim before spawning detached maintenance. Each contender derives the same successor from the last numbered claim. Only exclusive creation succeeds. Other callers inspect small marker files, and the child has ignored stdio and is unreferenced. Host uptime measures the full 15-minute interval across wall-clock adjustments. A claimant that dies after exclusive creation costs about one interval, including an empty claim whose age falls back to its filesystem timestamp. Normal runs remove obsolete claims. CI and Jest workers skip maintenance.

Maintenance rotates above 5,000,000,000 bytes or seven days. It sums allocated regular-file bytes (512 bytes per reported block, including zero blocks for sparse files) and falls back to logical size when allocation is unavailable. It stops counting once over threshold. Directory metadata and filesystem-level overhead can add to actual volume use.

The two newest generations always remain. Each older generation becomes eligible three hours after its **next higher existing generation** was created. The check uses an empty, exclusively created timestamp file inside the successor. Jest writes can change the directory mtime without changing this file. If a creator dies between creating the directory and its stamp, the next age check creates the stamp at discovery, delaying eligibility. An invalid, unreadable or symlinked stamp prevents age-based deletion. Unmarked roots, symlinked roots and symlinked owner markers are ineligible for cleanup. Symlinked parents work. Failed removals and inaccessible or vanished size entries are skipped individually.

**Expected disk use is about 9–14 GB.** At a steady 2.9 GB/hour of allocated growth, 5 GB fills in about 1.72 hours. With checks exactly every 15 minutes, rollover is roughly every 1.75 hours at 5.075 GB. In steady state, just after reclaiming the oldest generation roughly 8.7 GB remains (three hours of writes). Just before reclaiming it, usage is about 13.8 GB (5.075 + 8.7). These estimates assume prompt checks, successful deletion and no long-lived writers. An extra 15 minutes between eligibility and cleanup adds about 0.73 GB at that rate. Continuous rotations no longer postpone eligible cleanup.

**No hard upper bound.** Growth has no enforced rate limit and maintenance is demand-driven. A burst or a long gap between checks can grow a generation arbitrarily. Long-lived pinned generations, continued writes by their users, missing ownership, inaccessible entries or repeated cleanup failures can also retain unbounded data.

**Active runs.** Before the preset returns a generation, it registers the process PID inside it and rechecks that the generation is current. This closes the selection/retirement race. Pruning skips generations with a live PID, including watch runs that outlast the grace period. Clean exit releases the registration. After a crash, maintenance can reclaim the generation when the OS reports that the PID is gone. Permission errors and PID reuse conservatively retain data. This protection assumes one host and PID namespace, an intact registration, and clients using the preset. A manually supplied cache path or another host sharing the filesystem cannot rely on PID checks.

## Nx graph loading and task inputs

During graph discovery the preset exports the normal Jest options without a runtime cache path. It skips cache setup entirely, so discovery creates no directory, PID pin, scan claim or fallback warning. The installed Nx 24.0.6 sources set `global.NX_GRAPH_CREATION` in three places under `node_modules/nx/dist/src/`.

- `project-graph/plugins/isolation/plugin-worker.js:26` sets it for the isolated worker.
- `project-graph/project-graph.js:95` sets it before project configuration retrieval at line 104 and clears it at line 141 for in-process graph creation.
- `daemon/server/project-graph-incremental-recomputation.js:455` sets it before retrieval at line 459 and clears it at line 500.

Direct configuration retrieval by Angular adapters and plugin migration tools can bypass those graph entry points. The preset also skips setup when its CommonJS parent is in `@nx/devkit`. The Jest plugin calls Devkit’s `loadConfigFile` for the preset (`@nx/jest/dist/src/plugins/plugin.js:864`). Devkit loads CommonJS presets with `require(path)` (`@nx/devkit/dist/src/utils/config-utils.js:329`). The subprocess test exercises this installed loader with the flag unset.

The plugin hashes project and external input files at line 84 and emits a `jest` command at line 162. It does not use `cacheDirectory` for inference. Nx runs the command in a separate process (`nx/dist/src/executors/run-commands/running-tasks.js:385` or the terminal path at line 562), so the graph process’s JavaScript global stays local. This conclusion comes from the installed sources and a fresh Jest process. No Nx command was run.

The `test-real-git` target in `libs/backend/vscode-core/project.json` and `test` in `tools/process-sampler/project.json` now use `jestRuntime`. The named input in `nx.json` includes both `jest.preset.js` and `scripts/jest-cache.cjs`, so edits to the helper invalidate both targets.

## Config coverage

Earlier configuration probes used temporary cache and system temp directories. The bare root probe also used temporary Nx workspace data.

| Command                                                                           | Result                                                                                                                                                                                                                                                                                           |
| --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `npx jest --showConfig`                                                           | Exit 1 before Jest resolved its project configs. The project list supplied by the root config included `libs/backend/remote-machines/libs/backend/remote-machines/jest.config.ts`. No root invocation cache destination could be verified. Fixing project enumeration is outside this write set. |
| `npx jest --config libs/backend/vscode-core/jest.real-git.config.ts --showConfig` | One project, temporary `cache/gen-1`, inherited through the vscode-core base config.                                                                                                                                                                                                             |
| `npx jest --config scripts/nav-benchmark/jest.bench.config.ts --showConfig`       | One project, temporary `cache/gen-1`, through the workspace preset.                                                                                                                                                                                                                              |
| `npx jest --config scripts/jest.config.ts --showConfig`                           | One project, temporary `cache/gen-1`, through the workspace preset.                                                                                                                                                                                                                              |

The direct `scripts/jest.config.ts` probe used a temporary `gen-1` with an eight-day-old creation stamp. That invocation resolved to `gen-1`, and detached maintenance created `gen-2` without the verify wrapper.

The static test enumerates tracked Jest configs and checks preset paths and local cache overrides. Its only indirect cases are the root project aggregator and the real-git config that spreads its checked base config.

## Focused checks

- `node --test scripts/jest-cache.test.mjs scripts/verify-lock.test.mjs` passed 38 tests with zero failures or skips. New subprocess cases loaded the real preset under the graph flag with usable and unusable paths, via Devkit without the flag, and in a normal coordinator. Only the coordinator pinned a generation and claimed maintenance.
- The rotation tests retained generations 3–5 with five generations spaced 1.7 hours apart. Six concurrent processes produced one claim and selected the same successor. Tests also covered live pins, missing timestamps, allocated and sparse files, and fallback warnings.
- `npx jest --config libs/worker-protocol/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/worker-protocol/src/lib/pairing-code.spec.ts` passed 13 tests in one suite. A temporary cache held one claim plus the haste map, transform and performance caches in `gen-1`. Node warned about loading the TypeScript config as an ES module.
- `npx eslint jest.preset.js scripts/jest-cache.cjs scripts/jest-cache.test.mjs CLAUDE.md libs/backend/vscode-core/project.json tools/process-sampler/project.json .ptah/specs/TASK_2026_2593_c4d5/batch-e-report.md` exited 0 with zero errors and three warnings. ESLint had no matching configuration for the two Markdown files or `tools/process-sampler/project.json`.
- `npx prettier --check jest.preset.js scripts/jest-cache.cjs scripts/jest-cache.test.mjs CLAUDE.md libs/backend/vscode-core/project.json tools/process-sampler/project.json .ptah/specs/TASK_2026_2593_c4d5/batch-e-report.md` passed on all seven files.

## Follow-up

Investigate which Jest cache entries worktrees can safely share across different root directories and how to validate that reuse. Batch E retains Jest’s worktree-specific entries.
