# Code Logic Review — TASK_2026_2376_e01a

- **Review scope:** Phase and final whole-task pre-push code-logic review
- **Worktree:** `<worktree>`
- **Base commit:** `b29b20756`
- **Reviewed HEAD:** `025c06972` (commits `7ac632137` and `025c06972`)
- **Author / Reviewer:** Codex (author) / Gemini (independent reviewer)
- **Acceptance note:** Final acceptance remains the coordinator's decision.

## Verdict

**REVISE**

The narrowed health-admission exception in `libs/backend/agent-sdk/src/lib/helpers/sdk-query-runner.service.ts` is surgical, preserves all auth-isolation, stale-Codex refusal, provenance, concurrency-admission, cancellation, and error-propagation invariants, and only admits the exact legacy Codex native-runtime-required error when explicit `input.auth` is provided.

However, tracing the full startup and launch path through `SdkAgentAdapter.initialize()` and `SdkModuleLoader.getCliJsPath()` exposes a **Serious** packaged-Electron defect newly made reachable by this change: when `SdkAgentAdapter.initialize()` returns early on the legacy Codex auth failure, it skips both `claudeCliPath` detector configuration and the bundled `cli.js` fallback (`path.join(this.platformInfo.extensionPath, 'cli.js')`), and `SdkModuleLoader.getCliJsPath()` does not implement either fallback.

---

## Findings

### Blocking

None.

### Serious

1. **Early return in `SdkAgentAdapter.initialize()` skips `claudeCliPath` configuration and bundled `cli.js` fallback for admitted explicit-auth one-shots in packaged Electron**
   - **Locations:**
     - `libs/backend/agent-sdk/src/lib/sdk-agent-adapter.ts:727-776`
     - `libs/backend/agent-sdk/src/lib/helpers/sdk-query-runner.service.ts:438-452, 770`
     - `libs/backend/agent-sdk/src/lib/helpers/sdk-module-loader.ts:124-156`
   - **Mechanism:**
     1. When main chat uses Codex and legacy proxy auth is unavailable, `SdkAgentAdapter.initialize()` records `status: 'error'` with `CODEX_NATIVE_RUNTIME_REQUIRED_MESSAGE` and returns `false` at `sdk-agent-adapter.ts:727-738` **before** lines `740-776`.
     2. Lines `743-776` are the only place in the runtime that:
        - reads `this.config.get<string>('claudeCliPath')` and calls `this.cliDetector.configure({ configuredPath })` (`sdk-agent-adapter.ts:743-746`), and
        - falls back to the packaged bundled CLI at `path.join(this.platformInfo.extensionPath, 'cli.js')` when no external system Claude CLI is installed (`sdk-agent-adapter.ts:758-776`).
     3. Previously, `verifyHealth()` rejected all one-shots whenever `health.status !== 'available'`, so `runtimeState.getCliJsPath() === null` in that branch was unreachable at launch time.
     4. With this change, an explicit-auth Setup query passes `verifyHealth(input.auth)` and reaches `sdk-query-runner.service.ts:438-440`:
        ```ts
        const cliJsPath =
          this.runtimeState.getCliJsPath() ??
          (await this.moduleLoader.getCliJsPath());
        ```
        Because `runtimeState.getCliJsPath()` is `null`, it delegates to `SdkModuleLoader.getCliJsPath()` (`sdk-module-loader.ts:134-156`), which only calls `this.cliDetector.findExecutable()` (without `configuredPath` and without any `extensionPath/cli.js` bundled fallback) and caches `this.cachedCliJsPath = null` on miss.
     5. `options.pathToClaudeCodeExecutable` then becomes `undefined` (`sdk-query-runner.service.ts:770`). As documented in `sdk-module-loader.ts:128-130`, `pathToClaudeCodeExecutable` is required to override the bundled SDK's baked-in `import.meta.url` resolution, which fails in production builds.
   - **Impact:** On a developer machine with a standalone global `claude` CLI on `PATH`, `cliDetector.findExecutable()` masks this defect. On a clean packaged Electron host without an externally installed Claude CLI (or with a user-configured `claudeCliPath`), explicit-auth Setup queries will still fail at CLI launch despite passing `verifyHealth`.
   - **Suggested fix:** Populate CLI detection (`configuredPath`, `findExecutable()`, and the bundled `extensionPath/cli.js` fallback -> `runtimeState.setCliJsPath(...)`) before the `!authResult.configured` early return in `SdkAgentAdapter.initialize()` (CLI path detection does not depend on main-chat auth), or route `SdkModuleLoader.getCliJsPath()` through the same configured-path + bundled-`cli.js` fallback. Add a focused regression test covering `runtimeState.getCliJsPath()` / bundled fallback under the Codex auth error path.

