# Batches - TASK_2026_2392_b947

Rev 4 notes folded in by the coordinator on 2026-12-03: see `## Rev 4 corrections (binding, by batch)` below. Each implementer brief quotes the corrections listed for its batch from `implementation-plan-rev4-notes.md` `## Corrections the batch plan must carry` (cited as "RC-1" to "RC-10"). Where a correction and the plan text disagree, the correction wins.

## Rev 4 corrections (binding, by batch)

| Correction | Content in brief | Batches |
| --- | --- | --- |
| RC-1 | Job-local ACP automatic mode and approve-all of actionable requests; fresh options object and sink per session; Antigravity `yolo` plus its existing skip flag; chat and lane launches untouched. Honor cancelled requests; use the offered allow-once option; a request with no usable allow choice is not fabricated as approved | B16 (tests in B16; live check B34) |
| RC-2 | Background-only pre-prompt mode gate: generic setter for Kimi and Copilot, existing profile mapping for Antigravity; confirm `auto` on the live generation before the first and every corrective prompt; no respawn; `mode-unconfirmed` with zero prompts on refusal or missing confirmation (Copilot included; it stays supported-unverified, covered by fakes). No shared unconditional throw: chat and lane mode-failure behaviour is preserved | B3 (accessor and gate hook), B16 (gate use) |
| RC-3 | Antigravity model through the binding `model` config option and the existing effort suffix, not raw `session/set_model`; validate nonblank targets against the advertised catalogue; bounded confirmation tied to that write and generation; full id is exact, permitted base id is base-only, requested effort attributed separately | B3, B16 |
| RC-4 | Every real Setup launch and curator fallback resolves through the router's owner-scoped callback with its signal and frozen target; previews stay owner-free; `jobId` on native results and safe typed failure metadata; cleanup receipts registered at acquisition, late arrivals and real process-tree exit awaited, settlement failures kept; phase headings and byte bound validated inside the correction loop, then one host write before checkpoint completion | B4, B6, B7, B14, B18, B24, B28 |
| RC-5 | Background-only Codex profile and builder: approval `never`, no network, workspace-write rooted at the job cwd for `default`, read-only for `none`, explicit policy at thread and turn call sites; common feature overrides kept. `none`: no Ptah attachment, every configured MCP name disabled (including a user `ptah`), the three shell/exec/patch switches. `default`: user MCP servers kept, approve mode on the scoped Ptah entry. Lane output byte-identical. SDK path: `none` forwards `toolAccess: 'none'`, `default` omits it | B2, B5, B15, B14 (SDK adapter) |
| RC-6 | `ephemeral: true` for both Codex background policies; identity persistence and inactive bookkeeping skipped; tests for both `thread/start` payloads; absence from Codex and Ptah history verified; ACP retention disclosures kept | B2, B5, B15, B8, B34 |
| RC-7 | Shared decision carries a readonly list of disclosure keys (concurrent notices), separate from admission failure reasons. Text: Codex `default` and both ACP policies can write; Codex `none` has no tools; Ptah's failure contract covers only its own writes and bookkeeping; Copilot is in the ACP tools-off disclosure and marked unverified; ACP MCP limits described as attachments supplied by Ptah | B1, B8, B9, B31 |
| RC-8 | Live eligibility service before or with the router, RPC plumbing after. Guards and fixtures for `settings:import`, `provider:setModelTier` and partial `memory:setTriggers` stay with the RPC owners. Generic import cannot bypass paired Setup validation; unrelated trigger changes skip the stored-pin check; save and selection check both Setup cells, dispatch checks the requested cell. Agreement fixture runs after RPC and renderer integration | B12, B14, B17, B20, B28, B33 |
| RC-9 | Scoped attachment interface and wrapper prerequisites before both runners; scoped credential issue and revoke; Codex bearer auth-reference map. Tests: ACP automatic approval including a write-kind request, Antigravity fast path and sink fallback, scoped authenticated MCP, C1a and C1c required attachments, an available Enhancement MCP server. Live results recorded for the verified providers, Copilot excluded | B11, B15, B16, B19, B21, B34 |
| RC-10 | Unattended-run safeguards, independent of approval: finite per-job tool-event ceiling wired into owner cancellation (timeout is the backstop); compare Setup phase file and Enhancement target state (content or absence) before Ptah's own save and report a typed conflict; mark workspace-sourced input as untrusted data in prompts and validate returned data and resolved output paths host-side | B4 (ceiling in the contract), B15, B16, B21, B24 |

## Wave handoffs (coordinator, binding on the named batch)

Wave 1 is committed: B1 `cde722cd38`, B2 `99c0b1e591`, B3 `c4b537a38f`. Lane handoff files: `agent-output-ff012eff-1047-4925-9c89-f93ef2058bde.md` (B2) and `agent-output-f5750739-6e1d-4d57-bf61-e3f7b7fd6d9b.md` (B3).

- **B5 (from B2):** `buildCodexBackgroundThreadConfig(profile, secrets?)` returns `{ sandbox, ephemeral, config }`. Pass `config` as the only background config and forward `ephemeral` at the top level of `thread/start`. On turn-level recomputation pass `profile.background.toolPolicy` as the fifth argument of `resolveCodexLevelPolicy`, and keep the two temp-directory exclusions on the background workspace-write turn. The shared runtime profile declaration in `codex-runtime.types.ts` must admit the background variant; if that file is not in B5's list, B5 may edit it and must report it.
- **B15 (from B2):** `codex-user-mcp-servers.ts` filters out the literal name `ptah` (about line 346) and can return partial names with warnings. The tools-off run needs an opt-in enumeration that includes a user-configured `ptah` and treats incomplete discovery as a failure before the thread starts. Do not add `ptah` unconditionally: Codex rejects a disable for a server it did not load.
- **B16 (from B3):** session options `requireConfirmedMode`, `requireAdvertisedModel`, `respawnOnPrompt`; members `setMode(mode): Promise<boolean>`, `currentModeId`, `confirmedModel()`; `start()` returns `{ ok: false, reason: 'mode-unconfirmed' }`. Read the B3 handoff file first.
- **Consumers of B1:** import from `@ptah-extension/shared`: `BACKGROUND_ROLE_MATRIX`, `getBackgroundRoleCell`, `decideBackgroundAdmission`, `decideRoleAdmission`, `mapBackgroundAdmissionCause`, the `Background*` types, `BackgroundEligibilityResult`, and the spec fixture `TEST_BACKGROUND_ADMISSION_AGREEMENT`.

Wave 2 is committed: B4 `fa29d7514b`, B5 `78e922f3d1`, B6 `1188044f08`. Lane handoff: `agent-output-77251f29-4b4b-4ffd-b6dd-c7e8178ab45b.md` (B5).

- **B7 and B14 (from B4):** `IBackgroundModelRunner` has `run(request)`, `runResolved(request, target)` and `runWithResolution(request, resolve)` where `resolve` is `(signal) => Promise<BackgroundRunTarget>`. The router opens the owner before calling the callback, calls `owner.setTarget`, dispatches that same frozen object and settles in `finally`. Previews and reads use the resolver directly. Files are in `libs/backend/agent-sdk/src/lib/background-run/` (types, errors, owner, registry); B7 publishes them.
- **B15 and B16 (from B4):** register every resource-bearing acquisition with `owner.trackAcquisition` before awaiting it; inside the callback `owner.adopt(handle, close, receipt)` synchronously on acquisition; count tool events across prompts and call `owner.toolEventLimitReached()` at `request.maxToolEvents`; use real tree-exit or stop receipts.
- **B15 (from B5 and B6):** build the profile with `consumer: 'background'` and `background: { toolPolicy, disabledUserMcpServers }`; open with `runtime.open(profile, undefined, secrets, selection, { signal: owner.signal })`; read `context.reportedSettings()` for the model echo; `context.startTurn({ text, signal, outputSchema })`. `CodexAppServerProcess.exited` is the exit receipt, but nothing forwards it to the context yet: B15 forwards it through its owned scope (it may edit `codex-context.ts` for that one accessor and must report it). Closed or cancelled opens throw `CodexRuntimeClosedError` (code `codexRuntimeClosed`).

Wave 3 is committed: B7 `d049533631`, B8 `e680bb2118`, B9 `e890e7af29`.

- **B10, B12, B14, B22, B28 (from B7):** import from `@ptah-extension/agent-sdk`: everything in `background-run/` (types, errors, owner, `BackgroundNativeRunnerRegistry`), the tokens `SDK_TOKENS.SDK_BACKGROUND_MODEL_RUNNER`, `SDK_BACKGROUND_NATIVE_RUNNER_REGISTRY`, `SDK_BACKGROUND_TARGET_RESOLVER`, and from the port file `IBackgroundTargetResolver` (`resolveTarget(request, signal?)`, `resolveSetupTarget(workspaceRoot | undefined, setupPin, signal?)`, `resolveFallbackTarget(role, workspaceRoot, signal?)`, `resolveWorkspaceTarget(role, workspaceRoot | undefined, signal?)`, `assertTargetDispatchable(target)`), `BackgroundTargetRequest`, `SavedSetupPair`, `SetupPin`, `SetupTargetResolution` (`ready-sdk` | `ready-native` | `state`), `WorkspaceTargetResolution`, `SetupLaunch`. `SetupPairState` has two new `unavailable` members with `model: string | null`: causes `deferred-provider` | `role-exception` | `not-installed` | `runtime-unavailable`, and `cooling-down` with `retryAfterMs`.
- **B24 (from B7, coordinator fix):** the coordinator added minimal cases for the five new causes to `formatSetupResolutionError` in `multi-phase-analysis.service.ts` so that agent-generation and its dependents typecheck between waves. B24 owns the final copy.
- **B29 (from B7):** `sameSetupState` in frontend/core still needs the `retryAfterMs` comparison.
- **B31 (from B9):** picker inputs `[excludedProviderReasons]` (`Readonly<Record<string, string>>`, reason text placed in the option label) and `[providerNotices]` (`Readonly<Record<string, readonly string[]>>`, concurrent notices on enabled options, joined with ` · `). Both default to empty records; `[excludedProviders]` is unchanged.

Wave 4 is committed: B10 `7685307ad7`, B11 `6510dce9cb`, B12 `a105bc4851`.

- **B13 (from B10):** register the exported injectable `BackgroundTargetResolver` (`@ptah-extension/auth-providers`) against `SDK_TOKENS.SDK_BACKGROUND_TARGET_RESOLVER`. Its constructor tokens are `SDK_TOKENS.SDK_PROVIDER_AUTH_RESOLVER`, `SDK_TOKENS.SDK_WORKSPACE_LLM_RESOLVER` (the concrete `WorkspaceLlmResolver`), `AUTH_PROVIDERS_TOKENS.SDK_PROVIDER_MODELS` and optional `SDK_TOKENS.SDK_BACKGROUND_NATIVE_RUNNER_REGISTRY`.
- **B14 (from B12):** `BackgroundEligibilityService(registry: Pick<IBackgroundNativeRunnerRegistry, 'get'>, providerFacts: BackgroundEligibilityFactsPort, targetResolver: BackgroundEligibilityTargetPort, matrix?)`. Router recheck: `decideCell(cell, providerId, { isSavedPin?, workspaceRoot?, signal? })`. A10: register it under its class key with `useFactory` and inject with `@inject(BackgroundEligibilityService)`; no fourth token. `BackgroundEligibilityTargetPort.resolveInheritedTarget(role, workspaceRoot | undefined, signal?)` is satisfied by the concrete `BackgroundTargetResolver.resolveInheritedTarget` (pair-only, no SDK profile build), which is not on the `IBackgroundTargetResolver` port. `BackgroundEligibilityFactsPort.readProviderFacts(providerIds, workspaceRoot?, signal?)` needs a host adapter: B14 registers the service so that the facts port is resolved from one binding that dispatch, save guard and RPC share; if the only source of the facts lives in rpc-handlers, B14 declares the binding point and reports it, and B20 supplies the adapter.
- **B17 (from B12):** `decideRole(role, providerId, options)`; Setup checks both cells.
- **B20 (from B12):** `getEligibility(workspaceRoot?, signal?)` returns `cells`, `facts`, `roleCells`, `inherited`. The current provider-session auth probe folds Kimi's missing freshness check into `authenticated: true` and can log raw provider error text: B20 adds a safe eligibility read that keeps positive freshness evidence separate (`freshnessConfirmed`) and starts or refreshes no runtime. Direct Claude: the SDK snapshot uses the canonical `anthropic` id while the matrix lists `claude-cli`; map it when building facts.
- **B15, B16 (from B11):** from `@ptah-extension/cli-agent-runtime`: `BackgroundMcpAttachmentFactory.acquire({ jobId, workspaceRoot, signal })`, `acquireBackgroundMcpAttachment(request, owner, factory)` (registers release with the owner, also for late arrivals), `toCodexMcpSecrets(attachment)` with the profile entry `authReference` set to `CODEX_BACKGROUND_PTAH_AUTH_REFERENCE`, `toAcpAttachment(attachment)`, `runBackgroundOutputCorrection(request, owner, submit)` returning `{ text, json? }`.
- **B19 (from B11):** build the attachment with `createBackgroundMcpAttachment(url, bearer, revoke)` after a scoped issue; `revoke` revokes that job's subject.
- **B18 (from B10):** `resolveFallbackTarget(role, workspaceRoot, signal?)` tags the target `fallback-active`; the resolver has no native authentication facts, so B18 checks live dispatchability and positive authentication through `BackgroundEligibilityService` inside the owner callback.
- **B23 (from B10):** `resolveWorkspaceTarget` and `resolveSetupTarget` exist; the internal `WorkspaceLlmResolver.resolveBackgroundForPath(role, workspaceRoot, scope, requestedModel, signal?)` returns one SDK snapshot or a native selection.
- **Follow-up batch candidate (from B10, not placed):** `ProviderAuthResolver.resolveProxyProvider` and `WorkspaceProviderProfileResolver.buildSetupProfile` take no abort signal, so a cancelled resolve can still start a proxy acquisition late; `WorkspaceProviderProfileResolver.buildProfile` logs raw `error.message`. Both are legacy SDK paths outside B10's files. For the logic review: the resolver freezes the shared SDK snapshot's `auth` object in place.

Wave 5 is committed: B13 `230594f345`, B14 `b1955632f2`, and B30 `2f0f65f76e` (pulled forward from W10; it depends only on B7).

- **B15, B16 (from B14):** implement `IBackgroundNativeRunner` from `@ptah-extension/agent-sdk`: `kind` (`codex-app-server` | `provider-session`), `availability(providerId)` (`available` | `not-admitted` | `not-installed`), `run(request, target, owner): Promise<BackgroundRunResult>` with the owner the router opened and the exact frozen target, `shutdown(budgetMs)`. The router settles the owner; the runner uses `owner.signal`, `owner.jobId`, `trackAcquisition`, `adopt` with a real cleanup receipt, `recordTerminal` / `classify`.
- **B17, B18, B21, B24-B28 (from B14):** resolve `IBackgroundModelRunner` through `SDK_TOKENS.SDK_BACKGROUND_MODEL_RUNNER`: `run(request)`, `runResolved(request, target)`, `runWithResolution(request, resolve)`. Resolve `BackgroundEligibilityService` by class. The router maps the SDK transport id `anthropic` to the matrix id `claude-cli` for admission.
- **B19 (from B14):** `SDK_TOKENS.SDK_BACKGROUND_NATIVE_RUNNER_REGISTRY`: `register(runner)`, and `shutdownAll(budgetMs)` before the Codex and ACP host runtimes are disposed.
- **B20 and B32 (from B14, binding):** the eligibility service reads host facts through `BackgroundEligibilityFactsBinding` (exported from agent-sdk), resolved lazily. While that binding is absent the service treats every provider as `disconnected`, so the router refuses every run, the Claude path included. B20 registers one adapter with `container.registerInstance(BackgroundEligibilityFactsBinding, new BackgroundEligibilityFactsBinding(adapter))` in a registration that every host calling the SDK registration also calls (Electron, CLI, VS Code), with a spec that proves an SDK provider is dispatchable there. B32 asserts the binding in the Electron container smoke test.
- **B24, B28 (from B30):** the wizard launch errors omit `retryAfterMs`: `enhanced-prompts-rpc.handlers.ts:810`, `wizard-generation-rpc.handlers.ts:1538` (B28) and the analysis error formatter in `multi-phase-analysis.service.ts:1429` (B24). The renderer formatter already parses `retryAfterMs=<n>` in both message shapes (`setup_model_invalid reason=<cause> provider=<id> retryAfterMs=<n>` and `SETUP_MODEL_INVALID: ... (<cause>; provider=<id>; retryAfterMs=<n>)`).
- **Not placed (from B30):** `libs/frontend/setup-wizard/src/lib/services/wizard-rpc.service.ts:50` parses only the legacy refusal causes into structured fields; `setup-run-binding.ts:114` has a code-only refusal path with generic copy; `libs/shared/src/lib/providers/retired-provider-ids.ts:39` still describes provider-session replacements as chat-only (also read by `provider-consumer-rows.ts:435`, B31).

Wave 6 is committed: B15 `fa29ed5de2`, B16 `9f2e23a297`, B18 `ac3afcd045`. Lane handoff files: `agent-output-a0ac1b8d-e01e-4c3a-b784-928ddf3a593d.md` (B15), `agent-output-1f28557c-5bd7-4a95-82eb-874af4e527a4.md` (B18).

