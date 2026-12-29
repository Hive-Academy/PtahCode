# Batch B — Jest worker memory and spec checks

All 51 projects with dedicated ts-jest spec configs use isolated compilation and declare a cached `typecheck-spec` target. All 51 spec projects passed TypeScript checks. The agent-generation and settings-core library checks also passed.

## Inventory

Paths are relative to each root. The 56 standard configs are `jest.config.ts` except for `libs/backend/cli-engine/jest.config.cjs`. The additional nav benchmark uses `jest.bench.config.ts` for benchmark files only. The vscode-core real-git config inherits its standard config. Four tools already use their own `typecheck` with `tsconfig.json`. None of those four Jest configs points to a separate spec tsconfig. The scripts tree was explicitly excluded.

Paths in the tsconfig column are relative to the project root. Counts are outstanding diagnostics. Each reference to 15 shared exports refers to the same declarations.

| Project root                            | Jest tsconfig      | Outcome                                   | Errors | Resolved                         |
| --------------------------------------- | ------------------ | ----------------------------------------- | -----: | -------------------------------- |
| apps/ptah-electron                      | tsconfig.spec.json | Changed                                   |      0 | 15 shared exports                |
| libs/backend/acp-runtime                | tsconfig.spec.json | Changed                                   |      0 | —                                |
| libs/backend/agent-generation           | tsconfig.spec.json | Changed                                   |      0 | 15 interfaces declared type-only |
| libs/backend/agent-sdk                  | tsconfig.spec.json | Changed                                   |      0 | —                                |
| libs/backend/auth-providers             | tsconfig.spec.json | Changed                                   |      0 | —                                |
| libs/backend/bots                       | tsconfig.spec.json | Changed                                   |      0 | —                                |
| libs/backend/cli-agent-runtime          | tsconfig.spec.json | Changed                                   |      0 | 15 shared exports                |
| libs/backend/cli-engine                 | tsconfig.spec.json | Changed                                   |      0 | 15 shared exports                |
| libs/backend/codex-runtime              | tsconfig.spec.json | Changed                                   |      0 | —                                |
| libs/backend/cron-scheduler             | tsconfig.spec.json | Changed                                   |      0 | —                                |
| libs/backend/gateway-chat-bridge        | tsconfig.spec.json | Changed                                   |      0 | 15 shared exports                |
| libs/backend/harness-sync               | tsconfig.spec.json | Changed                                   |      0 | —                                |
| libs/backend/knowledge-contracts        | tsconfig.spec.json | Changed                                   |      0 | —                                |
| libs/backend/knowledge-ingestion        | tsconfig.spec.json | Changed                                   |      0 | —                                |
| libs/backend/lane-outcomes              | tsconfig.spec.json | Changed                                   |      0 | —                                |
| libs/backend/lane-routing               | tsconfig.spec.json | Changed                                   |      0 | —                                |
| libs/backend/local-model-roles          | tsconfig.spec.json | Changed                                   |      0 | —                                |
| libs/backend/memory-contracts           | tsconfig.spec.json | Changed                                   |      0 | —                                |
| libs/backend/memory-curator             | tsconfig.spec.json | Changed                                   |      0 | —                                |
| libs/backend/messaging-gateway          | tsconfig.spec.json | Changed                                   |      0 | —                                |
| libs/backend/output-styles              | tsconfig.spec.json | Changed                                   |      0 | —                                |
| libs/backend/persistence-sqlite         | tsconfig.spec.json | Changed                                   |      0 | —                                |
| libs/backend/platform-cli               | tsconfig.spec.json | Changed                                   |      0 | 15 shared exports                |
| libs/backend/platform-core              | tsconfig.spec.json | Changed                                   |      0 | —                                |
| libs/backend/platform-electron          | tsconfig.spec.json | Changed                                   |      0 | —                                |
| libs/backend/plugin-marketplace         | tsconfig.spec.json | Changed                                   |      0 | —                                |
| libs/backend/provider-session-contracts | tsconfig.spec.json | Changed                                   |      0 | —                                |
| libs/backend/remote-access              | tsconfig.spec.json | Changed                                   |      0 | 15 shared exports                |
| libs/backend/remote-machines            | tsconfig.spec.json | Changed                                   |      0 | 15 shared exports                |
| libs/backend/review-contracts           | tsconfig.spec.json | Changed                                   |      0 | —                                |
| libs/backend/review-core                | tsconfig.spec.json | Changed                                   |      0 | —                                |
| libs/backend/review-github              | tsconfig.spec.json | Changed                                   |      0 | —                                |
| libs/backend/rpc-handlers               | tsconfig.spec.json | Changed                                   |      0 | 15 shared exports                |
| libs/backend/session-organization       | tsconfig.spec.json | Changed                                   |      0 | —                                |
| libs/backend/settings-core              | tsconfig.spec.json | Changed                                   |      0 | 2 spec imports via config        |
| libs/backend/skill-synthesis            | tsconfig.spec.json | Changed                                   |      0 | 15 shared exports                |
| libs/backend/task-end-hook              | tsconfig.spec.json | Changed                                   |      0 | —                                |
| libs/backend/task-specs                 | tsconfig.spec.json | Changed                                   |      0 | —                                |
| libs/backend/thoth-runtime              | tsconfig.spec.json | Changed                                   |      0 | 15 shared exports                |
| libs/backend/tool-output-reducers       | tsconfig.spec.json | Changed                                   |      0 | —                                |
| libs/backend/usage-analytics            | tsconfig.spec.json | Changed                                   |      0 | —                                |
| libs/backend/user-layer-composition     | tsconfig.spec.json | Changed                                   |      0 | —                                |
| libs/backend/voice-providers            | tsconfig.spec.json | Changed                                   |      0 | —                                |
| libs/backend/vscode-core                | tsconfig.spec.json | Changed                                   |      0 | —                                |
| libs/backend/vscode-lm-tools            | tsconfig.spec.json | Changed                                   |      0 | 15 shared exports                |
| libs/backend/windows-job-native         | tsconfig.spec.json | Changed                                   |      0 | —                                |
| libs/backend/worker-host                | tsconfig.spec.json | Changed                                   |      0 | 15 shared exports                |
| libs/backend/worker-runtime             | tsconfig.spec.json | Changed                                   |      0 | 15 shared exports                |
| libs/backend/workspace-intelligence     | tsconfig.spec.json | Changed                                   |      0 | —                                |
| libs/shared                             | tsconfig.spec.json | Changed                                   |      0 | —                                |
| libs/worker-protocol                    | tsconfig.spec.json | Changed                                   |      0 | —                                |
| tools/mcp-bench                         | tsconfig.json      | Skipped, shared tool config outside scope |      — | —                                |
| tools/process-sampler                   | tsconfig.json      | Skipped, shared tool config outside scope |      — | —                                |
| tools/review-eval                       | tsconfig.json      | Skipped, shared tool config outside scope |      — | —                                |
| tools/ui-class-audit                    | tsconfig.json      | Skipped, shared tool config outside scope |      — | —                                |
| scripts                                 | tsconfig.json      | Skipped, scripts outside scope            |      — | —                                |
| scripts/nav-benchmark                   | tsconfig.json      | Skipped, scripts outside scope            |      — | —                                |

