# Code Logic Review — TASK_2026_2376_e01a (FINAL Recheck)

- **Review scope:** Independent FINAL whole-task code-logic recheck (one planned revision pair after initial `REVISE` in `code-review.md`)
- **Worktree:** `<worktree>`
- **Branch:** `fix/e01-setup-auth-isolation`
- **Base commit:** `b29b20756`
- **Reviewed HEAD:** `025c069727a5ac976cbc5571b1689d79a8d8ebfe` (`025c06972`, commits `7ac632137` and `025c06972`) plus uncommitted revision working tree
- **Author / Reviewer:** Codex (author) / Gemini (independent reviewer, different model family)
- **Acceptance note:** Final verification, commit/push/PR, and packaged Electron regression remain coordinator-owned.

## Reviewed File SHA-256 Digests

These digests pin the exact five changed source and spec files inspected in `<worktree>` at `HEAD 025c069727a5ac976cbc5571b1689d79a8d8ebfe` + working tree:

| File | SHA-256 |
|---|---|
| `libs/backend/agent-sdk/src/lib/sdk-agent-adapter.ts` | `e15a67d0189933734f0e4e2515fb8097bda32e329fff1f01926649bf51533202` |
| `libs/backend/agent-sdk/src/lib/sdk-agent-adapter.spec.ts` | `79ac09594a57d398074619fb35e3f5861c6475a6ea3268a9f6fcbea21a5e623c` |
| `libs/backend/agent-sdk/src/lib/helpers/sdk-query-runner.service.ts` | `b713741304a80cfa32c0c494c4977b057d36de47d24e99d48e2d84cede434a7a` |
| `libs/backend/agent-sdk/src/lib/helpers/sdk-query-runner.service.spec.ts` | `ebabbfbfe179738f8855aeb5cb0e462a949fbb47a6c3836a100f02f6afd9b219` |
| `libs/backend/agent-sdk/src/lib/legacy-runtime-auth.spec.ts` | `f79be03675b3a2dd28569ca723c2c32d2a0f469cd763675f6adb3a12b0a596a5` |

---

## Verdict

**APPROVED**

Both findings from the initial review (`code-review.md`) are cleanly resolved in the current full diff against `b29b20756`:

1. `SdkAgentAdapter.doInitialize()` now configures `claudeCliPath`, runs `cliDetector.findExecutable()`, and falls back to bundled `path.join(this.platformInfo.extensionPath, 'cli.js')` into `runtimeState.setCliJsPath(...)` **before** returning `false` on `!authResult.configured`, while preserving the single failed initialization event, `status: 'error'` health with `authResult.errorMessage`, `this.initialized = false`, and skipping default-model lookup.
2. `SdkQueryRunner.runOneShot()` now enforces `this.verifyHealth(input.auth)` **before** resolving `cliJsPath` via `runtimeState` or `moduleLoader.getCliJsPath()`, preventing wasted probing and premature `cachedCliJsPath = null` caching on rejected runs.
3. No new Blocking or Serious defects were introduced. All auth-isolation, exact Codex-only exception, stale-Codex placeholder refusal, provenance, cancellation, concurrency, and error-propagation invariants hold across the full diff.

---

## Disposition of Prior Review Findings

| Prior Finding | Severity | Disposition | Verification Evidence |
|---|---|---|---|
| Early return in `SdkAgentAdapter.initialize()` skipped `claudeCliPath` configuration and bundled `extensionPath/cli.js` fallback for admitted explicit-auth one-shots | Serious | **FIXED** | `libs/backend/agent-sdk/src/lib/sdk-agent-adapter.ts:741-791, 840-857`; regression tests at `libs/backend/agent-sdk/src/lib/sdk-agent-adapter.spec.ts:639-690` (`configured` and `bundled` sources with no global CLI); updated assertion at `libs/backend/agent-sdk/src/lib/legacy-runtime-auth.spec.ts:84`. |
| `runOneShot()` probed `moduleLoader.getCliJsPath()` before `verifyHealth(input.auth)` rejected | Minor | **FIXED** | `libs/backend/agent-sdk/src/lib/helpers/sdk-query-runner.service.ts:439-443`; regression assertions at `libs/backend/agent-sdk/src/lib/helpers/sdk-query-runner.service.spec.ts:907-925` verifying `runtimeState.getCliJsPath`, `moduleLoader.getCliJsPath`, and `moduleLoader.getQueryFunction` are never called on rejected implicit or unrelated-error runs. |