- **B19 (from B15):** `new CodexBackgroundRunner(ports: CodexBackgroundRunnerPorts)`. Ports: `createScope({ jobId, approvalSink, signal })` returning `{ runtime: { open }, exited: Promise<void>, dispose() }`, `attachmentFactory` (B11 interface), `resolveExecutable(signal): Promise<CodexSelection | null>`, `capturePaths(cwd, signal): Promise<{ codexHome, paths }>`, `readAccount({ codexHome, selection, signal }): Promise<{ status }>`. One child `CodexRuntime` per job with the supplied approval sink, inert identity storage, no chat metadata, no usage publication, no child-budget observer, and a per-job selection snapshot that refuses startup fallback. Read the B15 handoff file. **Open defect B19 must close:** `CodexRuntime.openContext` spawns the process before it returns a context; on a failed or aborted open it awaits the legacy `close()` and does not expose that generation's `CodexAppServerProcess.exited`. The scope's `exited` must come from a runtime hook that reports the real exit receipt at process acquisition (including the Windows descendant cleanup result), not from `runtime.close()`. B19 may edit `codex-runtime.ts` (+spec) for that hook; chat and lane callers stay byte-identical.
- **B19 (from B16):** `createProviderSessionBackgroundRunner(options)`: `providers` keyed by `kimi-cli`, `antigravity-cli`, `copilot-cli`, each `{ profile: AcpVendorProfile, detect(signal), isInstalled?() }`; `mcpFactory`, `logger`, optional `spawner`, `prepareCommand`, `transportFactory`, `baseEnv` (defaults `laneAcpBaseEnv`, `laneAcpCommandPreparer`). Register as `provider-session`. B19 adds both runner export lines to the `background-run/index.ts` barrel (D7).
- **B34 (from B16):** the real Antigravity profile sends the Ptah server under its existing wire alias `ptah_lane` with a URL tag, not `ptah`; confirm the tools resolve live. Native turn failures reach the runners as generic codes; live error mapping is unverified.
- **B35 (new, from B18 and B14):** see `## Batch B35` below.
- **Not placed (from B18):** `CuratorStallReason` (`libs/backend/memory-contracts/src/lib/curator-llm.port.ts:52`) has no auth or model reason; B18 maps auth to `provider-unreachable` and model to `provider-unsupported` and keeps the typed reason key and `retryAfterMs` on the adapter outcome. `curator-activity-log.ts:314` drops that metadata and `:130` still describes every unsupported provider as Codex.
- **Not placed (from B16):** `requestedEffort` is returned by the ACP runner but is not declared on the shared `BackgroundRunResult`.

Wave 7 is committed: B35 `cc9bd5f1ad`, B17 `2c2d26a013`, B19 `2c27ab5543`. Lane handoff files: `agent-output-bd762123-...md` (B35), `agent-output-3edfcbbd-...md` (B17), `agent-output-0ff61e74-...md` (B19). Wave 8 runs B20, B21, B24; B22 moves to wave 9.

- **Coordinator, every check:** on this machine Node's default heap (about 2.1 GB) is below what the Electron typecheck needs on `main` itself (2.55 GB; 2.57 GB on this branch) and what some ts-jest suites need. Run the coordinator checks with `NODE_OPTIONS=--max-old-space-size=4096` set in the shell. A "JavaScript heap out of memory" failure is this limit, not a code error; confirm by rerunning with the variable.
- **B20, B28 (from B17):** `assertBackgroundPinSaveable(eligibility, role, value, options?)` in `rpc-handlers/src/lib/handlers/background-pin-save-guard.ts`; it rejects with `BackgroundPinNotSaveableError` (extends `RpcUserError`; `cause`, optional `blockingCell`, `refusal`). `settings:import` refuses both Setup keys: the paired `wizard:set-setup-model` route (B28) owns Setup admission.
- **B32 (from B19):** assert in the Electron container smoke test: the router, target resolver and native registry tokens resolve; `BackgroundEligibilityService` and `BackgroundEligibilityFactsBinding` resolve; the router and the composition share one registry instance; the registry is empty before registration, holds both runner kinds after it and is empty after disposal; the budgeted background shutdown runs before both native binding disposals.
- **Logic review (decision 39):** the Electron attachment factory issues a `privileged` MCP credential to every background job.
- **Remaining SDK-path differences after B35 (for the review and the PR text):** malformed curator output returns `no-output` (was an empty extraction); the router's 120-second deadline covers resolution and the run; a fallback run uses the resolved active provider's own model and auth and needs positive authentication; `helpers/sdk-query-runner.service.ts:539` can still log a raw SDK exception below the adapter.

Wave 8 lanes finished (B20, B21, B24; commits recorded in `HANDOFF.md` and `git log`). Lane handoff files: `agent-output-0d940a7a-...md` (B20), `agent-output-d5ac4041-...md` (B21), `agent-output-880be11d-...md` (B24).