## Type safety

- The 197 compiler diagnostics represent 17 distinct locations. Thirteen consumers each reported TS1205 for the same 15 interfaces. I verified all seven declarations under `agent-generation/src/lib/interfaces` and the eight in `types/enhanced-prompts.types.ts`. The two barrels explicitly re-export these as types. The constants `DEFAULT_ENHANCED_PROMPTS_CONFIG` and `ENHANCED_PROMPTS_RUN_CEILING_MS`, the function `createInitialEnhancedPromptsState` and the class `EnhancedPromptsService` remain value exports.
- The other two diagnostics were TS2835 in settings-core's `migration-edge-cases.spec.ts` and `v4-migration.spec.ts`. The spec compiler now matches the CommonJS and Node10 resolution used by sibling Jest projects. It inherits `ignoreDeprecations: "6.0"` from the local tsconfig. The library config and spec code are unchanged.
- Electron includes `worker-host/**/*.spec.ts`, covering `tunnel-key-core.spec.ts`. No exclusions, suppressions or spec edits were necessary.

## Target and CI

Each migrated project opts in with `"typecheck-spec": {}` in its `targets`. Nx 24.0.6 applies defaults only to existing targets. The named default in `nx.json` supplies `nx:run-commands`, the command `tsc --noEmit --project {projectRoot}/tsconfig.spec.json` and caching. `default` includes specs, config and shared globals. `^production` tracks production dependencies. The external inputs include TypeScript, @types/jest and @types/node. The existing production target stays independent. The lock comment now gives the two-slot default.