### Minor

1. **`runOneShot()` probes `moduleLoader.getCliJsPath()` before `verifyHealth(input.auth)` rejects**
   - **Locations:** `libs/backend/agent-sdk/src/lib/helpers/sdk-query-runner.service.ts:438-452`, `libs/backend/agent-sdk/src/lib/helpers/sdk-module-loader.ts:134-156`
   - **Detail:** Pre-existing ordering resolves `cliJsPath` (lines `438-440`) before calling `this.verifyHealth(input.auth)` (line `452`). When `runtimeState.getCliJsPath()` is `null` (such as under the Codex-error health state), even a rejected implicit one-shot invokes `cliDetector.findExecutable()` and populates `SdkModuleLoader.cachedCliJsPath` (potentially caching `null` before `claudeCliPath` is ever configured) before immediately throwing `SdkError`. Moving `this.verifyHealth(input.auth)` ahead of `cliJsPath` resolution avoids wasted probing and premature `null` caching on rejected runs.

---

## Core Invariant Verification

| Requirement | Status | Source Evidence |
|---|---|---|
| Exact legacy Codex-auth exception only | Verified | `sdk-query-runner.service.ts:632-638` requires truthy `auth`, `health.status === 'error'`, and strict `health.errorMessage === CODEX_NATIVE_RUNTIME_REQUIRED_MESSAGE`. |
| Retains `initializing` / non-`available` / unrelated `error` rejections | Verified | `sdk-query-runner.service.ts:640-646` throws `SdkError` for all other statuses or error messages, and whenever `input.auth` is absent. |
| Retains real module / CLI / launch failures | Verified (with Serious caveat above on bundled `cli.js`) | `sdk-query-runner.service.ts:454, 505-517` still calls `moduleLoader.getQueryFunction()` and `queryFn(...)`; errors propagate out of `runOneShot` after revoking `credentialSubject` (`547-550`). |
| Retains stale Codex placeholder refusal | Verified | `sdk-query-runner.service.ts:392-399` in `launch()` checks `(options.env ?? process.env)['ANTHROPIC_AUTH_TOKEN'] === CODEX_PROXY_TOKEN_PLACEHOLDER` before `onProviderSubmit` and `queryFn`, throwing `AuthRequiredError` with `providerId: 'openai-codex'`. |
| Credential isolation | Verified | `sdk-query-runner.service.ts:159-170, 698-716, 771-786`: `authEnv = input.auth?.env ?? this.authEnv`; `clearLeakedProviderIdentity(process.env, input.auth.env)` blanks ambient `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_BASE_URL` not set by `input.auth.env`; `buildTierEnvDefaults`, `resolveModelId`, and `buildOneShotSystemPrompt` use the override env. |
| Selected-provider provenance | Verified | `sdk-query-runner.service.ts:506-512` invokes `onProviderSubmit` inside `launch()` (after the stale-Codex gate) with `input.auth?.providerId ?? getActiveProviderId(options.env ?? {}) ?? ANTHROPIC_DIRECT_PROVIDER_ID` and `options.model`. `scheduleProvenance` (`654-689`) is untouched. |
| Normal admission & concurrency gating | Verified | `SdkRuntimeStateService.setHealth` (`sdk-runtime-state.service.ts:26-29`) sets `_initialized = true`, so `InternalQueryService.isInitialized()` stays `true`. `InternalQueryService.execute()` (`internal-query.service.ts:115-149`) acquires its slot before `runOneShot()` and releases in `catch` (line `144`) or `holdSlotUntilDone` (`234-261`). |
| Cancellation & error propagation | Verified | `InternalQueryService.execute` checks `abortController.signal.aborted` (`120-125`) and passes `signal` to `gate.acquire` (`202`). `runOneShot` checks `abortController.signal.aborted` before launch (`470-475`) and revokes `credentialSubject` in `catch`/`finally`/`abort`/`close` (`528-550`). `MultiPhaseAnalysisService` (`multi-phase-analysis.service.ts:977-1043`) propagates master abort, captures non-aborted phase errors into `capture.resultError`, and always clears timeout/listeners. |

