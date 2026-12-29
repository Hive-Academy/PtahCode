# Full-Diff Independent Review — TASK_2026_2479_bef6 (Codex API Lane via `env_key`)

**Verdict: REVISE**

Reviewed scope: Full uncommitted working-tree diff (`git diff` vs `HEAD`, 122 changed code/spec files ignoring `.ptah/` docs except as context) plus untracked `libs/backend/codex-runtime/src/lib/codex-env-key.runtime.spec.ts`.
Reference specifications: `implementation-plan-v2-env-key.md`, `decisions.md` (D35–D43, D19), `batches.md`, and `lane-reports/L1..L11b`.

---

## Executive Summary

The core security architecture is strong: `CodexApiLaunchCredential` encapsulates the secret with private fields and SHA-256 digest revalidation, `PTAH_CODEX_API_KEY` is materialized strictly after `wrapSpawnRequest` and only on validated `codex-api` children with exact startup guard `-c` flags, outbound/inbound frames and stderr tails scrub the active secret, provider configuration travels exclusively in `thread/start` and `thread/resume` payloads, `apiTransport: 'env-key'` is persisted and enforced pre-spawn, obsolete consent/activation RPCs refuse safely as `HOST_ONLY` with zero `codex login --with-api-key` / `logout` calls remaining, and D19 Claude protection holds with zero S1–S4 edits and zero Claude behavior changes.

However, the full-diff audit uncovered **2 Blocking** and **5 Major** defects (plus 4 Minor and 1 Nit) that must be addressed before merge:

1. **Blocking (D43 / Secret Isolation):** `buildCodexThreadConfig` only enforces `disabledUserMcpServers` and the `stdio` block for `consumer === 'chat'`, silently skipping MCP isolation for `consumer === 'gateway'` on `codex-api` — leaving user stdio MCP servers (including `env_vars = ["PTAH_CODEX_API_KEY"]`) enabled on `codex-api` gateway sessions.
2. **Blocking (Broken Test Suite):** Appending `'codex-api'` to `SYSTEM_CLI_TYPES` broke the existing test `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/agent-spawn-accounts.spec.ts:166` (verified live with Jest: 1 failed, 58 passed).
3. **Major:** Five verified defects across D43 MCP name-collision handling in lanes/chat, silent `default` / missing `'codex-api'` branches (`assemble-gate.ts`, `session-metadata-store.ts`, `lane-stats.adapters.ts`, `lane-resume-gate.ts`, `lane-session-binding.ts`), and `probeApiGuards` negative-cache poisoning + missing Windows base env vars.

---

## Findings Table