The affected typecheck job now runs `node_modules/.bin/nx affected -t typecheck typecheck-spec --parallel=3`. Both share the existing SHA key and typecheck restore prefix. The main aggregate requires `needs.typecheck.result` to equal success. No job IDs or branch conditions changed. This was checked statically. No PR or full CI run was attempted.

I kept `NX_CACHE_DIRECTORY: .nx/cache` scoped to that step. The setup-ci composite action restores and saves only `.nx/cache`. Checks, docs-build and test-shard also use setup-ci and do not set the variable. The installed Nx can use a per-user directory even with both CI flags. These probes returned `~/.nx/d60e02896ae18ad9/cache` and then the worktree's `.nx/cache`. The override ensures the typecheck job writes where the action looks. Local cache sharing and the other jobs are unchanged.

```sh
CI=true GITHUB_ACTIONS=true node -p "require('./node_modules/nx/dist/src/utils/cache-directory.js').cacheDir"
CI=true GITHUB_ACTIONS=true NX_CACHE_DIRECTORY=.nx/cache node -p "require('./node_modules/nx/dist/src/utils/cache-directory.js').cacheDir"
```

## Transpilation and runtime risks

Installed ts-jest 29.4.15 reads `parsedTsConfig.options.isolatedModules` in `dist/legacy/config/config-set.js:228`. In `dist/legacy/compiler/ts-compiler.js:78,286,363–396`, isolated mode skips language service creation and calls `_transpileOutput`. The CommonJS path calls TypeScript's `transpileModule` with the configured transformers, including Jest hoisting. No deprecated transformer flag was added.

A TypeScript source search for `const enum` found four source strings used by parser tests and no live cross-file uses. The RPC sample imports the agent-generation barrel while mocking workspace-intelligence. The SDK and CLI smoke tests resolve services through tsyringe with decorator metadata enabled. The RPC chat DI suite also exercises Jest mock hoisting.

## Compiler commands

One lock per serial loop. Each process has its own output log and recorded exit code. The inventory reports the latest result per project. The 36 projects outside the second command passed in the first loop. The second command covers every affected consumer, settings-core, and agent-generation, with 15 spec checks and two library checks. All 17 exited 0. The wrapper exits with the last echo, so the individual process codes determine success.

