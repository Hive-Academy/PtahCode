# Batch B6b Report — Cron Default Model & Routing-Rule Model Cap (issue #1734 item 5)

Worktree: `/home/amun/ptah-extension/.claude-worktrees/lane-routing-burn-1734` (branch `feat/lane-routing-burn-1734`).  
Task folder: `.ptah/specs/TASK_2026_2430_ac97/`

## Skill availability
- `nx-workspace-architect`: available locally at `.claude/skills/nx-workspace-architect/SKILL.md`.
- `javascript-typescript-jest`, `zod`, `typescript-advanced-types`: not installed locally (verified via `ptah_search_files` on `**/*SKILL.md` and session `<skills>` list); followed existing project conventions.

## Files changed
All edits are strictly inside the B6b write set:
1. `libs/backend/cron-scheduler/src/lib/di/tokens.ts`
   - Added `CRON_TOKENS.CRON_MODEL_CAP = Symbol.for('PtahCronModelCap')`.
2. `libs/backend/cron-scheduler/src/lib/job-runner.ts`
   - Added two optional constructor dependencies following the existing optional-ctor precedent:
     - `@inject(PLATFORM_TOKENS.WORKSPACE_PROVIDER, { isOptional: true }) workspaceSettings: IWorkspaceProvider | null = null`
     - `@inject(CRON_TOKENS.CRON_MODEL_CAP, { isOptional: true }) modelCap: ScheduledModelCapPort | null = null`
   - Implemented model resolution precedence in `JobRunner.dispatch`:
     1. `job.providerId` / `job.model` (unchanged: pinned provider uses `resolveForProvider` with `job.model ?? undefined`; non-pinned job with `job.model` uses `resolveForPath(workspaceRoot, { requestedModel: job.model })`).
     2. `cron.defaultModel` setting via `workspaceSettings.getConfiguration('ptah', 'cron.defaultModel')` when non-empty (trimmed) and no `job.model` / `job.providerId` is set, passed as `requestedModel` to `resolveForPath`. Unreadable settings log a warning and degrade to workspace default.
     3. Workspace default (`resolveForPath(workspaceRoot)` with 1 argument, preserving existing call shape).
   - Applied `modelCap.capModel(model, workspaceRoot)` after initial resolution (clamping down only, including `job.model` pins):
     - When `capped: true`, re-resolves the capped tier alias (`'haiku' | 'sonnet' | 'opus'`) through the same resolver path (`resolveForProvider` for provider-pinned jobs, `resolveForPath` otherwise) so the active provider receives a concrete model id and matching auth.
     - If re-resolution throws or echoes back the uncapped `originalModel` unchanged (e.g., a third-party `resolveForPath` catalog that ignores tier aliases), falls back to the capped alias directly so the run never silently executes above the cap.
     - Logs `[cron-scheduler] cron model capped by routing rules` at `info` with `{ jobId, runId, originalModel, cappedAlias, resolvedModel }`.
     - Appends `\n[model-cap] capped <originalModel> -> <resolvedModel> (<cappedAlias>)` (or `\n[model-cap] capped <originalModel> -> <resolvedModel>` when equal) to the returned run summary after `verifyOutputs` runs on the raw agent output (so marker checks are unaffected).
     - If `modelCap.capModel` throws, logs a warning and leaves the resolved model uncapped.
3. `libs/backend/cron-scheduler/src/lib/job-runner.spec.ts`
   - Extended `makeHarness` with optional `workspaceSettings` and `modelCap` parameters (defaulting to omitted for existing tests) plus `resolveForProvider` and exposed `logger` mocks.
   - Added 11 focused tests covering: `cron.defaultModel` usage, `job.model > cron.defaultModel > workspace default` precedence, whitespace/empty `cron.defaultModel`, `job.providerId` unchanged, throwing settings reader degradation, Opus -> Sonnet clamping + concrete id re-resolution + logging + run summary note + `requiredOutputs` marker compatibility, provider-pinned re-resolution, uncapped-echo fallback to alias, uncapped no-op path, throwing `modelCap` degradation, and no-optional-deps CLI path.
4. `apps/ptah-electron/src/di/phase-2-libraries.ts`
   - Exported `registerElectronCronModelCap(container)` registering `CRON_TOKENS.CRON_MODEL_CAP` via `useFactory: (c) => c.resolve<ScheduledModelCapPort>(LANE_ROUTING_TOKENS.ROUTING_RULES_MODEL_CAP)`.
   - Invoked `registerElectronCronModelCap(container)` right before `registerCronSchedulerServices(container, logger)` (line 834, well after `registerLaneRoutingServices(container, logger)` at line 437).