| ID | Severity | Area | Evidence (`file:line`) | Issue | Concrete Fix |
| --- | --- | --- | --- | --- | --- |
| F1 | **Blocking** | Secret handling / D43 MCP isolation | `libs/backend/codex-runtime/src/lib/codex-mcp-config.ts:206-222` | `buildCodexThreadConfig` skips `disabledUserMcpServers` and the `stdio` refusal whenever `profile.consumer !== 'chat'`. `CodexChatHostPorts` and `CodexChatAdapter` run `consumer: 'gateway'` through the same `codex-api` chat pipeline, so `gateway` sessions silently drop `disabledUserMcpServers` and allow inherited user stdio MCP servers (including `env_vars = ["PTAH_CODEX_API_KEY"]`). | Gate on `if (profile.providerId !== 'codex-api') return buildCodexMcpConfigOverrides(...)`, apply `disabledUserMcpServers` + no-`stdio` to both `'chat'` and `'gateway'`, and fail closed (`throw new Error('codexApiConfigRejected')`) for any other non-lane/non-background `codex-api` consumer (e.g. `'usage'`). Add unit + wire tests for `consumer: 'gateway'`. |
| F2 | **Blocking** | Exhaustiveness / Test regression | `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/agent-spawn-accounts.spec.ts:166,264` | Existing assertion `expect([...SYSTEM_CLI_TYPES]).toEqual([...NON_CLAUDE_SYSTEM_CLIS, 'claude'])` fails now that `'codex-api'` was appended to `SYSTEM_CLI_TYPES` (verified via Jest: 1 failed, 58 passed). Named-account refusal loop at `:264` also omits `'codex-api'`. | Update `:166` to expect `[...NON_CLAUDE_SYSTEM_CLIS, 'claude', 'codex-api']` (matching `agent-process-manager.account-binding.spec.ts:561`) and include `'codex-api'` in the named-selection refusal test at `:264`. |
| F3 | **Major** | D43 MCP isolation | `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/codex/codex-app-server-lane.adapter.ts:630-632`, `libs/backend/rpc-handlers/src/lib/chat/codex-host/codex-chat-host-ports.ts:310-313` | `codex-chat-host-ports.ts:310` fails closed when an inherited `ptah` server is discovered in `config.toml` even if Ptah attaches its HTTP override, because an HTTP override table is not proven to strip inherited `command`/`env_vars`. However, `codex-app-server-lane.adapter.ts:631` still allows inherited `ptah` whenever `profile.mcpServers` has `ptah`, and `codex-chat-host-ports.ts:313` skips disabling any non-`ptah` inherited server colliding with an HTTP entry in `overrides` (and falls back to dotted `mcp_servers.<name>` if `disabledUserMcpServers` becomes empty). | Refuse `userServers.names.includes('ptah')` unconditionally on `codex-api` in `codex-app-server-lane.adapter.ts:630-631`. In `codex-chat-host-ports.ts:310-313`, fail closed whenever `!discovery.complete || discovery.names.some(name => name === 'ptah' || overrides.has(name))`. |
| F4 | **Major** | Exhaustiveness (silent `default`) | `libs/backend/lane-routing/src/lib/pipeline/assemble-gate.ts:649-669` | `fallbackEffortDisposition(cli, effort)` has `case 'codex':` at `:654` but no `case 'codex-api':`, so `'codex-api'` silently falls through to `default: return 'fallback-refused'` (`:667-668`), refusing all reasoning efforts whenever native effort metadata is absent — contradicting `lane-spawn-policy.ts:494-495`. | Add `case 'codex-api':` alongside `case 'codex':` at `assemble-gate.ts:654` and add a unit test in `libs/backend/lane-routing`. |
| F5 | **Major** | Exhaustiveness / Fail-closed policy | `libs/backend/agent-sdk/src/lib/session-metadata-store.ts:1213-1219` | `failClosedLanePolicy(cli)` returns `{ permission: 'plan', network: 'deny' }` only for `cli === 'codex'`, omitting `network: 'deny'` when restoring a malformed persisted policy snapshot for `'codex-api'`. | Change `:1216` to `cli === 'codex' || cli === 'codex-api'`. |
| F6 | **Major** | Pre-key guard probe reliability & Windows compat | `libs/backend/codex-runtime/src/lib/select-codex-executable.ts:72-123` | (1) `acceptsApiGuards` (`:116-123`) caches `probeApiGuards(path)` before settlement and never evicts `false` or rejected promises (unlike `versionCache` at `:386-389`), so one transient 7s timeout or `mkdtemp` error permanently disables `codex-api` until binary `mtimeMs`/`size` changes. (2) `probeApiGuards` (`:78-82`) omits `SYSTEMROOT`, `WINDIR`, `TMP`, `TEMP`, `TMPDIR`, which `codex-app-server-process.ts:278` preserves for native Windows binaries (DLL/Winsock/temp access), risking false-negative failures on Windows. | Deduplicate in-flight probes, but delete the cache entry on `false` or rejection so only verified `true` results persist for `(mtimeMs, size)`. Forward safe Windows system vars (`SYSTEMROOT`, `WINDIR`) and point `TMP`/`TEMP`/`TMPDIR` at `home` in `probeApiGuards`. |
| F7 | **Major** | Exhaustiveness (spend display & resume/fallback) | `libs/frontend/chat/src/lib/utils/lane-stats.adapters.ts:132`, `libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-resume-gate.ts:153`, `libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-session-binding.ts:22` | Three consumers still check `cli === 'codex'` / `cli !== 'codex'`: (1) `estimateCliLaneCost` returns `null` for `'codex-api'`, hiding estimated token spend on `codex-api` lane cards; (2) `LaneResumeGate.contextFigure` skips `readRolloutUsage` for `'codex-api'`; (3) `bindLaneSessionId` skips `replacesCliSessionIds` on bundled fallback for `'codex-api'`. | Update all three guards to include `'codex-api'` alongside `'codex'` and add focused unit tests. |
| F8 | **Minor** | Model catalog selection | `libs/backend/rpc-handlers/src/lib/services/cli-model-list.service.ts:49-50,83-84,103` | `'codex-api': codex.length ? codex : (modelMap['codex-api'] ?? codex)` discards `codex-api`'s own live `model/list` whenever ChatGPT `codex` is also installed (even though API and ChatGPT model availability can differ). In API-only installs, `listForClassification()` (`:50`) also returns an empty `codex` list because it ignores `models['codex-api']`. | Use `'codex-api': modelMap['codex-api']?.length ? modelMap['codex-api'] : codex`, and let `listForClassification()` fall back to `models['codex-api']` when `models.codex` is empty. |
| F9 | **Minor** | Cross-provider resume refusal consistency | `apps/ptah-electron/src/di/codex-lane-composition.ts:165-166` | `profilesFor(providerId).resolve` still throws `Error('Codex lane account unavailable.')` when `prior.providerId !== providerId` (removed in `cli-engine` at `codex-lane-runtime-composition.ts:208-210`). While `AgentProcessManager.assertCodexResume` catches cross-provider resumes earlier, any direct `adapter.runSdk` resume on Electron hits `:166` before `resumeIdentity()` (`codex-app-server-lane.adapter.ts:629`), bypassing the fixed provider-resume refusal message. | Remove lines 165–166 in `apps/ptah-electron/src/di/codex-lane-composition.ts` so `CodexAppServerLaneAdapter.resumeIdentity()` raises `CodexLaneResumeIdentityError` uniformly on both hosts. |
| F10 | **Minor** | Policy resolver coupling | `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-lane-policy-resolver.ts:89,99,171,181`, `libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-spawn-environment.service.ts:220-226` | `AgentSpawnEnvironment.resolveLanePolicy` aliases `cli: 'codex-api'` to `'codex'` to reuse `cli-lane-policy-resolver.ts`'s `input.cli === 'codex'` rules. As a result, `LaneSpawnPolicyError` reports `cli: 'codex'` on `'codex-api'` refusals, and direct callers of `resolveCliLanePolicy({ cli: 'codex-api', ... })` miss `plan -> readOnly`, `network: 'deny'`, and `legacyCodexMode`. | Handle `input.cli === 'codex' || input.cli === 'codex-api'` directly in `cli-lane-policy-resolver.ts` and pass `cli: adapter.name` and raw `saved` from `agent-spawn-environment.service.ts`. |
| F11 | **Minor** | Exhaustiveness (telemetry & empty defaults) | `libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-outcome.ts:204`, `libs/backend/rpc-handlers/src/lib/handlers/agent-config/cli-lane-defaults-config.ts:123`, `libs/frontend/core/src/lib/services/providers-lane-default-operations.ts:42` | `countCodexUsageReason` skips `'codex-api'` (`lane-completion-outcome.ts:204`). Empty `cliLaneDefaults` row pruning checks `cli === 'codex'` only (consistent across backend/frontend, but leaves `{}` rows for `'codex-api'` after clearing both fields). | Include `'codex-api'` in `countReason` (`lane-completion-outcome.ts:204`), and optionally extend empty-row pruning to `'codex-api'` in both `cli-lane-defaults-config.ts` and `providers-lane-default-operations.ts`. |
| F12 | **Nit** | Dead/deprecated code & disabled-storage UX | `libs/backend/auth-providers/src/lib/auth/native-api-key-access.ts:109-112`, `libs/frontend/chat/src/lib/settings/providers/provider-connection-card.state.ts:825-827`, `libs/frontend/chat/src/lib/settings/providers/connection-drawer/codex-api-key-block.component.ts:83` | `@deprecated forCodexActivation` has zero production callers; `CodexApiCardInput` retains unused optional `codexHome`/`command` fields; when `nativeApiKeyStatus['codex-api'].status === 'disabled'`, `keyRevision` is omitted so `codex-api-key-block` shows "Could not read the key status." + Retry rather than an unavailable-storage message. | Clean up deprecated `forCodexActivation` and unused `CodexApiCardInput` fields when convenient; distinguish `status === 'disabled'` from read error in `codex-api-key-block`. |