---

## Logic & Failure Analysis (5 Questions)

1. **Could an unrelated SDK initialization or auth failure accidentally slip through `verifyHealth(input.auth)`?**
   No. The bypass at `sdk-query-runner.service.ts:632-638` requires all three conditions: `Boolean(auth)`, `health.status === 'error'`, and strict string equality `health.errorMessage === CODEX_NATIVE_RUNTIME_REQUIRED_MESSAGE`. `status: 'initializing'`, `status: 'unavailable'`, empty/undefined `errorMessage`, or any other error string still throws `SdkError`.

2. **What happens if an explicit-auth caller passes a stale Codex placeholder token (`CODEX_PROXY_TOKEN_PLACEHOLDER`) while shared health carries the Codex error?**
   `verifyHealth(input.auth)` passes, `buildOneShotOptions` places the placeholder in `options.env`, and `launch()` (`sdk-query-runner.service.ts:392-399`) refuses it synchronously with `AuthRequiredError` (`providerId: 'openai-codex'`) before `onProviderSubmit` or `queryFn` runs. `runOneShot`'s `catch` revokes `credentialSubject` (`548`) and `InternalQueryService.execute` releases its concurrency slot (`144`). Note that `moduleLoader.getQueryFunction()` and `resolveSessionCapabilityPolicy()` now execute before that refusal (previously short-circuited by `verifyHealth`), which is harmless on valid installs and ensures `AuthRequiredError` (not `SdkError`) is raised.