```sh
node scripts/verify.mjs --exec --task batch-b -- bash -c 'for root in "$@"; do name=${root##*/}; npx tsc --noEmit --project "$root/tsconfig.spec.json" > ".ptah/tmp/batch-b/$name.log" 2>&1; echo "$name $?"; done' batch-b \
  apps/ptah-electron \
  libs/backend/acp-runtime \
  libs/backend/agent-generation \
  libs/backend/agent-sdk \
  libs/backend/auth-providers \
  libs/backend/bots \
  libs/backend/cli-agent-runtime \
  libs/backend/cli-engine \
  libs/backend/codex-runtime \
  libs/backend/cron-scheduler \
  libs/backend/gateway-chat-bridge \
  libs/backend/harness-sync \
  libs/backend/knowledge-contracts \
  libs/backend/knowledge-ingestion \
  libs/backend/lane-outcomes \
  libs/backend/lane-routing \
  libs/backend/local-model-roles \
  libs/backend/memory-contracts \
  libs/backend/memory-curator \
  libs/backend/messaging-gateway \
  libs/backend/output-styles \
  libs/backend/persistence-sqlite \
  libs/backend/platform-cli \
  libs/backend/platform-core \
  libs/backend/platform-electron \
  libs/backend/plugin-marketplace \
  libs/backend/provider-session-contracts \
  libs/backend/remote-access \
  libs/backend/remote-machines \
  libs/backend/review-contracts \
  libs/backend/review-core \
  libs/backend/review-github \
  libs/backend/rpc-handlers \
  libs/backend/session-organization \
  libs/backend/settings-core \
  libs/backend/skill-synthesis \
  libs/backend/task-end-hook \
  libs/backend/task-specs \
  libs/backend/thoth-runtime \
  libs/backend/tool-output-reducers \
  libs/backend/usage-analytics \
  libs/backend/user-layer-composition \
  libs/backend/voice-providers \
  libs/backend/vscode-core \
  libs/backend/vscode-lm-tools \
  libs/backend/windows-job-native \
  libs/backend/worker-host \
  libs/backend/worker-runtime \
  libs/backend/workspace-intelligence \
  libs/shared \
  libs/worker-protocol

node scripts/verify.mjs --exec --task batch-b -- bash -c 'for cfg in "$@"; do root=${cfg%/*}; name=${root##*/}-${cfg##*/}; npx tsc --noEmit --project "$cfg" > ".ptah/tmp/batch-b/final/$name.log" 2>&1; echo "$name $?"; done' batch-b \
  apps/ptah-electron/tsconfig.spec.json \
  libs/backend/cli-agent-runtime/tsconfig.spec.json \
  libs/backend/cli-engine/tsconfig.spec.json \
  libs/backend/gateway-chat-bridge/tsconfig.spec.json \
  libs/backend/platform-cli/tsconfig.spec.json \
  libs/backend/remote-access/tsconfig.spec.json \
  libs/backend/remote-machines/tsconfig.spec.json \
  libs/backend/rpc-handlers/tsconfig.spec.json \
  libs/backend/settings-core/tsconfig.spec.json \
  libs/backend/skill-synthesis/tsconfig.spec.json \
  libs/backend/thoth-runtime/tsconfig.spec.json \
  libs/backend/vscode-lm-tools/tsconfig.spec.json \
  libs/backend/worker-host/tsconfig.spec.json \
  libs/backend/worker-runtime/tsconfig.spec.json \
  libs/backend/agent-generation/tsconfig.spec.json \
  libs/backend/agent-generation/tsconfig.lib.json \
  libs/backend/settings-core/tsconfig.lib.json
```

## Focused Jest results

The 14-project sample ran 29 suites with 883 passing tests and one failure. All 35 settings-core tests and all 108 vscode-lm-tools tests passed. Some config loads emitted Node ES module warnings. CLI engine also logged nonfatal mock migration messages.

**Open failure** — Electron's `worker-host/tunnel-key-core.spec.ts:862` expects `ptah-tunnel-key` mode 0755. This worktree has 0775. Both the configured run and an identical three-suite command with the original Electron spec config (no isolation or worker-host include) reported exactly 138 passed and one failed, expected 493 and received 509. The assertion is independent of this migration. The launcher is outside scope and neither its permissions nor the assertion were changed. The migrated config is in place.