---

## Detailed Verification of Blocking & Major Findings

### F1 (Blocking): `gateway` consumer bypasses D43 MCP isolation in `buildCodexThreadConfig`
- **Trace verified in source:**
  1. `libs/backend/rpc-handlers/src/lib/chat/codex-host/codex-chat-host-ports.ts:377, 687-698` sets `const consumer = input.consumer ?? 'chat'` (which admits `'gateway'`), runs `prepareApiChat(...)`, and attaches `disabledUserMcpServers` to `profile`.
  2. `libs/backend/agent-sdk/src/lib/codex-app-server/codex-chat-adapter.ts:668-672` and `apps/ptah-electron/src/di/codex-runtime-composition.ts:942-944` validate `Array.isArray(profile.disabledUserMcpServers)` and pass the `'gateway'` profile to `CodexRuntime.open`.
  3. `libs/backend/codex-runtime/src/lib/codex-mcp-config.ts:203-222`:
     ```ts
     if (profile.consumer !== 'lane') {
       if (profile.lane !== undefined)
         throw new Error('Codex lane configuration requires a lane consumer');
       if (profile.consumer !== 'chat' || profile.providerId !== 'codex-api')
         return buildCodexMcpConfigOverrides(profile.mcpServers, secrets);
     ```
  4. When `profile.consumer === 'gateway'` and `profile.providerId === 'codex-api'`, line 206 returns `buildCodexMcpConfigOverrides(profile.mcpServers, secrets)`, completely omitting `buildCodexDisabledMcpServerEntries(names)` and skipping the `server.transport === 'stdio'` check.
  5. Per L3 (`lane-reports/L3-report.md`) and D43, Codex 0.177.3 forwards `PTAH_CODEX_API_KEY` to any enabled inherited stdio MCP server naming `env_vars = ["PTAH_CODEX_API_KEY"]`. Therefore `codex-api` `'gateway'` sessions violate D43 and leak the API key to such servers.

