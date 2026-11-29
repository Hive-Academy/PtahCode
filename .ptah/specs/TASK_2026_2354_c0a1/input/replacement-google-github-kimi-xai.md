# Official Replacement & Remediation Analysis: Google, GitHub Copilot, Kimi/Moonshot, xAI Grok

**Repository**: `D:\projects\PtahCode\.claude-worktrees\provider-internal-apis`  
**Source Audit**: [google-github-cursor-kimi-xai.md](file:///D:/projects/PtahCode/.claude-worktrees/provider-internal-apis/.ptah/specs/TASK_2026_2337_6d89/audit/google-github-cursor-kimi-xai.md)  
**Scope**: Remediation and official-surface replacement analysis for **Findings 1–11** across **Google (Antigravity / Cloud Code Assist)**, **GitHub Copilot**, **Kimi Code / Moonshot**, and **xAI Grok** (Cursor and `@cursor/sdk` / `@agentclientprotocol/sdk` imports were clean in the source audit).  
**Tooling note**: `ptah_web_search` failed (`missing-api-key` for Tavily), so native `search_web` was used for external verification. `ptah_grep` was not exposed in this lane's tool list, so deterministic Node.js scans + `read_file` were used for codebase tracing.

---

## Summary table

| # | Internal Call | Why / Feature | Official Replacement | Gap | Recommendation | Effort |
|---|---------------|---------------|----------------------|-----|----------------|--------|
| 1 | `POST (daily-)cloudcode-pa.googleapis.com/v1internal:{retrieveUserQuotaSummary,fetchAvailableModels}` + `acp_token.json` OAuth exchange | Stage 1 of Antigravity plan-limit display (`provider:getPlanLimits`) & lane AT-LIMIT gating (`LaneLimitLookupService`, `ptah_agent_list`, `LaneDeliveryLimitGate`) | **None** for consumer subscription quota buckets. Official surfaces are ACP per-turn usage (`PromptResponse.usage` / `session/update` `usage_update`, already wired in `acp-session-runtime.ts`) + reactive `429` ledger evidence (`PlanLimitLedgerService`). Gemini API (`generativelanguage.googleapis.com`) exposes only 429 error metadata and Cloud Console UI, not a consumer quota REST API. | Loses proactive remaining-quota % bars and reset countdowns before hitting 429 on Antigravity accounts; AT-LIMIT gating becomes reactive (on 429/rate-limit stop) instead of proactive. | **REMOVE** | **S** |
| 2 | Local Antigravity IDE Language Server `POST http(s)://127.0.0.1:<port>/exa.language_server_pb.LanguageServerService/GetUserStatus` + OS process/CSRF scraping + `rejectUnauthorized: false` | Stage 2 of Antigravity plan-limit display & `observeAntigravityAccount()` email fingerprinting | **None** — internal Codeium/Exafunction Connect RPC with no public contract. Same ACP per-turn usage + reactive ledger fallback as Finding #1. | Loses IDE-local fallback quota % and observed IDE account email fingerprinting (falls back to CLI store owner key). | **REMOVE** | **S** |
| 3 | `GET api.github.com/copilot_internal/v2/token` + hardcoded first-party OAuth `client_id: Iv1.b507a08c87ecfe98` device-code flow | Sign-in (`auth:copilotLogin`/`Logout`/`Status`), auth status probe (`auth:getAuthStatus`), and bearer minting for Copilot main-chat proxy & `/models` | **No compliant direct token-exchange API exists.** Registering Ptah's own GitHub OAuth App only grants standard GitHub REST APIs (`api.github.com/user`, org admin `/orgs/{org}/copilot/billing`), **never** Copilot inference tokens. Compliant Copilot execution uses **`copilot --acp`** (official `@github/copilot` CLI ACP mode) or `@github/copilot-sdk`, where the CLI owns auth. | Custom OAuth app cannot mint `api.githubcopilot.com` bearer tokens; no REST `/user/copilot` endpoint exists for individual users. | **REMOVE** (immediate) / **REPLACE** via `copilot --acp` provider-session chat | **M** (remove) / **L** (ACP chat) |
| 4 | `POST api.githubcopilot.com/chat/completions`, `GET api.githubcopilot.com/models` + spoofed `Copilot-Integration-Id: vscode-chat`, `Editor-Version`, `x-initiator: user` | Copilot as an inference provider for the Claude Agent SDK main chat (`CopilotTranslationProxy`) + Copilot model picker (`provider:listModels`, `agent:listCliModels`) | **No compliant path exists to proxy Claude Agent SDK inference through a Copilot subscription.** Compliant Copilot chat & model catalog: **`copilot --acp`** (`acp-runtime` reads `models.availableModels` from `session/new`) for Electron/CLI, and VS Code's documented `vscode.lm.selectChatModels({ vendor: 'copilot' })` strictly inside the VS Code host for model discovery. | Cannot run Claude Agent SDK (Claude Code system prompt/tools/subagents) on top of Copilot subscription billing; Copilot runs as its own ACP agent (`copilot --acp`) or existing `CopilotSdkAdapter` CLI lane (`copilot -p --output-format json`). | **REMOVE** proxy & direct REST / **REPLACE-PARTIAL** with `copilot --acp` (keep `vscode.lm` in VS Code host) | **M** (remove) / **L** (ACP chat) |
| 5 | Reading & writing `~/.config/github-copilot/hosts.json` and `apps.json` (plus calling `api.github.com/user` with stolen token in `CliPlatformAuth`) | Silent Copilot auth restore in Electron/CLI, device-code token persistence, and GitHub username display in CLI/TUI (`auth:getAuthStatus`) | **None** for reading/mutating vendor credential files. For `copilot` CLI lanes / `copilot --acp`, the `copilot` binary manages its own credentials. For GitHub username in Ptah, use `IAuthSecretsService` with Ptah's own GitHub OAuth App (or return `undefined`, as `ElectronPlatformAuth` already does). | Loses silent credential piggybacking from VS Code/Neovim/JetBrains Copilot extensions and GitHub username display in CLI TUI unless user signs into a Ptah-owned OAuth app. | **REMOVE** | **S** |
| 6 | `POST {oauth_host}/api/oauth/token` with hardcoded Kimi CLI `client_id: 17e5f671-...`, spoofed `X-Msh-Platform: kimi_cli`, reading/rotating `~/.kimi-code/credentials/*`, proxying CLI OAuth tokens to `/coding/v1/messages` & `/models` | Kimi Code as Claude Agent SDK main-chat & Ptah-CLI lane provider (`KimiCodeTranslationProxy`), in-app `auth:kimiCodeLogin`, auth probe (`auth:getAuthStatus`), and model picker (`provider:listModels`) | **YES — TWO fully compliant paths exist:** (1) **API-key path**: Moonshot officially documents Anthropic Messages compatibility for Claude Code (`https://api.moonshot.ai/anthropic` or `https://api.kimi.ai/coding/` with user's API key from `platform.kimi.ai` / `platform.moonshot.ai`, plus `GET /v1/models` with `x-api-key` and `redirect: 'error'`) — eliminates the proxy completely. (2) **Subscription path**: Official **`kimi acp`** (`kimi acp --login` / `kimi login` managed inside Kimi CLI) via `acp-runtime`. | API-key path requires a user API key (cannot reuse `kimi login` subscription OAuth tokens inside Claude Agent SDK); `kimi acp` uses Kimi CLI's agent loop rather than Claude Agent SDK's loop. | **REPLACE** (API-key direct path immediately; add `kimi acp` profile for subscription users) | **M** (API-key) / **L** (+ `kimi acp`) |
| 7 | `GET cli-chat-proxy.grok.com/v1/billing?format=credits` + reading `~/.grok/auth.json` (hardcoded OIDC UUID `b1a00492-...`) | Grok plan-limit display (`provider:getPlanLimits`), lane AT-LIMIT gating (`LaneLimitLookupService`), and Grok sign-in readiness (`GrokCliAdapter.ensureTokensFresh`) | **No official API for consumer `grok login` credit %.** Official xAI billing API is `GET https://management-api.x.ai/v1/billing/teams/{team_id}/prepaid/balance` (requires explicit xAI **Management Key** + `team_id`, prepaid/API billing only). For Grok sign-in readiness, rely on ACP `-32000` auth-required (already handled in `grok-acp-profile.ts:156-160`) or `GROK_CODE_XAI_API_KEY` env var. | Loses proactive Grok consumer subscription credit-% bar and pre-spawn offline sign-in detection; AT-LIMIT gating falls back to reactive ACP `-32003` rate-limit ledger evidence. | **REMOVE** (optionally **REPLACE-PARTIAL** prepaid balance via Management API for API-key teams) | **S** |
| 8 | `GET https://api.kimi.ai/coding/v1/usages` (currently mislabeled `provider-api`) | Kimi Code 5h / 7d / monthly quota bars (`provider:getPlanLimits`) and Ptah-CLI `kimi-code` lane AT-LIMIT gating | **No documented public API for Kimi Code 5h/7d subscription quota windows.** Official Moonshot Developer API has `GET https://api.moonshot.ai/v1/users/me/balance` (API-key cash/voucher balance only). | Loses 5h/7d/monthly Kimi Code subscription percentage bars; AT-LIMIT gating relies on reactive HTTP 429 ledger evidence. | **REMOVE** (and optionally **REPLACE-PARTIAL** with `/v1/users/me/balance` for Moonshot API keys; if kept at all, must be **OPT-IN** default-off + API-key-only + relabeled `provider-unofficial`) | **S** |
| 9 | OS keyring probe `gemini:antigravity` (`cmdkey`/`security`), reading `~/.gemini/google_accounts.json`, and mutating `~/.gemini/antigravity-cli/settings.json` (`trustedWorkspaces`) | Antigravity sign-in readiness (`auth:getAuthStatus` / `AntigravityCliAdapter.ensureTokensFresh`), multi-account owner fingerprinting, and suppressing `agy` folder-trust prompt on headless lanes | `agy acp` officially supports **`--add-dir <workingDirectory>`** (already passed in `antigravity-acp-profile.ts:270-272`) and surfaces ACP `auth-required` errors when signed out. No public keyring/account-file API exists. | Loses pre-spawn offline sign-in badge on Windows/macOS (already optimistic `true` on Linux) and per-email owner key separation (falls back to directory store owner); if an `agy` build still requires interactive workspace trust despite `--add-dir`, user must trust once in terminal. | **REMOVE** | **S** |
| 10 | Spawning `agy -p /usage --output-format json` (undocumented JSON/TSV parser); ACP `_meta.antigravity.systemPrompt.append` & unadvertised `mcpServers` attachment | Stage 3 Antigravity quota fallback (`provider:getPlanLimits` / AT-LIMIT); Antigravity ACP chat system prompt & Ptah MCP tool access | For `/usage`: **None** — ACP has no account-quota RPC (`acp-session-runtime.ts` already reads standard per-turn `PromptResponse.usage` + `usage_update`). For ACP `mcpServers` & `_meta`: **`mcpServers` on `session/new` and capability-gated `_meta` are part of the official ACP spec** (`agentclientprotocol.com`); fallback to `acpInstructionsPrefix` already exists in `acp-session-runtime.ts:352-354,1683-1685`. | Removing `agy -p /usage` removes the last proactive Antigravity quota meter (reactive 429 + per-turn token usage remain). Keeping capability-gated `_meta` + standard ACP `mcpServers` retains full Antigravity chat/lane functionality with zero credential risk. | **REMOVE** `agy -p /usage` (or **OPT-IN** default-off); **KEEP / REPLACE-PARTIAL** standard ACP `mcpServers` & capability-gated `_meta` | **S** |
| 11 | Reading `~/.grok/sessions/<cwd>/<id>/updates.jsonl`, ACP `_x.ai/session_notification` (`response_completed`) & `_x.ai/mcp/servers_updated`, `grok agent --no-leader stdio`, `grok usage <sessionId>` | Historical Grok Usage Dashboard (`analytics:spendSummary`), live mid-turn per-call token ticks on Grok lanes, and per-session `localUsage` card in `provider:getPlanLimits` | Standard ACP **`grok agent stdio`** (`docs.x.ai`) + standard ACP `PromptResponse.usage` & `session/update` `usage_update` (already parsed by `acp-session-runtime.ts:658-676,1703-1750`) recorded into Ptah's own SQLite `SessionStatsRepository` / `SessionUsageSink`. | Loses historical analytics for external Grok CLI sessions run *outside* Ptah (same as `CliSessionSource('antigravity')`); loses mid-turn per-call token ticks until Grok CLI emits standard ACP `usage_update` mid-turn; verify `--no-leader` necessity vs process leak. | **REPLACE-PARTIAL** (record Ptah-managed Grok ACP turns in Ptah's own ledger; remove `updates.jsonl`, `grok usage`, and `_x.ai` usage parser) | **M** |

---

## How `libs/backend/acp-runtime` Already Exposes Official ACP Usage

Before evaluating each finding, note what Ptah's ACP runtime (`libs/backend/acp-runtime`) **already implements** using standard Agent Client Protocol messages (per `@agentclientprotocol/sdk` and https://agentclientprotocol.com):

1. **Standard `session/update` (`sessionUpdate: 'usage_update'`)**: `libs/backend/acp-runtime/src/lib/acp-session-helpers.ts:62-73` (`acpUsageUpdateSchema`) and `libs/backend/acp-runtime/src/lib/acp-session-runtime.ts:657-676` capture standard ACP `used` (current context tokens), `size` (context window size), and optional `_meta.usage`.
2. **Standard `PromptResponse.usage` (ACP `Usage`)**: `libs/backend/acp-runtime/src/lib/acp-session-helpers.ts:30-60` (`readAcpStandardUsage`) and `libs/backend/acp-runtime/src/lib/acp-session-runtime.ts:1703-1750` parse standard `inputTokens`, `outputTokens`, `cachedReadTokens`, `cachedWriteTokens`, combine them with `latestUpdateUsed`/`latestUpdateSize`, and emit `ProviderSessionEvent` `{ type: 'usage', ... }` and `{ type: 'terminal', usage: ... }`.
3. **Key architectural gap across ALL ACP vendors**: The ACP specification defines **per-turn / per-session token and cost accounting** (`usage_update`, `PromptResponse.usage`), NOT **account-level subscription plan quota buckets** (e.g., "73% of 5-hour window used, resets at 18:00 UTC"). Therefore, ACP replaces per-session usage/analytics (Findings #10/#11) cleanly, while proactive subscription quota meters (Findings #1, #2, #7, #8, #10 `/usage`) have **no** ACP protocol equivalent today and must fall back to reactive rate-limit evidence in `PlanLimitLedgerService` (`libs/backend/cli-agent-runtime/src/lib/cli-agents/agent-process-manager.service.ts:4550-4552`).

---

## Details

### Finding 1 — Google Cloud Code Assist `v1internal` OAuth Quota Reader (`antigravity-oauth-plan-usage.reader.ts`)

#### 1. WHY (Consumer Trace & What Breaks)
- **Call chain**:
  1. `readAntigravityOAuthQuota` (`libs/backend/auth-providers/src/lib/quota/readers/antigravity-oauth-plan-usage.reader.ts:91-94,132-199`) is invoked as **Stage 1 (`antigravity-oauth`)** of the 3-stage quota chain in `createAntigravityPlanUsageReader` (`libs/backend/auth-providers/src/lib/quota/readers/antigravity-plan-usage.reader.ts:91,110-125`).
  2. Registered as `this.readers['antigravity']` in `PlanUsageService` (`libs/backend/auth-providers/src/lib/quota/plan-usage.service.ts:265`).
  3. Consumed by two primary backend paths:
     - **Plan Limits UI (`provider:getPlanLimits` & `planLimits:changed` push)**: `PlanLimitOwnerDiscoveryService` (`libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.ts:488-489,505-507`) → `PlanLimitsSnapshotService` (`libs/backend/rpc-handlers/src/lib/services/plan-limits-snapshot.service.ts:10,48,257`) → `ProviderRpcHandlers` (`libs/backend/rpc-handlers/src/lib/handlers/provider-rpc.handlers.ts:287-295`, RPC `provider:getPlanLimits`) and `PlanLimitsBroadcaster` (`libs/backend/rpc-handlers/src/lib/handlers/plan-limits-broadcaster.ts:35,85-95`) → Frontend `PlanLimitsStore` (`libs/frontend/core/src/lib/services/plan-limits.store.ts:212`) → UI surfaces:
       - Chat view inspector & session stats (`libs/frontend/chat/src/lib/components/templates/chat-view.component.ts:1194-1196`, `libs/frontend/chat-ui/src/lib/molecules/session/inspector-stats/inspector-limits-lanes.component.ts:13-15`, `libs/frontend/chat-ui/src/lib/molecules/session/session-stats-summary.component.html:422-441`).
       - Welcome/usage vitals (`libs/frontend/chat/src/lib/services/vitals/chat-vitals.store.ts:46`, `welcome-vitals.store.ts:47`, `usage-vitals.view.ts:86`).
       - Usage Dashboard provider account cards (`apps/ptah-electron-e2e/src/design-preview/usage-dashboard.shot.ts:78`, `libs/frontend/dashboard/src/lib/components/provider-account-card/`).
     - **Lane AT-LIMIT gating & MCP `ptah_agent_list` Limit column**: `LaneLimitLookupService.readLane` (`libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-limit-lookup.service.ts:237-240`) →
       - `LaneDeliveryLimitGate.check` (`libs/backend/cli-agent-runtime/src/lib/cli-agents/messaging/lane-delivery-limit.gate.ts:140`) → blocks cold resumes & queued messages in `AgentMessageCoordinatorService` (`libs/backend/cli-agent-runtime/src/lib/cli-agents/messaging/agent-message-coordinator.service.ts:262-263,724-725`) and `AgentMessageDeliveryScheduler` (`agent-message-delivery.scheduler.ts:294`).
       - `LanePlanLimitsRpcHandlers` (`libs/backend/rpc-handlers/src/lib/handlers/lane-plan-limits-rpc.handlers.ts:68-70,229-246`, RPC `agent:getLanePlanLimits` → `ptah-ui` lane limits cards `libs/frontend/chat-ui/src/lib/organisms/ptah-ui/sources/ptah-ui-lane-limits.source.ts:173`).
       - MCP `ptah_agent_list` Limit column & AT-LIMIT reporting (`libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/agent-limit.formatter.ts:178-220`, `mcp-response-formatter.ts:1816`, `ptah-api-builder.service.ts:581`).
       - Review lane selection (`apps/ptah-electron/src/services/review/review-lane-gateway.ts:94` → `libs/frontend/review-runs-ui/src/lib/components/review-lanes/review-lane-options.ts:190`).
- **What breaks if removed**: Antigravity quota bars no longer query Google's internal `v1internal` endpoint using `acp_token.json`. If Stages 2 and 3 are also removed (Findings #2 and #10), `PlanUsageService` returns `no-usage-source` for Antigravity, so Antigravity shows no proactive quota percentage bars; AT-LIMIT gating falls back gracefully to reactive `429`/rate-limit evidence recorded by `AgentProcessManager` in `PlanLimitLedgerService` (`agent-process-manager.service.ts:4240-4256,4550-4552`), matching how Cursor and Copilot CLI already operate (`limitReader: { state: 'no-reliable-source' }`).

#### 2. OFFICIAL REPLACEMENT
- **Checked surfaces**:
  - **Gemini API public quota docs** (https://ai.google.dev/gemini-api/docs/rate-limits): Documents RPM/TPM/RPD/spend-based limits on `generativelanguage.googleapis.com` and `429 RESOURCE_EXHAUSTED` payloads with `google.rpc.ErrorInfo`, plus manual viewing in Google AI Studio / Cloud Console. **Does NOT expose a public REST endpoint to read consumer Google Account / AI Pro / Ultra / Antigravity plan quota buckets.**
  - **Gemini CLI / Antigravity CLI ACP** (https://geminicli.com/docs/ and https://agentclientprotocol.com): `agy acp` emits standard ACP per-turn `PromptResponse.usage` and `usage_update` (which `libs/backend/acp-runtime/src/lib/acp-session-helpers.ts:25-60` and `acp-session-runtime.ts:658-676,1707-1750` already consume), but **has no native ACP method for subscription quota buckets or reset timers**.
- **Gap**: No official Google API returns remaining Antigravity subscription quota fractions or reset times. Accepting `no-usage-source` + reactive rate-limit ledger evidence is the only ToS-compliant design.

#### 3. RECOMMENDATION
- **Recommendation**: **REMOVE** (Effort: **S**).
- **Files to change**:
  - Delete `libs/backend/auth-providers/src/lib/quota/readers/antigravity-oauth-plan-usage.reader.ts` (and its spec).
  - Update `libs/backend/auth-providers/src/lib/quota/readers/antigravity-plan-usage.reader.ts` (remove Stage 1; if Findings #2 and #10 `/usage` are also removed, remove the file and add `'antigravity'` to `NO_USAGE_SOURCE_PROVIDERS` in `libs/backend/auth-providers/src/lib/quota/plan-usage.service.ts:94` and `NO_USAGE_SOURCE_CLIS` in `libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-limit-lookup.service.ts`).
  - Update `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/antigravity-acp-lane.ts` (`limitReader` capability manifest to `no-reliable-source`).

---

### Finding 2 — Antigravity IDE Local Language Server Probe (`antigravity-plan-usage.reader.ts` & `antigravity-ls.provisional.ts`)

#### 1. WHY (Consumer Trace & What Breaks)
- **Call chain**:
  - Identical downstream consumer chain to Finding #1 (`PlanUsageService` → `PlanLimitsSnapshotService` → `provider:getPlanLimits` UI + `LaneLimitLookupService` → `LaneDeliveryLimitGate` / `ptah_agent_list` / `review-lane-gateway.ts`), wired as **Stage 2 (`antigravity-local`)** in `libs/backend/auth-providers/src/lib/quota/readers/antigravity-plan-usage.reader.ts:126-130,153-377,462-503`.
  - Additionally, `antigravity-plan-usage.reader.ts:90` calls `observeAntigravityAccount(email)` (`libs/backend/auth-providers/src/lib/quota/provider-owner.resolver.ts:280-290`), which updates the module-level `observedAntigravityAccount` used by `ProviderOwnerResolver.ownerForAntigravity()` (`provider-owner.resolver.ts:728-730`) so plan-limit cards separate multiple Google accounts if the user switches accounts in Antigravity IDE.
- **What breaks if removed**: Stops scraping OS process tables (`Win32_Process` / `ps`) for `--csrf_token` and stops making `rejectUnauthorized: false` HTTPS / plaintext HTTP calls to `127.0.0.1:<port>/exa.language_server_pb.LanguageServerService/GetUserStatus`. Antigravity quota cards fall back to `no-usage-source` (if Findings #1 and #10 `/usage` are also removed) and `ownerForAntigravity()` falls back to a stable CLI store owner key.

#### 2. OFFICIAL REPLACEMENT
- **None**. `exa.language_server_pb.LanguageServerService/GetUserStatus` is an internal Codeium/Exafunction Connect RPC explicitly marked `PROVISIONAL` (`antigravity-ls.provisional.ts`). No official local IPC/HTTP API exists to query Antigravity IDE's internal language server, and scraping another process's CSRF token while disabling TLS validation is an active local security hazard (port-hijack CSRF exfiltration).
- **Gap**: Same as Finding #1 — no proactive local quota % or IDE account email discovery.

#### 3. RECOMMENDATION
- **Recommendation**: **REMOVE** (Effort: **S**).
- **Files to change**:
  - Delete `libs/backend/auth-providers/src/lib/quota/readers/antigravity-ls.provisional.ts` and `libs/backend/auth-providers/src/lib/quota/readers/antigravity-plan-usage.reader.ts` (and specs).
  - Remove `observeAntigravityAccount` / `observedAntigravityAccount` from `libs/backend/auth-providers/src/lib/quota/provider-owner.resolver.ts:280-290,728-730`.
  - Update `libs/backend/auth-providers/src/lib/quota/plan-usage.service.ts:74,101,265` to remove the Antigravity reader and mark `'antigravity'` as `no-usage-source`.

---

### Finding 3 — GitHub Copilot Internal Token Exchange (`copilot_internal/v2/token`) & Hardcoded First-Party Client ID (`Iv1.b507a08c87ecfe98`)

#### 1. WHY (Consumer Trace & What Breaks)
- **Call chain**:
  - **Interactive Login / Logout / Status RPCs**:
    - `CopilotAuthService` (`libs/backend/auth-providers/src/lib/providers/copilot/copilot-auth.service.ts:64-65,73,403-459,720-804`) + `copilot-device-code-auth.ts:24-27,87-201` (and VS Code subclass `VscodeCopilotAuthService` in `vscode-copilot-auth.service.ts:29-175`).
    - Registered in `InteractiveLoginMethods` (`libs/backend/rpc-handlers/src/lib/handlers/auth/interactive-login-methods.ts:57-140`, RPCs `auth:copilotLogin`, `auth:copilotLogout`, `auth:copilotStatus` via `auth-rpc.handlers.ts:88-90`).
    - Called by frontend `AuthStateService.copilotLogin()` (`libs/frontend/core/src/lib/services/auth-state.service.ts:1166-1176`) and `ProvidersConnectionSetupService` (`libs/frontend/core/src/lib/services/providers-connection-setup.service.ts:356,940`), surfaced in Settings → Providers drawer (`libs/frontend/chat/src/lib/settings/providers/connection-drawer/credentials-tab.component.ts:475`) and Add CLI Instance modal (`add-cli-instance-modal.component.ts:53`).
  - **Auth Status & Connection Check Probes**:
    - `AuthStatusProbes.probeCopilot()` (`libs/backend/rpc-handlers/src/lib/handlers/auth/auth-status-probes.ts:177-206`) → RPC `auth:getAuthStatus` → `AuthStateService._copilotAuthenticated` (`libs/frontend/core/src/lib/services/auth-state.service.ts:583`).
    - `connection-check.ts:77,103` → RPC `auth:checkConnection`.
  - **Main-Chat & Subagent Inference Bearer Token**:
    - `OAuthProxyStrategy.configure()` (`libs/backend/auth-providers/src/lib/auth/strategies/oauth-proxy.strategy.ts:52-55,133`), `ProviderAuthResolver.assertProxyAuthenticated()` (`libs/backend/auth-providers/src/lib/auth/provider-auth-resolver.ts:324-335`), `ProviderProxyPool` (`provider-proxy-pool.ts:498-504`), `WorkspaceProviderProfileResolver` (`workspace-provider-profile-resolver.ts:763-775`), `CuratorProxyManager` (`curator-proxy-manager.ts:47`) → mints the short-lived bearer token consumed by `CopilotTranslationProxy` (Finding #4) and `CopilotAuthService.listModels()` (Finding #4).
- **What breaks if removed**: The `github-copilot` provider entry (`libs/shared/src/lib/providers/entries/copilot-provider-entry.ts:39-53`) can no longer authenticate via Ptah's device-code flow or mint `api.githubcopilot.com` bearer tokens. **Note**: Copilot CLI lanes (`CopilotSdkAdapter`, `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/copilot-sdk.adapter.ts`) do **NOT** use `CopilotAuthService` at all — they invoke the official `@github/copilot` binary, which handles its own auth and keeps working unaffected!

#### 2. OFFICIAL REPLACEMENT
- **Can Ptah register its own official GitHub OAuth App to replace `Iv1.b507a08c87ecfe98`?**
  - **NO for Copilot inference.** Registering a Ptah-owned GitHub OAuth App or GitHub App (https://docs.github.com/en/apps/oauth-apps) only grants access to documented public GitHub REST/GraphQL APIs (e.g., `GET https://api.github.com/user`, org admin `GET https://api.github.com/orgs/{org}/copilot/billing` per https://docs.github.com/en/rest/copilot/copilot-user-management). GitHub **does not authorize third-party OAuth Apps** to call `api.github.com/copilot_internal/v2/token` or `api.githubcopilot.com/chat/completions` — those endpoints are gated to GitHub's first-party Copilot client IDs.
  - Furthermore, GitHub REST API has **no `/user/copilot` or `/user/copilot/billing` endpoint** for individual subscribers (only organization/enterprise billing endpoints `/orgs/{org}/copilot/billing` and `/orgs/{org}/settings/billing/usage` requiring org-owner `manage_billing:copilot` scope).
- **What IS the official replacement for Copilot authentication & execution?**
  - **Official GitHub Copilot CLI ACP mode (`copilot --acp`)** (https://docs.github.com/en/copilot/how-tos/use-copilot-agents/use-copilot-cli and GitHub ACP docs): Launching `copilot --acp` (defaults to stdio JSON-RPC, officially compatible with `@agentclientprotocol/sdk`!) delegates all authentication (`copilot login`, GitHub CLI/token auth, or official BYOK via `COPILOT_PROVIDER_*`) to the first-party `@github/copilot` binary itself.
  - **Official `@github/copilot-sdk`** (https://github.com/github/copilot-sdk): Programmatic SDK wrapping the Copilot CLI engine with `CopilotClient`, `useLoggedInUser`, MCP bridging, and permission hooks (note: Ptah's `copilot-sdk.adapter.ts:5-13` documented an upstream ESM `vscode-jsonrpc/node` import bug in `@github/copilot-sdk`; running `copilot --acp` directly via `libs/backend/acp-runtime` avoids that packaging bug entirely while using the exact same official CLI!).
- **Gap**: Ptah cannot exchange a GitHub token for a raw Copilot bearer token directly. Copilot auth moves inside the `copilot` CLI binary (identical to how `agy acp`, `codex`, and `grok` work in Ptah today).

#### 3. RECOMMENDATION
- **Recommendation**: **REMOVE** `copilot_internal/v2/token`, hardcoded `Iv1.b507a08c87ecfe98`, `provider.github-copilot.{tokenExchangeUrl,apiEndpoint,clientId}` settings, and `CopilotAuthService` / `VscodeCopilotAuthService` / `copilot-device-code-auth.ts` immediately (Effort: **M**). To preserve Copilot as a first-class main-chat provider in Electron, **REPLACE** it with a compliant **`copilot --acp` Provider Session profile** in `libs/backend/acp-runtime` + `apps/ptah-electron/src/di/provider-session-composition.ts` (Effort: **L**).
- **Files to change**:
  - Delete `libs/backend/auth-providers/src/lib/providers/copilot/copilot-auth.service.ts`, `vscode-copilot-auth.service.ts`, `copilot-device-code-auth.ts`, `copilot-provider.types.ts` (and specs).
  - Remove `auth:copilotLogin`, `auth:copilotLogout`, `auth:copilotStatus` from `libs/backend/rpc-handlers/src/lib/handlers/auth/interactive-login-methods.ts`, `auth-rpc.handlers.ts`, `auth-status-probes.ts`, `libs/shared/src/lib/types/rpc/rpc-auth.types.ts`, `rpc.types.ts`, and frontend `auth-state.service.ts` / `providers-connection-setup.service.ts` / `credentials-tab.component.ts`.
  - Remove unvalidated settings keys `provider.github-copilot.{tokenExchangeUrl,apiEndpoint,clientId}` from `libs/backend/platform-core/src/file-settings-keys.ts:183-185` and `libs/backend/agent-sdk/src/lib/types/settings-export.types.ts:99-101`.

---

### Finding 4 — GitHub Copilot Undocumented Inference & Model Endpoints (`api.githubcopilot.com/chat/completions`, `/models`) & Spoofed Headers

#### 1. WHY (Consumer Trace & What Breaks)
- **Call chain**:
  1. **Inference Translation Proxy (Claude Agent SDK main chat & curator)**:
     - `CopilotTranslationProxy` (`libs/backend/auth-providers/src/lib/providers/copilot/copilot-translation-proxy.ts:19,48-58,98-102`) translates Anthropic Messages API requests from the Claude Agent SDK subprocess into OpenAI-style `POST https://api.githubcopilot.com/chat/completions` with spoofed `Copilot-Integration-Id: vscode-chat`, `Editor-Version`, `Openai-Intent: conversation-edits`, and hardcoded `x-initiator: user`.
     - Consumed by `OAuthProxyStrategy` (`libs/backend/auth-providers/src/lib/auth/strategies/oauth-proxy.strategy.ts:55,133`), `ProviderProxyPool` (`provider-proxy-pool.ts:498-504`), `CuratorProxyManager` (`curator-proxy-manager.ts:47`), `sdk-query-options-builder.ts:230`, `session-query-executor.service.ts:155`.
     - Exposed to users as the `"GitHub Copilot"` main-chat provider (`libs/shared/src/lib/providers/entries/copilot-provider-entry.ts:39-53`).
  2. **Dynamic Model Catalog (Provider Model Picker & CLI Lane Model Picker)**:
     - `CopilotAuthService.listModels()` (`libs/backend/auth-providers/src/lib/providers/copilot/copilot-auth.service.ts:632-687`) calls `GET https://api.githubcopilot.com/models` with spoofed headers and parses undocumented `model_picker_enabled` and `capabilities.limits.max_context_window_tokens`.
     - Consumed by `ProviderRpcHandlers.registerCopilotDynamicFetcher()` (`libs/backend/rpc-handlers/src/lib/handlers/provider-rpc.handlers.ts:312-350`) → `provider:listModels` RPC → frontend `ProvidersModelsLoaderService` (`libs/frontend/chat/src/lib/settings/providers/providers-models-loader.service.ts:12`), `MemoryDiagnosticsRpcService` (`libs/frontend/memory-curator-ui/src/lib/services/memory-diagnostics-rpc.service.ts:98`), `SkillSynthesisRpcService` (`libs/frontend/skill-synthesis-ui/src/lib/services/skill-synthesis-rpc.service.ts:119`).
     - Also consumed as fallback #2 in `CliModelListService.loadModels()` (`libs/backend/rpc-handlers/src/lib/services/cli-model-list.service.ts:102-104`) → `AgentRpcHandlers` RPC `agent:listCliModels` (`libs/backend/rpc-handlers/src/lib/handlers/agent-rpc.handlers.ts:1312-1331`) + `LaneModelListingAdapter` (`lane-model-listing.adapter.ts:125`) + `SkillsSynthesisRpcHandlers` (`skills-synthesis-rpc.handlers.ts:1515`) → frontend CLI model picker (`libs/frontend/core/src/lib/services/providers-settings-state.service.ts:433-437`, `cli-model-effort-popover.component.ts:87`, `agent-model-editor.component.ts:12`).
- **What breaks if removed**:
  - Users can no longer run the **Claude Agent SDK** main chat or memory curator backed by a GitHub Copilot subscription via the local translation proxy.
  - In Electron (where `vscode.lm.selectChatModels` returns `[]` via `ElectronModelDiscovery`), the Copilot CLI lane model dropdown (`agent:listCliModels`) becomes empty unless populated via `copilot --acp` (because `CopilotSdkAdapter.listModels()` at `copilot-sdk.adapter.ts:270-272` returns `[]`).

#### 2. OFFICIAL REPLACEMENT & COMPLIANCE VERDICT FOR COPILOT INFERENCE PROXY
- **Explicit Compliance Verdict**: **NO compliant path exists to proxy Claude Agent SDK LLM inference through a user's GitHub Copilot subscription.**
  - GitHub does not offer a public REST `/chat/completions` API billed against a Copilot Individual/Pro/Business/Enterprise subscription for third-party agent runtimes.
  - Spoofing `Copilot-Integration-Id: vscode-chat`, `Editor-Version: vscode/...`, and hardcoding `x-initiator: user` (which directly impacts GitHub's premium-request metering, where agent-initiated turns are metered differently from user-initiated turns) creates severe ToS/account-suspension risk.
  - GitHub's documented "Bring Your Own Key" (BYOK) Copilot feature (https://docs.github.com/en/copilot/how-tos/configure-custom-instructions / Enterprise BYOK docs) works in the **opposite direction** (plugging Anthropic/OpenAI/xAI API keys *into* GitHub Copilot, not exporting Copilot models out to third-party proxies).
- **Compliant replacements for Copilot features**:
  1. **Copilot Main Chat & CLI Lanes (Electron + CLI)**: Migrate to **`copilot --acp`** (official GitHub Copilot CLI ACP server, https://docs.github.com/en/copilot/how-tos/use-copilot-agents/use-copilot-cli) integrated into `libs/backend/acp-runtime` as a `copilotAcpProfile`, and admit `'copilot'` in `apps/ptah-electron/src/di/provider-session-composition.ts` (alongside Antigravity and Codex).
     - `copilot --acp` natively handles multi-turn chat, streaming, tool execution, permissions, MCP servers, and reports available models via standard ACP `session/new` (`models.availableModels` / `configOptions`, already read by `acp-session-helpers.ts:185-200`) — solving **both** compliant Copilot main chat AND Electron model picker discovery!
  2. **Copilot CLI Lanes (already compliant today)**: `CopilotSdkAdapter` (`libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/copilot-sdk.adapter.ts`) already invokes the official `@github/copilot` binary with documented flags (`-p`, `--output-format json`, `--allow-all-tools`, `--resume`, `--model`, `--effort`, `--additional-mcp-config`). Upgrading `CopilotSdkAdapter` to `copilot --acp` also unlocks steering, interrupts, and live model listing (`listModels()`).
  3. **VS Code Extension Host Model Discovery**: Keep `vscode.lm.selectChatModels({ vendor: 'copilot' })` (`IModelDiscovery.getCopilotModels()`), which is VS Code's official documented API (https://code.visualstudio.com/api/extension-guides/ai/language-model) and works strictly inside the VS Code host without `api.githubcopilot.com` REST calls.
- **Gap**: Users cannot pair Claude Code's proprietary agent harness (Claude Agent SDK) with a GitHub Copilot subscription; they instead run GitHub's own Copilot agent natively via `copilot --acp`.

#### 3. RECOMMENDATION
- **Recommendation**: **REMOVE** `CopilotTranslationProxy` and `CopilotAuthService.listModels()` immediately (Effort: **M**); **REPLACE-PARTIAL** Copilot main-chat & Electron CLI model discovery with a **`copilot --acp`** profile in `libs/backend/acp-runtime` (Effort: **L**).
- **Files to change**:
  - Delete `libs/backend/auth-providers/src/lib/providers/copilot/copilot-translation-proxy.ts` and remove `github-copilot` proxy wiring from `provider-proxy-pool.ts:498-504`, `oauth-proxy.strategy.ts:52-55,133`, `provider-auth-resolver.ts:324-335`, `workspace-provider-profile-resolver.ts:763-775`, `curator-proxy-manager.ts:47`, `register-providers.ts:97-103`, `di/register.ts:337`, `libs/shared/src/lib/providers/entries/copilot-provider-entry.ts`.
  - Remove `copilotAuthService.listModels()` fallback from `libs/backend/rpc-handlers/src/lib/handlers/provider-rpc.handlers.ts:343-350` and `libs/backend/rpc-handlers/src/lib/services/cli-model-list.service.ts:103,168`.
  - *(Follow-up replacement, Effort L)* Add `libs/backend/acp-runtime/src/lib/profiles/copilot-acp-profile.ts`, wire it into `CopilotSdkAdapter` and `apps/ptah-electron/src/di/provider-session-composition.ts`.

---

### Finding 5 — Reading & Mutating Shared Vendor Copilot Credential Files (`hosts.json` / `apps.json`)

#### 1. WHY (Consumer Trace & What Breaks)
- **Call chain**:
  - `readCopilotToken`, `readCopilotUsername`, `writeCopilotToken` (`libs/backend/auth-providers/src/lib/providers/copilot/copilot-file-auth.ts:41-193,206-239`) are called by:
    1. `CopilotAuthService` (`copilot-auth.service.ts:377-393,519,873`) for silent restore (`tryRestoreAuth`), token refresh, and writing Ptah's device-code OAuth token back into `~/.config/github-copilot/hosts.json` (without `mode: 0o600`!).
    2. `CliPlatformAuth.getGitHubUsername()` (`libs/backend/cli-engine/src/lib/platform/cli-platform-auth.ts:48-104`), registered as `TOKENS.PLATFORM_AUTH_PROVIDER` in `libs/backend/cli-engine/src/lib/container.ts:956-957`. Consumed by `getGitHubUsername()` (`libs/backend/rpc-handlers/src/lib/handlers/auth/github-username.ts:8-12`) inside `InteractiveLoginMethods` (`interactive-login-methods.ts:81`) and `AuthStatusProbes.runCopilotProbe()` (`auth-status-probes.ts:195`) to display the GitHub username in the CLI/TUI. (Note: Electron already stubs this to return `undefined` in `apps/ptah-electron/src/services/platform/electron-platform-auth.ts:13-15`.)
- **What breaks if removed**: Ptah stops silently reading GitHub OAuth tokens belonging to Neovim/VS Code/JetBrains/Copilot CLI and stops overwriting `hosts.json`. Once Findings #3 and #4 are removed, nothing needs `hosts.json` or `apps.json` at all.

#### 2. OFFICIAL REPLACEMENT
- **None** — vendor credential files are private implementation details.
- For Copilot execution, `copilot --acp` / `copilot -p` reads its own credential store inside the vendor binary.
- If Ptah ever needs a GitHub username for a legitimate Ptah feature (e.g., GitHub PR integration), register Ptah's own GitHub OAuth App and store tokens in Ptah's encrypted `IAuthSecretsService` (never in `~/.config/github-copilot/hosts.json`). For `CliPlatformAuth`, return `undefined` just as `ElectronPlatformAuth` already does.
- **Gap**: None once Findings #3 and #4 are removed.

#### 3. RECOMMENDATION
- **Recommendation**: **REMOVE** (Effort: **S**).
- **Files to change**:
  - Delete `libs/backend/auth-providers/src/lib/providers/copilot/copilot-file-auth.ts` (and spec).
  - Simplify `libs/backend/cli-engine/src/lib/platform/cli-platform-auth.ts` to return `undefined` (matching `ElectronPlatformAuth`) and remove `readCopilotToken`/`readCopilotUsername` imports and the `api.github.com/user` call using stolen tokens.

---

### Finding 6 — Kimi Code CLI OAuth Token Reuse, Hardcoded CLI `client_id`, `X-Msh-Platform: kimi_cli` Spoofing & OAuth Proxy

#### 1. WHY (Consumer Trace & What Breaks)
- **Call chain**:
  - **OAuth token reading, refreshing & writing back to `~/.kimi-code/credentials/<name>.json`**:
    - `KimiCodeOAuthRefresher` (`libs/backend/auth-providers/src/lib/providers/kimi-code/kimi-code-oauth-refresher.ts:29-34,71-135,176-187`) + `KimiCodeCredentialStore` (`kimi-code-credential-store.ts:141-293`) + `kimi-code-config.reader.ts:27,43-77` → orchestrated by `KimiCodeAuthService` (`kimi-code-auth.service.ts:124-144,249-442`).
  - **Inference Relay (Claude Agent SDK main chat, curator, & key-less Ptah-CLI `kimi-code` lanes)**:
    - `KimiCodeTranslationProxy` (`libs/backend/auth-providers/src/lib/providers/kimi-code/kimi-code-translation-proxy.ts:50-68,140-154`) injects the CLI OAuth `access_token` (or fallback API key) into `POST https://api.kimi.ai/coding/v1/messages`.
    - Consumed by `OAuthProxyStrategy.configureKimiCode()` (`libs/backend/auth-providers/src/lib/auth/strategies/oauth-proxy.strategy.ts:154-222`), `ProviderProxyPool` (`provider-proxy-pool.ts:505-517`), `ProviderAuthResolver` (`provider-auth-resolver.ts:336-343`), `WorkspaceProviderProfileResolver` (`workspace-provider-profile-resolver.ts:783-790`), `CuratorProxyManager` (`curator-proxy-manager.ts:59-60`), and `PtahCliRegistry.createKimiConnectionProxy()` (`libs/backend/cli-agent-runtime/src/lib/ptah-cli/ptah-cli-registry.ts:303-320,1573-1588`).
  - **Model Picker (`provider:listModels`)**:
    - `ProviderRpcHandlers.registerKimiCodeDynamicFetcher()` (`libs/backend/rpc-handlers/src/lib/handlers/provider-rpc.handlers.ts:572-645`) sends OAuth `access_token` (or API key) to `GET ${baseUrl}/v1/models` (without `redirect: 'error'`).
  - **In-App Login & Auth Status UI**:
    - `KimiCodeLoginService` (`kimi-code-login.service.ts`) → `KimiCodeLoginMethods` (`libs/backend/rpc-handlers/src/lib/handlers/auth/kimi-code-login-methods.ts:39-40`, RPCs `auth:kimiCodeLogin`, `auth:kimiCodeLoginCancel`, push `auth:kimiCodeLoginStatus`) + `AuthStatusProbes.probeKimiCode()` (`auth-status-probes.ts:240-265`) → `AuthStateService` (`libs/frontend/core/src/lib/services/auth-state.service.ts:198-207,1426-1429`), `ProvidersConnectionSetupService` (`providers-connection-setup.service.ts:138-140,419-421`), and UI components (`credentials-tab.component.ts:225-234`, `kimi-code-login-progress.component.ts:30-37`, `provider-setup-wizard.component.ts:809,837`, `providers-settings.component.ts:500-556`).
- **What breaks if CLI OAuth reuse is removed**: Users cannot power the **Claude Agent SDK** main chat or key-less `ptah-cli` lanes from `~/.kimi-code/credentials` (`kimi login` OAuth tokens). Users who already store a Kimi Code / Moonshot API key in Ptah's `IAuthSecretsService` are **completely unaffected** (and in fact gain a simpler, proxy-free path!).

#### 2. OFFICIAL REPLACEMENT & COMPLIANCE VERDICT FOR KIMI INFERENCE PROXY
- **Explicit Compliance Verdict**: **YES — TWO fully compliant paths exist, covering BOTH Claude Agent SDK usage AND Kimi Code subscription usage:**
  1. **Compliant Path A — Official Anthropic-Compatible API with User API Key (for Claude Agent SDK main chat & Ptah-CLI lanes)**:
     - Moonshot AI **officially documents** Anthropic Messages API compatibility specifically for Claude Code / Anthropic SDKs using a user API key obtained from `platform.kimi.ai` / `platform.moonshot.ai` (https://platform.moonshot.ai/docs/guide/agent-support and https://platform.moonshot.ai/docs/overview):
       - Pay-as-you-go Moonshot Developer API: `ANTHROPIC_BASE_URL=https://api.moonshot.ai/anthropic` (or `https://api.moonshot.cn/anthropic` for China mainland), authenticated with user's API key (`ANTHROPIC_AUTH_TOKEN` / `x-api-key`).
       - Kimi Code API key (for users with a Kimi Code API key from https://www.kimi.com/code): `https://api.kimi.ai/coding/` with `x-api-key` only (no OAuth token theft, no `X-Msh-Platform: kimi_cli` spoofing).
       - Model listing: `GET https://api.moonshot.ai/v1/models` (or `${baseUrl}/v1/models`) with user API key and **`redirect: 'error'`** to prevent cross-origin `x-api-key` leakage.
     - Because API keys do not expire every 15 minutes, **`KimiCodeTranslationProxy` is no longer even needed** (`requiresProxy: false`, `authType: 'apiKey'`) — Ptah can pass `ANTHROPIC_BASE_URL` and `ANTHROPIC_API_KEY` directly to the Claude Agent SDK subprocess just like Z.AI / Anthropic-compatible providers!
  2. **Compliant Path B — Official `kimi acp` (for Kimi Code subscription `kimi login` users)**:
     - Moonshot AI officially maintains **Kimi Code CLI** (`https://github.com/MoonshotAI/kimi-cli`, https://www.kimi.com/code/docs/en/kimi-cli/) with a built-in, documented ACP mode:
       - `kimi acp` — runs Kimi Code CLI as an ACP JSON-RPC server over stdio.
       - `kimi acp --login --region <mainland-cn|global>` (or `kimi login`) — handled **inside Kimi CLI itself**; Ptah never reads `~/.kimi-code/credentials`, never embeds `client_id: 17e5f671-...`, never spoofs `X-Msh-Platform: kimi_cli`, and never races Kimi CLI on refresh-token rotation!
     - Ptah can integrate `kimi acp` directly into `libs/backend/acp-runtime` as a `kimiAcpProfile` (matching `antigravityAcpProfile` and `grokAcpProfile`).
- **Gap**: Kimi Code subscription (`kimi login`) users can no longer drive the *Claude Agent SDK* harness using stolen CLI OAuth tokens; instead they either (a) paste a Kimi/Moonshot API key to use Claude Agent SDK, or (b) run Kimi's native agent loop via `kimi acp`.

#### 3. RECOMMENDATION
- **Recommendation**: **REPLACE** in two clean steps:
  - **Step 1 (Immediate, Effort M)**: Remove CLI OAuth credential theft (`kimi-code-oauth-refresher.ts`, `kimi-code-credential-store.ts`, `kimi-code-config.reader.ts`, `kimi-code-translation-proxy.ts`, `kimi-code-auth.service.ts`) and switch `KIMI_CODE_PROVIDER_ENTRY` (`libs/shared/src/lib/providers/entries/kimi-code-provider-entry.ts`) to `authType: 'apiKey'`, `requiresProxy: false`, supporting Moonshot's documented `https://api.moonshot.ai/anthropic` (and `https://api.kimi.ai/coding/` with user API key). Fix `provider-rpc.handlers.ts:597` to pass `redirect: 'error'` and strictly use the stored API key.
  - **Step 2 (Follow-up for subscription users, Effort L)**: Add `kimiAcpProfile` in `libs/backend/acp-runtime` driving official `kimi acp` (and optionally retain `kimi-code-login.service.ts` solely to launch `kimi acp --login` without reading `~/.kimi-code/credentials`).
- **Files to change (Step 1)**:
  - Delete `libs/backend/auth-providers/src/lib/providers/kimi-code/kimi-code-oauth-refresher.ts`, `kimi-code-credential-store.ts`, `kimi-code-config.reader.ts`, `kimi-code-credential.schemas.ts`, `kimi-code-translation-proxy.ts`, `kimi-code-auth.service.ts`, `kimi-code-home-resolver.ts`, `kimi-code-login.service.ts` (and specs).
  - Update `libs/shared/src/lib/providers/entries/kimi-code-provider-entry.ts` (`authType: 'apiKey'`, `requiresProxy: false`, remove `apiKeyFallback`).
  - Update `libs/backend/auth-providers/src/lib/auth/{oauth-proxy.strategy.ts,provider-auth-resolver.ts,provider-proxy-pool.ts,workspace-provider-profile-resolver.ts,curator-proxy-manager.ts}`, `libs/backend/cli-agent-runtime/src/lib/ptah-cli/ptah-cli-registry.ts`, `libs/backend/rpc-handlers/src/lib/handlers/provider-rpc.handlers.ts:572-645` (add `redirect: 'error'`, read key from `IAuthSecretsService`), `auth-rpc.handlers.ts`, `auth-status-probes.ts`, `kimi-code-login-methods.ts`, and frontend Kimi login UI (`credentials-tab.component.ts`, `kimi-code-login-progress.component.ts`, `auth-state.service.ts`, `providers-connection-setup.service.ts`).

---

### Finding 7 — xAI Grok Undocumented Billing Proxy (`cli-chat-proxy.grok.com/v1/billing`) & `~/.grok/auth.json` Token Read

#### 1. WHY (Consumer Trace & What Breaks)
- **Call chain**:
  1. **Billing quota reader (`grok-account-plan-usage.reader.ts:14-15,95-188,228-239`)**:
     - Registered as `this.readers['grok']` in `PlanUsageService` (`libs/backend/auth-providers/src/lib/quota/plan-usage.service.ts:105,269`) — note that `plan-usage.service.ts:105` and `grok-account-plan-usage.reader.ts:228,232,239` **mislabel** it `'provider-api'`.
     - Consumed by `PlanLimitsSnapshotService` (`provider:getPlanLimits` UI cards in inspector/vitals/dashboard) and `LaneLimitLookupService` (`lane-limit-lookup.service.ts:237-240`, `lane-owner.resolver.ts:126-129`, `plan-limit-owner-discovery.service.ts:490-491,511-513`) → `LaneDeliveryLimitGate` / `ptah_agent_list` / `agent:getLanePlanLimits` / `review-lane-gateway.ts`.
  2. **Sign-in readiness check (`GrokCliAdapter.ensureTokensFresh`, `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/grok-cli.adapter.ts:246-275`)**:
     - Reads and JSON-parses `~/.grok/auth.json` to check if it is a non-empty object.
     - Consumed by `authLane().ensureTokensFresh` in `apps/ptah-electron/src/di/provider-session-composition.ts:287-291` (once Grok is admitted as a provider-session profile) and any adapter readiness probe calling `adapter.ensureTokensFresh()`.
- **What breaks if removed**:
  - Grok CLI consumer accounts (`grok login`) no longer display a proactive `creditUsagePercent` / `prepaidBalance` meter in Plan Limits, and `LaneLimitLookupService` reports `no-usage-source` until a Grok ACP turn returns JSON-RPC `-32003` rate-limited (which `grok-acp-profile.ts:146-151` and `AgentProcessManager` already record into `PlanLimitLedgerService`!).
  - Removing `~/.grok/auth.json` parsing from `GrokCliAdapter.ensureTokensFresh()` means Ptah no longer guesses sign-in offline from a private file; if the user is signed out, `grok agent stdio` immediately returns ACP `-32000` (`Authentication required`), which `grok-acp-profile.ts:156-160` already translates to `"Grok is not signed in: run \`grok login\`"`.

#### 2. OFFICIAL REPLACEMENT
- **xAI Official Management API** (https://docs.x.ai/docs/management-api and https://docs.x.ai/docs/key-information/consumption-and-rate-limits):
  - `GET https://management-api.x.ai/v1/billing/teams/{team_id}/prepaid/balance` — returns prepaid credit balance and balance adjustments.
  - **Limitation**: Requires a dedicated xAI **Management Key** (`xAI Console → Settings → Management Keys`) plus `team_id`, and covers **xAI API / team prepaid credits** — NOT consumer `grok login` subscription credit percentages.
- **Grok Build / CLI ACP (`grok agent stdio`)** (https://docs.x.ai/):
  - Supports headless API-key auth via `GROK_CODE_XAI_API_KEY` env var (for API-key users) or `grok login` managed internally by `grok`.
  - Emits standard JSON-RPC errors (`-32000` auth required, `-32003` rate limited) and standard ACP turn usage — **does NOT expose a consumer subscription billing RPC**.
- **Gap**: No official xAI endpoint exposes consumer `grok login` subscription credit usage %. The official Management API only serves API-key teams willing to configure a Management Key + Team ID.

#### 3. RECOMMENDATION
- **Recommendation**: **REMOVE** `grok-account-plan-usage.reader.ts` (`cli-chat-proxy.grok.com/v1/billing`) and remove `~/.grok/auth.json` parsing from `GrokCliAdapter.ensureTokensFresh()` (Effort: **S**). Optionally, as a separate future enhancement, **REPLACE-PARTIAL** prepaid balance display for API-key teams using `GET https://management-api.x.ai/v1/billing/teams/{team_id}/prepaid/balance` with an explicit user-supplied Management Key + Team ID stored in `IAuthSecretsService`.
- **Files to change**:
  - Delete `libs/backend/auth-providers/src/lib/quota/readers/grok-account-plan-usage.reader.ts` (and spec).
  - Update `libs/backend/auth-providers/src/lib/quota/plan-usage.service.ts:78,105,269,460-486` (mark `'grok'` account reader as `no-usage-source`; remove `'grok': 'provider-api'` from `READER_SOURCE_LABELS`).
  - Update `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/grok-cli.adapter.ts:246-275` (remove `getAuthPath()` and `ensureTokensFresh()`, or check only documented `GROK_CODE_XAI_API_KEY` when API-key mode is configured; update `limitReader` manifest to `no-reliable-source`).

---

### Finding 8 — Kimi Code Undocumented Usage Endpoint (`GET https://api.kimi.ai/coding/v1/usages`)

#### 1. WHY (Consumer Trace & What Breaks)
- **Call chain**:
  - `createKimiCodePlanUsageReader` (`libs/backend/auth-providers/src/lib/quota/readers/kimi-code-plan-usage.reader.ts:9,18-52,80-95,141-168`) calls `GET https://api.kimi.ai/coding/v1/usages` and **mislabels** emitted windows `'provider-api'` (`:80,84,91-92`).
  - Registered as `this.readers['kimi-code']` in `PlanUsageService` (`libs/backend/auth-providers/src/lib/quota/plan-usage.service.ts:106,270`, also mislabeled `'provider-api'`).
  - Consumed by:
    - `PlanLimitOwnerDiscoveryService` (`libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/plan-limit-owner-discovery.service.ts:461-462,662-667`) → `PlanLimitsSnapshotService` → `provider:getPlanLimits` UI (shows 5h, 7d, monthly total, monthly code bars in inspector/vitals/dashboard).
    - `LaneLimitLookupService` (`libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-limit-lookup.service.ts:268-270`) → AT-LIMIT gating for `ptah-cli` `kimi-code` lanes (`LaneDeliveryLimitGate`, `ptah_agent_list`, `agent:getLanePlanLimits`, `review-lane-gateway.ts`).
- **What breaks if removed**: Kimi Code plan-limit cards no longer show proactive 5h/7d/monthly percentage bars; `ptah-cli` `kimi-code` lanes report `no-usage-source` (unknown room) and rely on reactive HTTP 429 rate-limit evidence in `PlanLimitLedgerService`.

#### 2. OFFICIAL REPLACEMENT
- **Moonshot AI Official Developer API** (https://platform.moonshot.ai/docs/api/balance):
  - `GET https://api.moonshot.ai/v1/users/me/balance` (with `Authorization: Bearer <moonshot-api-key>`) is **officially documented** and returns `available_balance`, `voucher_balance`, and `cash_balance` for pay-as-you-go Moonshot API accounts.
  - **Does NOT cover Kimi Code subscription 5h/7d/monthly quota windows** — Moonshot has **no documented public REST API** for Kimi Code membership (`kimi.com/code`) rolling windows (`api.kimi.ai/coding/v1/usages` is undocumented and drifts across regions).
- **Gap**: Switching to `/v1/users/me/balance` only works for pay-as-you-go Moonshot Developer API keys (and reports cash balance, not 5h/7d % windows); Kimi Code subscription users have no documented quota API.

#### 3. RECOMMENDATION
- **Recommendation**: **REMOVE** `GET https://api.kimi.ai/coding/v1/usages` (Effort: **S**). Optionally **REPLACE-PARTIAL** with official `GET https://api.moonshot.ai/v1/users/me/balance` for Moonshot API-key accounts (`provider-api` accurately!).
  - *(Note: If the owner explicitly wants to preserve best-effort Kimi Code subscription meters despite the undocumented endpoint, it MUST be gated behind an **OPT-IN** default-off setting, authenticated **only** with the user's API key — never CLI OAuth tokens — and **relabeled** from `provider-api` to `provider-unofficial` in both `kimi-code-plan-usage.reader.ts:80-92` and `plan-usage.service.ts:106`.)*
- **Files to change**:
  - Delete (or replace with `/v1/users/me/balance` reader) `libs/backend/auth-providers/src/lib/quota/readers/kimi-code-plan-usage.reader.ts` (and spec).
  - Update `libs/backend/auth-providers/src/lib/quota/plan-usage.service.ts:80-81,106,210-211,270` (remove `'kimi-code': 'provider-api'` misleading label and add `'kimi-code'` to `NO_USAGE_SOURCE_PROVIDERS` if removed).
  - Update `libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-limit-lookup.service.ts:268` and `plan-limit-owner-discovery.service.ts:461,662` if Kimi Code quota polling is removed.

---

### Finding 9 — Antigravity OS Keyring Probe (`gemini:antigravity`), `~/.gemini/google_accounts.json` Read & `settings.json` `trustedWorkspaces` Mutation

#### 1. WHY (Consumer Trace & What Breaks)
This finding has three distinct internal touchpoints:
1. **`ensureFolderTrusted` writing `~/.gemini/antigravity-cli/settings.json` (`trustedWorkspaces`)** (`libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/antigravity-cli.adapter.ts:399,591-627`):
   - Called before every `agy acp` lane launch in `AntigravityCliAdapter.runAcp()` (`:399`) to prevent an interactive `"Do you trust this folder?"` prompt from hanging a headless lane.
   - **What breaks if removed**: `antigravityAcpProfile.buildSpawn()` ALREADY passes `--add-dir <workingDirectory>` (`libs/backend/acp-runtime/src/lib/profiles/antigravity-acp-profile.ts:270-272`). If `agy acp` still blocks on a folder-trust prompt in any version when `--add-dir` is passed, an untrusted workspace lane would fail or time out during handshake until the user trusts the folder once in `agy`.
2. **OS keyring presence probe `gemini:antigravity`** (`libs/backend/auth-providers/src/lib/quota/readers/antigravity-sign-in.ts:31-32,142-170`):
   - Called in two places:
     - `AntigravityCliAdapter.ensureTokensFresh()` (`antigravity-cli.adapter.ts:294-307`) → `apps/ptah-electron/src/di/provider-session-composition.ts:287-291` → `AuthStatusProbes.probeProviderSessions()` (`auth-status-probes.ts:216-231`) → RPC `auth:getAuthStatus` → Settings UI sign-in badge for Antigravity chat.
     - `antigravity-cli-usage.source.ts:50` → fast-skips spawning `agy -p /usage` when signed out.
   - **What breaks if removed**: On Windows/macOS, Settings UI shows an installed `agy` as ready (the exact same optimistic behavior Ptah **already** uses on Linux and on keyring errors per `antigravity-cli.adapter.ts:289-292` and `provider-session-composition.ts:283-286`), and if the user is actually signed out, `agy acp` surfaces `auth-required` with `SIGN_IN_HINT` (`"Run agy once in a terminal to sign in."`) on first open.
3. **Reading `~/.gemini/google_accounts.json`** (`libs/backend/auth-providers/src/lib/quota/provider-owner.resolver.ts:201-254,268-274,728-730,869`):
   - Used solely to derive a hashed `antigravity#account:<sha256>` owner key (instead of `antigravity#cli-store:<sha256>`) for `PlanUsageService` cache isolation when switching accounts in Findings #1/#2/#10.
   - **What breaks if removed**: `ownerForAntigravity()` uses `cliStoreOwnerKey('antigravity', root)` — zero functional break once Findings #1/#2/#10 `/usage` are removed!

#### 2. OFFICIAL REPLACEMENT
- **Folder trust**: `agy acp --add-dir <workingDirectory>` (documented in `agy acp --help`, already passed at `antigravity-acp-profile.ts:270-272`). Never mutate another application's global trust store (`trustedWorkspaces`) silently on disk.
- **Sign-in readiness**: Standard ACP `session/new` / `authenticate` error flow (returning `auth-required` when unsigned-in, already supported by `acp-session-runtime.ts:164` and `provider-session-composition.ts:285-286`). No official offline keyring contract exists.
- **Account identity**: None needed once internal quota readers (#1/#2/#10) are removed.
- **Gap**: Pre-open "signed out" badge on Windows/macOS disappears (matches Linux today); if an older `agy` ignores `--add-dir` for trust, Ptah surfaces a clear error telling the user to run `agy` once in the workspace rather than weakening `agy`'s security boundary.

#### 3. RECOMMENDATION
- **Recommendation**: **REMOVE** all three (Effort: **S**).
- **Files to change**:
  - Delete `libs/backend/auth-providers/src/lib/quota/readers/antigravity-sign-in.ts` (and spec) and its re-export in `libs/backend/auth-providers/src/lib/quota/index.ts:66`.
  - Remove `ensureFolderTrusted()` and its call at `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/antigravity-cli.adapter.ts:399,591-627`, and remove `ensureTokensFresh()` keyring lookup at `:294-307` (letting `provider-session-composition.ts:288-291` use its existing optimistic default + ACP `auth-required` handling).
  - Remove `readGeminiAccount` / `currentAntigravityStoreOwner` / `google_accounts.json` parsing from `libs/backend/auth-providers/src/lib/quota/provider-owner.resolver.ts:201-274`.

---

### Finding 10 — Antigravity CLI `/usage` Subprocess Scraping & ACP `_meta.antigravity` / `mcpServers`

#### 1. WHY (Consumer Trace & What Breaks)
This finding has two very different parts:
1. **`agy -p /usage --output-format json` quota scraper** (`libs/backend/auth-providers/src/lib/quota/readers/antigravity-cli-usage.source.ts:87-92,211-233` & `antigravity-usage.parser.ts:1-166`):
   - Wired as **Stage 3 (`antigravity-cli`)** of `createAntigravityPlanUsageReader` (`antigravity-plan-usage.reader.ts:40,93-94,134-146`) → same `PlanUsageService` → `provider:getPlanLimits` UI + `LaneLimitLookupService` chain as Finding #1.
   - **What breaks if removed**: Removes the last proactive Antigravity plan-limit bar (falling back to `no-usage-source` + reactive 429 ledger + per-turn ACP token counts).
2. **ACP `_meta.antigravity.systemPrompt.append` & `mcpServers` attachment** (`libs/backend/acp-runtime/src/lib/profiles/antigravity-acp-profile.ts:15-23,235-253,292-303`):
   - Consumed by **both** Antigravity main chat (`apps/ptah-electron/src/di/provider-session-composition.ts:42,102`) and Antigravity CLI lanes (`libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/antigravity-cli.adapter.ts:58,413`, `antigravity-acp-lane.ts:8,100`).
   - **What breaks if removed**:
     - Removing `_meta.antigravity.systemPrompt.append`: Ptah's ACP runtime (`acp-session-runtime.ts:352-354,1677-1686`) **already falls back** to prepending `<ptah-session-instructions>...</ptah-session-instructions>` to the first prompt! System prompt separation is slightly weaker than native append, though functional.
     - Removing `mcpServers`: Antigravity lanes and chats **completely lose access to Ptah MCP tools** (`ptah_agent_report`, `ptah_read_symbol`, `ptah_ast_analyze`, etc.) and user-configured MCP servers.

#### 2. OFFICIAL REPLACEMENT
- **For `agy -p /usage` scraping**:
  - **No official replacement** for account-level quota buckets in ACP or Gemini API. Per Google AI developer guidance (https://ai.google.dev/gemini-api/docs/rate-limits, https://geminicli.com/docs/), `/usage` and `/stats` are interactive terminal commands; wrapping them in automated third-party scraping on consumer accounts is unsupported and fragile (as evidenced by `ANTIGRAVITY_CLI_MODEL = 'gemini-4-hydrogen-low'` and the `TurnProofSchema` billing circuit breaker required in `antigravity-cli-usage.source.ts:87,165-168`).
  - Per-turn token usage is already cleanly provided via **official ACP `PromptResponse.usage` + `session/update` `usage_update`** (`acp-session-helpers.ts:30-73`, `acp-session-runtime.ts:658-676,1707-1750`).
- **For ACP `mcpServers` and `_meta.antigravity.systemPrompt.append`**:
  - Under the **official ACP specification** (https://agentclientprotocol.com):
    - `mcpServers` on `session/new` is a **standard ACP protocol field** (typed in `@agentclientprotocol/sdk` `McpServer[]`). Passing `McpServer[]` is standard ACP usage — the only quirk is that `agy 1.5.13/1.5.14` accepts HTTP MCP servers without advertising `mcpCapabilities.http: true`.
    - `_meta` is ACP's **standardized extensibility envelope**. Crucially, `antigravityInstructionsMeta()` (`antigravity-acp-profile.ts:245-253`) **only** emits `_meta.antigravity.systemPrompt.append` when `agy` itself explicitly advertises `init.agentCapabilities._meta.antigravity.systemPrompt.append === true`, and gracefully falls back to standard prompt-prefix instructions otherwise!
- **Gap**: Removing `agy -p /usage` forfeits proactive Antigravity quota % bars (no official API exists). The ACP `mcpServers` + capability-gated `_meta` code is already protocol-compliant and low-risk.

#### 3. RECOMMENDATION
- **Recommendation**:
  - **`agy -p /usage` scraper**: **REMOVE** (Effort: **S**). *(Alternatively, if the product owner explicitly accepts fragility/ToS ambiguity for consumer `/usage` display, move behind an **OPT-IN** default-off setting while keeping the zero-turn billing circuit breaker and `provider-unofficial` label — default recommendation is **REMOVE**.)*
  - **ACP `mcpServers` & capability-gated `_meta.antigravity.systemPrompt.append`**: **KEEP / REPLACE-PARTIAL** (Effort: **S** — zero code removal needed; keep the existing capability check and `acpInstructionsPrefix` fallback, and track upstream `agy` advertising `mcpCapabilities.http: true`).
- **Files to change**:
  - Delete `libs/backend/auth-providers/src/lib/quota/readers/antigravity-cli-usage.source.ts` and `antigravity-usage.parser.ts` (and specs).
  - Keep `libs/backend/acp-runtime/src/lib/profiles/antigravity-acp-profile.ts` (optionally add a comment referencing ACP spec `_meta` capability negotiation and `mcpServers` standard field).

---

### Finding 11 — xAI Grok Private Transcripts (`updates.jsonl`), `_x.ai/*` ACP Extensions, `--no-leader`, & `grok usage <sessionId>`

#### 1. WHY (Consumer Trace & What Breaks)
This finding spans three consumers:
1. **`GrokSource` reading `~/.grok/sessions/<encoded-cwd>/<session>/updates.jsonl`** (`libs/backend/usage-analytics/src/lib/sources/grok.source.ts:16-71`):
   - Registered in `UsageAnalyticsService` (`libs/backend/usage-analytics/src/lib/usage-summary.service.ts:10,34`).
   - Exposed via RPC `analytics:spendSummary` (`libs/backend/rpc-handlers/src/lib/handlers/analytics-rpc.handlers.ts:31,102`) → frontend `AnalyticsUsageStore` (`libs/frontend/dashboard/src/lib/services/analytics-usage.store.ts:153,196`) & `usage-vitals.cache.ts:90` → Usage Dashboard charts/tables (`usage-dashboard.component.ts`, `usage-breakdown-table.component.ts`, `usage-cost-donut.component.ts`, `usage-top-sessions.component.ts`).
   - **What breaks if removed**: Grok token/cost history disappears from Usage Dashboard unless Ptah records Grok ACP turn usage into Ptah's own `SessionStatsRepository` (which already handles `claude` and can handle any ACP session via `SessionUsageSink`). External Grok sessions run outside Ptah would no longer be backfilled.
2. **`createGrokSessionUsageReader` spawning `grok usage <sessionId>`** (`libs/backend/auth-providers/src/lib/quota/readers/grok-session-usage.reader.ts:22-92`):
   - Registered as `this.localReaders['grok']` in `PlanUsageService` (`libs/backend/auth-providers/src/lib/quota/plan-usage.service.ts:79,274,458-486`).
   - Populates `snapshot.localUsage` (`label: 'Session usage: tokens & cost'`) on `provider:getPlanLimits` → rendered by `localUsageTile()` (`libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/plan-limit-tiles.ts:114,192-197`) and `plan-accounting.model.ts:100` / `plan-tile-view.model.ts:50,81`.
   - **What breaks if removed**: The `"Session usage: tokens & cost"` tile for a Grok session disappears unless backed by Ptah's own session ledger.
3. **`grokAcpProfile` (`grok-acp-profile.ts:61-113,188-237`)**:
   - Consumed by `GrokCliAdapter` (`libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/grok-cli.adapter.ts:42,213,223,285`).
   - Parses vendor extension `_x.ai/session_notification` (`response_completed`) via `extensions.usage` (`acp-session-runtime.ts:709-735`) to emit live mid-turn `usageProgress` increments on Grok lane cards (`cli-segment-projector.ts:101`, `flat-stream-projector.ts:285`).
   - Logs `_x.ai/mcp/servers_updated` and silently ignores other `_x.ai/*` notifications (`grok-acp-profile.ts:220-235`).
   - Spawns `grok agent --no-leader stdio` (`:61,191`).
   - **What breaks if removed**:
     - Removing `_x.ai/session_notification` usage parsing: Grok lane cards lose mid-turn per-LLM-call token increments, **but still receive exact turn totals** at turn completion via standard ACP `PromptResponse` usage (`acp-session-runtime.ts:1703-1750`, as confirmed by the comment at `grok-acp-profile.ts:27-29`: *"Σ(input + cache read) and Σ output equal the prompt response's `_meta.usage` turn total"*).
     - Removing `--no-leader`: Without `--no-leader`, `grok agent stdio` attaches to a shared `~/.grok/leader.sock` daemon that outlives the Ptah lane (`grok-acp-profile.ts:7-8`).

#### 2. OFFICIAL REPLACEMENT
- **Official Grok Build ACP command** (https://docs.x.ai/):
  - Documented as `grok agent stdio` (and `npx @xai-official/grok agent stdio`). Verify whether `--no-leader` is listed in `grok agent --help` (if documented in `--help`, it is a supported CLI flag; if undocumented, test lifecycle behavior without it or keep a guarded `--help` probe).
- **Official ACP Usage Tracking (already built in `libs/backend/acp-runtime`!)**:
  - `libs/backend/acp-runtime/src/lib/acp-session-runtime.ts:657-676,1703-1750` already captures standard ACP `session/update` `usage_update` and `PromptResponse.usage` / `_meta.usage` and emits `ProviderSessionEvent` `usage` + `terminal.usage` on every completed turn.
  - Recording those Ptah-observed ACP turn usage events into Ptah's own SQLite `SessionStatsRepository` (`libs/backend/agent-sdk/src/lib/session-stats/session-usage-sink.ts`) replaces **both** `GrokSource` (`updates.jsonl`) and `grok-session-usage.reader.ts` (`grok usage <sessionId>`) cleanly with zero vendor-private file scraping and zero `cmd.exe` subprocesses!
  - Note that `UsageAnalyticsService` (`usage-summary.service.ts:34`) **already** uses `new CliSessionSource('antigravity')` (`cli-session.source.ts`) instead of scraping Antigravity transcripts; Grok can follow the exact same pattern once its ACP turns feed `SessionStatsRepository`.
- **ACP `_` vendor notifications**: Per the ACP/JSON-RPC convention, silently ignoring unknown `_x.ai/*` notifications (rather than showing noisy `"unsupported notification"` banners to users) is standard defensive client behavior; only parsing the undocumented `response_completed` payload schema is fragile.
- **Gap**:
  - External Grok sessions started directly in a user's terminal outside Ptah will not appear in Ptah's Usage Dashboard (only Ptah-run Grok sessions/lanes will).
  - Live mid-turn per-LLM-call token ticks on Grok lane cards are delayed until turn end (until Grok CLI emits standard ACP `usage_update` mid-turn).

#### 3. RECOMMENDATION
- **Recommendation**: **REPLACE-PARTIAL** (Effort: **M**).
  1. Replace `GrokSource` (`~/.grok/sessions/.../updates.jsonl`) with `new CliSessionSource('grok')` (or read Ptah-managed Grok turns from `SessionStatsRepository` fed by `acp-runtime`'s standard `usage` / `terminal.usage` events).
  2. Replace `grok-session-usage.reader.ts` (`grok usage <sessionId>` via `cmd.exe`) with a Ptah-ledger lookup (or remove `localReaders['grok']` entirely).
  3. Remove `readGrokCallUsage` (`_x.ai/session_notification` `response_completed` parser) from `grok-acp-profile.ts:71-113,236` and rely on standard ACP `PromptResponse` usage; keep a minimal silent-ignore for `_x.ai/*` extension notifications so users aren't spammed with `unsupported notification` notices. Verify `--no-leader` against `grok agent --help` and document or probe it.
- **Files to change**:
  - Delete `libs/backend/usage-analytics/src/lib/sources/grok.source.ts` (and spec); update `libs/backend/usage-analytics/src/lib/usage-summary.service.ts:10,34` and `cli-session.source.ts:5` (add `'grok'`), and ensure Grok ACP lanes/sessions record turn usage to `SessionStatsRepository`.
  - Delete `libs/backend/auth-providers/src/lib/quota/readers/grok-session-usage.reader.ts` (and spec); update `libs/backend/auth-providers/src/lib/quota/plan-usage.service.ts:79,274,458-486` and `libs/backend/auth-providers/src/lib/quota/index.ts:58-60`.
  - Update `libs/backend/acp-runtime/src/lib/profiles/grok-acp-profile.ts:61-113,219-237`.

---

## Decisions

1. **Compliance boundary for inference proxies (Findings #3, #4, #5, #6)**:
   - **GitHub Copilot**: There is **no compliant path** to proxy Claude Agent SDK requests through a GitHub Copilot subscription (`api.githubcopilot.com`). The compliant path for Copilot in Ptah is native agent execution via official **`copilot --acp`** (and existing `CopilotSdkAdapter` CLI lanes), plus `vscode.lm.selectChatModels` strictly inside the VS Code host.
   - **Kimi Code / Moonshot**: There **are two compliant paths**: (a) direct Anthropic-compatible API-key access (`https://api.moonshot.ai/anthropic` or `https://api.kimi.ai/coding/` with user API key, no proxy needed) for Claude Agent SDK, and (b) official **`kimi acp`** for Kimi Code subscription (`kimi login`) users.
2. **Quota meters vs. reactive AT-LIMIT gating (Findings #1, #2, #7, #8, #10)**:
   - None of Google Antigravity, GitHub Copilot (individual), Kimi Code (subscription), or xAI Grok (consumer CLI) provides a documented public API for proactive subscription quota percentages.
   - Ptah's `PlanLimitLedgerService` + `LaneDeliveryLimitGate` + `LaneLimitLookupService` **already handle `no-usage-source` cleanly** (as proven by Cursor and Copilot CLI today) and still enforce reactive AT-LIMIT cooldowns whenever a live turn returns a rate-limit/429 error.
   - Removing all undocumented quota readers eliminates CRITICAL/HIGH ToS & security risks immediately with **Effort S** per provider.
3. **ACP extensibility distinction (Findings #10 & #11)**:
   - Standard ACP protocol fields (`mcpServers`, `PromptResponse.usage`, `usage_update`) and capability-negotiated `_meta` hooks (only sent when advertised by the agent in `initialize`) are **compliant** with the Agent Client Protocol spec and do not steal credentials or hit private remote APIs. They are preserved while all private HTTP endpoints, credential-file reads/writes, process-table scraping, and CLI stdout scrapers are removed or replaced.

---

## Clarifications Needed

1. **Copilot main-chat sequencing**: Should we **immediately remove** the `github-copilot` translation-proxy provider in the same PR as deleting `CopilotAuthService` (Effort M), or hold removal behind shipping the **`copilot --acp`** Provider Session replacement first (Effort L) so Electron users keep a Copilot chat option without interruption?
2. **Kimi Code subscription users**: Is converting `kimi-code` to **API-key-only** (`https://api.moonshot.ai/anthropic` / `https://api.kimi.ai/coding/` with user API key) sufficient for immediate remediation (Effort M), or should we also schedule a `kimi acp` Provider Session / CLI lane profile (Effort L) for Kimi Code subscription users who only use `kimi login`?
3. **Opt-in policy for local CLI `/usage` (Finding #10) & undocumented Kimi `/usages` (Finding #8)**: Confirm that the owner prefers clean **REMOVE** (zero undocumented endpoints/scrapers) rather than keeping an **OPT-IN** default-off `"Experimental / Unofficial quota meters"` toggle for `agy -p /usage` or API-key-only `api.kimi.ai/coding/v1/usages`.
4. **Grok `--no-leader` flag (Finding #11)**: Before modifying `grok-acp-profile.ts:61`, confirm via `grok agent --help` on the target Grok CLI version whether `--no-leader` is a documented CLI flag; if documented, keep it (since omitting it leaks `~/.grok/leader.sock` background daemons).