---

## New Findings

### Blocking

None.

### Serious

None.

### Minor (Non-Blocking Observations)

1. **Defensive `catch` auth-error retention lacks a direct unit test and does not coalesce `undefined` `errorMessage`**
   - **Location:** `libs/backend/agent-sdk/src/lib/sdk-agent-adapter.ts:850-853`
   - **Detail:** If `authResult.configured === false` and CLI discovery subsequently throws, `errorMessage: authResult?.configured === false ? authResult.errorMessage : errorObj.message` preserves `authResult.errorMessage` (good for keeping the Codex/main-chat auth failure intact while logging and capturing `errorObj` in Sentry). Two small caveats: (a) if an auth provider ever returned `{ configured: false }` with `errorMessage: undefined`, `errorMessage` would remain `undefined` rather than falling back via `authResult.errorMessage ?? errorObj.message`, and (b) this catch path is not directly covered by a unit test in `sdk-agent-adapter.spec.ts`. Neither breaks safety (`undefined` still fails `verifyHealth` strict equality against `CODEX_NATIVE_RUNTIME_REQUIRED_MESSAGE`).

2. **Full-file Prettier reformatting enlarges the diff stat on `sdk-agent-adapter.ts` and `sdk-agent-adapter.spec.ts`**
   - **Locations:** `libs/backend/agent-sdk/src/lib/sdk-agent-adapter.ts` (`400` changed lines) and `libs/backend/agent-sdk/src/lib/sdk-agent-adapter.spec.ts` (`604` changed lines)
   - **Detail:** A whitespace- and trailing-comma-stripped comparison against `b29b20756` confirms **zero** semantic changes outside `doInitialize()` (`sdk-agent-adapter.ts:720-858`) and the two added imports plus new `it.each(['configured', 'bundled'])` test (`sdk-agent-adapter.spec.ts:31, 70, 639-690`). Because `.husky/pre-commit` runs `lint-staged` / Prettier on staged files, this formatting churn is benign and expected for touched legacy-formatted files, though reviewers should note it when scanning line counts.

---

## Requirements & Invariant Verification