```sh
stat -c "%a %n" apps/ptah-electron/worker-host/ptah-tunnel-key
# 138 passed, 1 failed, exit 1 with both configs
node scripts/verify.mjs --exec --task batch-b -- npx jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/activation/bootstrap.cursor-key.spec.ts apps/ptah-electron/src/activation/plugin-activation.spec.ts apps/ptah-electron/worker-host/tunnel-key-core.spec.ts

# 15 passed, exit 0
node scripts/verify.mjs --exec --task batch-b -- npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/di/register.agent-process-manager.smoke.spec.ts

# 78 passed, exit 0
node scripts/verify.mjs --exec --task batch-b -- npx jest --config libs/backend/cli-engine/jest.config.cjs --runInBand --coverage=false --runTestsByPath libs/backend/cli-engine/src/lib/bootstrap/with-engine.spec.ts libs/backend/cli-engine/src/lib/bootstrap/thoth-runtime.spec.ts

# 102 passed, exit 0
node scripts/verify.mjs --exec --task batch-b -- npx jest --config libs/backend/gateway-chat-bridge/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/gateway-chat-bridge/src/lib/gateway-chat-bridge.spec.ts libs/backend/gateway-chat-bridge/src/lib/gateway-chat-bridge.native.spec.ts

# 67 passed, exit 0
node scripts/verify.mjs --exec --task batch-b -- npx jest --config libs/backend/platform-cli/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/platform-cli/src/bots-host-compatibility.spec.ts libs/backend/platform-cli/src/implementations/cli-file-system-provider.spec.ts

# 50 passed, exit 0
node scripts/verify.mjs --exec --task batch-b -- npx jest --config libs/backend/remote-access/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/remote-access/src/lib/remote-access-rpc.handlers.spec.ts libs/backend/remote-access/src/lib/service/remote-access.service.spec.ts

# 54 passed, exit 0
node scripts/verify.mjs --exec --task batch-b -- npx jest --config libs/backend/remote-machines/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/remote-machines/src/lib/machines-rpc.handlers.spec.ts libs/backend/remote-machines/src/lib/ssh-tunnel-key.spec.ts

# 82 passed, exit 0
node scripts/verify.mjs --exec --task batch-b -- npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/chat/di.spec.ts libs/backend/rpc-handlers/src/lib/handlers/enhanced-prompts-rpc.handlers.spec.ts

# 35 passed, exit 0
node scripts/verify.mjs --exec --task batch-b -- npx jest --config libs/backend/settings-core/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/settings-core/src/migrations/migration-edge-cases.spec.ts libs/backend/settings-core/src/migrations/v4-migration.spec.ts

# 69 passed, exit 0
node scripts/verify.mjs --exec --task batch-b -- npx jest --config libs/backend/skill-synthesis/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/skill-synthesis/src/lib/di/register.spec.ts libs/backend/skill-synthesis/src/lib/skill-enhancer.service.spec.ts

# 38 passed, exit 0
node scripts/verify.mjs --exec --task batch-b -- npx jest --config libs/backend/thoth-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/thoth-runtime/src/lib/memory-retention-job.spec.ts libs/backend/thoth-runtime/src/lib/start-thoth-cron.spec.ts

# 108 passed, exit 0
node scripts/verify.mjs --exec --task batch-b -- npx jest --config libs/backend/vscode-lm-tools/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/vscode-lm-tools/src/lib/di/register.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/ast-analyze-result.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/code-outliner.adapter.spec.ts

# 36 passed, exit 0
node scripts/verify.mjs --exec --task batch-b -- npx jest --config libs/backend/worker-host/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/worker-host/src/lib/dispatch.spec.ts libs/backend/worker-host/src/lib/commands/serve-sessions.spec.ts

# 11 passed, exit 0
node scripts/verify.mjs --exec --task batch-b -- npx jest --config libs/backend/worker-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/worker-runtime/src/lib/token-store.spec.ts libs/backend/worker-runtime/src/lib/worker-service.spec.ts
```

Additional samples in four other projects passed. These counts are separate from the 14-project sample.

```sh
# 20 passed, exit 0
node scripts/verify.mjs --exec --task batch-b -- npx jest --config libs/backend/agent-sdk/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/agent-sdk/src/lib/di/register.compaction-boundary-registry.smoke.spec.ts libs/backend/agent-sdk/src/lib/di/register.codex-runtime.spec.ts

# 38 passed, exit 0
node scripts/verify.mjs --exec --task batch-b -- npx jest --config libs/backend/persistence-sqlite/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/persistence-sqlite/src/lib/bots/sqlite-bot-repository.spec.ts libs/backend/persistence-sqlite/src/lib/session-store/codex-usage-scope.repository.spec.ts

# 7 passed, exit 0
node scripts/verify.mjs --exec --task batch-b -- npx jest --config libs/shared/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/shared/src/testing/time/freeze-time.spec.ts libs/shared/src/testing/index.spec.ts

# 8 passed, exit 0
node scripts/verify.mjs --exec --task batch-b -- npx jest --config libs/backend/agent-generation/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/agent-generation/src/lib/types/enhanced-prompts.types.spec.ts libs/backend/agent-generation/src/lib/services/agent-recommendation.service.spec.ts
```

## Nx configuration, lint and formatting

Nx resolved the expected agent-sdk command with cache enabled and the upstream production input. No Nx targets ran. ESLint passed for both changed TypeScript files. Prettier passed across Batch B's files after formatting, including existing layout in the Electron project file.