5. `apps/ptah-electron/src/di/container.smoke.spec.ts`
   - Added `Electron DI — cron model cap (TASK_2026_2430)` suite pinning:
     - Phase-2 source ordering (`registerLaneRoutingServices` < `registerElectronCronModelCap` < `registerCronSchedulerServices`).
     - Real container resolution: `CRON_TOKENS.CRON_MODEL_CAP` resolves to the exact `RoutingRulesModelCap` singleton from `LANE_ROUTING_TOKENS.ROUTING_RULES_MODEL_CAP`, injects into `CRON_TOKENS.CRON_JOB_RUNNER` alongside `PLATFORM_TOKENS.WORKSPACE_PROVIDER`, and clamps `claude-opus-4-6` to `{ model: 'sonnet', capped: true }` while leaving `claude-haiku-4-5` uncapped under a global `maxTier: 'sonnet'` rule.

### Unchanged from the optional write set
- `libs/backend/cron-scheduler/src/index.ts`: `CRON_TOKENS` is already re-exported.
- `libs/backend/platform-core/src/file-settings-keys.ts` (+ spec / `file-settings-manager.ts`): `cron.defaultModel` (default `''`) already existed from B1 (lines 160 and 406 of `file-settings-keys.ts`, line 428 of `file-settings-keys.spec.ts`).
- `apps/ptah-electron/src/di/expected-resolvable.ts`: intentionally untouched per plan (optional ports stay out of `expected-resolvable.ts` and are pinned in `container.smoke.spec.ts`).
- `libs/backend/cli-engine` / `libs/backend/platform-cli`: untouched; both new `JobRunner` constructor deps are optional.

## Design notes
- **`job.model` + cap semantics**: `job.model` remains the job's choice over `cron.defaultModel` and the workspace default, except that an active global `routingRules` `maxTier` cap clamps any resolved model above the cap down to the cap tier (documented in `job-runner.ts` and pinned in `job-runner.spec.ts`).
- **Library boundary preservation**: `cron-scheduler` imports only `ScheduledModelCapPort` from `@ptah-extension/shared` and `IWorkspaceProvider` from `@ptah-extension/platform-core` — zero imports from `@ptah-extension/lane-routing`. The concrete `RoutingRulesModelCap` binding lives solely in `apps/ptah-electron/src/di/phase-2-libraries.ts`.

## Verification commands & results

1. **Cron-scheduler focused Jest tests** — **PASS** (`exit 0`, 1/1 suite, 67/67 tests)  
   Log: `.ptah/tmp/b6b-cron-jest.log`
   ```bash
   npx jest --config libs/backend/cron-scheduler/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cron-scheduler/src/lib/job-runner.spec.ts
   ```

2. **Electron DI container smoke test** — **PASS** (`exit 0`, 1/1 suite, 103/103 tests)  
   Log: `.ptah/tmp/b6b-electron-smoke.log`
   ```bash
   npx jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/di/container.smoke.spec.ts
   ```

3. **TypeScript typecheck — `cron-scheduler` (`tsconfig.lib.json` & `tsconfig.spec.json`)** — **PASS** (`exit 0`, 0 errors)  
   Log: `.ptah/tmp/b6b-cron-tsc.log`
   ```bash
   npx tsc --noEmit --project libs/backend/cron-scheduler/tsconfig.lib.json
   npx tsc --noEmit --project libs/backend/cron-scheduler/tsconfig.spec.json
   ```

4. **TypeScript typecheck — `ptah-electron` (`tsconfig.app.json`)** — **PASS** (`exit 0`, 0 errors)  
   Log: `.ptah/tmp/b6b-electron-tsc.log`
   ```bash
   npx tsc --noEmit --project apps/ptah-electron/tsconfig.app.json
   ```

5. **TypeScript typecheck — `ptah-electron` (`tsconfig.spec.json`)** — **PASS** (`exit 0`, 0 errors)  
   Log: `.ptah/tmp/b6b-electron-spec-tsc.log`
   ```bash
   npx tsc --noEmit --project apps/ptah-electron/tsconfig.spec.json
   ```

6. **TypeScript typecheck — `cli-engine` & `platform-cli` (`tsconfig.lib.json`)** — **PASS** (`exit 0`, 0 errors)  
   Log: `.ptah/tmp/b6b-cli-tsc.log`
   ```bash
   npx tsc --noEmit --project libs/backend/cli-engine/tsconfig.lib.json
   npx tsc --noEmit --project libs/backend/platform-cli/tsconfig.lib.json
   ```

7. **ESLint on all 5 changed files** — **PASS** (`exit 0`, 0 errors, 1 pre-existing `max-lines` warning on `apps/ptah-electron/src/di/phase-2-libraries.ts`)  
   Log: `.ptah/tmp/b6b-eslint.log`
   ```bash
   npx eslint \
     libs/backend/cron-scheduler/src/lib/di/tokens.ts \
     libs/backend/cron-scheduler/src/lib/job-runner.ts \
     libs/backend/cron-scheduler/src/lib/job-runner.spec.ts \
     apps/ptah-electron/src/di/phase-2-libraries.ts \
     apps/ptah-electron/src/di/container.smoke.spec.ts
   ```

## Open questions
None.