3. **Can main-chat Codex proxy credentials in `process.env` or `this.authEnv` leak into an explicit Anthropic Setup run?**
   No for the three provider identity keys: `authEnv` selects `input.auth.env` instead of `this.authEnv` (`sdk-query-runner.service.ts:698`), and `clearLeakedProviderIdentity(process.env, input.auth.env)` (`159-170, 774-776`) explicitly sets any ambient `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, or `ANTHROPIC_BASE_URL` missing from `input.auth.env` to `undefined`. `settingSources` (`787-789`) and `CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS` (`779-785`) also derive from `effectiveBaseUrl` of the override rather than `this.authEnv`.

4. **What fails when `SdkAgentAdapter.initialize()` aborts early on the Codex error in packaged Electron without a global Claude CLI?**
   As detailed in Serious Finding #1, `runtimeState.getCliJsPath()` stays `null`, `cliDetector.configure({ configuredPath })` is skipped, and `moduleLoader.getCliJsPath()` only queries `cliDetector.findExecutable()` without checking `path.join(this.platformInfo.extensionPath, 'cli.js')`. `pathToClaudeCodeExecutable` degrades to `undefined`, exposing the bundled SDK's `import.meta.url` failure mode in packaged Electron.

5. **How do timeout, master cancellation, and post-launch failures behave across `MultiPhaseAnalysisService` -> `InternalQueryService` -> `SdkQueryRunner`?**
   `MultiPhaseAnalysisService` (`multi-phase-analysis.service.ts:977-1043`) arms `phaseTimeoutHandle` and links `masterAbortController` before `internalQueryService.execute(...)`. Aborts during slot queuing reject in `gate.acquire`, aborts before launch throw `DOMException(..., 'AbortError')` in `InternalQueryService:121` or `SdkQueryRunner:471`, and stream/close paths always release the concurrency slot (`internal-query.service.ts:241, 251, 258`) and revoke `credentialSubject` (`sdk-query-runner.service.ts:528, 533, 543, 548`). No leak or swallowed error is introduced by this diff.

---

## Callers & Runtime Path Traced

- `libs/backend/agent-generation/src/lib/services/wizard/multi-phase-analysis.service.ts:324-360, 960-1045` — builds `analysisPair` and `auth` from `snapshot`, invokes `internalQueryService.execute({ ..., abortController: phaseAbortController, auth })`, handles master abort vs phase timeout vs non-aborted error recording.
- `libs/backend/agent-sdk/src/lib/internal-query/internal-query.service.ts:1-328` — `isInitialized()` delegates to `runner.isInitialized()`; `execute()` acquires concurrency slot, checks pre-launch abort, forwards `auth`, `abortController`, `onProviderSubmit`, `dispatch`, `toolAccess`, `includeConnectors` to `runner.runOneShot()`, releases slot on error or stream/abort/close completion.
- `libs/backend/agent-sdk/src/lib/helpers/sdk-query-runner.service.ts:1-800` — `runOneShot()`, `verifyHealth(input.auth)`, `buildOneShotOptions()`, `clearLeakedProviderIdentity()`, `launch()`, `isInitialized()`, `scheduleProvenance()`.
- `libs/backend/agent-sdk/src/lib/sdk-agent-adapter.ts:717-830` — `initialize()` auth configuration, early error return on `!authResult.configured`, and post-auth CLI detection / `configuredPath` / bundled `cli.js` fallback.
- `libs/backend/agent-sdk/src/lib/helpers/sdk-runtime-state.service.ts:1-47` — `_cliJsPath`, `_health`, `_initialized` (`setHealth` sets `_initialized = true`).
- `libs/backend/agent-sdk/src/lib/helpers/sdk-module-loader.ts:1-173` — `getQueryFunction()` and `getCliJsPath()` (`cliDetector.findExecutable()` only, caches result including `null`).
- `libs/backend/agent-sdk/src/lib/detector/` — verified via symbol grep that `configuredPath` is only set via `ClaudeCliDetector.configure()` and no bundled `extensionPath/cli.js` fallback exists inside `detector/`.

---

## Style & Maintenance Notes

- Production code cleanly imports and compares against `CODEX_NATIVE_RUNTIME_REQUIRED_MESSAGE` (`sdk-query-runner.service.ts:69, 635`) rather than duplicating a raw string.
- In `libs/backend/agent-sdk/src/lib/helpers/sdk-query-runner.service.spec.ts:852`, `codexError` is written as a string literal rather than importing `CODEX_NATIVE_RUNTIME_REQUIRED_MESSAGE`; acceptable as a regression pin against copy drift, though importing the constant would match production style.
- Commit `025c06972` contains only task verification docs and Prettier line-wrapping of an existing assertion (`sdk-query-runner.service.spec.ts:1464-1470`), consistent with `test-report.md` and `decisions.md`.
- Task records properly use `<worktree>` placeholders with no leaked user home paths.

---

## Evidence vs. Inference & Review Limits

### Direct Evidence Observed
- Read `CLAUDE.md` and task records (`context.md`, `batches.md`, `decisions.md`, `task.md`, `implementation-report.md`, `test-report.md`) in `<worktree>`.
- Inspected `git rev-parse HEAD` (`025c069727a5ac976cbc5571b1689d79a8d8ebfe`), `git status --short`, `git log --oneline b29b20756..025c06972`, `git diff --stat b29b20756...025c06972`, and the full production diff in `sdk-query-runner.service.ts`.
- Read `sdk-query-runner.service.ts:1-800`, `internal-query.service.ts:1-328`, `sdk-module-loader.ts:1-173`, `sdk-agent-adapter.ts:717-830`, `sdk-runtime-state.service.ts:1-47`, and `multi-phase-analysis.service.ts:324-360, 960-1045`.

### Recorded (Not Re-run by Reviewer)
- Focused runner suite (`71 passed`), coordinator `npm run verify -- --related -p @ptah-extension/agent-sdk`, and six scoped `lint,typecheck` tasks for `@ptah-extension/agent-sdk,ptah-electron,ptah-extension-webview` are recorded as passing in `implementation-report.md` and `test-report.md`; not re-executed here per review constraints.
- **No inference of packaged runtime success:** Packaged Electron rebuild, native/WASM/ONNX checks, and live Setup rehearsal have not run yet, and Serious Finding #1 directly affects packaged hosts without a global Claude CLI.

### Review Limits
- To stay within the 12-tool-call review budget, combined command outputs truncated three middle slices: `sdk-query-runner.service.ts:801-967` (unchanged post-options private helpers), `oauth-proxy.strategy.ts:40-100`, and the middle test cases of the new `describe('runOneShot — provider admission')` block in `sdk-query-runner.service.spec.ts` (first test and final stale-Codex test were inspected directly; intermediate tests are evidenced via `implementation-report.md` and `test-report.md`).
- No runtime tests, builds, or packaged Electron binaries were executed in this review.