### F2 (Blocking): Broken existing test in `vscode-lm-tools`
- **Verified live:** Ran `npx jest --config libs/backend/vscode-lm-tools/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/agent-spawn-accounts.spec.ts`.
- **Result:** `FAIL` (1 failed, 58 passed). Line 166 (`expect([...SYSTEM_CLI_TYPES]).toEqual([...NON_CLAUDE_SYSTEM_CLIS, 'claude'])`) failed with received extra element `"codex-api"`.

### F3 (Major): Inconsistent D43 fail-closed behavior for inherited `ptah` in lanes and colliding HTTP overrides in chat
- `libs/backend/rpc-handlers/src/lib/chat/codex-host/codex-chat-host-ports.ts:310-313` refuses `discovery.names.includes('ptah')` even when Ptah attaches its HTTP override, yet filters out any other inherited name matching `overrides` (`discovery.names.filter(name => !overrides.has(name))`). If `disabledUserMcpServers` becomes empty, `codex-mcp-config.ts:213` also falls back to dotted `mcp_servers.<name>` overrides.
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/codex/codex-app-server-lane.adapter.ts:630-632` allows `userServers.names.includes('ptah')` whenever `profile.mcpServers.some(s => s.name === 'ptah')`.
- Neither path has real-binary proof in `codex-env-key.runtime.spec.ts` that overriding an inherited stdio `env_vars` table with an HTTP table prevents key forwarding; failing closed on any collision matches `openCatalog` and L11a's `ptah` rule.

### F4, F5, F7 (Major): Missed `'codex-api'` branches across consumers
- `libs/backend/lane-routing/src/lib/pipeline/assemble-gate.ts:654-668`: `fallbackEffortDisposition` falls into `default: return 'fallback-refused'` for `'codex-api'`.
- `libs/backend/agent-sdk/src/lib/session-metadata-store.ts:1216`: `failClosedLanePolicy` omits `network: 'deny'` for `'codex-api'`.
- `libs/frontend/chat/src/lib/utils/lane-stats.adapters.ts:132`: `estimateCliLaneCost` returns `null` for `'codex-api'`.
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-resume-gate.ts:153`: `contextFigure` skips rollout usage read for `'codex-api'`.
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-session-binding.ts:22`: `bindLaneSessionId` skips `replacesCliSessionIds` for `'codex-api'`.

### F6 (Major): `select-codex-executable.ts` guard probe cache poisoning and Windows env
- `libs/backend/codex-runtime/src/lib/select-codex-executable.ts:116-123` stores the raw `probeApiGuards(path)` promise in `guardChecks` unconditionally; transient timeouts or `mkdtemp` errors remain cached permanently for `(path, mtimeMs, size)`.
- `libs/backend/codex-runtime/src/lib/select-codex-executable.ts:78-82` strips `SYSTEMROOT`, `WINDIR`, `TMP`, `TEMP`, `TMPDIR` (retained by `codex-app-server-process.ts:278` for Windows native binary execution).

---

## Criteria 1–9 Checklist Summary

1. **Secret handling:** PASS with F1 (Blocking), F3 (Major), F6 (Major). Verified `CodexApiLaunchCredential` private `#apiKey`/`#digest`, post-`wrapSpawnRequest` injection (`codex-app-server-process.ts:286,361-394`), exact command & guard-arg validation before materialization, guard `-c` flags only on `codex-api`, zero leakage into argv/RPC/profile/fingerprint/stderr/logs/ChatGPT child, pre-key gate (`>= 0.177.3` + guard probe) on primary and fallback.
2. **Provider config & thread binding:** PASS with F9 (Minor). Provider config travels exclusively in `thread/start` and `thread/resume` via `mergeCodexApiProviderConfig`; `apiTransport: 'env-key'` persisted in `session-metadata-store.ts` & `codex-thread-identity-store.ts` and fingerprinted only on API; `result.modelProvider` asserted on both lanes; legacy login & cross-provider resumes refused pre-spawn with exact fixed message and no replay.
3. **Unified admission & spend-only billing:** PASS. One `admitChatDispatch` + `isLaunchCredentialCurrent` (`timingSafeEqual` SHA-256) contract governs open, turn, both steers, and compact across chat, background, and Electron/headless lanes; key rotation/unreadable key fail closed and close stale contexts; `RateLimitsObserver`, `account/read`, quota gating, and plan-limit tracking are skipped for `codex-api`; spend-only owner & billing mode enforced.
4. **D43 user MCP isolation:** FAIL on F1 (Blocking) and F3 (Major). Subscription (`openai-codex`) behavior unchanged; background (`codex-background-runner.ts:195-212`) and catalog (`codex-lane-composition.ts:231-240`, `codex-lane-runtime-composition.ts:313-320`) fail closed properly.
5. **Obsolete RPCs & `~/.codex` writes:** PASS. `auth:activateSavedCodexKey` and `auth:setCodexActiveAccountConsent` remain `HOST_ONLY` (`remote-capability-registry.spec.ts`) and return safe `unavailable` refusals without probing `~/.codex`; zero `codex login --with-api-key` or `codex logout` calls remain in active handlers.
6. **Exhaustiveness of `'codex-api'`:** FAIL on F2 (Blocking), F4, F5, F7 (Major), F8, F10, F11 (Minor).
7. **D19 Claude protection:** PASS (see table below; zero S1–S4 changes, zero Claude behavior changes).
8. **Renderer (`libs/frontend/*`):** PASS (with F7 for `lane-stats.adapters.ts` and F12 Nit). Templates/signals clean, copy matches plan, spend-only and non-blocking migration callout present, no logout button, no false ChatGPT sign-in interruption warning, no new UI surfaces.
9. **Code hygiene:** PASS (with F12 Nit). Zero `any`, zero `TODO`/`FIXME`, zero `.skip`/`xit`/`xdescribe`, zero `/home/<account>` paths in diff.