| Requirement | Status | Source Evidence |
|---|---|---|
| Exact Codex-only health exception | Verified | `sdk-query-runner.service.ts:629-639`: requires truthy `auth`, `health.status === 'error'`, and strict `health.errorMessage === CODEX_NATIVE_RUNTIME_REQUIRED_MESSAGE`. |
| Default guard for implicit / initializing / unrelated errors | Verified | `sdk-query-runner.service.ts:641-647`: throws `SdkError` whenever `input.auth` is absent, `health.status` is `'initializing'` or any non-`'available'` value, or `errorMessage` differs. |
| Health admission precedes CLI lookup and SDK loading | Verified | `sdk-query-runner.service.ts:439-455`: `this.verifyHealth(input.auth)` runs before `runtimeState.getCliJsPath()`, `moduleLoader.getCliJsPath()`, and `moduleLoader.getQueryFunction()`. |
| Startup ordering & packaged/configured CLI resolution on auth failure | Verified | `sdk-agent-adapter.ts:731-791`: `configureAuthentication` -> `resolveActiveAuth` -> `config.get('claudeCliPath')` + `cliDetector.configure` + `cliDetector.findExecutable()` + bundled `path.join(this.platformInfo.extensionPath, 'cli.js')` fallback -> `runtimeState.setCliJsPath(...)` -> `!authResult.configured` early return. |
| Initialization events, health state, and catch error retention | Verified | `sdk-agent-adapter.ts:780-791, 840-857`: on `!authResult.configured`, sets `status: 'error'` with `authResult.errorMessage`, emits exactly one `initialized` event (`success: false`), keeps `this.initialized = false`, skips default-model lookup, returns `false`; `runtimeState.setHealth` sets `_initialized = true` (`sdk-runtime-state.service.ts:26-29`); discovery throw in `catch` captures/logs `errorObj`, retains `authResult.errorMessage`, emits one `success: false` event, returns `false`. |
| Credential isolation | Verified | `sdk-query-runner.service.ts:699-717, 772-790`: `authEnv = input.auth?.env ?? this.authEnv`; `clearLeakedProviderIdentity(process.env, input.auth.env)` clears ambient `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_BASE_URL` absent from `input.auth.env`; `resolveModelId`, `buildOneShotSystemPrompt`, `buildTierEnvDefaults`, `CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS`, and `settingSources` derive from override env/base URL. |
| Stale Codex placeholder refusal | Verified | `sdk-query-runner.service.ts:810-814` skips `scheduleProvenance` on `CODEX_PROXY_TOKEN_PLACEHOLDER`, and `launch()` (`392-399`, traced in initial review) throws `AuthRequiredError` (`providerId: 'openai-codex'`) before `onProviderSubmit` or `queryFn`. Verified by `sdk-query-runner.service.spec.ts:951-972`. |
| Actual module / CLI launch failures surface | Verified | `sdk-query-runner.service.ts:455, 506-518, 548-551`: `moduleLoader.getQueryFunction()` and `queryFn(...)` failures propagate out of `runOneShot()` after `mcpCallerCredentials?.revokeSubject(credentialSubject)`. Missing configured and bundled CLI sets `cliJsPath = null` -> `pathToClaudeCodeExecutable: undefined`, letting real launch errors surface. |
| Concurrency & cancellation invariants | Verified | `SdkAgentAdapter.initialize()` (`sdk-agent-adapter.ts:695-710`) de-duplicates concurrent init via `initInFlight` mutex and only clears its own pass in `finally`. `runOneShot()` (`sdk-query-runner.service.ts:471-476, 525-551`) enforces pre-launch abort (`AbortError`) and revokes `credentialSubject` across `finally`, `abort`, `close`, and `catch`. `InternalQueryService` and `MultiPhaseAnalysisService` remain unchanged from the prior verified trace. |

---

## Call Trace (Full Startup & One-Shot Execution Path)

1. **Startup (`SdkAgentAdapter.initialize()` -> `doInitialize()`):**
   - `sdk-agent-adapter.ts:695-710`: `initialize(context?)` coalesces concurrent callers via `this.initInFlight`.
   - `sdk-agent-adapter.ts:731-739`: `authManager.configureAuthentication(...)` returns `{ configured: false, errorMessage: CODEX_NATIVE_RUNTIME_REQUIRED_MESSAGE }`; `lastConfiguredAuth` records active method/provider.
   - `sdk-agent-adapter.ts:745-778`: Reads `config.get<string>('claudeCliPath')`, configures `cliDetector` if set, awaits `cliDetector.findExecutable()`. On hit, stores `cliInstallation.cliJsPath ?? null` via `runtimeState.setCliJsPath(...)`. On `null` (clean packaged host with no global CLI), checks `existsSync(path.join(platformInfo.extensionPath, 'cli.js'))` and stores `bundledCliPath` (or `null` + error log if missing).
   - `sdk-agent-adapter.ts:780-791`: Sees `!authResult.configured`, calls `runtimeState.setHealth({ status: 'error', lastCheck, errorMessage })` (which flips `runtimeState._initialized = true`), emits one `initialized({ success: false })`, and returns `false` without setting `this.initialized = true` or querying `getDefaultModel()`.