```sh
NX_DAEMON=false npx nx show project @ptah-extension/agent-sdk --json | node -e "const p = JSON.parse(require('fs').readFileSync(0, 'utf8')); console.log(p.targets['typecheck-spec'])"
node scripts/verify.mjs --exec --task batch-b -- npx eslint libs/backend/agent-generation/src/lib/interfaces/index.ts libs/backend/agent-generation/src/lib/services/enhanced-prompts/index.ts
npx prettier --write apps/ptah-electron/project.json .ptah/specs/TASK_2026_2593_c4d5/batch-b-report.md
npx prettier --check .github/workflows/ci.yml nx.json {apps/ptah-electron,libs/backend/acp-runtime,libs/backend/agent-generation,libs/backend/agent-sdk,libs/backend/auth-providers,libs/backend/bots,libs/backend/cli-agent-runtime,libs/backend/cli-engine,libs/backend/codex-runtime,libs/backend/cron-scheduler,libs/backend/gateway-chat-bridge,libs/backend/harness-sync,libs/backend/knowledge-contracts,libs/backend/knowledge-ingestion,libs/backend/lane-outcomes,libs/backend/lane-routing,libs/backend/local-model-roles,libs/backend/memory-contracts,libs/backend/memory-curator,libs/backend/messaging-gateway,libs/backend/output-styles,libs/backend/persistence-sqlite,libs/backend/platform-cli,libs/backend/platform-core,libs/backend/platform-electron,libs/backend/plugin-marketplace,libs/backend/provider-session-contracts,libs/backend/remote-access,libs/backend/remote-machines,libs/backend/review-contracts,libs/backend/review-core,libs/backend/review-github,libs/backend/rpc-handlers,libs/backend/session-organization,libs/backend/settings-core,libs/backend/skill-synthesis,libs/backend/task-end-hook,libs/backend/task-specs,libs/backend/thoth-runtime,libs/backend/tool-output-reducers,libs/backend/usage-analytics,libs/backend/user-layer-composition,libs/backend/voice-providers,libs/backend/vscode-core,libs/backend/vscode-lm-tools,libs/backend/windows-job-native,libs/backend/worker-host,libs/backend/worker-runtime,libs/backend/workspace-intelligence,libs/shared,libs/worker-protocol}/{project.json,tsconfig.spec.json} libs/backend/agent-generation/src/lib/interfaces/index.ts libs/backend/agent-generation/src/lib/services/enhanced-prompts/index.ts .ptah/specs/TASK_2026_2593_c4d5/batch-b-report.md
```

## Other worktree changes

The task directory and context were present at the start. Concurrent changes observed outside Batch B include `CLAUDE.md`, `jest.preset.js`, `scripts/verify-lock.mjs`, `scripts/verify-lock.test.mjs`, `scripts/verify.mjs`, `scripts/jest-cache.cjs` and `scripts/jest-cache.test.mjs`. I left those changes untouched. No matching CLI skill was missing. I used the workspace Nx architecture skill.

## PR 1992 CI fix for dynamic imports

Of the 51 migrated spec configs, only platform-core and platform-electron used `module: node16`. With `isolatedModules` enabled, ts-jest preserved native `import()` in those projects. Jest then failed with “A dynamic import callback was invoked without --experimental-vm-modules”.

Both `libs/backend/platform-core/tsconfig.spec.json` and `libs/backend/platform-electron/tsconfig.spec.json` now match settings-core's `module: commonjs` and `moduleResolution: node10`. This lets ts-jest compile dynamic imports to CommonJS. Both configs passed `npx tsc --noEmit --project` without a local deprecation override or spec edits.

Focused Jest runs used the verification lock, each project's Jest config, and `--runInBand --coverage=false --runTestsByPath`.

| Project           | Specs                                                          | Tests passed |
| ----------------- | -------------------------------------------------------------- | -----------: |
| platform-core     | process-tree-reaper                                            |           16 |
| platform-electron | electron-file-system, electron-workspace, electron-file-dialog |          111 |

All four suites passed. Node emitted a module-loading warning for `libs/backend/platform-core/jest.config.ts` during the successful run. Prettier passed on both configs and this report. The coordinator will run both full suites.