---

## D19 Claude-Path Audit

**S1–S4 protected files:** Zero diff confirmed on `provider-account-rpc.handlers.ts`, `accounts-tab.component.ts`, `connection-kind.ts`, and ambient Claude row helpers.

Every changed file in the diff that also serves Claude paths (all verified to preserve identical Claude behavior):

| Changed File | Shared Role with Claude | Verified Claude Impact |
| --- | --- | --- |
| `libs/shared/src/lib/types/agent-process.types.ts` | `SYSTEM_CLI_TYPES` tuple | None — `'codex-api'` appended after `'claude'`; `'claude'` position and type unchanged. |
| `libs/shared/src/lib/utils/lane-family.ts` | `laneFamilyOf()` | None — only maps `'codex-api' -> 'codex'`; `'claude'` unchanged. |
| `libs/shared/src/lib/providers/native-session-restore.ts` | `resolveNativeSessionProvider()` | None — early-returns unchanged for non-Codex/non-Gemini providers; `input.cli` rejects non-Codex only when supplied. |
| `libs/shared/src/lib/types/rpc/rpc-auth.types.ts` | Shared auth RPC types | None — edits restricted to Codex key types/fields. |
| `libs/backend/auth-providers/src/lib/auth/native-api-key-access.ts` | Native API key access | None — `'codex-api'` methods/overloads only; Claude does not use native API key slots here. |
| `libs/backend/agent-sdk/src/lib/session-metadata-store.ts` | Session metadata persistence | None — 1-line addition of optional `apiTransport` inside `codexThreadRecordSchema` only. |
| `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/cli-adapter.interface.ts` | CLI adapter interfaces | None — optional `createApi?()` added to `CodexAdapterFactory` only. |
| `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-detection.service.ts` | System CLI adapter registry | None — `'codex-api'` registered after `'claude'`, preserving auto-detect order and Claude registration. |
| `libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-mcp-token-rule.ts` | `LANE_MCP_TOKEN_RULE` map | None — `'codex-api': 'privileged'` added; `claude: 'sdk-assembly'` unchanged. |
| `libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-spawn-policy.ts` | Policy/effort translation | None — `'codex-api'` cases added beside `'codex'` only. |
| `libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-spawn-environment.service.ts` | Lane model/effort/policy env | None — `'codex-api'` entries and `adapter.name === 'codex-api'` branch only. |
| `libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.ts` | Shared lane process manager | None — all added logic gated on `isCodexLane(cli)`, `isCodexApiRun(info)`, or `info.cli === 'codex-api'`. |
| `libs/backend/cli-agent-runtime/src/lib/cli-agents/messaging/agent-lane-resume.service.ts` | Shared lane resume service | None — all added checks gated on `isCodexLane(...)`. |
| `libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-limit-lookup.service.ts` | Shared limit lookup | None — `row.cli === 'codex-api'` added inside Codex branch only. |
| `libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-owner.resolver.ts` | Shared lane owner resolver | None — `case 'codex-api':` and `codexApiSpendOwnerKey()` only. |
| `libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.ts` | Plan-limit owner discovery | None — only updates `'codex-api'` source trigger. |
| `libs/backend/rpc-handlers/src/lib/chat/session/chat-session.service.ts` | Chat session RPC service | None — change is strictly inside `codexFailure()` for `CodexChatAdapterError`. |
| `libs/backend/rpc-handlers/src/lib/handlers/auth-rpc.handlers.ts`, `auth-rpc.schema.ts`, `auth/api-key-methods.ts`, `auth/auth-status-cache.ts`, `connection-check.ts` | Shared auth RPC & connection checks | None — every changed branch is scoped to `'codex'` / `'codex-api'` / `'openai-codex'`; Anthropic/Claude paths unchanged. |
| `libs/backend/rpc-handlers/src/lib/services/cli-model-list.service.ts` | Shared CLI model list | None — adds `'codex-api'` entry to `CliModels` only. |
| `libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.account-binding.spec.ts` | Shared/Claude account-binding spec | None — only updated `SYSTEM_CLI_TYPES` tuple-tail expectations and added `'codex-api'` to non-Claude legacy matrix; all Claude assertions unchanged. |
| `libs/frontend/chat-ui/src/lib/atoms/agent-avatar/agent-marks.ts`, `libs/frontend/chat/src/lib/services/session-stats/session-stats-source.ts`, `libs/frontend/tasks-ui/src/lib/services/task-agent-discovery.service.ts` | Shared CLI display/mark maps | None — `'codex-api'` map entries only. |
| `libs/frontend/chat/src/lib/settings/ptah-ai/cli-matrix-rows.ts`, `cli-orchestration-matrix.component.ts`, `cli-permission-notes.ts`, `lanes-table-detail.component.html` | Agents/CLIs settings matrix | None — `'codex-api'` row metadata, install guide, permission note, and Codex edit-button condition only. |
| `libs/frontend/core/src/lib/services/providers-settings-state.service.ts`, `libs/frontend/chat/src/lib/settings/providers/connection-usage.ts`, `provider-connection-card.state.ts`, `providers-settings.component.ts` | Shared providers settings state/cards | None — changes scoped to `codex-api` / `isCodexConnectionId` / `resolveCodexApiCardState`; Claude cards, usage, and tabs unchanged. |

---

## What Was Not Checked

- **Full test / typecheck / lint / template-typecheck execution:** Per read-only review scope, only the targeted regression spec `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/agent-spawn-accounts.spec.ts` was executed (confirming F2). Full project `jest`, `tsc --noEmit`, `eslint`, and `typecheck-templates` across all 122 changed files were not re-run (lane reports L1–L11b were read as context).
- **Real Codex CLI binary execution:** `codex-env-key.runtime.spec.ts` was reviewed statically; the real Codex 0.177.3 binary was not invoked during this review.
- **Live Electron UI / visual verification:** No app build, isolated Electron run, or dark/light screenshot diff was performed.
- **Windows host execution:** Windows-specific process spawning (`probeApiGuards` env/main-thread behavior in F6) and path normalization were reviewed statically on Linux only.
- **Production app & real credentials:** Neither production ports (`47811`/`47812`, MCP `51820`) nor `~/.codex` / real keyrings were touched.