2. **One-Shot Admission & Launch (`MultiPhaseAnalysisService` -> `InternalQueryService.execute()` -> `SdkQueryRunner.runOneShot()`):**
   - Upstream callers (`multi-phase-analysis.service.ts` -> `internal-query.service.ts`) are unchanged since `code-review.md`: `isInitialized()` returns `true` (`runtimeState.hasInitialized()`), concurrency slot is acquired, pre-launch abort is checked, and explicit `auth` is passed to `runOneShot()`.
   - `sdk-query-runner.service.ts:439`: `verifyHealth(input.auth)` admits only when `auth` is truthy AND `health.status === 'error'` AND `health.errorMessage === CODEX_NATIVE_RUNTIME_REQUIRED_MESSAGE`. All other non-`'available'` states reject immediately before any CLI lookup or module load.
   - `sdk-query-runner.service.ts:441-443`: `runtimeState.getCliJsPath()` returns the configured or bundled `cli.js` populated during `doInitialize()`, avoiding the fallback `moduleLoader.getCliJsPath()` (`sdk-module-loader.ts:134-156`, which lacks configured-path and bundled-CLI support).
   - `sdk-query-runner.service.ts:455-518`: Loads `queryFn`, resolves capability policy, builds isolated `options` with `pathToClaudeCodeExecutable: cliJsPath || undefined` and `clearLeakedProviderIdentity`, checks pre-launch abort, gates stale Codex placeholder inside `launch()`, invokes `onProviderSubmit`, and launches `queryFn`.

---

## Failure Modes Analyzed