- **B29 (from B20):** RPC `provider:getBackgroundEligibility`, params `ProviderGetBackgroundEligibilityParams` (`{ workspaceRoot?: string }`), result `BackgroundEligibilityResult` (`cells` keyed by `setup-tools`, `setup-tools-off`, `memory-curator`, `enhancement`; `facts`; `roleCells`; `inherited`). Pass the workspace root to fill `inherited`.
- **B20 outcome:** `provider:setModelTier` has no background-role scope in the committed code (`mainAgent`, `cliAgent` only), so it stays unguarded; a spec proves the existing scopes save without an eligibility read. The facts adapter (`background-eligibility-facts.adapter.ts`) is bound in `registerSharedRpcHandlers`, which Electron (phase 4) and the full CLI/TUI call.
- **B32 (from B20, binding):** (a) `apps/ptah-electron/src/di/provider-session-composition.ts:685`: forward `readEligibility: authStatusProbe.readEligibility`; at `:359` expose `ensureTokensFresh` on `authLane` only when the underlying lane implements it (the optimistic wrapper returns `true` for a missing check and would read as a positive Kimi check). (b) The CLI minimal bootstrap (`libs/backend/cli-engine/src/lib/container.ts:1015`) skips phase 4 and has no facts binding: find out whether any Phase 1 background role can run in that mode; if one can, report it (do not edit `cli-engine` without the coordinator's decision). (c) The B20 lane found no VS Code host container in this worktree: confirm whether a VS Code host registers the SDK services, and report it.
- **B25, B28 (from B24):** `MultiPhaseAnalysisService.analyzeWorkspace(workspaceRoot, { setupLaunch, mcpServerRunning, mcpPort, pluginPaths, resume })`; `setupLaunch` is the agent-sdk `SetupLaunch` (`ready-sdk` → `{ kind: 'sdk', snapshot, target }`, `ready-native` → `{ kind: 'native', target }`) and takes precedence over the legacy `setupSnapshot`. Call sites that still pass only the SDK snapshot: `setup-rpc.handlers.ts:632-642` (+ fixture `setup-rpc.handlers.spec.ts:3290`), `wizard-generation-rpc.handlers.ts:544, :678, :1364, :1671` (B28); `orchestrator.service.ts:866`, `content-generation.interface.ts:32`, `core.types.ts:630`, `content-generation.service.ts:269` (B25). B28 owns the initial owner-scoped native target selection at the RPC boundary: the router API combines owner creation with dispatch, so B28 resolves the Setup target once (preview resolver for the selection, the launch target frozen and passed through) and each phase rechecks dispatchability.
- **B28 (from B21):** the preview RPC `skills-synthesis-rpc.handlers.ts:407` forwards the Enhancement skip reason but omits `retryAfterMs`.
- **Not placed (from B21):** the skill, agent and command writer APIs of `user-layer-mirror.service.ts` (`:1192`, `:1251`) have no expected-body guard under the mirror's write lock, so another writer can race between Enhancement's pre-save comparison and the save; the phase writer already takes an expected hash. From B24: the phase file comparison and the host write are separate filesystem operations.

Wave 9 is committed: B25 `8c683ae88e`, B27 `2629b73d57`, B29 `f85d51ff4d`. B23 is COMPLETE with no commit
(no change needed; evidence in `agent-output-B23.md`). Wave 10 lanes: B22 `7af501c5`, B26 `2e1a0935`,
B31 `71fde2be`. Handoff lines for later batches:

- B25 → B28: `generateAgents(options)` takes `setupLaunch?: SetupLaunch` in `OrchestratorGenerationOptions`;
  `generateContent(template, context, sdkConfig)` takes `setupLaunch?` in `ContentGenerationSdkConfig` and
  returns `jobId?`. Map `ready-sdk` → `{ kind: 'sdk', snapshot, target }`, `ready-native` →
  `{ kind: 'native', target }`. Keep launch and auth out of durable and in-memory retry inputs
  (`wizard-generation-rpc.handlers.ts:168` exclusion, `:691` scrubbing); resolve again for a retry.
  Call sites still on the SDK snapshot: `wizard-generation-rpc.handlers.ts:431, :544, :633, :648, :678,
  :1298, :1364, :1528, :1649, :1671` (pair diagnostics `:433, :1377, :1409`); supervisor handoff
  `wizard-generation-run.supervisor.ts:269`; `setup-rpc.handlers.ts:632-645`, `:1080/:1129`; guidance
  `enhanced-prompts-rpc.handlers.ts:794, :833, :871, :882, :1168`. Full list in
  `agent-output-1945204f-ef5b-423a-bb37-340b722aa763.md`.
- B25 → logic review (RC-4 gap): SDK content keeps the direct `InternalQueryService.execute` call (R6),
  because the router's SDK adapter adds `onProviderSubmit` and reduces events. The inherited workspace
  branch therefore resolves once before a native owner exists; native dispatch itself is owner-scoped
  and rechecked. Compare and write of a destination are separate filesystem operations.
- B27 → B28: the three skills.sh services accept a launch; B28 passes it at the RPC call sites.
- B29 → B31: state API as listed in the B31 brief (`backgroundEligibility`, `refreshBackgroundEligibility()`,
  `commit` with `rejections`, `BackgroundSaveRejection`).

Wave 10 is committed: shared helper `7718376c52`, B22 `b35555e984`, B26 `9d5d3426f9`, B31 `6ae64ae42c`.
Wave 11 lanes: B28 `d08e82bb`, B33 `df60b0a2`. Handoff lines:

- Direct Anthropic: the matrix, facts and pickers key Claude by `claude-cli`. `toBackgroundMatrixProviderId`
  (shared, `background-role-matrix.ts`) maps `anthropic` before every cell or fact lookup. The router
  (`background-model-router.ts:97`) and save guard (`background-pin-save-guard.ts:51`) still inline the same
  mapping; the eligibility RPC returns `inherited.<role>.providerId` unmapped and the renderer maps it.
- B22 → B28: `projectSetupResolution(resolution)` returns `{ setupPairState, effective, saved }`.
- B26 → B28: call shapes and `toSetupLaunch` sketch in `agent-output-2e1a0935-22d6-4c00-b59c-e428ee4130c2.md`.
  `AgentRecommendationService` is a local catalog calculation with no model dispatch; the plan reference
  was stale and nothing was moved there.
- B31 → follow-up batch B36 (after B28): `providers-commit.service.ts:220` and `:646` forward only the error
  code; carry the wire `cause` and `blockingCell` into `setupCommit().rejection` and `commit().rejections`,
  plus the transport layers and the settings and memory save routes that B28 reports.
- B31 → logic review: `unknownSetupProviderDetail` (`libs/shared/src/lib/providers/retired-provider-ids.ts:31`)
  keeps chat-only wording and has no production caller left. Chat `tsconfig.spec.json` reports 390
  diagnostics in files this branch does not touch (lane report; not checked against `main`).
- B25/B26 → logic review (RC-4): inherited workspace selection happens once before a native owner exists,
  because the SDK path keeps its direct query call (R6).

Wave 11 is committed: B28 `802f38fec5`, B33 `72fc8ee904`. Wave 12 lanes: B36 `2c515d59` (structured save
rejection on the RPC wire; specification is the lane brief and `agent-output-B28.md`, section "Structured
Setup save rejection and transport follow-up"), B32 `0f3b3120`. Handoff lines:

- B28 → logic review (RC-4): Setup deep analysis, draft, analysis skill recommendation, wizard submit and
  retry, and direct and tab-bound guidance all select the target once in the RPC before a router owner
  exists; native dispatch then gets its owner through `runResolved` / `runWithResolution`. Full
  owner-scoped initial selection needs a shared router or service API change. Setup reads and save
  previews are owner-free by design.
- B28: `wizard:recommend-skills` is a local registry ranking with no model dispatch. Legacy logging at
  `enhanced-prompts.service.ts:846` predates the branch and needs review.
- After wave 12: independent logic review of the whole diff (non-codex), fixes, then B34.

Wave 12 and the review round (state at 2026-12-04 00:40 UTC; NOTHING below is committed yet, because a
lane was editing at every point since B28):

- Finished on disk, checks by coordinator pending: B36 (structured save rejection, `agent-output-B36.md`),
  B32 (Electron DI smoke, `agent-output-B32.md`), B37 (review fixes F1, F2, F3, F6, F7, F9 and G1 in
  router, owner, registry, eligibility service, shared helper, target resolver; `agent-output-B37.md`),
  B38 (G1 adapter side, G2 Enhancement haiku default, G3 turn ceiling; `agent-output-B38.md`).
- Running: B39 `33d30644` (renderer fixes R1-R9, `logic-review-4.md`), B40 `6b92210c` (native runner
  fixes K1, K2, K3, K9, force-kill hook, tools-off proof; `logic-review-5.md`), B41 `d8f1218c` (Setup
  native-path fixes H1-H9, save-guard helper, Electron auth-probe wiring; `logic-review-3.md`).
- Independent logic review is complete in five passes: `logic-review.md`, `logic-review-2.md` to
  `logic-review-5.md`. Reviewer was the `code-logic-reviewer` subagent (non-codex). Each pass stopped at
  its token budget; unfinished items are listed at the end of each file.
- Commit plan once no lane edits: files overlap between batches (B36 and B39 both changed
  `providers-commit.service.ts`; B36 and B41 both changed `background-pin-save-guard.ts`; B37 and B40 both
  changed `background-native-runner-registry.ts`), so commit by project group, not by batch:
  shared; agent-sdk + auth-providers; skill-synthesis; cli-agent-runtime + codex-runtime; vscode-core;
  rpc-handlers; agent-generation; electron; core + chat + onboarding.
- Coordinator checks needed (NODE_OPTIONS=--max-old-space-size=4096): `--related` then
  `-t lint,typecheck` for @ptah-extension/shared, agent-sdk, auth-providers, skill-synthesis,
  cli-agent-runtime, codex-runtime, vscode-core, rpc-handlers, agent-generation, core, chat, onboarding,
  ptah-electron; then `-t typecheck-templates -p ptah-extension-webview`.
- For the user report and PR text: decision 39 (privileged MCP credential, 4 h TTL, revocation confirmed
  sound); Codex tools-off proof (K4, K5) to be observed in B34; RC-4 pre-owner selection; H4 (Setup on the
  SDK path is now refused during a quota cooldown, by plan).
- Session cwd moved to the main checkout: prefix every shell command with
  `cd /c/projects/PtahCode/.claude-worktrees/background-roles-all-providers &&`.

Review-fix round is committed (2026-12-04): shared `a796d2cbb9`, agent-sdk + auth-providers `fec9ce5749`,
skill-synthesis `29bbb45c34`, cli-agent-runtime + codex-runtime `b911cdb635`, vscode-core `4cabdbcabc`,
rpc-handlers `ea23db4411`, agent-generation `18a8f0b5e1`, electron `91d973a2d5`, core + chat + onboarding
`6c79d47b93`. These contain B32, B36, B37, B38, B39, B40, B41 and B42 (integration failures found by the
coordinator gate: a spec import cycle, the over-size answer contract, the no-binding expectation, and a
product bug where the first native generation into a workspace with no `.claude` folder failed).
Coordinator gate on the final tree: `--related`, `lint,typecheck` over the thirteen changed projects and
`typecheck-templates` all pass. Every batch heading below still says PENDING; the wave blocks are the
record. Only B34 (Electron integration verification) is open.

Pushed on 2026-12-04: pull request #1658 (https://github.com/Hive-Academy/PtahCode/pull/1658), head
`7cd33cfa8c` (planning documents commit). CI watch runs in the background (`.ptah/tmp/pr-checks.log`).
`context.md` has the PR number but that edit is NOT committed yet; commit it with the B34 report or the
next CI fix. B34 preparation: the installed production app is `Ptah.exe` (this session runs inside it);
a dev build uses the separate profile `%APPDATA%\Ptah Dev` and `~/.ptah-dev`, so launching the branch
build does not touch production data. Dev build started under the verify lock (`.ptah/tmp/b34-build.log`).

Also binding from the notes' Consistency section: B1 and B8 qualify "full" tool access on Codex by the documented sandbox and disabled features; B33 includes the `settings:import` route in the agreement cases.

Total batches: 34 (33 implementation or verification batches plus 1 coordinator verification batch) | Waves: 13 | Complete: 0/34

Every batch below is PENDING. None is IN_PROGRESS yet because the Rev 4 notes have to be folded in first. After that, the coordinator moves Wave 1 (B1, B2, B3) to IN_PROGRESS.

Source of truth: `implementation-plan.md` Revision 4 (cited below as "plan L<a>-<b>"), `implementation-plan-review.md` `## Round 2 recheck` / `### Binding notes for decomposition` (cited as "BN-1" to "BN-5", in the order they appear: BN-1 ownership and phase output, BN-2 Setup propagation, BN-3 C6 writes, BN-4 C4 models and mode, BN-5 C3/C4/Electron attachment), and `context.md` Capability decisions 4, 5 and 7.

## Rules every implementer brief must repeat (verbatim)

1. Work only inside the worktree `C:\projects\PtahCode\.claude-worktrees\background-roles-all-providers`. Use absolute paths.
2. Lanes never run `npm run verify` or `nx`, and never run `build`, `serve`, `dev`, `e2e` or `package` targets. Lanes run only these focused checks: `npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`, `npx tsc --noEmit --project <tsconfig>` and `npx eslint <changed files>`.
3. Lanes never commit, push, stash or run any other git command. The coordinator owns git.
4. Electron first. Keep provider CLI lanes and the `platform-cli` and `cli-engine` libraries working. Do not change chat or lane session behaviour: no shared profile default and no shared option object changes. Automatic mode and approve-all apply only to sessions the background runner opens.
5. Never print credentials, and never read CLI auth directories (`~/.codex`, `~/.kimi`, Antigravity or Copilot auth stores, and the like). No bearer, token or provider error text may reach a log, error or result.
6. No stubs, placeholders, TODO markers or mock data standing in for logic. Do not edit `batches.md` or `task.md`. Report every file you created or modified by absolute path, with evidence for each acceptance criterion.
7. The SDK (Claude) path's observable behaviour stays unchanged.

## User policy (binding on every batch)

- Native background runs use the runtime's automatic mode, and the runner approves every permission request it receives. There is no write-refusal guarantee. This applies only to the background runner's own sessions.
- The SDK (Claude) path is unchanged.
- A tools-off (`toolPolicy: 'none'`) request still runs without tools on Codex.
- **Every Codex background thread is ephemeral**, including `toolPolicy: 'default'`.
- Grok and OpenCode are out of Phase 1. The runner registry and the matrix must let them plug in later (matrix status `deferred`, no code path closed to them).

## Decisions

| # | Decision | Options | Evidence | Reversible |
| --- | --- | --- | --- | --- |
| D1 | Every Codex background thread sends `ephemeral: true`, for both tool policies. This overrides plan Rev 4 (L185, L205, L497, L702, L708), which made `'default'` non-ephemeral. Codex keeps no `vendor-retains-history` disclosure. | (a) follow plan Rev 4; (b) follow the user policy | The user policy in the coordinator brief ("Every Codex background thread is ephemeral"); context.md Scope answer 3; plan L416 ("Codex runs use ephemeral threads") | yes |
| D2 | Antigravity background sessions use `permission: 'yolo'`, `autoApprove: true` and mode `auto`. BN-4's `consumer: 'lane', permission: 'ask', autoApprove: false` → `default` is superseded. The plan L488 assertion "Antigravity opens with `default` applied" is a Rev 3 leftover: tests assert `auto`. | BN-4 text; plan Rev 4 L219/L222 | Capability decision 7; plan L219, L703 | yes |
| D3 | `BackgroundRole` and `BackgroundRoleCell` are declared in shared (B1). agent-sdk imports and re-exports them. | declare in agent-sdk; declare in shared | The plan requires that matrix types do not import SDK types (L276); dependency direction agent-sdk → shared (L139) | yes |
| D4 | The request gains an optional plain-text validator (for example `validateText(text) => { ok: true } \| { ok: false }`), which the native runners' correction loop applies. C1a uses it. | consumer-side validation only; validator inside the runner loop | BN-1 ("add a plain-text validator to the runner's correction loop"); plan L367 | yes |
| D5 | The Setup launch union (`setupLaunch: { kind: 'sdk'; snapshot; target } \| { kind: 'native'; target }`) is declared once in the agent-sdk target-resolver port file (B7). agent-generation and rpc-handlers consume it from there. | per-library copies | plan L357, BN-2; agent-generation and rpc-handlers both depend on agent-sdk | yes |
| D6 | Agreement test (plan L501): Nx boundaries keep the chat spec from importing rpc-handlers. The renderer half lives in `provider-consumer-rows.eligibility.spec.ts` (B33). The backend halves (real save routes, router) live in B17, B20, B28 and B14. All of them use one literal fact table that B1 exports as a shared test-only fixture (`background-admission.fixtures.ts`, excluded from the barrel). | one cross-layer spec; split with a shared fixture | plan L501, L510; `chat → core → shared` (L429) | yes |
| D7 | Runner export lines in `cli-agent-runtime/src/lib/background-run/index.ts` are added by the Electron composition batch (B19), so that the two runner batches (B15, B16) stay file-disjoint. B11 creates the barrel with the helpers only. | each runner edits the barrel (forces sequential runners) | plan L579, L586 | yes |

## Plan validation

Status: PASSED WITH RISKS

Assumptions:

- A1: The Codex sandbox wire values (`workspace-write` / `workspaceWrite`, `read-only` / `readOnly`) are unverified (plan L185). B2 checks them against the `codex-protocol-methods.ts` unions.
- A2: The `CodexModelInfo[]` list method name is unverified (plan L179). B15 checks it.
- A3: `PLATFORM_TOKENS.MCP_CALLER_CREDENTIALS` `issue` argument and capability field names are unverified (plan L231). B19 checks the platform-core interface before coding.
- A4: The public ACP mode-setting method and the `currentModeId` exposure are unverified (plan L235). B3 checks them.
- A5: `AcpSession.stopped` resolves only after tree termination (plan L220). B3 checks this. If it is false, B3 modifies `acp-process-transport.ts`.
- A6: `AnalysisRunCheckpoint` stores the job id only as record data (plan L365). B24 checks this. If it is false, B24 edits `analysis-run-checkpoint.ts`.
- A7: The curator stalled-reason union and the enhancer error-code union may lack model and cooldown causes (plan L336, L350). B18 and B21 check them.
- A8: Restore, import and reset writers of `memory.curatorProvider`, `skills.enhancement.provider` and the Setup pin key exist beyond `settings-rpc.handlers.ts` (plan L301). B17 runs the grep and reports every hit outside its file set to the coordinator for a follow-up batch.
- A9: Consumer constructors are also built outside DI (`new X(...)`, plan L384). Each consumer batch checks with `ptah_lsp_references` and reports any `cli-engine` call site (cli-engine has no planned edit).
- A10: `BackgroundEligibilityService` can be registered and injected by class without a fourth `SDK_TOKENS` entry (plan L628 names three tokens). B14 checks the di-lint rule (`tools/di-lint/check-injects.ts`). If a token is required, B14 stops and reports. It does not add one silently.
- A11: Kimi's `mcp__<server>__` tool identity (B5 in the plan) is used only for labels. It is unverified until B34.

| Risk | Severity | Mitigation |
| --- | --- | --- |
| R1: B7 widens the shared `SetupPairState` union. Exhaustive switches in agent-generation, rpc-handlers, setup-wizard, onboarding, core and chat may fail typecheck until B24, B28, B29, B30 and B31 land. | HIGH | Coordinator checks per batch cover only the touched projects. No push before B31 commits. B24, B28, B29, B30 and B31 each list the switch sites they close. The coordinator records the expected intermediate failures. |
| R2: Lanes run in parallel inside one Nx project (codex-runtime W2; agent-generation W9; rpc-handlers W6–W10 across waves). | MEDIUM | Batches are file-disjoint. The coordinator runs project checks only after every lane of the wave that touches that project has finished (CLAUDE.md "Do not start a check of a project while a lane edits files of that project"). |
| R3: Codex `'default'` is ephemeral (D1), but plan text and specs say otherwise. | MEDIUM | B2, B5, B15, B1 (matrix) and B8 (docs) carry explicit D1 instructions and assertions. |
| R4: Chat or lane Codex/ACP behaviour drifts through shared option objects. | HIGH | B2 asserts byte-identical lane output. B3 makes background-only behaviour opt-in. B5 and B6 keep chat/lane `open` callers unchanged (plan L587). B16 and B15 build their own options. |
| R5: A credential leaks through the MCP attachment. | HIGH | B11 and B19 assert that no bearer appears in any captured log, error or result. Revoke on every settlement path. |
| R6: The intermediate SDK path regresses while consumers move to the router. | MEDIUM | B14 asserts `InternalQueryConfig` equality with today's curator and Enhancement configs. The unchanged SDK specs listed in plan L480 stay green (B10, B18, B21, B24–B27). |
| R7: The Copilot cell is enabled without a run (Capability decision 5). | LOW | Matrix `supported-unverified` plus the `not-verified` disclosure (B1). B34 names it as an explicit exception. |

Edge cases (and the batch that handles each):

- Abort before the owner opens, shutdown during target resolution, late handle after abort, pending Codex open during `close()`: B4, B6, B14, B15, B16
- Kimi optimistic auth projected as `checked-on-open` identically in picker, guard and router: B12, B17, B20, B31, B33
- Setup cells that differ (tools vs tools-off): B1, B12, B28, B31, B33
- Legacy `kimi-code` pin is never migrated: B17, B31
- Blank model leads to `runtime-default` attribution: B15, B16
- Tools-off Codex exposes no tools: B2, B15
- Ptah MCP unavailable on a `'required'` step: zero prompts, no spawn: B11, B15, B16, B24, B26

---

## Batch B1: Shared admission contract and Phase 1 matrix — PENDING

- Goal: Add the pure shared admission layer that the renderer, save guard and dispatch all use. It contains the static Phase 1 matrix with Component 9 values, `decideBackgroundAdmission`, `decideRoleAdmission` and the exhaustive cross-layer cause mapping, plus the eligibility RPC payload types.
- Plan: Component 6 shared contract L272-L295 (matrix, function, mapping table L278-L291, RPC shape L294-L295); Component 9 L441-L472 (matrix values); D3, D6.
- Files:
  - CREATE `libs/shared/src/lib/providers/background-role-matrix.ts`
  - CREATE `libs/shared/src/lib/providers/background-role-matrix.spec.ts`
  - CREATE `libs/shared/src/lib/providers/background-admission.ts` (it also exports the test-only fact table as a separate `background-admission.fixtures.ts` only if the 6-file cap allows; otherwise it exports the table from the spec helpers. See instruction 6)
  - CREATE `libs/shared/src/lib/providers/background-admission.spec.ts`
  - CREATE `libs/shared/src/lib/types/rpc/rpc-background-roles.types.ts`
  - MODIFY `libs/shared/src/index.ts`
- Instructions (binding notes and corrections):
  1. Declare `BackgroundRole = 'setup' | 'memory-curator' | 'enhancement'` and `BackgroundRoleCell` here (D3). Matrix types import no SDK type.
  2. Matrix values follow Component 9, with these Rev 4 and user-policy changes. Every native cell carries disclosure `native-automatic-mode`. Kimi, Antigravity and Copilot carry `vendor-retains-history`. **Codex carries no history disclosure, because every Codex thread is ephemeral (D1); do not encode "Codex `'default'` cells retain vendor history" (plan L708).** Copilot cells are `supported-unverified` with `not-verified`. Kimi and Antigravity `setup-tools-off` carry `tools-off-reads-workspace`. `grok` and `opencode` are `deferred` in every cell. There is no `approved-exception` in production. Reason key `native-automatic-mode` replaces `native-enhancement-read-only`.
  3. The cause-mapping table (plan L280-L289) is an exhaustive switch with no default. It covers all eight causes, including the `signed-out`, `stale-credentials` and `disconnected` sub-codes (BN-3).
  4. `decideRoleAdmission` evaluates every cell of the role. Setup is selectable and saveable only when both Setup cells are. Disclosures are the union of the cells' disclosures. The blocking cell is named.
  5. Rules: install and host availability are causes separate from sign-in. Stale credentials are omitted except for a saved pin (warning, not dispatchable). `checked-on-open` is selectable, saveable and dispatchable. A disconnected provider is omitted except for a saved pin. An unknown provider gets `unsupported-on-host`.
  6. Export one literal "agreement fact table" (provider classes × auth states × host facts, plus a mixed-cell test matrix where `kimi-cli` is `approved-exception` for Enhancement only). B14, B17, B20, B28 and B33 reuse it (D6). Keep it out of `libs/shared/src/index.ts` if the file is test-only. If it must be importable by other projects' specs, export it from the barrel under a clearly test-scoped name, and record that in the report.
- Acceptance: every admission cause appears exactly once in the mapping spec. The matrix spec asserts a cell for every registry provider and every Phase 1 role cell, evidence ids for every native cell, Codex without `vendor-retains-history`, and grok/opencode `deferred`. The function spec covers three auth states × stale × install × host × each status. The mixed-cell fixture keeps statuses from leaking across roles.
- Specs: the two new specs above.
- Executor: CLI lane (TypeScript, pure logic). Required skills: none.
- Shape: contract | Parallel-safe: yes | Depends on: none | Phase: P1 contracts
- Lane checks:
  ```
  npx jest --config libs/shared/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/shared/src/lib/providers/background-role-matrix.spec.ts libs/shared/src/lib/providers/background-admission.spec.ts
  npx tsc --noEmit --project libs/shared/tsconfig.lib.json
  npx tsc --noEmit --project libs/shared/tsconfig.spec.json
  npx eslint <changed files>
  ```
- Coordinator checks:
  ```
  npm run verify -- --related -p @ptah-extension/shared
  npm run verify -- -t lint,typecheck -p @ptah-extension/shared
  ```

## Batch B2: Codex background thread config and profile — PENDING

- Goal: Add the pure `buildCodexBackgroundThreadConfig` builder and the `'background'` consumer to the Codex execution profile. Extract the two shared lane helpers so that lane output stays byte-identical.
- Plan: Component 3 L183-L192 (config per policy, extraction, profile, level policy), L204-L205 (verification); D1.
- Files:
  - CREATE `libs/backend/codex-runtime/src/lib/codex-background-thread-config.ts`
  - CREATE `libs/backend/codex-runtime/src/lib/codex-background-thread-config.spec.ts`
  - MODIFY `libs/backend/codex-runtime/src/lib/codex-lane-thread-config.ts` (helper extraction only)
  - MODIFY `libs/backend/codex-runtime/src/lib/codex-execution-profile.ts`
  - MODIFY `libs/backend/codex-runtime/src/lib/codex-execution-profile.spec.ts`
  - MODIFY `libs/backend/codex-runtime/src/index.ts` (barrel; sole codex-runtime barrel owner)
- Instructions:
  1. Always: approval `never`, network off, `agents.enabled=false`, `features.plugins=false`, `features.apps=false`, `skills.include_instructions=false`, `web_search: 'disabled'`.
  2. `'default'`: Ptah entry `mcp_servers.ptah` with `default_tools_approval_mode: 'approve'` from `CodexMcpSecrets`. Sandbox workspace-write. User servers are left as configured. **`ephemeral: true` (D1), not "not ephemeral" as plan L185/L205 say.**
  3. `'none'`: sandbox read-only, `ephemeral: true`, every user MCP server name (including a user `ptah`) set to `{ enabled: false }`, plus the P3b keys `features.shell_tool=false`, `features.unified_exec=false`, `features.apply_patch_freeform=false`. Do not send the three ignored keys. A tools-off request must expose no tools.
  4. Profile: `consumer` enum gains `'background'`. The `background?: { toolPolicy; disabledUserMcpServers }` block is rejected unless `consumer === 'background'`. `ephemeral?: true` is added to the profile. `resolveCodexLevelPolicy` gets a background branch (approval `never`, no network, sandbox by policy).
  5. Check A1 (the sandbox wire values) against `codex-protocol-methods.ts` before coding, and report the values used.
  6. Lane builder output is byte-identical. `codex-lane-thread-config.spec.ts` passes unchanged and is not edited.
- Acceptance: the production builder produces the exact wire config for both policies, with `ephemeral: true` in both. The approve mode appears only on Ptah's server. The `'none'` P3b keys appear only for `'none'`. The profile rejects a background block on non-background consumers. Lane spec unchanged and green.
- Specs: `codex-background-thread-config.spec.ts` (new), `codex-execution-profile.spec.ts`; run `codex-lane-thread-config.spec.ts` unchanged.
- Executor: CLI lane (TypeScript, Zod). Required skills: none.
- Shape: logic | Parallel-safe: yes | Depends on: none | Phase: P1 runtime wrappers
- Lane checks:
  ```
  npx jest --config libs/backend/codex-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/codex-runtime/src/lib/codex-background-thread-config.spec.ts libs/backend/codex-runtime/src/lib/codex-execution-profile.spec.ts libs/backend/codex-runtime/src/lib/codex-lane-thread-config.spec.ts
  npx tsc --noEmit --project libs/backend/codex-runtime/tsconfig.lib.json
  npx tsc --noEmit --project libs/backend/codex-runtime/tsconfig.spec.json
  npx eslint <changed files>
  ```
- Coordinator checks:
  ```
  npm run verify -- --related -p @ptah-extension/codex-runtime
  npm run verify -- -t lint,typecheck -p @ptah-extension/codex-runtime
  ```

## Batch B3: ACP runtime confirmed model, mode accessor and settlement — PENDING

- Goal: Expose the authoritative post-write model (`confirmedModel()`) and the current mode id. Make a refused mode-apply fatal on an opt-in background path. Make `stopped` a true tree-termination receipt.
- Plan: Component 4 L218-L220 (model confirmation, `stopped`), L235 (mode confirmation, fatal refusal), handoff L607; BN-4.
- Files:
  - MODIFY `libs/backend/acp-runtime/src/lib/acp-session-runtime.ts`
  - MODIFY `libs/backend/acp-runtime/src/lib/acp-session-runtime.spec.ts`
  - MODIFY `libs/backend/acp-runtime/src/lib/acp-process-transport.ts` (only if A5 fails)
  - MODIFY `libs/backend/acp-runtime/src/lib/acp-process-transport.spec.ts` (only if A5 fails)
- Instructions:
  1. `confirmedModel(): string | null` is cleared on each model write. It is set only from the vendor's post-write state (control response config options or a later config update). It is never set from the requested id echoed in an ACK, and never from the `session/new` model (BN-4).
  2. Add a read-only `currentModeId` accessor if the runtime does not already expose one. Check A4 and report the public mode-setting method name.
  3. The fatal mode refusal is opt-in through a session option that only the background runner sets. Chat and lane sessions keep discarding `applyMode`'s `false` exactly as today.
  4. Support "respawn disabled" for one session through an opt-in option if the runtime respawns (BN-4). Default behaviour is unchanged.
  5. Check A5. Make `stopped` await the transport's tree-termination promise only if it currently resolves on root exit. Report which case applies.
- Acceptance: specs cover the model confirmed only from a later config update, an echo-only ACK giving `null`, the mode accessor, fatal refusal only when opted in (default path unchanged), and `stopped` awaiting tree termination. Existing acp-runtime specs stay green.
- Specs: `acp-session-runtime.spec.ts`; `acp-process-transport.spec.ts` if edited.
- Executor: CLI lane (TypeScript, process lifecycle). Required skills: none.
- Shape: logic | Parallel-safe: yes | Depends on: none | Phase: P1 runtime wrappers
- Lane checks:
  ```
  npx jest --config libs/backend/acp-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/acp-runtime/src/lib/acp-session-runtime.spec.ts libs/backend/acp-runtime/src/lib/acp-process-transport.spec.ts
  npx tsc --noEmit --project libs/backend/acp-runtime/tsconfig.lib.json
  npx tsc --noEmit --project libs/backend/acp-runtime/tsconfig.spec.json
  npx eslint <changed files>
  ```
- Coordinator checks:
  ```
  npm run verify -- --related -p @ptah-extension/acp-runtime
  npm run verify -- -t lint,typecheck -p @ptah-extension/acp-runtime
  ```

## Batch B4: agent-sdk background run contract core (types, errors, owner, registry) — PENDING

- Goal: Declare the request, target, result and native runner contracts, plus the typed `BackgroundRunError`. Implement `BackgroundRunOwner` and `BackgroundNativeRunnerRegistry` with `openJob`, owner-scoped settlement and `shutdownAll`.
- Plan: Component 1 L118-L144 (incl. owner-scoped launch L126), Component 5 L263 (shutdownAll); BN-1; D3, D4.
- Files (new folder `libs/backend/agent-sdk/src/lib/background-run/`; parent `src/lib` confirmed):
  - CREATE `libs/backend/agent-sdk/src/lib/background-run/background-run.types.ts`
  - CREATE `libs/backend/agent-sdk/src/lib/background-run/background-run.errors.ts`
  - CREATE `libs/backend/agent-sdk/src/lib/background-run/background-run-owner.ts`
  - CREATE `libs/backend/agent-sdk/src/lib/background-run/background-run-owner.spec.ts`
  - CREATE `libs/backend/agent-sdk/src/lib/background-run/background-native-runner-registry.ts`
  - CREATE `libs/backend/agent-sdk/src/lib/background-run/background-native-runner-registry.spec.ts`
- Instructions:
  1. `BackgroundRole` comes from shared (D3, B1).
  2. Request fields as listed in plan L127-L133, plus the optional plain-text validator (D4, BN-1). `ptahMcp` is `'off'` whenever `toolPolicy` is `'none'`.
  3. The result carries `jobId` (BN-1). Typed failures carry safe metadata (cause, stage, code, providerId, `retryAfterMs`), never vendor text.
  4. `BackgroundRunError` causes and codes follow plan L136, including `host-shutting-down`, `ptah-mcp-unavailable`, `mode-unconfirmed`, `model-unconfirmed`, `model-not-in-catalogue`, `model-catalogue-unavailable`, `signed-out`, `stale-credentials`, `disconnected` and `settlement-timeout`. It is matched by `name`.
  5. Owner (BN-1): the signal combines the request signal, the deadline and the registry shutdown. `addCloser` runs LIFO. `addSettlement` registers each cleanup receipt synchronously at acquisition. `adopt` closes handles that arrive late. Terminal events are kept until `classify()`. `settle()` closes and awaits late arrivals before `settled` resolves. A rejected tree stop or a missed shutdown deadline stays a `settlement-timeout` failure.
  6. Registry: `openJob` refuses with `cancelled` / `host-shutting-down` once `shutdownAll` has started. `shutdownAll(budgetMs)` closes the registry to new jobs, aborts open owners, calls each runner's `shutdown` and awaits `settled` within the budget. It logs `settlement-timeout` with job id, provider id and pid. Grok and OpenCode can register later: the registry is keyed by runner kind, not by a fixed provider list.
- Acceptance: owner spec covers LIFO closers, late adopt after abort, terminal record kept until classification, and a rejected settlement staying a failure. Registry spec covers `shutdownAll` aborting and awaiting two active jobs, `openJob` refused after shutdown, and the settlement timeout logged.
- Specs: the two new specs. The error-name test lands in B7.
- Executor: CLI lane (TypeScript, async lifecycle). Required skills: none.
- Shape: contract | Parallel-safe: yes | Depends on: B1 | Phase: P1 contracts
- Lane checks:
  ```
  npx jest --config libs/backend/agent-sdk/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/agent-sdk/src/lib/background-run/background-run-owner.spec.ts libs/backend/agent-sdk/src/lib/background-run/background-native-runner-registry.spec.ts
  npx tsc --noEmit --project libs/backend/agent-sdk/tsconfig.lib.json
  npx tsc --noEmit --project libs/backend/agent-sdk/tsconfig.spec.json
  npx eslint <changed files>
  ```
- Coordinator checks:
  ```
  npm run verify -- --related -p @ptah-extension/agent-sdk
  npm run verify -- -t lint,typecheck -p @ptah-extension/agent-sdk
  ```

## Batch B5: Codex context wiring (thread-config selection, ephemeral, outputSchema) — PENDING

- Goal: Make the Codex runtime select the background builder for `consumer === 'background'`, send `ephemeral` in `thread/start` while skipping identity persistence, and carry `outputSchema` into `turn/start`.
- Plan: Component 3 L192-L194, L197 (consumer branches); D1.
- Files:
  - MODIFY `libs/backend/codex-runtime/src/lib/codex-mcp-config.ts`
  - MODIFY `libs/backend/codex-runtime/src/lib/codex-mcp-config.spec.ts`
  - MODIFY `libs/backend/codex-runtime/src/lib/codex-context.ts`
  - MODIFY `libs/backend/codex-runtime/src/lib/codex-context.spec.ts`
  - MODIFY `libs/backend/codex-runtime/src/lib/codex-runtime.types.ts` (`CodexTurnInput.outputSchema`)
- Instructions:
  1. The background builder is never combined with `buildCodexMcpConfigOverrides`.
  2. When ephemeral (always, for background; D1), skip the identity persist and the inactive bookkeeping that uses `committedIdentity`.
  3. Check every consumer branch listed in plan L197 (usage client, `codex-context.ts:938`, `:1453`, profile `:306`, runtime `:414`). A `background` consumer takes no chat, gateway, usage or lane path. If a branch lives in a file outside this batch (for example `codex-account-usage-client.ts` or `codex-execution-profile.ts`), report it to the coordinator. Do not edit it here.
  4. Chat and lane `open` behaviour stays unchanged (plan L587).
- Acceptance: specs assert background selection, `ephemeral: true` in `thread/start`, no identity persist, `outputSchema` in `turn/start` params, and unchanged chat and lane params.
- Specs: `codex-mcp-config.spec.ts`, `codex-context.spec.ts`.
- Executor: CLI lane. Required skills: none.
- Shape: logic | Parallel-safe: yes (file-disjoint from B6) | Depends on: B2 | Phase: P1 runtime wrappers
- Lane checks:
  ```
  npx jest --config libs/backend/codex-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/codex-runtime/src/lib/codex-mcp-config.spec.ts libs/backend/codex-runtime/src/lib/codex-context.spec.ts
  npx tsc --noEmit --project libs/backend/codex-runtime/tsconfig.lib.json
  npx tsc --noEmit --project libs/backend/codex-runtime/tsconfig.spec.json
  npx eslint <changed files>
  ```
- Coordinator checks (after B5 and B6 have both finished):
  ```
  npm run verify -- --related -p @ptah-extension/codex-runtime
  npm run verify -- -t lint,typecheck -p @ptah-extension/codex-runtime
  ```

## Batch B6: Codex open fence and exit receipt — PENDING

- Goal: Fence `CodexRuntime.open` so that no process spawns after `close()` begins, and expose an additive `exited` promise resolved only by the child's exit event.
- Plan: Component 3 L195-L196; Component 10 L499 (lifecycle fixtures).
- Files:
  - MODIFY `libs/backend/codex-runtime/src/lib/codex-runtime.ts`
  - MODIFY `libs/backend/codex-runtime/src/lib/codex-runtime.spec.ts`
  - MODIFY `libs/backend/codex-runtime/src/lib/codex-app-server-process.ts`
  - MODIFY `libs/backend/codex-runtime/src/lib/codex-app-server-process.spec.ts`
- Instructions:
  1. `open` registers a pending-open entry before its first await. It re-checks `closed` and the caller's signal after each await (executable selection, fallback) and immediately before spawn, and refuses with a typed closed error. `close()` marks closed, aborts pending opens and awaits them together with the registered contexts.
  2. `exited: Promise<void>` resolves only from the child's exit or close event after the kill path. It is separate from the existing close promise, whose behaviour stays unchanged for chat and lanes.
  3. Do not touch the barrel (B2 owns it). If `exited` needs a type export, report it.
- Acceptance: specs cover `close()` during deferred executable selection (no spawn), close during a pending open, and kill-timer close resolving before `exited` (which waits for the exit event). Existing chat and lane specs stay green.
- Specs: `codex-runtime.spec.ts`, `codex-app-server-process.spec.ts`.
- Executor: CLI lane. Required skills: none.
- Shape: logic | Parallel-safe: yes | Depends on: none | Phase: P1 runtime wrappers
- Lane checks:
  ```
  npx jest --config libs/backend/codex-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/codex-runtime/src/lib/codex-runtime.spec.ts libs/backend/codex-runtime/src/lib/codex-app-server-process.spec.ts
  npx tsc --noEmit --project libs/backend/codex-runtime/tsconfig.lib.json
  npx tsc --noEmit --project libs/backend/codex-runtime/tsconfig.spec.json
  npx eslint <changed files>
  ```
- Coordinator checks: the same codex-runtime commands as B5, run once after both finish.

## Batch B7: agent-sdk contract surface, target port and SetupPairState causes — PENDING

- Goal: Publish the background-run contract from agent-sdk (barrel, the three tokens, the target-resolver port with the Setup launch union) and extend the shared `SetupPairState` with the new causes, so that consumers and Component 2 compile against them.
- Plan: Component 1 L137, L140, L143-L144; Component 2 L150-L155; Component 7c L355-L357, L380 (new causes); BN-1 (jobId and metadata exported), BN-2 (ready union keeps non-null model string; saved nulls in `SavedSetupPair`); D5.
- Files:
  - CREATE `libs/backend/agent-sdk/src/lib/background-run/index.ts`
  - CREATE `libs/backend/agent-sdk/src/lib/background-run/background-run.errors.spec.ts` (error-name and credential-free message test, plan L143)
  - CREATE `libs/backend/agent-sdk/src/lib/auth/background-target-resolver.port.ts`
  - MODIFY `libs/backend/agent-sdk/src/lib/di/tokens.ts` (`SDK_BACKGROUND_MODEL_RUNNER`, `SDK_BACKGROUND_NATIVE_RUNNER_REGISTRY`, `SDK_BACKGROUND_TARGET_RESOLVER`; sole writer)
  - MODIFY `libs/backend/agent-sdk/src/index.ts` (one export of `background-run/index.ts` and the port; sole writer)
  - MODIFY `libs/shared/src/lib/types/rpc/rpc-skill-judge.types.ts` (`SetupPairState` causes: cooling-down with `retryAfterMs`, `deferred-provider`, `role-exception`, `not-installed`, `runtime-unavailable`)
- Instructions:
  1. The port declares `resolveTarget`, `resolveSetupTarget` (→ `SetupTargetResolution` with `saved: SavedSetupPair`), `resolveFallbackTarget`, `resolveWorkspaceTarget` and `assertTargetDispatchable`, plus the `SetupLaunch` union (D5).
  2. `SetupPairState`: keep the existing invalid and unavailable variants intact. Keep the ready member's non-null model string (BN-2). Do not add saved nulls to the state; they live in `SavedSetupPair`.
  3. Record in the report every exhaustive switch over `SetupPairState` that now fails typecheck (R1). Do not fix them here.
- Acceptance: agent-sdk and shared typecheck. The error spec asserts the `name` match, a fixed message per cause and no provider text. The tokens follow the `tokens.ts:44`/`:183` pattern.
- Specs: `background-run.errors.spec.ts` (new).
- Executor: CLI lane. Required skills: none.
- Shape: contract | Parallel-safe: yes | Depends on: B1, B4 | Phase: P1 contracts
- Lane checks:
  ```
  npx jest --config libs/backend/agent-sdk/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/agent-sdk/src/lib/background-run/background-run.errors.spec.ts
  npx tsc --noEmit --project libs/backend/agent-sdk/tsconfig.lib.json
  npx tsc --noEmit --project libs/shared/tsconfig.lib.json
  npx eslint <changed files>
  ```
- Coordinator checks:
  ```
  npm run verify -- --related -p @ptah-extension/agent-sdk,@ptah-extension/shared
  npm run verify -- -t lint,typecheck -p @ptah-extension/agent-sdk,@ptah-extension/shared
  ```

## Batch B8: Documentation text — PENDING

- Goal: Document which providers each Phase 1 role accepts and the approved differences, in user language.
- Plan: Component 8 L421-L427; Component 9 tool-parity table L441-L472; D1.
- Files:
  - MODIFY `apps/ptah-docs/src/content/docs/providers/index.md` (Background Model Roles, around L51)
  - MODIFY `apps/ptah-docs/src/content/docs/memory/how-it-works.md` (cross-reference, around L44)
- Instructions:
  1. Cover: the providers per role (grok and opencode deferred to a later phase); tools-off steps on Kimi and Antigravity can read project files; Kimi, Antigravity and Copilot keep their own local history, which Ptah cannot remove; **Codex jobs are ephemeral (every Codex background thread, D1)**; Copilot is enabled without a verification run; background jobs on Codex and the CLI providers run unattended in automatic mode and can read and write workspace files; Ptah still saves the Setup and Enhancement results; the Claude path keeps its default tools; the tool-parity table.
  2. No internal ids, task ids or file paths in user text.
- Acceptance: both pages contain the points above, and no claim contradicts D1 or Capability decision 7.
- Specs: none.
- Executor: CLI lane (docs writing) or technical-content-writer. Required skills: none (`technical-content-writer` if the subagent is used).
- Shape: docs | Parallel-safe: yes | Depends on: none (content from plan) | Phase: P1 docs (review: none)
- Lane checks: none (no jest or tsconfig in `apps/ptah-docs`); `npx eslint` not applicable to `.md`.
- Coordinator checks:
  ```
  npm run verify -- --related -p ptah-docs
  npm run verify -- -t lint,typecheck -p ptah-docs
  ```
  (Both may report no applicable target. PR CI covers the docs build.)

## Batch B9: Provider model picker excluded-provider reasons — PENDING

- Goal: Add `excludedProviderReasons` input to the native picker, so a per-provider reason replaces `EXCLUDED_PROVIDER_SUFFIX` inside the option label.
- Plan: Component 8 L412, L432; Component 10 L482 (picker spec lines).
- Files:
  - MODIFY `libs/frontend/ui/src/lib/native/provider-model-picker/provider-model-picker.component.ts`
  - MODIFY `libs/frontend/ui/src/lib/native/provider-model-picker/provider-model-picker.component.spec.ts`
- Instructions: `excludedProviderReasons = input<Readonly<Record<string, string>>>({})`. Put the reason text in the native `<select>` option label (accessible name). Exclusion, selection refusal and catalogue suppression behave as today. Use signals and `input()`. Add no timers, observers or polls.
- Acceptance: spec cases at `:825`, `:849`, `:861`, `:883` updated to the reason-driven label. The default (no reason) keeps the suffix.
- Specs: `provider-model-picker.component.spec.ts`.
- Executor: CLI lane (Angular). Required skills: `angular-frontend-patterns`.
- Shape: logic | Parallel-safe: yes | Depends on: none | Phase: P1 renderer
- Lane checks:
  ```
  npx jest --config libs/frontend/ui/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/ui/src/lib/native/provider-model-picker/provider-model-picker.component.spec.ts
  npx tsc --noEmit --project libs/frontend/ui/tsconfig.lib.json
  npx eslint <changed files>
  ```
- Coordinator checks:
  ```
  npm run verify -- --related -p @ptah-extension/ui
  npm run verify -- -t lint,typecheck -p @ptah-extension/ui
  npm run verify -- -t typecheck-templates -p ptah-extension-webview
  ```

## Batch B10: Background target resolver (auth-providers) — PENDING

- Goal: Implement `BackgroundTargetResolver`, which resolves provider, model, auth source and scope into one frozen target with the quota gate. `resolve()` and the existing ports must stay byte-identical.
- Plan: Component 2 L146-L169; Component 10 L479-L480.
- Files:
  - CREATE `libs/backend/auth-providers/src/lib/auth/background-target-resolver.ts`
  - CREATE `libs/backend/auth-providers/src/lib/auth/background-target-resolver.spec.ts`
  - MODIFY `libs/backend/auth-providers/src/lib/auth/provider-auth-resolver.ts` (private helper extraction)
  - MODIFY `libs/backend/auth-providers/src/lib/auth/workspace-llm-resolver.ts` (internal non-port native method; Component 2's edit, which lands before B23)
  - MODIFY `libs/backend/auth-providers/src/lib/auth/workspace-llm-resolver.spec.ts`
  - MODIFY `libs/backend/auth-providers/src/index.ts`
- Instructions:
  1. Order: blank provider → the workspace effective pair for the role (the same function the Settings row uses); model pin → tier → workspace → runtime default (`modelSource`); `assertNotCoolingDown` on the final provider; capture the SDK auth once into the frozen target.
  2. `resolveSetupTarget` returns the new `SetupPairState` causes (B7), including cooldown with `retryAfterMs`. `resolveWorkspaceTarget` calls the internal workspace method once and returns its snapshot.
  3. `IProviderAuthResolver`, `IWorkspaceLlmResolver`, `WorkspaceLlmSnapshot` and `ResolvedSetupSnapshot` keep their shapes. The existing `provider-auth-resolver.spec.ts`, `workspace-llm-resolver.spec.ts` (`:821`, `:1025`, `:1145`), `workspace-provider-profile-resolver*.spec.ts` and `provider-session-runtime-refusal.spec.ts` cases pass unchanged.
- Acceptance: the resolver spec covers Codex, `kimi-cli`, blank-inherit-to-native, model-only Setup, pinned model kept, tier model, quota-on-native (quota wins), SDK target auth equal to `resolve()` output for every SDK fixture, and a frozen-target test.
- Specs: the new resolver spec and `workspace-llm-resolver.spec.ts` (new internal-method cases). Run `provider-auth-resolver.spec.ts` unchanged.
- Executor: CLI lane. Required skills: none.
- Shape: logic | Parallel-safe: yes | Depends on: B7 | Phase: P1 resolution and dispatch
- Lane checks:
  ```
  npx jest --config libs/backend/auth-providers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/auth-providers/src/lib/auth/background-target-resolver.spec.ts libs/backend/auth-providers/src/lib/auth/workspace-llm-resolver.spec.ts libs/backend/auth-providers/src/lib/auth/provider-auth-resolver.spec.ts
  npx tsc --noEmit --project libs/backend/auth-providers/tsconfig.lib.json
  npx tsc --noEmit --project libs/backend/auth-providers/tsconfig.spec.json
  npx eslint <changed files>
  ```
- Coordinator checks:
  ```
  npm run verify -- --related -p @ptah-extension/auth-providers
  npm run verify -- -t lint,typecheck -p @ptah-extension/auth-providers
  ```

## Batch B11: cli-agent-runtime shared background helpers — PENDING

- Goal: Add the shared native-runner helpers: the `BackgroundMcpAttachmentFactory` interface with its ACP and Codex shape converters, and the JSON/text correction helpers. These land before the runners (BN-5, plan L633).
- Plan: Component 4 L229-L234, L237; Component 3 L178; BN-1 (text validator), BN-5; D4, D7.
- Files (new folder `libs/backend/cli-agent-runtime/src/lib/background-run/`; parent confirmed):
  - CREATE `libs/backend/cli-agent-runtime/src/lib/background-run/background-mcp-attachment.ts`
  - CREATE `libs/backend/cli-agent-runtime/src/lib/background-run/background-mcp-attachment.spec.ts`
  - CREATE `libs/backend/cli-agent-runtime/src/lib/background-run/background-json.ts`
  - CREATE `libs/backend/cli-agent-runtime/src/lib/background-run/background-json.spec.ts`
  - CREATE `libs/backend/cli-agent-runtime/src/lib/background-run/index.ts` (helpers only; D7)
  - MODIFY `libs/backend/cli-agent-runtime/src/index.ts` (one export line; sole writer)
- Instructions:
  1. `acquire({ jobId, workspaceRoot, signal })` returns `{ serverName: 'ptah'; url; bearer; release() } | null`.
  2. `toAcpAttachment` returns the lane shape `{ name: 'ptah', url, headers: [Authorization: Bearer] }`. `toCodexMcpSecrets` maps the same bearer to the auth-reference key in a `ReadonlyMap<string, string>` (BN-5). Check the `CodexMcpSecrets` field names first.
  3. Correction helper: fixed JSON instruction, strip one fenced block, `JSON.parse`, then `decode`; or apply the plain-text validator (D4). One corrective prompt only when `maxCorrections === 1`, within the deadline, never after cancellation; otherwise `bad-output`.
  4. Do not use a process-wide token fallback anywhere (BN-5).
- Acceptance: specs cover both converters (no bearer in `String()` or JSON of any error), the correction loop (invalid JSON, decode failure, text-validator failure, no correction after cancel or when `maxCorrections === 0`), and a 1 MiB text bound supported by the validator.
- Specs: the two new specs.
- Executor: CLI lane. Required skills: none.
- Shape: contract | Parallel-safe: yes | Depends on: B7 | Phase: P1 runners
- Lane checks:
  ```
  npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/background-run/background-mcp-attachment.spec.ts libs/backend/cli-agent-runtime/src/lib/background-run/background-json.spec.ts
  npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.lib.json
  npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.spec.json
  npx eslint <changed files>
  ```
- Coordinator checks:
  ```
  npm run verify -- --related -p @ptah-extension/cli-agent-runtime
  npm run verify -- -t lint,typecheck -p @ptah-extension/cli-agent-runtime
  ```

## Batch B12: Background eligibility service (agent-sdk) — PENDING

- Goal: Add the backend live eligibility service. It reads the registry on every call, normalizes provider facts (with the Kimi `checked-on-open` mapping) and calls the shared decision. It lands before the router (BN-3).
- Plan: Component 6 L292-L294, L302 (ordering), L308 (service spec).
- Files:
  - CREATE `libs/backend/agent-sdk/src/lib/background-run/background-eligibility.service.ts`
  - CREATE `libs/backend/agent-sdk/src/lib/background-run/background-eligibility.service.spec.ts`
  - MODIFY `libs/backend/agent-sdk/src/lib/background-run/index.ts`
- Instructions:
  1. Compute `NormalizedProviderFacts` once per call and per provider. Kimi's optimistic `ensureTokensFresh ?? true` maps to `checked-on-open`; only a positive freshness result counts as `authenticated`. The raw status is unchanged for other users. If the mapping needs host data available only in rpc-handlers (`provider-session-auth-status.ts`), declare the input port here and let B20 supply the mapping.
  2. The service is not a singleton snapshot. It spawns no process.
  3. It exposes the inputs the RPC needs (`cells`, `facts`, `roleCells`, `inherited` from the target resolver port).
- Acceptance: specs cover an empty registry, a registry filled after construction, the Kimi optimistic report giving `checked-on-open`, and decisions equal to the shared function on the B1 agreement fact table (D6).
- Specs: the new service spec.
- Executor: CLI lane. Required skills: none.
- Shape: logic | Parallel-safe: yes | Depends on: B1, B7 | Phase: P1 resolution and dispatch
- Lane checks:
  ```
  npx jest --config libs/backend/agent-sdk/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/agent-sdk/src/lib/background-run/background-eligibility.service.spec.ts
  npx tsc --noEmit --project libs/backend/agent-sdk/tsconfig.lib.json
  npx tsc --noEmit --project libs/backend/agent-sdk/tsconfig.spec.json
  npx eslint <changed files>
  ```
- Coordinator checks:
  ```
  npm run verify -- --related -p @ptah-extension/agent-sdk
  npm run verify -- -t lint,typecheck -p @ptah-extension/agent-sdk
  ```

## Batch B13: Target resolver registration (auth-providers) — PENDING

- Goal: Bind `SDK_BACKGROUND_TARGET_RESOLVER` in the common auth-providers registration, next to `ProviderAuthResolver`, so that the Electron and CLI containers both resolve it.
- Plan: Component 2 L158, L169; handoff L628-L629.
- Files:
  - MODIFY `libs/backend/auth-providers/src/lib/di/register.ts` (`:168`, `:358-362`)
  - MODIFY `libs/backend/auth-providers/src/lib/di/register.spec.ts` (exists; add the binding assertion)
- Instructions: register unconditionally. Do not add a parallel CLI registration, and do not edit `cli-engine`.
- Acceptance: the spec resolves the token. The pre-push di-lint (`tools/di-lint/check-injects.ts:764`) can see the binding.
- Specs: `register.spec.ts`.
- Executor: CLI lane. Required skills: none.
- Shape: mechanical | Parallel-safe: yes | Depends on: B10 | Phase: P1 resolution and dispatch
- Lane checks:
  ```
  npx jest --config libs/backend/auth-providers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/auth-providers/src/lib/di/register.spec.ts
  npx tsc --noEmit --project libs/backend/auth-providers/tsconfig.lib.json
  npx eslint <changed files>
  ```
- Coordinator checks:
  ```
  npm run verify -- --related -p @ptah-extension/auth-providers
  npm run verify -- -t lint,typecheck -p @ptah-extension/auth-providers
  ```

## Batch B14: Background router, SDK adapter and agent-sdk registration — PENDING

- Goal: Implement the single `IBackgroundModelRunner` with the owner-scoped launch, the dynamic admission recheck, quota on the frozen target and dispatch to the SDK adapter or a native runner. Register router, registry and eligibility service in every host.
- Plan: Component 5 L252-L270; Component 1 L122, L126; Component 6 L278-L291 (cause table); BN-1, BN-3.
- Files:
  - CREATE `libs/backend/agent-sdk/src/lib/background-run/background-model-router.ts`
  - CREATE `libs/backend/agent-sdk/src/lib/background-run/background-model-router.spec.ts`
  - CREATE `libs/backend/agent-sdk/src/lib/background-run/sdk-background-runner.ts`
  - CREATE `libs/backend/agent-sdk/src/lib/background-run/sdk-background-runner.spec.ts`
  - MODIFY `libs/backend/agent-sdk/src/lib/di/register.ts` (next to `SDK_INTERNAL_QUERY_SERVICE`, `:1015`; sole writer)
  - MODIFY `libs/backend/agent-sdk/src/lib/background-run/index.ts`
- Instructions:
  1. BN-1: `registry.openJob` happens before the first async step. Expose an owner-scoped launch entry point that accepts a resolution callback (Setup explicit resolution, curator fallback selection) and dispatches the resulting frozen target with that owner. Pass the owner to native dispatch (`run(request, target, owner)`). `owner.settle()` runs in `finally` on every path, SDK included. Standalone RPC reads and previews do not open a job.
  2. `runResolved` never re-resolves. It calls `assertTargetDispatchable(target)`, then the admission recheck through `BackgroundEligibilityService` (B12) on the same facts as the RPC.
  3. BN-3: refusals go through the exhaustive cause table, including `signed-out`, `stale-credentials` and `disconnected`. Causes are never collapsed.
  4. SDK adapter: `InternalQueryService.execute` with today's config, slot drained, `onProviderSubmit` forwarded, `QueryNetworkObserver` kept, `toolAccess` omitted for `'default'`. `InternalQueryService` itself is untouched.
  5. Register the eligibility service. Check A10. If a fourth token is required, stop and report.
- Acceptance: router spec covers each runtime kind, an empty registry (`unsupported-on-host`), quota before admission, every admission cause distinct, a runner registered after construction, attribution from confirmed values, the same frozen target object with no second resolver call, shutdown during a delayed target lookup (`cancelled`, no runner call), and the mixed-cell fixture (Setup dispatches, Enhancement gets `role-exception`; tools-off Setup step checks `setup-tools-off`). SDK adapter spec: `InternalQueryConfig` equals today's curator and Enhancement configs, and the slot is released.
- Specs: the two new specs.
- Executor: CLI lane. Required skills: none.
- Shape: logic | Parallel-safe: yes | Depends on: B4, B7, B12 | Phase: P1 resolution and dispatch
- Lane checks:
  ```
  npx jest --config libs/backend/agent-sdk/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/agent-sdk/src/lib/background-run/background-model-router.spec.ts libs/backend/agent-sdk/src/lib/background-run/sdk-background-runner.spec.ts
  npx tsc --noEmit --project libs/backend/agent-sdk/tsconfig.lib.json
  npx tsc --noEmit --project libs/backend/agent-sdk/tsconfig.spec.json
  npx eslint <changed files>
  ```
- Coordinator checks:
  ```
  npm run verify -- --related -p @ptah-extension/agent-sdk
  npm run verify -- -t lint,typecheck -p @ptah-extension/agent-sdk
  ```

## Batch B15: Codex background runner — PENDING

- Goal: Run one background job on Codex in a per-job child scope with one fresh ephemeral thread, a model gate before any prompt, approve-all, and settlement on the observed process exit.
- Plan: Component 3 L171-L182, L198, L202-L204; Component 10 L485, L494, L497, L499; BN-1, BN-5; D1.
- Files:
  - CREATE `libs/backend/cli-agent-runtime/src/lib/background-run/codex-background-runner.ts`
  - CREATE `libs/backend/cli-agent-runtime/src/lib/background-run/codex-background-runner.spec.ts`
- Instructions:
  1. Use the owner from the router. Each step races `owner.signal`. Register scope dispose and attachment `release` synchronously at acquisition (BN-1).
  2. `'required'` with a null attachment gives `unreachable` / `ptah-mcp-unavailable` before `open` (zero prompts). Read user MCP names only for `'none'`.
  3. Model gate: check the catalogue first (A2; `model-not-in-catalogue` or `model-catalogue-unavailable`), then compare the `thread/start` echo. A blank target gives `runtime-default`.
  4. **Profile always ephemeral (D1).** The thread config comes from the real `buildCodexBackgroundThreadConfig`.
  5. The approval sink approves once any server request it receives.
  6. Apply the plain-text validator / JSON correction from B11. The result carries `jobId`.
  7. Do not edit `background-run/index.ts` (D7).
- Acceptance: specs (fake scope factory, real builder) cover start-up failure, cancel before open, late open after abort (closed), in-flight cancel, timeout during binary lookup, crash, model not in the catalogue, unreadable catalogue, echo mismatch (zero `turn/start`), `exited` awaited (not `close`), dispose and release on every path, a scripted server request approved, tools-off exposing no tools, `ephemeral: true` for both policies, and no bearer in captured logs.
- Specs: the new runner spec.
- Executor: CLI lane. Required skills: none.
- Shape: logic | Parallel-safe: yes | Depends on: B2, B5, B6, B11, B14 | Phase: P1 runners
- Lane checks:
  ```
  npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/background-run/codex-background-runner.spec.ts
  npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.lib.json
  npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.spec.json
  npx eslint <changed files>
  ```
- Coordinator checks:
  ```
  npm run verify -- --related -p @ptah-extension/cli-agent-runtime
  npm run verify -- -t lint,typecheck -p @ptah-extension/cli-agent-runtime
  ```

## Batch B16: Provider-session (ACP) background runner and approval sink — PENDING

- Goal: Run one background job on Kimi, Antigravity or Copilot in a fresh ACP session outside the chat pool. The session runs in automatic mode and an approve-all sink answers requests. Model and mode are confirmed before the first prompt, and settlement waits on `stopped`.
- Plan: Component 4 L211-L246; Component 10 L486, L488, L494, L497, L499; BN-4 (as superseded per D2), BN-5; D2.
- Files:
  - CREATE `libs/backend/cli-agent-runtime/src/lib/background-run/provider-session-background-runner.ts`
  - CREATE `libs/backend/cli-agent-runtime/src/lib/background-run/provider-session-background-runner.spec.ts`
  - CREATE `libs/backend/cli-agent-runtime/src/lib/background-run/background-approval-sink.ts`
  - CREATE `libs/backend/cli-agent-runtime/src/lib/background-run/background-approval-sink.spec.ts`
- Instructions:
  1. Options: `{ workingDirectory: cwd, consumer: 'lane', autoApprove: true, mcp, instructions, model, promptTimeoutMs }`. Antigravity adds `permission: 'yolo'` (skip flag, mode `auto`; D2). Kimi and Copilot leave `permission` unset, and the runner sets the advertised `auto` mode. `plan` is never selected. These options are built locally. Do not change any shared profile default.
  2. BN-4: Antigravity sets its model through the production `sessionConfig` binding `model` option (`session/set_config_option`) with `MODEL_EFFORT_SUFFIX`, not raw `session/set_model`. Validate a nonblank target against the session's advertised options or models (full Antigravity ids included). Await bounded confirmation tied to the same generation and write through `confirmedModel()` (B3). A full id gives `exact`; the permitted base id gives `base-only`, with the effort attributed separately.
  3. A refused or unconfirmed mode gives `unreachable` / `mode-unconfirmed` with zero prompts. This uses B3's opt-in fatal refusal. Keep the mode gate across correction prompts, and disable ACP respawn for the job.
  4. Sink: approve every request (`approve_once` / `allow` by option kind, never `approve_always`), for both policies. Identity matching is used only for labels and `toolCalls`. An unmatched request logs only `tool-identity-unmatched` and the provider id.
  5. `'default'` attaches only Ptah's server through `toAcpAttachment`. `'none'` attaches none. No pool entry, no chat binding, no resume, no delete call. `codeOnlyLogger` and `laneStderrLine` redaction.
  6. Do not edit `background-run/index.ts` (D7).
- Acceptance: specs with a fake transport factory and the **real** Kimi, Antigravity and Copilot profiles cover: Antigravity spawned with the skip flag and mode `auto` (not `default`; D2 corrects plan L488 and L246's "no skip flag"); the Kimi and Copilot mode set to `auto` and confirmed before the prompt; a vendor-reported `plan` and a refused mode give `mode-unconfirmed` with zero prompts; a scripted write permission request approved; the model only confirmed in a later config update; an echo-only ACK giving `model-unconfirmed`; -32603/-32602 giving `model-unavailable`; `session/new` carrying exactly one `ptah` server with the bearer and the job-scoped URL; `'required'` with null giving `ptah-mcp-unavailable` with no spawn; correction once then `bad-output`; cancel before start; in-flight cancel; timeout during detection; crash; `stopped` awaited on every path; release on every path; no bearer in logs.
- Specs: the two new specs.
- Executor: CLI lane. Required skills: none.
- Shape: logic | Parallel-safe: yes | Depends on: B3, B11, B14 | Phase: P1 runners
- Lane checks:
  ```
  npx jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/background-run/provider-session-background-runner.spec.ts libs/backend/cli-agent-runtime/src/lib/background-run/background-approval-sink.spec.ts
  npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.lib.json
  npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.spec.json
  npx eslint <changed files>
  ```
- Coordinator checks:
  ```
  npm run verify -- --related -p @ptah-extension/cli-agent-runtime
  npm run verify -- -t lint,typecheck -p @ptah-extension/cli-agent-runtime
  ```

## Batch B17: Background pin save guard (settings, import, memory triggers) — PENDING

- Goal: Add `assertBackgroundPinSaveable` and guard the settings and memory write routes that persist a background-role pin.
- Plan: Component 6 L296-L302, L308; Component 10 L481, L492; BN-3.
- Files:
  - CREATE `libs/backend/rpc-handlers/src/lib/handlers/background-pin-save-guard.ts`
  - CREATE `libs/backend/rpc-handlers/src/lib/handlers/background-pin-save-guard.spec.ts`
  - MODIFY `libs/backend/rpc-handlers/src/lib/handlers/settings-rpc.handlers.ts`
  - MODIFY `libs/backend/rpc-handlers/src/lib/handlers/settings-rpc.handlers.spec.ts`
  - MODIFY `libs/backend/rpc-handlers/src/lib/handlers/memory-rpc.handlers.ts`
  - MODIFY `libs/backend/rpc-handlers/src/lib/handlers/memory-rpc.handlers.spec.ts`
- Instructions:
  1. The helper runs `decideRoleAdmission` with the service's live facts (B12) and rejects with the typed cause. A blank value is always saveable.
  2. `settings:set` is guarded for `skills.enhancement.provider` and `memory.curatorProvider`.
  3. BN-3: guard `settings:import` (`:406-423`), where generic keys are written after the import service skips them. Apply the dedicated Setup-key treatment, so the generic import cannot bypass paired Setup validation.
  4. BN-3: on a partial `memory:setTriggers`, validate a supplied pin before any persistence. Unrelated trigger changes pass without checking the stored pin.
  5. A8: grep `libs/backend` for `memory.curatorProvider`, `skills.enhancement.provider` and the Setup pin key. Report every writing hit outside this file set to the coordinator. Do not edit it here.
  6. Never migrate a pin. A legacy `kimi-code` pin is rejected and is not mapped to `kimi-cli`.
- Acceptance: specs show the real curator save through `memory:setTriggers` rejected for a non-saveable pin (settings unchanged) and accepted for an eligible one; the partial trigger update passing with an ineligible stored pin; `settings:set` for Enhancement likewise; `settings:import` unable to write a non-saveable pin or bypass Setup validation; a restored `kimi-code` pin rejected; `memory-rpc.handlers.spec.ts:2342` keeping the stalled propagation and gaining a successful native caller; cases using the B1 agreement fact table (D6).
- Specs: the guard spec, `settings-rpc.handlers.spec.ts`, `memory-rpc.handlers.spec.ts`.
- Executor: CLI lane. Required skills: none.
- Shape: logic | Parallel-safe: yes | Depends on: B1, B12, B14 | Phase: P1 RPC
- Lane checks:
  ```
  npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/handlers/background-pin-save-guard.spec.ts libs/backend/rpc-handlers/src/lib/handlers/settings-rpc.handlers.spec.ts libs/backend/rpc-handlers/src/lib/handlers/memory-rpc.handlers.spec.ts
  npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.lib.json
  npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.spec.json
  npx eslint <changed files>
  ```
- Coordinator checks:
  ```
  npm run verify -- --related -p @ptah-extension/rpc-handlers
  npm run verify -- -t lint,typecheck -p @ptah-extension/rpc-handlers
  ```

## Batch B18: Memory curator on the background router — PENDING

- Goal: Move curator extract and merge onto `IBackgroundModelRunner`, with inheritance against the curated root and the authenticated-only fallback through the owner-scoped launch. Flip the curator refusal specs and add positive native cases to memory-curator.
- Plan: Component 7a L322-L338; Component 10 L478, L481; BN-1.
- Files:
  - MODIFY `libs/backend/agent-sdk/src/lib/curator-llm-adapter/sdk-internal-query.curator-llm.ts`
  - MODIFY `libs/backend/agent-sdk/src/lib/curator-llm-adapter/sdk-internal-query.curator-llm.spec.ts`
  - MODIFY `libs/backend/agent-sdk/src/lib/curator-llm-adapter/sdk-internal-query.curator-llm.provider-session.spec.ts`
  - MODIFY `libs/backend/memory-curator/src/lib/memory-curator.service.spec.ts`
  - MODIFY `libs/backend/memory-curator/src/lib/triggers/memory-trigger.service.spec.ts`
- Instructions:
  1. BN-1: the fallback selection runs inside the router's owner-scoped launch entry point (resolution callback), so the owner opens before the asynchronous fallback resolution. The fallback runs only when dispatchable **and** `authenticated` (not `checked-on-open`), and `authSource: 'fallback-active'` reaches dispatch.
  2. `toolPolicy: 'default'`, `ptahMcp` per the existing MCP guard, `maxCorrections: 0`, no `decode`. The curator keeps its text parsing. Extract and resolve stay two requests with their own schemas.
  3. Failure mapping as in plan L331-L337. Check A7 for a dedicated model cause.
  4. Spec flips at `:1506`, `:1598`, `provider-session.spec.ts:84/115/130`. Keep one `unsupported-on-host` (empty registry) case. memory-curator `:1680` and `:3094` keep the negatives and gain a successful native caller.
- Acceptance: native success, each failure cause, fallback admitted and refused (pin never rewritten, queued input kept), quota giving `cooling-down` with no fallback, the diagnostics recording target, confirmed pair, call kind and original pin.
- Specs: the five files above.
- Executor: CLI lane. Required skills: none.
- Shape: logic | Parallel-safe: yes | Depends on: B10, B14 | Phase: P1 consumers
- Lane checks:
  ```
  npx jest --config libs/backend/agent-sdk/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/agent-sdk/src/lib/curator-llm-adapter/sdk-internal-query.curator-llm.spec.ts libs/backend/agent-sdk/src/lib/curator-llm-adapter/sdk-internal-query.curator-llm.provider-session.spec.ts
  npx jest --config libs/backend/memory-curator/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/memory-curator/src/lib/memory-curator.service.spec.ts libs/backend/memory-curator/src/lib/triggers/memory-trigger.service.spec.ts
  npx tsc --noEmit --project libs/backend/agent-sdk/tsconfig.lib.json
  npx tsc --noEmit --project libs/backend/memory-curator/tsconfig.spec.json
  npx eslint <changed files>
  ```
- Coordinator checks:
  ```
  npm run verify -- --related -p @ptah-extension/agent-sdk,@ptah-extension/memory-curator
  npm run verify -- -t lint,typecheck -p @ptah-extension/agent-sdk,@ptah-extension/memory-curator
  ```

## Batch B19: Electron composition (attachment factory, runner registration, shutdown) — PENDING

- Goal: Implement the Electron `BackgroundMcpAttachmentFactory` with scoped issuance and revocation. Wire both native runners into the registry when their bindings succeed, and add the budgeted `shutdownAll` step before binding disposal.
- Plan: Component 4 L229-L233, L243; Component 3 L177, L201, L209; Component 5 L263; BN-5; D7.
- Files:
  - CREATE `apps/ptah-electron/src/di/background-mcp-attachment-factory.ts`
  - CREATE `apps/ptah-electron/src/di/background-mcp-attachment-factory.spec.ts`
  - MODIFY `apps/ptah-electron/src/di/codex-runtime-composition.ts` (scope factory, inert identity store, registry register/unregister, pass factory)
  - MODIFY `apps/ptah-electron/src/di/provider-session-composition.ts` (registry registration only when binding succeeds; exact admitted profile set; `kimi-cli` id)
  - MODIFY `apps/ptah-electron/src/activation/shutdown.ts` (budgeted `shutdownAll` before Codex and provider-session disposal, `:491-511`)
  - MODIFY `libs/backend/cli-agent-runtime/src/lib/background-run/index.ts` (export the two runners and the approval sink; D7)
- Instructions:
  1. BN-5: resolve `PLATFORM_TOKENS.MCP_CALLER_CREDENTIALS`. Call its scoped `issue` for an agent-kind token whose job and workspace-root claims match `/agent/{jobId}/workspace/{root}` on the same request, with an explicit capability for each call path (check A3 first). `release` calls `revokeSubject` for the job subject. There is no process-wide fallback. `null` when the MCP server is not running.
  2. The Codex scope has an inert thread-identity store, no chat metadata store and no usage or publication hooks. Every Codex background thread is ephemeral (D1).
  3. The CLI host registers nothing (`unsupported-on-host` there). Do not edit `cli-engine`.
- Acceptance: the factory spec covers issue with matching claims, revoke on release, null when not running, and no bearer in logs or errors. Composition code registers runners only after a successful binding and unregisters on dispose.
- Specs: `background-mcp-attachment-factory.spec.ts`.
- Executor: CLI lane (Electron DI). Required skills: none.
- Shape: logic | Parallel-safe: yes | Depends on: B13, B14, B15, B16 | Phase: P1 Electron composition
- Lane checks:
  ```
  npx jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/di/background-mcp-attachment-factory.spec.ts
  npx tsc --noEmit --project apps/ptah-electron/tsconfig.app.json
  npx tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.lib.json
  npx eslint <changed files>
  ```
- Coordinator checks:
  ```
  npm run verify -- --related -p ptah-electron,@ptah-extension/cli-agent-runtime
  npm run verify -- -t lint,typecheck -p ptah-electron,@ptah-extension/cli-agent-runtime
  ```

## Batch B20: Eligibility RPC plumbing and provider:setModelTier guard — PENDING

- Goal: Add `provider:getBackgroundEligibility` (method map, host-source registry, handler) and guard the actual `provider:setModelTier` handler by applicable scope before the write.
- Plan: Component 6 L292, L294, L299, L302-L303, L308; Component 10 L483; BN-3.
- Files:
  - MODIFY `libs/shared/src/lib/types/rpc.types.ts` (method map; sole writer)
  - MODIFY `libs/shared/src/lib/types/rpc/host-source-registry.baseline.ts`
  - MODIFY `libs/backend/rpc-handlers/src/lib/handlers/provider-rpc.handlers.ts`
  - MODIFY `libs/backend/rpc-handlers/src/lib/handlers/provider-rpc.handlers.spec.ts`
  - MODIFY `libs/backend/rpc-handlers/src/lib/handlers/provider-rpc.custom-entries.spec.ts`
  - MODIFY `libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-auth-status.ts` (Kimi mapping input, only if B12 declared a host port; otherwise unchanged)
- Instructions:
  1. The response shape follows plan L294 (cells keyed by the four policy cells, `facts`, `roleCells`, `inherited`).
  2. BN-3: guard `provider:setModelTier` (`provider-rpc.handlers.ts:755-775`) through `assertBackgroundPinSaveable` (B17) for the background-role scopes, before the write.
  3. `libs/backend/rpc-handlers/src/lib/rpc-allowlist.spec.ts` (exists, `:305-307`) may need the new method. If so, the 6-file cap is exceeded: report it to the coordinator, who adds it to this batch's commit as a one-line follow-up in B28 (same project, later wave).
- Acceptance: exact-list expectations at `provider-rpc.handlers.spec.ts:943` and `custom-entries.spec.ts:169` are updated; a non-saveable `setModelTier` is rejected with the settings unchanged; the Kimi optimistic report is projected as `checked-on-open`.
- Specs: `provider-rpc.handlers.spec.ts`, `provider-rpc.custom-entries.spec.ts`.
- Executor: CLI lane. Required skills: none.
- Shape: contract | Parallel-safe: yes | Depends on: B1, B12, B14, B17 | Phase: P1 RPC
- Lane checks:
  ```
  npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/handlers/provider-rpc.handlers.spec.ts libs/backend/rpc-handlers/src/lib/handlers/provider-rpc.custom-entries.spec.ts libs/backend/rpc-handlers/src/lib/rpc-allowlist.spec.ts
  npx tsc --noEmit --project libs/shared/tsconfig.lib.json
  npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.lib.json
  npx eslint <changed files>
  ```
- Coordinator checks:
  ```
  npm run verify -- --related -p @ptah-extension/shared,@ptah-extension/rpc-handlers
  npm run verify -- -t lint,typecheck -p @ptah-extension/shared,@ptah-extension/rpc-handlers
  ```

## Batch B21: Enhancement on the background router — PENDING

- Goal: Run Enhancement through `IBackgroundModelRunner` with one request built from its pin or the inherited effective pair. The enhancer keeps writing the candidate body itself.
- Plan: Component 7b L340-L350; Component 10 L497; BN-5.
- Files:
  - MODIFY `libs/backend/skill-synthesis/src/lib/skill-enhancer.service.ts`
  - MODIFY `libs/backend/skill-synthesis/src/lib/skill-enhancer.service.spec.ts`
- Instructions:
  1. Request `{ role: 'enhancement', providerId, model, scope: 'lane', workspaceRoot: cwd, toolPolicy: 'default', ptahMcp: 'optional', maxTurns: 1, timeoutMs, signal }`. On an SDK target, `auth: null` means today's ambient execution. On native, the run uses automatic mode with the full tool set (Capability decision 7).
  2. Add a cooldown cause distinct from `PROVIDER_UNREACHABLE`. Check A7.
  3. BN-5: the executed-contract fixture runs against an available Ptah server (fake attachment present).
- Acceptance: native success with the body written by the enhancer's writer, each failure cause mapped per plan L350, the blank SDK path with `auth: null`, SDK `InternalQueryConfig` unchanged, quota giving the cooldown cause.
- Specs: `skill-enhancer.service.spec.ts`.
- Executor: CLI lane. Required skills: none.
- Shape: logic | Parallel-safe: yes | Depends on: B14 | Phase: P1 consumers
- Lane checks:
  ```
  npx jest --config libs/backend/skill-synthesis/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/skill-synthesis/src/lib/skill-enhancer.service.spec.ts
  npx tsc --noEmit --project libs/backend/skill-synthesis/tsconfig.lib.json
  npx tsc --noEmit --project libs/backend/skill-synthesis/tsconfig.spec.json
  npx eslint <changed files>
  ```
- Coordinator checks:
  ```
  npm run verify -- --related -p @ptah-extension/skill-synthesis
  npm run verify -- -t lint,typecheck -p @ptah-extension/skill-synthesis
  ```

## Batch B22: Setup target projection — PENDING

- Goal: Add `projectSetupResolution`, which returns `setupPairState`, the effective pair and the saved pair with its provenance for ready-SDK, ready-native and failure resolutions.
- Plan: Component 7c L356, L359; Component 10 L495; BN-2.
- Files:
  - CREATE `libs/backend/rpc-handlers/src/lib/handlers/setup-target-projection.ts`
  - CREATE `libs/backend/rpc-handlers/src/lib/handlers/setup-target-projection.spec.ts`
- Instructions: BN-2: project `kind: 'set', pair` or `kind: 'unset', effective` by provenance, with the existing non-null model string in the ready union. Saved nulls stay in `SavedSetupPair`. The invalid and unavailable variants survive the copy path. Check the ready-member field names at `rpc-skill-judge.types.ts:9-31` and `setup-rpc.handlers.ts:233-249` first.
- Acceptance: native-pinned, inherited, model-only, invalid-pin and cooldown cases return the expected triple.
- Specs: the new spec.
- Executor: CLI lane. Required skills: none.
- Shape: logic | Parallel-safe: yes | Depends on: B7 | Phase: P1 Setup
- Lane checks:
  ```
  npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/handlers/setup-target-projection.spec.ts
  npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.lib.json
  npx eslint <changed files>
  ```
- Coordinator checks:
  ```
  npm run verify -- --related -p @ptah-extension/rpc-handlers
  npm run verify -- -t lint,typecheck -p @ptah-extension/rpc-handlers
  ```

## Batch B23: Workspace LLM resolver, Component 7 change — PENDING

- Goal: Apply Component 7's change to `workspace-llm-resolver.ts`, after Component 2's edit (B10), as the handoff orders (plan L574).
- Plan: Component 7 L395 (file listed), L326 (curator inheritance against the curated root), L354-L358 (Setup resolution through the opt-in port).
- Files:
  - MODIFY `libs/backend/auth-providers/src/lib/auth/workspace-llm-resolver.ts`
  - MODIFY `libs/backend/auth-providers/src/lib/auth/workspace-llm-resolver.spec.ts`
- Instructions: implement only what Component 7 needs from this file beyond B10 (inheritance resolved against the analysed or curated root passed in, and any Setup outcome value that `resolveSetupTarget` needs). Port methods keep their refusals. If B10 already covers every need, change nothing, and report "no change needed" with the evidence (plan lines and code lines). The coordinator then marks B23 COMPLETE with no commit.
- Acceptance: the existing refusal cases (`:821`, `:1025`, `:1145`) are unchanged. Any new case covers the curated-root inheritance.
- Specs: `workspace-llm-resolver.spec.ts`.
- Executor: CLI lane. Required skills: none.
- Shape: logic | Parallel-safe: yes | Depends on: B10, B13 | Phase: P1 Setup
- Lane checks:
  ```
  npx jest --config libs/backend/auth-providers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/auth-providers/src/lib/auth/workspace-llm-resolver.spec.ts
  npx tsc --noEmit --project libs/backend/auth-providers/tsconfig.lib.json
  npx eslint <changed files>
  ```
- Coordinator checks:
  ```
  npm run verify -- --related -p @ptah-extension/auth-providers
  npm run verify -- -t lint,typecheck -p @ptah-extension/auth-providers
  ```

## Batch B24: Setup C1a native deep analysis (multi-phase) — PENDING

- Goal: Let the four deep-analysis phases run on native targets. The phase answer is validated on the host and stored through the existing phase storage and checkpoint path with a `background-job` completion. The SDK prompts stay byte-identical.
- Plan: Component 7c L361-L367; Component 10 L483, L496; BN-1 (validator, 1 MiB, one write), BN-5 (`ptahMcp: 'required'`).
- Files:
  - MODIFY `libs/backend/agent-generation/src/lib/services/wizard/multi-phase-analysis.service.ts`
  - MODIFY `libs/backend/agent-generation/src/lib/services/wizard/multi-phase-analysis.service.spec.ts`
  - MODIFY `libs/backend/agent-generation/src/lib/services/wizard/multi-phase-prompts.ts`
  - MODIFY `libs/backend/agent-generation/src/lib/services/wizard/multi-phase-prompts.spec.ts`
  - MODIFY `libs/backend/agent-generation/src/lib/services/wizard/analysis-run-checkpoint.ts` (only if A6 fails)
- Instructions:
  1. Prompt builders take `output: 'write-file' | 'answer'`. The SDK passes `'write-file'` (byte-identical text). Export one required-section list per phase.
  2. BN-1: native phases pass the plain-text validator (non-empty, not "Done", within the existing bound or 1 MiB, every required heading) with `maxCorrections: 1`. After validation succeeds there is exactly one `writePhaseFile` write, then EOL normalisation and `sha256Hex`.
  3. `completeOrFailPhase` takes `completion: { kind: 'sdk-session'; sessionId } | { kind: 'background-job'; jobId }`. The null refusal still applies to `sdk-session`.
  4. Tool policy `'default'`, `ptahMcp: 'required'` (BN-5).
  5. Update `formatSetupResolutionError` (exhaustive, no default) with one credential-free case per new `SetupPairState` cause. Cooldown names the remaining time (closes part of R1).
  6. The native path dispatches through the router's owner-scoped launch / `runResolved` with the frozen target.
- Acceptance: the `'answer'` variant sent and the SDK text unchanged; each phase file written with the returned document; "Done", empty and missing-section answers each giving `bad-output` after one correction with no file written; checkpoints completed with `background-job` and the job id; no Ptah session created; phases 2-4 keeping the MCP read instructions; the cause table at `spec:1505-1510` extended.
- Specs: `multi-phase-analysis.service.spec.ts`, `multi-phase-prompts.spec.ts`.
- Executor: CLI lane. Required skills: none.
- Shape: logic | Parallel-safe: yes | Depends on: B7, B11, B14 | Phase: P1 Setup
- Lane checks:
  ```
  npx jest --config libs/backend/agent-generation/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/agent-generation/src/lib/services/wizard/multi-phase-analysis.service.spec.ts libs/backend/agent-generation/src/lib/services/wizard/multi-phase-prompts.spec.ts
  npx tsc --noEmit --project libs/backend/agent-generation/tsconfig.lib.json
  npx tsc --noEmit --project libs/backend/agent-generation/tsconfig.spec.json
  npx eslint <changed files>
  ```
- Coordinator checks (after B24, B25 and B26 have all finished):
  ```
  npm run verify -- --related -p @ptah-extension/agent-generation
  npm run verify -- -t lint,typecheck -p @ptah-extension/agent-generation
  ```

## Batch B25: Setup launch union through the generation orchestrator and content dispatch — PENDING

- Goal: Carry the Setup launch union through `OrchestratorGenerationOptions`, the orchestrator's `produceAgents` and diagnostics, and the content dispatch config. SDK keeps its code and native dispatches through `runResolved`.
- Plan: Component 7c L357-L359 (C1d content generation L358); BN-2.
- Files:
  - MODIFY `libs/backend/agent-generation/src/lib/types/core.types.ts` (`OrchestratorGenerationOptions`)
  - MODIFY `libs/backend/agent-generation/src/lib/interfaces/content-generation.interface.ts`
  - MODIFY `libs/backend/agent-generation/src/lib/services/orchestrator.service.ts`
  - MODIFY `libs/backend/agent-generation/src/lib/services/orchestrator.service.spec.ts`
  - MODIFY `libs/backend/agent-generation/src/lib/services/content-generation.service.ts`
  - MODIFY `libs/backend/agent-generation/src/lib/services/content-generation.service.spec.ts`
- Instructions:
  1. BN-2: replace the required snapshot field with `setupLaunch` (D5 type). Carry it through `produceAgents`, the diagnostics (`orchestrator.service.ts:866-867`) and the content dispatch config.
  2. The content-generation workspace branch uses `resolveWorkspaceTarget('setup', root)`. `ready-sdk` builds the unchanged `execute` config from the returned snapshot without calling `resolveForPath` again. `ready-native` uses `runResolved`.
  3. BN-2 fixtures: find every direct and wizard fixture that constructs these values with `ptah_lsp_references`. Fixtures inside this batch's files are updated here. List any outside it for the coordinator (B28 owns the rpc-handlers fixtures).
- Acceptance: an SDK launch reaches the SDK code with the unchanged snapshot; a native launch reaches `runResolved` with the frozen target; one internal resolution, with `resolveForPath` not called twice.
- Specs: `orchestrator.service.spec.ts`, `content-generation.service.spec.ts`.
- Executor: CLI lane. Required skills: none.
- Shape: logic | Parallel-safe: yes | Depends on: B7, B14 | Phase: P1 Setup
- Lane checks:
  ```
  npx jest --config libs/backend/agent-generation/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/agent-generation/src/lib/services/orchestrator.service.spec.ts libs/backend/agent-generation/src/lib/services/content-generation.service.spec.ts
  npx tsc --noEmit --project libs/backend/agent-generation/tsconfig.lib.json
  npx tsc --noEmit --project libs/backend/agent-generation/tsconfig.spec.json
  npx eslint <changed files>
  ```
- Coordinator checks: the agent-generation commands as in B24, run once.

## Batch B26: Setup workspace-snapshot consumers (C1c, C1e, recommendations) — PENDING

- Goal: Move agentic analysis, enhanced prompts (guidance) and agent recommendation onto `resolveWorkspaceTarget` / `runResolved`, keeping the SDK configs unchanged.
- Plan: Component 7c L358, L359 (guidance option types), L368 onward (C1b–C1f entry points), L383, L386; BN-2, BN-5.
- Files:
  - MODIFY `libs/backend/agent-generation/src/lib/services/wizard/agentic-analysis.service.ts`
  - CREATE `libs/backend/agent-generation/src/lib/services/wizard/agentic-analysis.service.spec.ts` (no spec exists today)
  - MODIFY `libs/backend/agent-generation/src/lib/services/enhanced-prompts/enhanced-prompts.service.ts`
  - MODIFY `libs/backend/agent-generation/src/lib/services/enhanced-prompts/enhanced-prompts.service.spec.ts`
  - MODIFY `libs/backend/agent-generation/src/lib/services/agent-recommendation.service.ts`
  - MODIFY `libs/backend/agent-generation/src/lib/services/agent-recommendation.service.spec.ts`
- Instructions:
  1. C1c agentic analysis: `ptahMcp: 'required'` (BN-5; existing guard `:164-170`). A null attachment gives `ptah-mcp-unavailable` with zero prompts.
  2. BN-2: the guidance service's independent resolution path and option types accept the `setupLaunch` union (D5).
  3. The `toolPolicy` of each step is copied from today's `toolAccess`. The tools-off step uses `setup-tools-off` admission (plan L295).
  4. The cause table at `enhanced-prompts.service.spec.ts:664` gains the new causes.
- Acceptance: for each service, an SDK branch with the unchanged config, a native branch through `runResolved` with the same frozen target, cooldown blocking SDK with the remaining time, and the failure causes mapped.
- Specs: the three specs above.
- Executor: CLI lane. Required skills: none.
- Shape: logic | Parallel-safe: yes | Depends on: B7, B14 | Phase: P1 Setup
- Lane checks:
  ```
  npx jest --config libs/backend/agent-generation/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/agent-generation/src/lib/services/wizard/agentic-analysis.service.spec.ts libs/backend/agent-generation/src/lib/services/enhanced-prompts/enhanced-prompts.service.spec.ts libs/backend/agent-generation/src/lib/services/agent-recommendation.service.spec.ts
  npx tsc --noEmit --project libs/backend/agent-generation/tsconfig.lib.json
  npx tsc --noEmit --project libs/backend/agent-generation/tsconfig.spec.json
  npx eslint <changed files>
  ```
- Coordinator checks: the agent-generation commands as in B24, run once.

## Batch B27: skills.sh Setup services (C1b, C1f) — PENDING

- Goal: Move skill recommendation, draft generation and judge onto the router with the frozen Setup target. The tools-off step stays tools-off.
- Plan: Component 7c L368 onward (C1b, C1f entry points), L383; handoff L612.
- Files:
  - MODIFY `libs/backend/rpc-handlers/src/lib/skills-sh/services/skill-recommendation.service.ts`
  - MODIFY `libs/backend/rpc-handlers/src/lib/skills-sh/services/skill-recommendation.service.spec.ts`
  - MODIFY `libs/backend/rpc-handlers/src/lib/skills-sh/services/skill-draft-generation.service.ts`
  - MODIFY `libs/backend/rpc-handlers/src/lib/skills-sh/services/skill-draft-generation.service.spec.ts`
  - MODIFY `libs/backend/rpc-handlers/src/lib/skills-sh/services/skill-judge.service.ts`
  - MODIFY `libs/backend/rpc-handlers/src/lib/skills-sh/services/skill-judge.service.spec.ts`
- Instructions: `toolPolicy` is copied from today's `toolAccess`. `'none'` implies `ptahMcp: 'off'`. A tools-off Codex request exposes no tools (user policy). Admission uses the step's own cell. Inject `SDK_BACKGROUND_MODEL_RUNNER` / `SDK_BACKGROUND_TARGET_RESOLVER`, and check `new X(...)` sites (A9).
- Acceptance: SDK configs unchanged; native success via `runResolved`; each cause mapped; tools-off step admitted against `setup-tools-off`.
- Specs: the three specs above.
- Executor: CLI lane. Required skills: none.
- Shape: logic | Parallel-safe: yes | Depends on: B7, B14 | Phase: P1 Setup
- Lane checks:
  ```
  npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/skills-sh/services/skill-recommendation.service.spec.ts libs/backend/rpc-handlers/src/lib/skills-sh/services/skill-draft-generation.service.spec.ts libs/backend/rpc-handlers/src/lib/skills-sh/services/skill-judge.service.spec.ts
  npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.lib.json
  npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.spec.json
  npx eslint <changed files>
  ```
- Coordinator checks:
  ```
  npm run verify -- --related -p @ptah-extension/rpc-handlers
  npm run verify -- -t lint,typecheck -p @ptah-extension/rpc-handlers
  ```

## Batch B28: Setup RPC, wizard and guidance launch handlers, Setup pin save guard — PENDING

- Goal: Make the Setup read, save and launch handlers use `resolveSetupTarget` and the projection. Guard the Setup pin save with both Setup cells, and pass the launch union into wizard generation and guidance.
- Plan: Component 7c L356-L359, L361 (C1a entry `setup-rpc.handlers.ts:588`, `:633-650`), L380 (`setup-rpc.handlers.ts:233-251` kind branches); Component 6 L300; Component 10 L495, L501; BN-1, BN-2, BN-3.
- Files:
  - MODIFY `libs/backend/rpc-handlers/src/lib/handlers/setup-rpc.handlers.ts` (sole owner across C6, C7 and C10)
  - MODIFY `libs/backend/rpc-handlers/src/lib/handlers/setup-rpc.handlers.spec.ts`
  - MODIFY `libs/backend/rpc-handlers/src/lib/handlers/wizard-generation-rpc.handlers.ts`
  - MODIFY `libs/backend/rpc-handlers/src/lib/handlers/wizard-generation-rpc.handlers.spec.ts`
  - MODIFY `libs/backend/rpc-handlers/src/lib/handlers/enhanced-prompts-rpc.handlers.ts`
  - MODIFY `libs/backend/rpc-handlers/src/lib/handlers/enhanced-prompts-rpc.handlers.spec.ts`
- Instructions:
  1. BN-1: Setup's explicit resolution runs inside the router's owner-scoped launch, so the owner opens before resolution on actual launch paths. Read and save previews resolve without a job.
  2. BN-2: carry the union through wizard `launchSubmittedRun` and `buildOptions`, and through the guidance launch (`:788-814`). Update the direct and wizard fixtures in these specs.
  3. BN-3: the Setup pin save runs `assertBackgroundPinSaveable('setup', …)` over both Setup cells (the mixed-cell case names the tools-off cell). Tests cover role selection and saving against both cells.
  4. If B20 reported `rpc-allowlist.spec.ts` as needed, the coordinator hands it to this batch as a seventh file with a one-line change. Record that exception.
- Acceptance: the Setup read and save RPCs return the projected triple; the launch through both handlers reaches the SDK code with the unchanged snapshot (SDK pin) and `runResolved` with the frozen target (native pin); the mixed-cell Setup pin is not saveable; agreement-table cases are included (D6).
- Specs: the three specs above.
- Executor: CLI lane. Required skills: none.
- Shape: logic | Parallel-safe: yes | Depends on: B17, B20, B22, B24, B25, B26 | Phase: P1 Setup
- Lane checks:
  ```
  npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/handlers/setup-rpc.handlers.spec.ts libs/backend/rpc-handlers/src/lib/handlers/wizard-generation-rpc.handlers.spec.ts libs/backend/rpc-handlers/src/lib/handlers/enhanced-prompts-rpc.handlers.spec.ts
  npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.lib.json
  npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.spec.json
  npx eslint <changed files>
  ```
- Coordinator checks:
  ```
  npm run verify -- --related -p @ptah-extension/rpc-handlers
  npm run verify -- -t lint,typecheck -p @ptah-extension/rpc-handlers
  ```

## Batch B29: Renderer state (eligibility store, commit service) — PENDING

- Goal: Load `provider:getBackgroundEligibility` as a section store on refresh, and update the commit service's `SetupPairState` equality and save-rejection handling.
- Plan: Component 8 L406, L413, L431; Component 7c L380 (`providers-commit.service.ts:54`).
- Files:
  - MODIFY `libs/frontend/core/src/lib/services/providers-settings-state.service.ts`
  - MODIFY `libs/frontend/core/src/lib/services/providers-settings-state.service.spec.ts`
  - MODIFY `libs/frontend/core/src/lib/services/providers-commit.service.ts`
  - MODIFY `libs/frontend/core/src/lib/services/providers-commit.service.spec.ts`
- Instructions: on RPC failure, native providers are disabled with "could not check availability", and a saved pin is kept and shown as not ready. State equality compares `cause` and `retryAfterMs`. A backend-rejected save keeps the previous value and exposes the typed cause. Use signals, with no timers or polls.
- Acceptance: specs cover load, failure fallback, equality on the new causes, and a rejected save.
- Specs: the two specs above.
- Executor: CLI lane (Angular). Required skills: `angular-frontend-patterns`.
- Shape: logic | Parallel-safe: yes | Depends on: B7, B20 | Phase: P1 renderer
- Lane checks:
  ```
  npx jest --config libs/frontend/core/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/core/src/lib/services/providers-settings-state.service.spec.ts libs/frontend/core/src/lib/services/providers-commit.service.spec.ts
  npx tsc --noEmit --project libs/frontend/core/tsconfig.lib.json
  npx eslint <changed files>
  ```
- Coordinator checks:
  ```
  npm run verify -- --related -p @ptah-extension/core
  npm run verify -- -t lint,typecheck -p @ptah-extension/core
  ```

## Batch B30: Setup failure copy sites (setup-wizard, onboarding) — PENDING

- Goal: Replace Claude/Anthropic-only Setup failure copy with cause-based copy for every `SetupPairState` cause, including the remaining cooldown time.
- Plan: Component 7c L380-L381.
- Files:
  - MODIFY `libs/frontend/setup-wizard/src/lib/utils/safe-failure-copy.ts`
  - MODIFY `libs/frontend/setup-wizard/src/lib/utils/safe-failure-copy.spec.ts`
  - MODIFY `libs/frontend/onboarding/src/lib/analyze/analyze-workspace.page.ts`
  - MODIFY `libs/frontend/onboarding/src/lib/analyze/analyze-skills.page.ts`
  - MODIFY `libs/frontend/onboarding/src/lib/analyze/analyze-workspace.page.spec.ts`
  - MODIFY `libs/frontend/onboarding/src/lib/analyze/analyze-skills.page.spec.ts`
- Instructions: the copy is credential-free and contains no provider error text. Remaining time comes from `retryAfterMs` when the state is produced. There is no per-row timer.
- Acceptance: each new cause has copy and a spec case; the old Claude-only text is gone.
- Specs: the three specs above.
- Executor: CLI lane (Angular). Required skills: `angular-frontend-patterns`.
- Shape: logic | Parallel-safe: yes | Depends on: B7 | Phase: P1 renderer
- Lane checks:
  ```
  npx jest --config libs/frontend/setup-wizard/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/setup-wizard/src/lib/utils/safe-failure-copy.spec.ts
  npx jest --config libs/frontend/onboarding/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/onboarding/src/lib/analyze/analyze-workspace.page.spec.ts libs/frontend/onboarding/src/lib/analyze/analyze-skills.page.spec.ts
  npx tsc --noEmit --project libs/frontend/setup-wizard/tsconfig.lib.json
  npx tsc --noEmit --project libs/frontend/onboarding/tsconfig.lib.json
  npx eslint <changed files>
  ```
- Coordinator checks:
  ```
  npm run verify -- --related -p @ptah-extension/setup-wizard,@ptah-extension/onboarding
  npm run verify -- -t lint,typecheck -p @ptah-extension/setup-wizard,@ptah-extension/onboarding
  npm run verify -- -t typecheck-templates -p ptah-extension-webview
  ```

## Batch B31: Settings rows and assignments driven by the shared decision — PENDING

- Goal: Remove the hard-coded exclusion lists. Build each Phase 1 row's selectable set from the shared decision over the RPC's cells and normalized facts. Show reasons and disclosures, and check `saveable` before commit.
- Plan: Component 8 L407-L420, L430-L432; Component 7c L380 (rows `:392-441` cause branch); Component 10 L482.
- Files:
  - MODIFY `libs/frontend/chat/src/lib/settings/providers/provider-consumer-rows.ts` (sole owner, C7 cause branch included)
  - MODIFY `libs/frontend/chat/src/lib/settings/providers/provider-consumer-rows.spec.ts`
  - MODIFY `libs/frontend/chat/src/lib/settings/providers/provider-consumer-assignments.component.ts`
  - MODIFY `libs/frontend/chat/src/lib/settings/providers/provider-consumer-assignments.component.spec.ts`
- Instructions:
  1. Remove `CURATOR_UNSUPPORTED_PROVIDER_IDS` and `BACKGROUND_UNSUPPORTED_PROVIDER_IDS`. The renderer has no second rule. Setup uses `roleCells` and `decideRoleAdmission`.
  2. Auth states, pins, the `kimi-code` rule and the inherited pair follow plan L409-L411. A pin is never migrated.
  3. Disclosures: `tools-off-reads-workspace`, `vendor-retains-history` (not Codex; D1), `not-verified`, `native-automatic-mode` and `checked-on-open`, with the plan's L415-L419 text.
  4. Bind `[excludedProviderReasons]` (B9) next to `[excludedProviders]` at `:279`.
- Acceptance: the spec lines listed in plan L482 now assert the decision-driven set and reason; the mixed-cell fixture is selectable in Setup and curator and disabled with its reason in Enhancement; an RPC failure gives "could not check availability".
- Specs: the two specs above.
- Executor: CLI lane (Angular). Required skills: `angular-frontend-patterns`.
- Shape: logic | Parallel-safe: yes | Depends on: B1, B9, B20, B29 | Phase: P1 renderer
- Lane checks:
  ```
  npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/settings/providers/provider-consumer-rows.spec.ts libs/frontend/chat/src/lib/settings/providers/provider-consumer-assignments.component.spec.ts
  npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json
  npx eslint <changed files>
  ```
- Coordinator checks:
  ```
  npm run verify -- --related -p @ptah-extension/chat
  npm run verify -- -t lint,typecheck -p @ptah-extension/chat
  npm run verify -- -t typecheck-templates -p ptah-extension-webview
  ```

## Batch B32: Electron DI resolution and smoke — PENDING

- Goal: Make the Electron container resolve the new tokens and every consumer that now injects the router, and update the smoke expectations.
- Plan: Component 5 L270; Component 7 L383; Component 10 L483 (`container.smoke.spec.ts:784-786`); handoff L580.
- Files:
  - MODIFY `apps/ptah-electron/src/di/expected-resolvable.ts`
  - MODIFY `apps/ptah-electron/src/di/container.smoke.spec.ts`
- Instructions: the container smoke also proves that the CLI-style empty registry still constructs every Phase 1 consumer.
- Acceptance: the smoke spec is green with the three tokens and the eligibility service resolvable.
- Specs: `container.smoke.spec.ts`.
- Executor: CLI lane. Required skills: none.
- Shape: mechanical | Parallel-safe: yes | Depends on: B14, B18, B19, B21, B24-B28 | Phase: P1 Electron composition
- Lane checks:
  ```
  npx jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/di/container.smoke.spec.ts
  npx tsc --noEmit --project apps/ptah-electron/tsconfig.app.json
  npx eslint <changed files>
  ```
- Coordinator checks:
  ```
  npm run verify -- --related -p ptah-electron
  npm run verify -- -t lint,typecheck -p ptah-electron
  ```

## Batch B33: Admission and save agreement fixture (renderer half) — PENDING

- Goal: Prove that picker, save guard and dispatch agree. On the B1 fact table, the renderer rows builder and the shared function produce selectable ⇔ saveable ⇔ dispatchable for every provider class and Phase 1 row, including mixed and differing Setup cells. This runs after backend RPC and renderer integration (BN-3, BN-5).
- Plan: Component 10 L490, L501, L510; D6.
- Files:
  - CREATE `libs/frontend/chat/src/lib/settings/providers/provider-consumer-rows.eligibility.spec.ts`
- Instructions: do not stub a common answer for both sides. Use the B1 fact table literal, which the backend halves also use (B14 router, B17 memory and settings, B20 setModelTier, B28 Setup). Compare decisions from the same facts. Saved-pin display and run-time rechecks are excepted.
- Acceptance: the spec covers every provider class × role, the mixed-cell fixture, and both Setup cells differing.
- Specs: the new spec.
- Executor: CLI lane (Angular test). Required skills: `angular-frontend-patterns`.
- Shape: test | Parallel-safe: yes | Depends on: B17, B20, B28, B31 | Phase: P1 renderer
- Lane checks:
  ```
  npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/settings/providers/provider-consumer-rows.eligibility.spec.ts
  npx tsc --noEmit --project libs/frontend/chat/tsconfig.spec.json
  npx eslint <changed files>
  ```
- Coordinator checks:
  ```
  npm run verify -- --related -p @ptah-extension/chat
  npm run verify -- -t lint,typecheck -p @ptah-extension/chat
  ```

## Batch B34: Electron integration verification (capability matrix) — PENDING

**Coordinator, before merge, needs user-visible report of any failing cell.**

- Goal: On Electron (Windows) with a fixture workspace and the production runners, observe every mandatory outcome of the Phase 1 capability matrix and record it. Any failing cell or contradiction of Component 9 goes to the user before merge.
- Plan: Component 10 L502-L509; Component 9 L441-L472.
- Files:
  - CREATE `.ptah/specs/TASK_2026_2392_b947/electron-integration-verification.md` (task folder; absent today)
- Checklist (each outcome `observed` or `failed`, with the installed provider that produced it):
  - Automatic mode confirmed on each runtime before the prompt. Antigravity starts with `--dangerously-skip-permissions` in `auto`.
  - Codex: an authenticated Ptah MCP call through the job-scoped attachment under approve mode; `'none'` leaves only message items, with the user's `ptah` and other servers disabled by name; **every thread ephemeral, no Codex session file (D1)**; model confirmed; an unknown model gives `model-unavailable`; cancel settles and the process exits.
  - Kimi and Antigravity: an authenticated Ptah MCP call (Kimi `mcp__ptah__` identity, Antigravity shape); a permission request approved; `'none'` attaching no MCP; model confirmed; an unknown model gives `model-unavailable`; cancel settles.
  - Roles: Setup C1a (four phases, phase files with the required sections, later MCP reads, checkpoint completed with the job id, no Ptah history); C1b-C1f; curator extract and merge; Enhancement body saved by Ptah; signed-out gives `auth`; timeout gives `timeout`; a same-provider chat stays live during a job, and the job is not in history.
  - Teardown under races (shutdown with another job and a same-provider chat alive).
  - Outcomes of plan assumptions B1-B5 (B6 withdrawn). Copilot is the explicit untested exception (Capability decision 5).
- Executor: coordinator with a senior-tester subagent. A subagent, not a CLI lane, because this needs the interactive Electron app and installed CLIs. Required skills: none.
- Shape: review | Depends on: every other batch | Phase: P1 verification
- Lane checks: none (not a lane).
- Coordinator checks: none beyond the recorded outcomes. Visual or screenshot evidence for the Settings pickers is captured in Electron only (dark and light), per the team-leader completion rules.

---

## Batch B35: Router and SDK adapter parity with the direct SDK path — PENDING

Added by the coordinator after wave 6 (findings of the B18 and B14 lanes). It runs in wave 7, before B21.

- Goal: Make the Claude path through the router observably equal to the former direct `InternalQueryService` call, and make the fallback admission strict.
- Files:
  - MODIFY `libs/backend/agent-sdk/src/lib/background-run/sdk-background-runner.ts` (+spec)
  - MODIFY `libs/backend/agent-sdk/src/lib/background-run/background-model-router.ts` (+spec)
  - MODIFY `libs/backend/agent-sdk/src/lib/background-run/background-run.errors.ts`, `background-run.types.ts` (+ `background-run.errors.spec.ts`) only if a typed cause or field is missing
  - MODIFY `libs/backend/agent-sdk/src/lib/curator-llm-adapter/sdk-internal-query.curator-llm.ts` (+ its two specs) and `libs/backend/memory-curator/src/lib/memory-curator.service.spec.ts`, `triggers/memory-trigger.service.spec.ts` only to restore expectations that B18 changed to follow the router
- Instructions:
  1. Queue-slot timeout: the router's `failureEvent` collapses untyped SDK errors to `unreachable`. The curator's retry path (`libs/backend/memory-curator/src/lib/curator-llm/curator-window-runner.ts:200`) depends on the queue-slot timeout being distinguishable. Carry it as a typed, credential-free cause or metadata through the SDK adapter and the router, and map it in the curator adapter to the outcome the retry path had before `ac3afcd045`. Compare with `git show ac3afcd045` and restore every spec expectation that was weakened for this reason.
  2. Turn ceiling: the SDK adapter suppresses the warning the direct path logged when the turn ceiling was hit. Restore the same observable signal.
  3. `mcpPort`: do not emit an explicit `undefined` `mcpPort` when the direct path omitted the key; the `InternalQueryConfig` must be deep-equal to the former curator and Enhancement configs apart from callbacks. State in the report which additions (for example `onProviderSubmit`) remain and why they are not observable.
  4. Fallback recheck: when `target.authSource === 'fallback-active'`, the router's admission recheck must require positive authentication (`authenticated`, not `checked-on-open`), on the same read as the other facts.
  5. No raw provider or SDK error text in any typed error, log or result.
- Acceptance: spec cases for each of the four points; the SDK adapter spec compares the config with the former direct-call config by deep equality; the curator specs show the pre-B18 retry behaviour on a queue-slot timeout.
- Lane checks:
  ```
  npx jest --config libs/backend/agent-sdk/jest.config.ts --runInBand --coverage=false --runTestsByPath <the changed agent-sdk specs>
  npx jest --config libs/backend/memory-curator/jest.config.ts --runInBand --coverage=false --runTestsByPath <the changed memory-curator specs>
  npx tsc --noEmit --project libs/backend/agent-sdk/tsconfig.lib.json
  npx tsc --noEmit --project libs/backend/agent-sdk/tsconfig.spec.json
  npx eslint <changed files>
  ```
- Coordinator checks: `npm run verify -- --related -p @ptah-extension/agent-sdk,@ptah-extension/memory-curator`, then `npm run verify -- -t lint,typecheck -p @ptah-extension/agent-sdk,@ptah-extension/memory-curator`.

## After the pull request: CI fixes, B34 and review rounds (record)

Pull request: https://github.com/Hive-Academy/PtahCode/pull/1658. All batches above are
committed (B23 closed with no change); the batch headings still say PENDING and the wave blocks
are the record.

| Step | Commits | Result |
| --- | --- | --- |
| CI fixes (first run on `7cd33cfa8c` failed the degradation audit at 19 sites, 28 webview e2e Settings scenes, 1 Electron e2e scene) | `f7e854047b`, `99664086b3` | CI green except `PtahCode Review` |
| B34 Electron integration verification, Windows dev build of `99664086b3` | `4153121a82` | 30 cells observed, 4 failed, 44 not run; see `electron-integration-verification.md` |
| CodeRabbit round 1, 13 comments (`review-coderabbit-1.md`, `agent-output-CR1-A/B/C.md`) | `1a65b76961`, `d906e70001`, `65cc61482a`, `fb13ab3879`, `ff0de3e138` | 11 fixed with tests; C3 (manifest write before the native path check) confirmed and left open; C11 answered as policy with a copy change |
| CodeRabbit round 2, 4 items (`review-coderabbit-2.md`, `agent-output-CR2-A/B.md`) | `0ee2b33ecc`, `c865176111`, `f6f23af1f9` | 3 fixed with tests; preview copy narrowed again |
| Merge of `origin/main` (`721837f589`, 93 commits) into the branch | merge commit | One conflict, in the imports of `memory-curator.service.spec.ts`; resolved as the union of both sides |

Open after these steps (user decisions, not taken here): the Codex `elevation-plan` phase that
ended `bad-output` in B34; the protocol-level B34 cells that a renderer-driven run cannot
observe; native Enhancement preview writes before Save; C3; the failing `PtahCode Review` check
(3 of 4 lenses ran, no verified findings).

## Dependency graph

- B1 <- (none)
- B2 <- (none)
- B3 <- (none)
- B4 <- B1
- B5 <- B2
- B6 <- (none)
- B7 <- B1, B4
- B8 <- (none)
- B9 <- (none)
- B10 <- B7
- B11 <- B7
- B12 <- B1, B7
- B13 <- B10
- B14 <- B4, B7, B12
- B15 <- B2, B5, B6, B11, B14
- B16 <- B3, B11, B14
- B17 <- B1, B12, B14
- B18 <- B10, B14
- B19 <- B13, B14, B15, B16
- B20 <- B1, B12, B14, B17
- B21 <- B14
- B22 <- B7
- B23 <- B10, B13
- B24 <- B7, B11, B14
- B25 <- B7, B14
- B26 <- B7, B14
- B27 <- B7, B14
- B28 <- B17, B20, B22, B24, B25, B26
- B29 <- B7, B20
- B30 <- B7
- B31 <- B1, B9, B20, B29
- B32 <- B14, B18, B19, B21, B24, B25, B26, B27, B28
- B33 <- B17, B20, B28, B31
- B34 <- all of B1-B33

## Wave table (max 3 lanes at once)

| Wave | Batches | Projects |
| --- | --- | --- |
| W1 | B1, B2, B3 | shared; codex-runtime; acp-runtime |
| W2 | B4, B5, B6 | agent-sdk; codex-runtime (B5, B6 file-disjoint) |
| W3 | B7, B8, B9 | agent-sdk + shared; ptah-docs; ui |
| W4 | B10, B11, B12 | auth-providers; cli-agent-runtime; agent-sdk |
| W5 | B13, B14 | auth-providers; agent-sdk |
| W6 | B15, B16, B18 | cli-agent-runtime (B15, B16 file-disjoint); agent-sdk + memory-curator |
| W7 | B17, B19, B21 | rpc-handlers; ptah-electron + cli-agent-runtime; skill-synthesis |
| W8 | B20, B22, B24 | shared + rpc-handlers (B20, B22 file-disjoint); agent-generation |
| W9 | B25, B26, B27 | agent-generation (B25, B26 file-disjoint); rpc-handlers |
| W10 | B28, B29, B30 | rpc-handlers; core; setup-wizard + onboarding |
| W11 | B31, B32, B23 | chat; ptah-electron; auth-providers |
| W12 | B33 | chat |
| W13 | B34 | coordinator (Electron) |

Wave notes:
- No batch depends on a batch in its own wave. Every dependency points to an earlier wave.
- W7: B17 depends on B14 (W5) and B12 (W4). B19 depends on B15 and B16 (W6). B21 depends on B14 (W5).
- W11: B23 depends on B10 (W4) and B13 (W5). It is placed late only because of the 3-lane cap. It can move to any earlier wave that has a free slot.
- W8: B20 depends on B17 (W7). B24 depends on B14 and B11.
- Same-project waves (W2 codex-runtime, W6 cli-agent-runtime, W8 rpc-handlers, W9 agent-generation): the coordinator runs project checks only after every lane of that wave touching that project has finished (R2).

## File ownership (no file in two batches of one wave)

| File | Batch(es) | Waves |
| --- | --- | --- |
| `libs/shared/src/index.ts` | B1 | W1 |
| `libs/shared/src/lib/providers/background-role-matrix.ts` (+spec) | B1 (C6 and C9 values) | W1 |
| `libs/shared/src/lib/providers/background-admission.ts` (+spec) | B1 | W1 |
| `libs/shared/src/lib/types/rpc/rpc-background-roles.types.ts` | B1 | W1 |
| `libs/shared/src/lib/types/rpc/rpc-skill-judge.types.ts` | B7 | W3 |
| `libs/shared/src/lib/types/rpc.types.ts`, `host-source-registry.baseline.ts` | B20 | W8 |
| `libs/backend/codex-runtime/src/index.ts`, `codex-background-thread-config.ts` (+spec), `codex-lane-thread-config.ts`, `codex-execution-profile.ts` (+spec) | B2 | W1 |
| `codex-mcp-config.ts` (+spec), `codex-context.ts` (+spec), `codex-runtime.types.ts` | B5 | W2 |
| `codex-runtime.ts` (+spec), `codex-app-server-process.ts` (+spec) | B6 | W2 |
| `libs/backend/acp-runtime/src/lib/acp-session-runtime.ts` (+spec), `acp-process-transport.ts` (+spec) | B3 | W1 |
| agent-sdk `background-run/background-run.types.ts`, `.errors.ts`, `-owner.ts` (+spec), `native-runner-registry.ts` (+spec) | B4 | W2 |
| agent-sdk `background-run/index.ts` | B7 (create), B12, B14 (modify) | W3, W4, W5 |
| agent-sdk `background-run.errors.spec.ts`, `auth/background-target-resolver.port.ts`, `di/tokens.ts`, `src/index.ts` | B7 | W3 |
| agent-sdk `background-eligibility.service.ts` (+spec) | B12 | W4 |
| agent-sdk `background-model-router.ts` (+spec), `sdk-background-runner.ts` (+spec), `di/register.ts` | B14 | W5 |
| agent-sdk `curator-llm-adapter/*` (3 files) | B18 | W6 |
| auth-providers `background-target-resolver.ts` (+spec), `provider-auth-resolver.ts`, `src/index.ts` | B10 | W4 |
| auth-providers `workspace-llm-resolver.ts` (+spec) | B10, then B23 | W4, W11 |
| auth-providers `di/register.ts` (+spec) | B13 | W5 |
| cli-agent-runtime `src/index.ts`, `background-mcp-attachment.ts` (+spec), `background-json.ts` (+spec) | B11 | W4 |
| cli-agent-runtime `background-run/index.ts` | B11 (create), B19 (modify) | W4, W7 |
| cli-agent-runtime `codex-background-runner.ts` (+spec) | B15 | W6 |
| cli-agent-runtime `provider-session-background-runner.ts` (+spec), `background-approval-sink.ts` (+spec) | B16 | W6 |
| memory-curator `memory-curator.service.spec.ts`, `memory-trigger.service.spec.ts` | B18 | W6 |
| skill-synthesis `skill-enhancer.service.ts` (+spec) | B21 | W7 |
| rpc-handlers `background-pin-save-guard.ts` (+spec), `settings-rpc.handlers.ts` (+spec), `memory-rpc.handlers.ts` (+spec) | B17 | W7 |
| rpc-handlers `provider-rpc.handlers.ts` (+spec), `provider-rpc.custom-entries.spec.ts`, `provider-session-auth-status.ts` | B20 | W8 |
| rpc-handlers `setup-target-projection.ts` (+spec) | B22 | W8 |
| rpc-handlers `skills-sh/services/*` (6 files) | B27 | W9 |
| rpc-handlers `setup-rpc.handlers.ts` (+spec), `wizard-generation-rpc.handlers.ts` (+spec), `enhanced-prompts-rpc.handlers.ts` (+spec), conditional `rpc-allowlist.spec.ts` | B28 | W10 |
| agent-generation `multi-phase-analysis.service.ts` (+spec), `multi-phase-prompts.ts` (+spec), `analysis-run-checkpoint.ts` (cond.) | B24 | W8 |
| agent-generation `core.types.ts`, `content-generation.interface.ts`, `orchestrator.service.ts` (+spec), `content-generation.service.ts` (+spec) | B25 | W9 |
| agent-generation `agentic-analysis.service.ts` (+new spec), `enhanced-prompts.service.ts` (+spec), `agent-recommendation.service.ts` (+spec) | B26 | W9 |
| ui `provider-model-picker.component.ts` (+spec) | B9 | W3 |
| core `providers-settings-state.service.ts` (+spec), `providers-commit.service.ts` (+spec) | B29 | W10 |
| setup-wizard `safe-failure-copy.ts` (+spec); onboarding `analyze-*.page.ts` (+specs) | B30 | W10 |
| chat `provider-consumer-rows.ts` (+spec), `provider-consumer-assignments.component.ts` (+spec) | B31 | W11 |
| chat `provider-consumer-rows.eligibility.spec.ts` | B33 | W12 |
| ptah-electron `background-mcp-attachment-factory.ts` (+spec), `codex-runtime-composition.ts`, `provider-session-composition.ts`, `activation/shutdown.ts` | B19 | W7 |
| ptah-electron `expected-resolvable.ts`, `container.smoke.spec.ts` | B32 | W11 |
| ptah-docs `providers/index.md`, `memory/how-it-works.md` | B8 | W3 |
| task folder `electron-integration-verification.md` | B34 | W13 |

Every file that appears in more than one batch (agent-sdk `background-run/index.ts`, auth-providers `workspace-llm-resolver.ts`, cli-agent-runtime `background-run/index.ts`) appears in distinct waves, in dependency order.

## Path checks (made against the worktree)

- Every MODIFY path listed above exists, including `auth-providers/src/lib/di/register.spec.ts`, `rpc-handlers/src/lib/rpc-allowlist.spec.ts`, the onboarding and setup-wizard specs, and the core service specs.
- CREATE paths: each file is absent. The parent folder exists for all of them except two new folders, `libs/backend/agent-sdk/src/lib/background-run/` and `libs/backend/cli-agent-runtime/src/lib/background-run/`. Their parents (`agent-sdk/src/lib`, `cli-agent-runtime/src/lib`) exist.
- `agentic-analysis.service.spec.ts` does not exist, so B26 lists it as CREATE.
- Nx names confirmed from `project.json`: `@ptah-extension/{agent-sdk, auth-providers, codex-runtime, cli-agent-runtime, acp-runtime, skill-synthesis, agent-generation, rpc-handlers, memory-curator, shared, core, chat, ui, setup-wizard, onboarding}`, `ptah-electron`, `ptah-docs`, `ptah-extension-webview`. Every library has `jest.config.ts`, `tsconfig.lib.json` and `tsconfig.spec.json`. `ptah-electron` uses `tsconfig.app.json` / `tsconfig.spec.json`. `ptah-docs` has no jest or tsconfig.
- Not confirmed: `libs/shared/src/lib/providers/background-admission.fixtures.ts` (optional D6 file, not counted in B1); the cli-agent-runtime path `src/lib/cli-adapters/lane-mcp-credentials.ts` cited in plan L231 (no top-level `cli-adapters` folder in `cli-agent-runtime/src/lib`; it is read-only context for B19, so the lane locates it).

## Plan items not placed (with reason)

1. **Restore, import or reset writers found by the C6 grep (plan L301, A8)**: unknown until B17 runs the grep. Any hit outside `settings-rpc.handlers.ts` and `memory-rpc.handlers.ts` becomes a follow-up batch added by the coordinator.
2. **`rpc-allowlist.spec.ts` update (plan L303)**: needed only if the allowlist lists methods. It would push B20 past 6 files, so B28 carries it conditionally (recorded exception).
3. **Codex consumer-branch files outside B5 (plan L197: `codex-account-usage-client.ts`, lane adapter `:569`)**: whether they need edits is unknown. B5 reports them, and the coordinator adds a follow-up batch if an edit is needed.
4. **Agent-generation and wizard fixtures outside the batch files (BN-2, plan L359)**: their paths are not named in the plan. B25 and B28 enumerate them, and any outside their file sets become a follow-up batch.
5. **`cli-engine` call sites (A9)**: the plan expects no edit. If a `new X(...)` site needs the new injection, it needs a new batch (and a cli-engine scoped check).
6. **Plan Rev 4 text that conflicts with the user policy**: Codex `'default'` non-ephemeral (L185, L205, L497, L702, L708) and Antigravity "`default` applied" (L488). This file overrides them via D1 and D2. The plan text itself is not edited here. The Rev 4 notes / architect should align it.
7. **`implementation-plan-rev4-notes.md` corrections**: the file had empty sections when this was written. See the top line.