| Failure Mode | Runtime Behavior | Outcome |
|---|---|---|
| Clean packaged Electron host, no global `claude` CLI, main chat on Codex, explicit Setup Anthropic auth | `doInitialize()` resolves `path.join(extensionPath, 'cli.js')` into `runtimeState`; `verifyHealth(input.auth)` admits; `runOneShot()` passes bundled `cli.js` to `pathToClaudeCodeExecutable` with isolated Anthropic env. | Fixed (prior Serious #1 resolved in code; live packaged Electron launch still requires real host verification). |
| User-configured `claudeCliPath`, main chat on Codex, explicit Setup Anthropic auth | `doInitialize()` calls `cliDetector.configure({ configuredPath })` before `findExecutable()`, storing resolved `cliJsPath` in `runtimeState`. | Fixed (prior Serious #1 resolved). |
| Explicit-auth one-shot runs while `doInitialize()` is still in flight (`status: 'initializing'`) | `verifyHealth(input.auth)` throws `SdkError` at line `439` before `moduleLoader.getCliJsPath()`, so `SdkModuleLoader.cachedCliJsPath` is never poisoned with `null`. | Safe (synergy from Minor #1 fix). |
| `cliDetector.findExecutable()` throws during `doInitialize()` after `authResult.configured === false` | Caught at `sdk-agent-adapter.ts:840-857`: Sentry + error log record discovery exception; `runtimeState.setHealth` retains `authResult.errorMessage`; one `initialized({ success: false })` emits; returns `false`. Subsequent explicit one-shot falls back to `moduleLoader.getCliJsPath()` and surfaces any launch failure. | Safe; auth failure preserved and discovery error observable. |
| Neither global/configured CLI nor bundled `extensionPath/cli.js` exists | `doInitialize()` logs missing bundled `cli.js` and sets `runtimeState.setCliJsPath(null)`. Admitted explicit one-shot passes `pathToClaudeCodeExecutable: undefined` and surfaces any resulting `queryFn` launch failure after revoking `credentialSubject`. | Safe; real CLI errors are not hidden. |
| Implicit one-shot (no `input.auth`) or unrelated health error with explicit `input.auth` | `verifyHealth(input.auth)` throws `SdkError` immediately at line `439` without calling `runtimeState.getCliJsPath()`, `moduleLoader.getCliJsPath()`, or `moduleLoader.getQueryFunction()`. | Safe (Minor #1 resolved). |
| Explicit one-shot passes stale `CODEX_PROXY_TOKEN_PLACEHOLDER` | `verifyHealth` admits, `buildOneShotOptions` skips `scheduleProvenance`, and `launch()` throws `AuthRequiredError` (`providerId: 'openai-codex'`) before `onProviderSubmit` or `queryFn`, then `catch` revokes `credentialSubject`. | Safe; stale Codex proxy still blocked. |

---

## Five Logic Answers

1. **Does the revised `SdkAgentAdapter.doInitialize()` completely close the packaged no-global-CLI and configured-`claudeCliPath` gap without altering auth-failure semantics?**
   Yes. Lines `741-778` execute `config.get('claudeCliPath')`, `cliDetector.configure({ configuredPath })`, `cliDetector.findExecutable()`, and the `existsSync(path.join(this.platformInfo.extensionPath, 'cli.js'))` fallback before the `if (!authResult.configured)` early return at lines `780-791`. On auth failure, `this.initialized` still stays `false`, `runtimeState.setHealth` still records `{ status: 'error', errorMessage: authResult.errorMessage }`, `events.emitInitialized({ success: false })` still fires exactly once, default-model discovery is still skipped, and `doInitialize()` still returns `false`.

2. **What happens if `cliDetector.findExecutable()` throws after main-chat auth fails?**
   Execution enters `catch (error)` (`sdk-agent-adapter.ts:840-857`), which captures and logs `errorObj`, writes `status: 'error'` with `authResult.errorMessage` (because `authResult?.configured === false`), emits one `initialized({ success: false })` event, and returns `false`. The discovery error is not silently dropped (Sentry + `logger.error`), and main chat keeps its original auth error message instead of being overwritten by a discovery exception.

3. **Does moving `verifyHealth(input.auth)` ahead of `cliJsPath` lookup prevent `SdkModuleLoader.cachedCliJsPath` poisoning?**
   Yes. At `sdk-query-runner.service.ts:439-443`, any rejected one-shot (implicit Codex failure, `'initializing'` startup race, or unrelated health error with explicit auth) throws `SdkError` before touching `runtimeState.getCliJsPath()` or `moduleLoader.getCliJsPath()`. Therefore `SdkModuleLoader` can no longer cache `null` prematurely before `doInitialize()` configures `claudeCliPath` and resolves the bundled CLI.

4. **Is the health bypass strictly limited to explicit-auth runs under the exact legacy Codex error, and do credential isolation and stale-Codex refusal still hold?**
   Yes. `verifyHealth(input.auth)` (`sdk-query-runner.service.ts:633-639`) requires truthy `auth`, `health.status === 'error'`, and strict equality `health.errorMessage === CODEX_NATIVE_RUNTIME_REQUIRED_MESSAGE`. Inside `buildOneShotOptions()` (`699-790`), `authEnv` selects `input.auth.env` and `clearLeakedProviderIdentity(process.env, input.auth.env)` blanks leaked `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, and `ANTHROPIC_BASE_URL` keys. If `input.auth.env` itself contains `CODEX_PROXY_TOKEN_PLACEHOLDER`, `scheduleProvenance` is skipped (`810-814`) and `launch()` rejects with `AuthRequiredError` (`providerId: 'openai-codex'`) before `onProviderSubmit` or `queryFn`.

5. **Does changing `legacy-runtime-auth.spec.ts:84` mask a regression in legacy auth-failure handling?**
   No. The old assertion (`expect(h.findExecutable).not.toHaveBeenCalled()`) pinned the previous accidental side effect of returning before CLI detection. Updating it to `expect(h.findExecutable).toHaveBeenCalledTimes(1)` matches the intentional design where local CLI discovery is auth-independent, while the test continues to verify `initialize()` returns `false`, calls `configureAuthentication()` with no arguments, and emits `initialized({ success: false })`.

---

## Five Style & Maintainability Answers

1. **Are the production edits minimal, well-scoped, and single-responsibility?**
   Yes. Semantic production changes are confined to two methods: `SdkAgentAdapter.doInitialize()` (`sdk-agent-adapter.ts:720-858`) and `SdkQueryRunner.runOneShot()` / `verifyHealth()` (`sdk-query-runner.service.ts:439, 629-648`). No unrelated services, interfaces, or callers were modified.

2. **Are shared error constants reused cleanly without fragile duplication?**
   Production code (`sdk-query-runner.service.ts:69, 636`) and `sdk-agent-adapter.spec.ts:70, 652` both import `CODEX_NATIVE_RUNTIME_REQUIRED_MESSAGE` from `./errors`. `sdk-query-runner.service.spec.ts:852-853` still defines a literal `codexError` string, which is acceptable as a regression pin against accidental copy drift.

3. **Are the large line counts in `sdk-agent-adapter.ts` and `sdk-agent-adapter.spec.ts` safe?**
   Yes, verified programmatically: stripping whitespace and trailing commas against `b29b20756` shows zero semantic edits outside `doInitialize()` and the new `it.each(['configured', 'bundled'])` test. All remaining hunks are Prettier formatting aligned with repository pre-commit hooks.

4. **Do the regression tests target the real failure boundaries without over-mocking?**
   Yes. `sdk-agent-adapter.spec.ts:639-690` parametrizes both `'configured'` and `'bundled'` sources with a `findExecutable` mock that returns `null` unless `cliDetector.configure` was called, and an `existsSync` mock matching only `join(extensionPath, 'cli.js')` — exercising the exact clean-host packaged boundary. `sdk-query-runner.service.spec.ts:851-973` covers explicit admission, credential isolation, implicit rejection, unrelated error rejection, pre-health no-probe assertions, module load failure, CLI launch failure, and stale Codex refusal.

5. **Are task records and review artifacts free of leaked local paths and aligned with `CLAUDE.md`?**
   Yes. `revision-report.md`, `code-review.md`, and this report use `<worktree>` / `<node24>` placeholders with no local user home paths, and respect `CLAUDE.md` ownership boundaries (read-only review, coordinator-owned Git/verify/Electron rebuild).

---

## Evidence vs. Inference & Review Limits

### Direct Evidence Observed
- Read `CLAUDE.md`, `context.md`, `code-review.md`, and `revision-report.md` in `<worktree>`.
- Verified `git rev-parse HEAD` (`025c069727a5ac976cbc5571b1689d79a8d8ebfe`), `git log --oneline b29b20756..HEAD`, `git status --short`, `git diff --stat b29b20756`, and `sha256sum` for all five changed source/spec files.
- Inspected full diffs for `sdk-query-runner.service.ts`, `sdk-query-runner.service.spec.ts`, and `legacy-runtime-auth.spec.ts`, plus complete whitespace/trailing-comma-stripped semantic diffs of `sdk-agent-adapter.ts` and `sdk-agent-adapter.spec.ts` against `b29b20756`.
- Read complete affected methods and contracts: `sdk-agent-adapter.ts:695-865`, `sdk-query-runner.service.ts:425-815`, `sdk-module-loader.ts:120-165`, `sdk-runtime-state.service.ts:1-64`, `legacy-runtime-auth.spec.ts:1-89`, `sdk-agent-adapter.spec.ts:590-760`, and `sdk-query-runner.service.spec.ts:845-975`.

### Reported (Not Executed by Reviewer — No Runtime Inference)
- Author (`revision-report.md`) reports focused Jest red-to-green verification (`240` passing tests across `sdk-agent-adapter.spec.ts` and `sdk-query-runner.service.spec.ts`, plus `3` passing tests in `legacy-runtime-auth.spec.ts`). Coordinator-owned `--related` tests and scoped lint/typecheck runs were not executed or observed by this reviewer.
- **No inference of runtime or packaged analysis success:** Passing unit tests simulate clean-host CLI discovery at mock/filesystem boundaries only. Real packaged Electron rebuild, bundled `cli.js` resolution on disk, and live Setup multi-phase analysis rehearsal remain unverified until the coordinator runs them.

### Review Limits
- Strictly read-only code-logic inspection: no tests, Nx/verify commands, builds, installs, or Git mutations were run.
- Upstream unchanged paths (`multi-phase-analysis.service.ts`, `internal-query.service.ts`, `sdk-query-runner.service.ts:1-424` including `launch()` and `clearLeakedProviderIdentity()`) were traced in the initial review (`code-review.md`) and verified unchanged in `git diff b29b20756` rather than re-read in full.
