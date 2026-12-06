# Research: plan-usage stack, evidence and MCP wiring (TASK_2026_2405_c2fb)

Checked on main in worktree `lane-usage-tool` (read only). Paths are relative to the worktree root.
Label key: **V** = read in source, **I** = inferred (not run). Quota dir = `libs/backend/auth-providers/src/lib/quota`.

## 1. Usage pipeline per CLI

Flow (V): `LaneLimitLookupService.lookup` (`libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-limit-lookup.service.ts:119-139`)
-> owner (`LaneOwnerResolver`, `limits/lane-owner.resolver.ts:123-143`) -> `planOwnerRead` (`limits/plan-owner-read.ts:140-195`)
-> `PlanUsageService.getOwnerSnapshot` (`quota/plan-usage.service.ts:285`) -> reader (`:216-264`) -> `settle`/`assemble` merges
ledger evidence (`:646-680`) -> `classifyLaneState` (`libs/shared/src/lib/utils/plan-limits/lane-state.ts:387`).

Global rules (V):
- Service cache TTL 30 s per owner (`plan-usage.service.ts:87`, check at `:290-301`), max 64 owners. A cache hit still re-reads the
  ledger in `assemble`, so ledger evidence is never stale (`:651`).
- `refresh: true` skips the cache (`:296`, `:313`) but is **not exposed** by `LaneLimitLookupOptions` (only `deadlineMs`, `allowCliFallback`, `signal`; `lane-limit-lookup.service.ts:103-109`).
- `allowCliFallback` only bypasses the cache when the cached status is not `available` and splits the flight key (`:299`, `:317`). No reader reads `request.allowCliFallback` (grep: only the type, `readers/plan-usage-reader.types.ts:73`).
- Per-lane deadline: 3 s default, 12 s Codex/Antigravity (`libs/shared/src/lib/utils/plan-limits/evidence-precedence.ts:17,25,36`). Timeout -> `lookup:'timeout'`, throw -> `'failed'`; both classify `unknown` (`lane-limit-lookup.service.ts:263-278`).
- Failure in a reader -> `service-unavailable` (`plan-usage.service.ts:512-521`); transient failure with a cached `available` reading -> `stale` + `staleSince` (`:546-573`); `unavailableReason:'no-open-session'` is never cached (`:578`).
- Freshness window for "aged": `FRESHNESS_MS` 15 min; near-limit at 90 % (`evidence-precedence.ts:11,14`).
- Snapshot status enum: `available | unsupported-auth | unsupported-config | provider-unsupported | cli-unavailable | cli-version-unsupported | service-unavailable | stale | no-usage-source` (`libs/shared/src/lib/types/rpc/rpc-providers.types.ts:215-225`). `statusReason` list: `plan-limit.types.ts` (`cli-*`, `account-unverified`, `api-key-no-subscription-quota`, `balance-*`, `usage-*`, `no-usage-windows`).
- `lookup` result per lane: `lookup: ok | no-owner | timeout | failed` (`lane-limit-lookup.service.ts:117`).

| CLI | Owner rule | Reader / source (label) | Official? | Cache / backoff | Failure reporting | `ptah_agent_list` shows |
|---|---|---|---|---|---|---|
| codex | `ownerForCodexHome` (account read first, `lane-owner.resolver.ts:128`) | `readers/codex-plan-usage.reader.ts` -> `ICodexAccountUsageService` App Server account read; `provider-api`; chain via `usage-source-chain.ts` | Official (App Server) | Codex service 30 s cache, 30 s miss backoff, 10 s request timeout (`providers/codex/codex-account-usage.service.ts:39-45`); chain 40 s cap (`codex-plan-usage.reader.ts:46`); 12 s lane deadline | `service-unavailable`/`stale`; `no-usage-windows`; owner gate evidence (`providerOwnerEvidence`) when no window | Windows table + `[provider API, Ns ago]`; or `unknown (reader failed...)` |
| antigravity | `ownerForAntigravity` (cli store) | `readers/antigravity-cli-usage.source.ts`: `agy -p /usage --output-format json`; `cli-command`; per-model-pool windows via `readers/antigravity-usage.parser.ts` + `limits/antigravity-pool.ts` + `model-pools.ts` | Official CLI command, but windows tagged `usedSource:'provider-unofficial'` (`antigravity-usage.parser.ts:83-85`) | `ANTIGRAVITY_CLI_CACHE_MS` 60 s, refresh min gap 10 s, 10 s print timeout (`antigravity-cli-usage.source.ts:49-75`); billing-trip circuit breaker is final; kills back off, N in a row disable | `cli-unavailable`/`cli-timeout`/`cli-backoff`/`cli-parse-failed`; refresh invalidates old readings (`plan-usage.service.ts:467`, `:493`) | Per-pool lines `Claude/GPT pool: AT LIMIT ...` and `Gemini pool: unknown (...)` (`agent-limit.formatter.ts:345-359`); `[CLI command, Ns ago]`. Pool limit evidence only counts for the matching pool (`lane-state.ts:146-221`) |
| kimi | `ownerForCliStore('kimi')`; falls back to `lastLaneOwner` when identity unknown (`lane-limit-lookup.service.ts:222-246`) | `readers/kimi-cli-usage.source.ts`: spawns `kimi web --json`, `GET /api/v1/oauth/usage`, then shutdown; `provider-cli` | Documented loopback Server API (header comment) | `runFallbackUsage`: 8 s timeout, 30 s success cache, 5 min short / 30 min parse backoff (`readers/fallback-usage.constants.ts`) | `cli-*` reasons, `cli-backoff` | Windows 5 Hour / Weekly / Monthly; failure `unknown (usage reader unavailable)` |
| grok | `ownerForCliStore('grok')` | **No account source.** `NO_USAGE_SOURCE_PROVIDERS={'grok'}` (`plan-usage.service.ts:92`); only a local `grok usage <cliSessionId>` token/cost reader, `local-state` (`readers/grok-session-usage.reader.ts`, 5 s). API-key owner -> `no-usage-source` + `api-key-no-subscription-quota` (`plan-usage.service.ts:452-456`). No session id -> `unavailableReason:'no-open-session'` (`:477-484`) | n/a (local accounting only) | none | `no-usage-source`; windows only from ledger evidence | `no usage source`, or `AT LIMIT (window unknown, resets ...) [error-derived] · no usage source` when ledger holds active owner evidence (`agent-limit.formatter.ts:361-375`) |
| opencode (+go/zen) | `ownerForOpenCode(model)`: Go key in store -> `opencode-go` owner, else cli store (`provider-owner.resolver.ts:489-502`) | Go: `readers/opencode-go-plan-usage.reader.ts` HTTP `https://opencode.ai/inference/go/v1/usage` with a key the user entered in Ptah (`provider-api`; 401 -> `unsupported-auth`, 403 -> `no-usage-source`). Plain `opencode`/`zen`: local `opencode stats` accounting only (`readers/opencode-local-usage.reader.ts`), **forced to `no-usage-source`** (`plan-usage.service.ts:497-505`) | Go endpoint vendor-documented (I: not verified against docs) | none stated | as left | `no usage source` unless Go key present |
| copilot | `copilotLaneOwner()` = shared unknown placeholder `copilot-cli#copilot-acp` (`lane-owner.resolver.ts:57`) | none. `NO_USAGE_SOURCE_CLIS={copilot,cursor,pi}` (`lane-limit-lookup.service.ts:146`) -> synthetic snapshot `{status:'no-usage-source', ownerEvidence:[]}` for the shared placeholder (`:222-241`) | n/a | n/a | `no-usage-source` | `no usage source`. Lane-time evidence IS recorded per run owner `copilot-cli#lane:<agentId>:<turn>` (`agent-process-manager.service.ts:4617-4630`), which the shared placeholder never sees |
| cursor | no owner rule (`ownerForLane` default `undefined`) | none | n/a | n/a | `no-usage-source` (synthetic, empty evidence unless `lastLaneOwner`) | `no usage source` |
| pi | no owner rule | none | n/a | n/a | same as cursor | `no usage source` |
| claude (system CLI row) | `lastLaneOwner` / session owner (Claude account) | `anthropic` reader (`plan-usage.service.ts:217-249`): live SDK `/usage` control request (`readers/claude-plan-usage.reader.ts`, `session-sdk`) needs a live session handle; fallback `readers/claude-cli-plan-usage.reader.ts` idle `claude` probe (`provider-cli`) when owner `identityKind==='account'`. `LaneLimitLookup` passes **no** `sessionId`/`claudeUsageDir`, so `planOwnerRead` returns `NO_OPEN_SESSION` for it (`plan-owner-read.ts:147-170`, `lane-limit-lookup.service.ts:200-206`) | SDK experimental control request (header comment) | probe cache 30 s, backoff doubling to 5 min (`:188-197`) | `service-unavailable` + `no-open-session`; API key -> `unsupported-auth` | `unknown (no open session)` with ledger stream-event windows |
| ptah-cli: Ollama Cloud agent | `ownerForPtahCliKey` (agent key or shared sign-in key) (`lane-limit-lookup.service.ts:249-253`) | `readers/ollama-cloud-plan-usage.reader.ts`: `GET /api/balance` + `/api/usage?range=7d&group_by=model`; `provider-api`; windows from balance, `localUsage.requests` from usage | Vendor API | 60 s per endpoint per owner, refresh does not bypass (`OLLAMA_CLOUD_CACHE_MS`, `:46`), 429 backs only that endpoint | `balance-auth-rejected`, `usage-auth-rejected`, `unsupported-config` (missing key), `no-usage-source` (404 both) | Windows + request counts |
| ptah-cli: other providers (anthropic-api, openrouter, ...) | owner only from a prior run (`row.quotaOwner` or `lastLaneOwner`) | `planOwnerRead` returns `null` for providers outside the keyless/ollama/anthropic list (`plan-owner-read.ts:196`) -> `read: {owner}` with no snapshot -> `lookup:'ok'`, snapshot undefined | n/a | n/a | state `unknown` with `no-snapshot` ("limits not tracked") | `unknown (limits not tracked)` |

Notes:
- "No owner" is `lookup:'no-owner'` -> `unknown (limits not tracked)` (`agent-limit.formatter.ts:283-289`).
- Ledger-only truth for all lanes: stream events, error-derived owner evidence, cooldowns, success marks (`quota/plan-limit-ledger.service.ts:308,345,361,407`).

## 2. Where agents see usage today

- **`ptah_agent_list`**: HTTP path `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/protocol-dispatcher.ts:2025-2051` calls `lookupAgentLimits(ptahAPI, agents, undefined, true)` (`allowCliFallback` true, `:344-364`) then `formatAgentList` (`mcp-response-formatter.ts:1810-1836`). The stdio dispatcher passes **no** `allowCliFallback` (`mcp-stdio/agent-tool.dispatcher.ts:291-300`). Sections: `Limit state` column (`formatLimitStatusLines`, `agent-limit.formatter.ts:345`), `### Plan limits` (`formatPlanLimitsSection` `:522`, rows `:409`), `### Alternatives by limit state` (`formatAlternatives` `:615`). Reason texts: `reasonText` `:92-130`, `unknownCause` `:283-306`, status words `:256-266`.
- **`ptah_agent_spawn`**: `Limit state` line / warning / refusal via `formatSpawnLimitBlock` (`agent-limit.formatter.ts:728`) and the gate `mcp-core/agent-spawn-limit-gate.ts`. `effectiveLaneState` (`:245`) upgrades cooldown/100 %-window to `at-limit`.
- **`execute_code` namespace**: `ptah.agent.limits(rows, options)` (`namespace-builders/agent-namespace.builder.ts:1101-1118`, wraps `getLaneLimits`, wired at `ptah-api-builder.service.ts:887`; on throw returns `lookup:'failed'` rows). `ptah.route.*` builds `RouteLimitEvidence` from the same call with `allowCliFallback:true` (`namespace-builders/route-namespace.builder.ts:109-139`). No `ptah.usage`/`ptah.planLimits` namespace exists (I: grep of namespace-builders found none).
- **Other MCP tools**: none return plan usage. `ptah_agent_status` returns `stopReason`/`stopResetAt` per lane (`libs/shared/src/lib/types/agent-process.types.ts:420,425`).
- **RPC (UI)**: `provider:getPlanLimits` (`libs/backend/rpc-handlers/src/lib/handlers/provider-rpc.handlers.ts:139,295-304`, service `services/plan-limits-snapshot.service.ts`, push `planLimits:changed` via `plan-limits-broadcaster.ts`); `provider:getAccountUsage` (`host-source-registry.baseline.ts:252`); `agent:getLanePlanLimits` (`handlers/lane-plan-limits-rpc.handlers.ts`, reuses `agent.list()+agent.limits(rows)`, never passes refresh, 8 s budget, only five cell columns forwarded); `analytics:getData` (`rpc-analytics.types.ts`) for spend.
- **Can a caller force a refresh today?** Service: yes (`PlanUsageRequestOptions.refresh`, `plan-usage.service.ts:133-140`). Lane lookup / tools / `ptah.agent.limits`: **no** (option not in `LaneLimitLookupOptions`; `lane-plan-limits-rpc.handlers.ts` header states "never passes `refresh`"). `provider:getPlanLimits` may pass refresh (I: check `provider-rpc.schema.ts:115-140` and `plan-limits-snapshot.service.ts`; not confirmed). Readers honour refresh unevenly: Antigravity yes (min gap 10 s), Claude probe yes (`:229`), Ollama no (60 s), Codex service 1 s min interval, Kimi/fallback runner cache bypass via `bypassCache` (`fallback-usage.runner.ts:61`).

## 3. Local evidence when the source fails

| Evidence | Where | How to read |
|---|---|---|
| Lane outcome rows, `failureClass:'usage-limit'` (also `'auth'`, `'timeout'`, `'user-stop'`) | Schema `libs/shared/src/lib/types/lane-outcome.types.ts:57-59,127` (fields: `laneId`, `agentId`, `family`, `provider`, `model`, `endedAt`, `verdict`, `failureClass`, tokens, `costUsd`). Capacity set: `libs/backend/lane-routing/src/lib/matrix/local-derivation.ts:46-49`. Classifier `libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-failure-class.ts:28-29` (`failureKind==='quota'` or `rateLimited` -> `usage-limit`) | `LaneOutcomeReader.recentOutcomes(laneId, {sinceMs})` (`libs/backend/lane-outcomes/src/lib/lane-outcome-reader.service.ts:62-80`, sorted newest first, cap `READ_LIMIT` 2000) or `recentWorkspaceOutcomes({sinceMs})` (`:51`). Scoped to the active workspace root. Token `LANE_OUTCOME_TOKENS.READER` (`lane-outcomes` di), aliased as `LANE_ROUTING_TOKENS.LANE_OUTCOME_READER` (`apps/ptah-electron/src/di/phase-2-libraries.ts:439-441`). Rows carry **no reset time** (I: `stopResetAt` is not in the summary fields listed) |
| Stop reason on live/recent lane | `LaneStopReason` incl. `usage-limit` (`agent-process.types.ts:468`), `stopResetAt` (`:425`), `failureKind` (`:389`). Set at exit in `agent-process-manager.service.ts:4315-4350` | `ptah_agent_status` / `agent.list` records; formatter `mcp-response-formatter.ts:1928` |
| Parsed reset time from limit text | `limits/lane-limit-classifier.ts`: patterns (e.g. `codex-usage-limit`, `grok-free-usage`, `grok-balance-exhausted`, `:36-37,111`), clock-time and relative parsing `:153-174`, cap `MAX_ERROR_DERIVED_RESET_MS` 8 days (`:42,249`), unknown reset -> estimated 15 min cooldown (`ERROR_LIMIT_COOLDOWN_MS`, `:106,298`), Copilot structured limit `agent-process-manager.service.ts:4617-4630`; Antigravity quota notice on exit 0 (`:4297-4301`) | Persisted as ledger evidence (below) and as `stopResetAt`. Parser functions are exported from `limits/lane-limit-classifier.ts` (reuse by import) |
| Ledger evidence (owner evidence, windows `stream-event`, `cooldown`, successes) | `quota/plan-limit-ledger.service.ts`: `recordOwnerEvidence :308`, `recordCooldown :345`, `recordSuccess :361`, `snapshotFor :407`, `onChange :446`; persistence `plan-limit-ledger.persistence.ts` (sources `provider-api`, `provider-unofficial`, `stream-event`, `error-derived`, `estimated`) | `PlanLimitLedgerService.snapshotFor(ownerKey)` via `AUTH_PROVIDERS_TOKENS.PLAN_LIMIT_LEDGER` (`auth-providers-tokens/src/lib/tokens.ts:24`). Recorded at exit only when `tracked.info.quotaOwner` exists (`agent-process-manager.service.ts:4609`) and, for pool providers, a pool resolves (`:4636`); no-reset usage-limit stops with an unclassified text record nothing (`:4668-4677`) |
| Ptah's own spend per lane/window | `ProviderSessionUsageLedger` (`libs/backend/agent-sdk/src/lib/provider-session/provider-session-usage-ledger.ts:111`, `snapshot()` `:256`, `priceTurn :379`) feeding `SessionStatsEntry`; stored via `libs/backend/persistence-sqlite/src/lib/session-store/session-stats-repository.ts`; `UsageAnalyticsService.summarize(params, workspacePath)` (`libs/backend/usage-analytics/src/lib/usage-summary.service.ts:47`) with per-CLI sources `usage-analytics/src/lib/sources/{codex,grok,kimi,opencode,claude-ledger}.source.ts`; per-lane in/out tokens and `costUsd` also on lane outcome rows | Dashboard RPC `analytics:getData`. Grok per-session local cost: `PlanLocalUsage` via `grok usage <sessionId>` (`readers/grok-session-usage.reader.ts`). Type `PlanLocalUsage` (`plan-limit.types.ts:171-195`: `tokens`, `estimatedCostUsd`, `observedAt`, `source`, `range`, `requests`, per-model) rides on the owner snapshot as `localUsage` (never a percentage) |
| Agent budget counters | `AgentBudgetRecord` (`agent-process.types.ts:469-476`: weighted/raw tokens, turns) | lane records |

Overlap to note (V): `agent-process-manager.service.ts:4605-4609` `if (!runOwner) return;` - lanes without an owner (cursor, pi, non-Ollama ptah-cli) never write ledger evidence, so their `usage-limit` failures appear only in lane outcomes and `stopReason`.

## 4. The grok case

What the code does (V):
1. Grok has an owner (cli-store of `~/.grok` or `GROK_HOME`, `provider-owner.resolver.ts:647-650`) but no account reader (`plan-usage.service.ts:92`). Every grok read yields `status:'no-usage-source'`, `windows:[]` (plus local usage only with a `cliSessionId`).
2. At lane exit, a classified limit (`grok-free-usage`/`grok-balance-exhausted` or structured/rate-limit match) records `recordOwnerEvidence` on the run owner (`agent-process-manager.service.ts:4640-4677`). This is the only path into the ledger.
3. The lookup then assembles snapshot + `ownerEvidence` (`plan-usage.service.ts:665`). `classifyLaneState` sees active non-estimated evidence -> `at-limit` (`lane-state.ts:417-422`), and the formatter prints `AT LIMIT (window unknown, ...) [error-derived] · no usage source` (`agent-limit.formatter.ts:365-368`). The router consumes the same state: `buildRouteCandidateSource.limitEvidence` -> `effectiveLaneState` (`route-namespace.builder.ts:109-139`), then `toLaneCandidate` (`lane-routing/src/lib/ranking/candidate.types.ts:128-137`) and pin handling `route-decide.service.ts:347-396`; the bypass fact is built in `spawn-route-resolver.ts:319-325`.
4. In current main, at-limit in the router comes only from `agent.limits` (ledger/snapshot). Lane outcomes (`usage-limit`) are only used for matrix quality scoring, where capacity failures are excluded (`local-derivation.ts:46-61`); they are not limit evidence yet (that is TASK_2404 R21, not merged).

Why the list showed "no usage source" while the router said at-limit (I - not reproduced; ranked by likelihood):
- **Timing**: list ran before an earlier grok failure wrote evidence, or evidence had `resetsAt` already passed at list time. The list and router both use the same ledger via `assemble` on cache hit, so a stale cache is not the cause.
- **Estimated evidence**: unknown reset -> `resetSource:'estimated'` 15 min cooldown (`lane-limit-classifier.ts:298`). The state engine treats `estimated` as not a limit (`window-state.ts:77-85`, reason `estimated-limit`), but `laneBlock` also blocks on an active `cooldown` (`agent-limit.formatter.ts:245-256`): the router and spawn gate use `effectiveLaneState`, so a cooldown reads at-limit while a surface that prints `limit.state.state` alone says unknown. The `Limit state` column goes through `blockedColumn` so should show it; verify in `agent-limit.formatter.spec.ts`.
- **Synthetic snapshot path**: when the grok owner cannot be resolved and no `lastLaneOwner` exists, `readLane` returns a synthetic `no-usage-source` snapshot with `ownerEvidence:[]` that never consults the ledger (`lane-limit-lookup.service.ts:222-241`). The same applies to the shared Copilot placeholder (`:223`) and cursor/pi.
- The lane failed in 7 s with `usage-limit` because the pin bypass (`routingBypass.pinHeld`, `spawn-route-resolver.ts:319`) is advisory in `advise` policy mode; only `enforce` or the spawn limit gate refuses.
- Smallest experiment: call `ptah.agent.limits(rows)` in `execute_code` before and after a grok failure and print `snapshot.ownerEvidence`, `snapshot.cooldown`, `lookup`.

## 5. MCP tool registration pattern

Template to copy: `ptah_outcome_report` (recent, always-listed, deferred) and `ptah_route_decide`.

Files touched for one new tool `X` (V, all under `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/` unless noted):
1. **Definition**: `tools/<x>.tool.ts` exporting `X_TOOL_NAME` and `buildXTool(): MCPToolDefinition` (`{name, description, inputSchema, annotations:{readOnlyHint:true}}`). Schema is plain JSON (see `buildAgentListTool`, `tool-description.builder.ts:1250-1264`, `buildAgentStopTool`) or generated from a zod schema with `z.toJSONSchema(schema,{io:'input',target:'draft-7'})` (`route-tools.ts:94-110`, `tools/outcome-report.tool.ts:46-70`). Strip `$schema`; top-level `oneOf` not allowed (`flattenOperationUnion`). Handler validates with the same zod schema (`route-tool-handlers.ts`, `describeZodIssues`).
2. **List**: add `buildXTool()` to `effective-tool-list.ts` (always-on block at `:165-175`, or inside the `!disabled.has('agent')` group `:186-215` so the agent toggle governs it).
3. **Dispatch**: `case X_TOOL_NAME:` in `protocol-dispatcher.ts` (examples `ptah_agent_list :2025`, `OUTCOME_REPORT_TOOL_NAME :2958`, delegating fn `:3429-3460`). Eager vs deferred: `ALWAYS_EAGER_TOOLS` `:700-715`; everything else is deferred (needs ToolSearch).
4. **Caller policy**: `mcp-caller-policy.ts` - read-only set (`:60-87`, `ptah_agent_list` at `:73`) vs `AGENT_CONTROL_TOOLS` (`:90-114`). A usage query with a refresh probe is read-only in effect but spawns a process; put it in the read-only set only if it is allowed for non-privileged callers (decision for the architect).
5. **Result budget**: `tool-result-budget.ts`: default 2000 tokens / 8000 chars (`:51-53`); override via `TOOL_RESULT_BUDGET_OVERRIDES` (`:110`) and content hint `TOOL_CONTENT_HINTS[...] = 'preformatted'` (`:146-175`) so the outline reducer does not drop body text. `ROUTE_DECIDE_RESULT_BUDGET` (25 600 tokens) shows the override style. Use `createToolSuccessResponse(request, text, deps)` (`protocol-dispatcher.ts:2046`) and `toolErrorResponse`.
6. **Stdio surface**: `mcp-stdio/agent-tool.dispatcher.ts` mirrors the agent tools (`lookupAgentLimits :291`); `agent-spawn-surface-parity.spec.ts` and `lane-mcp-gateway-parity.spec.ts` pin parity (I: confirm whether a non-agent tool needs a stdio twin).
7. **Namespace**: new `execute_code` namespace or method is optional; `agent` namespace in `namespace-builders/agent-namespace.builder.ts` (`limits` at `:1101`); types in `code-execution/types.ts:368`; help text in `namespace-builders/system-namespace.builders.ts`.
8. **Docs**: `apps/ptah-docs/src/content/docs/mcp-and-skills/ptah-tools.md` and `agents/*.md` list tools; `libs/backend/agent-sdk/src/lib/prompt-harness/ptah-core-prompt.ts` and `permission/plan-lane-tool-policy.ts` name tools (check whether a plan-mode lane must be allowed to call it).

Tests that pin the tool list / contract (V by grep for `ptah_outcome_report`):
- `mcp-core/__snapshots__/effective-tool-list.spec.ts.snap` (+ `effective-tool-list.spec.ts`) - snapshot of definitions.
- `mcp-core/mcp-contract.sweep.spec.ts` (tool entry `:1529`, name list `:1712`, size budget `:2700`).
- `mcp-core/antigravity-tool-compaction.budget.spec.ts:18`, `mcp-core/eager-tool-definitions.budget.spec.ts`, `mcp-core/tool-result-budget.spec.ts`.
- `mcp-core/protocol-dispatcher.spec.ts`, `mcp-caller-policy.spec.ts`, `mcp-mandate-manifest.spec.ts`, `mcp-language-coverage.spec.ts`, `vendor-roster-drift.spec.ts`, `index.barrel.spec.ts`.
- `libs/backend/agent-sdk/src/lib/helpers/__fixtures__/sdk-query-options-builder.golden.json` contains tool names (I: golden fixture of allowed tools; update if the tool is allow-listed there).

**Electron host wiring (DI) for services a tool needs** (V):
- `PtahAPIBuilder` (`ptah-api-builder.service.ts`) already receives `LANE_LIMIT_LOOKUP` optionally (`:572-573`) and `LANE_OUTCOME_TOKENS.STORE`/`PIPELINE` via container (`:1473-1478`). It builds the `agent` namespace with `getLaneLimits` (`:887`).
- Tokens: `AUTH_PROVIDERS_TOKENS.PLAN_USAGE_SERVICE`, `PLAN_LIMIT_LEDGER` (`libs/backend/auth-providers-tokens/src/lib/tokens.ts:24-26`; registered `libs/backend/auth-providers/src/lib/di/register.ts:392-410`); `CLI_AGENT_RUNTIME_TOKENS.LANE_LIMIT_LOOKUP`, `LANE_OWNER_RESOLVER` (`cli-agent-runtime/src/lib/di/tokens.ts:97-99`, registered `di/register.ts:286-294,396-401`); `LANE_OUTCOME_TOKENS.READER` (registered by `registerLaneOutcomeServices`, `apps/ptah-electron/src/di/phase-2-libraries.ts:437-441`).
- Cheapest wiring: extend `LaneLimitLookupService` (already DI-resolved in Electron) rather than introduce a new token; inject the outcome reader into the new tool handler through the same `container.isRegistered(...)` optional-resolve pattern used at `ptah-api-builder.service.ts:1473`.

## 6. Parallel work to avoid

`git -C .../provider-usage-limits` (branch `fix/provider-usage-limits`, uncommitted, about 85 files; `.ptah/specs/TASK_2026_2402_3d80/`). Touched areas (V from `git diff --stat main` / `status`):
- **auth-providers quota**: `plan-usage.service.ts` (Kimi monthly-row ledger cleanup only), `plan-limit-ledger.{service,rules,persistence}.ts` (+specs), `readers/antigravity-usage.parser.ts`, `readers/kimi-cli-usage.source.ts` (+specs).
- **acp-runtime**: `acp-session-helpers.ts`, `acp-session-runtime.ts`, `profiles/grok-acp-profile.ts`, new `kimi-native-turn-usage.ts`.
- **agent-sdk provider-session** usage ledger/capture, `session-metadata-store.ts`, `session-stats/session-usage-sink.ts`; **persistence-sqlite** session-store (stats repo, migrations, usage cursor); **platform-core** `session-usage-sink.interface.ts`; **provider-session-contracts** `index.ts`, new `kimi-wire-usage.ts`.
- **usage-analytics**: `usage-pricing`, `usage-summary`, `usage-source.types.ts`, `sources/{grok,kimi}.source.ts`.
- **shared**: `types/plan-limit.types.ts` (adds `PlanLimitWindow.disabled?`), `types/rpc/rpc-analytics.types.ts`, `utils/plan-limits/{model-pools,plan-limit-format,index}.ts` and new `limit-badges.ts`, `limit-row-identity.ts`, `limits-format.ts`, `limits-view.ts`; `utils/pricing.utils.ts`; `providers/usage-attribution.ts`.
- **frontend**: about 41 files (dashboard plan-limits panel, chat-ui session stats).
- **Not touched**: `vscode-lm-tools/**`, `cli-agent-runtime/**` (only one spec), `rpc-handlers/**`, `lane-outcomes/**`, `lane-routing/**`, `agent-limit.formatter.ts`, `lane-state.ts`, `evidence-precedence.ts`.

Collision flags for our tool:
- Safe: new files under `mcp-core/tools/`, edits to `effective-tool-list.ts`, `protocol-dispatcher.ts`, `mcp-caller-policy.ts`, `tool-result-budget.ts`, `lane-limit-lookup.service.ts` (for a `refresh` option), `plan-owner-read.ts`.
- **Do not edit**: `plan-usage.service.ts`, readers, ledger files, `plan-limit.types.ts`, `shared/utils/plan-limits/index.ts` and `model-pools.ts` (both sessions edit these). If the result shape needs a new shared type, add it in a new file (for example `libs/shared/src/lib/types/lane-usage-report.types.ts`) and export it from a different barrel line; expect a merge conflict on `libs/shared/src/lib/utils/plan-limits/index.ts` if we touch it.
- Rebase after the other PR lands: Kimi/Antigravity window parsing and `disabled` windows change what `windows[]` contains.

## Design inputs for the tool

### Minimal services to call (all already DI-registered in Electron)
1. `LaneLimitLookupService.lookup(rows, {deadlineMs, allowCliFallback:true, signal})` for per-lane owner + snapshot + engine state (via `ptah.agent.list()` rows, same as `ptah_agent_list`). Add a **`refresh?: boolean`** option, passed through `readLane` -> `PlanUsageService.getOwnerSnapshot(target, {refresh})` (`lane-limit-lookup.service.ts:219`). This is the only change to existing services and it is additive.
2. `PlanLimitLedgerService.snapshotFor(owner.key)` for owner evidence/cooldown, **always, including for the synthetic no-usage-source snapshots**, so the tool never answers `no usage source` when the ledger knows better.
3. `LaneOutcomeReader.recentOutcomes(laneId, {sinceMs})`, filter `failureClass==='usage-limit'` (last 24 h suggested; same evidence as TASK_2404 R21).
4. Agent registry records (`ptah.agent` status list) for `stopReason:'usage-limit'`, `stopResetAt`, `completedAt`, `quotaOwner`.
5. Formatting helpers: reuse `effectiveLaneState`, `laneBlock`, `unknownCause`, `formatLimitStatusLines`, `formatPlanLimitRows` from `agent-limit.formatter.ts` (exported) so wording matches `ptah_agent_list`.
6. Optional local spend: `UsageAnalyticsService.summarize` (heavy; scope to a short window) or `snapshot.localUsage` already on the snapshot.

### Missing per CLI (gaps the tool must label, not fix)
- grok: no account windows; only ledger evidence + local per-session spend. Distinguish "at-limit by evidence" from "no source".
- copilot: shared placeholder owner hides per-run evidence recorded under `copilot-cli#lane:<id>:<turn>`; tool should read recent outcomes/stopReason instead of the ledger for it.
- cursor, pi: no owner, no ledger writes; outcomes and `stopReason` are the only evidence.
- opencode (non-Go): forced `no-usage-source`; Go needs a key entered in Ptah.
- claude: lookup never supplies a session handle; live `/usage` unavailable, idle CLI probe only for `account` owners. Tool could pass a session id when one exists (needs a change in `plan-owner-read.ts` context, not in the readers).
- ptah-cli non-Ollama: no snapshot; outcomes only.
- antigravity: per-pool state must be reported per pool (`state.poolAlternatives`, `LanePoolState.poolKey/label`).
- Reset time: lane outcome rows have no reset; use `stopResetAt` / ledger `resetsAt` and mark `error-derived`/`estimated`.

### Proposed result shape (JSON, `preformatted`, own budget about 6 000 tokens)
```
{
  generatedAt, refreshed: boolean, deadlineMs,
  lanes: [{
    lane: "grok" | "antigravity" | "<ptahCliId>", name, family?,
    verdict: "at-limit" | "near-limit" | "confirmed-room" | "unknown",
    verdictBasis: "windows" | "owner-evidence" | "cooldown" | "recent-failure" | "none",
    why: string,                         // formatter wording, e.g. unknownCause()
    pools?: [{ key, label, verdict, windows[] }],   // antigravity
    windows: [{ label, usedPercent|null, resetsAt|null, state, provenance: "provider-api"|"provider-unofficial"|"stream-event"|"error-derived"|"estimated", observedAt }],
    source: { label: UsageSourceLabel|null, official: boolean|null, readAt|null, ageSec|null, stale: boolean, staleSince?: number },
    read: { lookup: "ok"|"no-owner"|"timeout"|"failed", status: ProviderAccountUsageStatus|null, statusReason?: string, unavailableReason?: string, cache: "hit"|"refreshed"|"unknown" },
    ownerEvidence: [{ observedAt, source, resetsAt|null, modelScope? }], cooldown?: { until },
    local: {
      recentUsageLimitFailures: [{ endedAt, agentId, model, runId }],   // outcomes, window 24h
      lastStop?: { agentId, stopReason, stopResetAt|null, at },
      spend?: { tokens, costUsd, window, source: "local-cli"|"lane-outcomes"|"provider-session-ledger" }
    },
    suggestedAction: "spawn-ok" | "spawn-with-care" | "wait-until:<iso>" | "use-alternative:<lane>" | "refresh-failed:retry-later" | "unknown:no-source, treat as risky"
  }],
  alternatives: { confirmedRoom: [], nearLimit: [], unknown: [], atLimit: [] }   // groupAlternatives()
}
```
Args schema suggestion: `{ lanes?: string[] (cli id or ptahCliId; omit = all installed), refresh?: boolean, includeLocalEvidence?: boolean (default true), recentWindowHours?: number (1-72, default 24) }`, `additionalProperties:false`.

Verdict rule (so the router and the agent see one truth): start from `effectiveLaneState`; if the result is `unknown` and any recent `usage-limit` outcome/`stopResetAt` is newer than the last successful run or its reset is still in the future, report `at-limit` with `verdictBasis:'recent-failure'` and `provenance:'error-derived'`; never report `confirmed-room` from local evidence. Bound the call: refresh probes cost a process each (Antigravity, Kimi), so run lanes in parallel under the existing per-lane deadlines (3 s / 12 s) and return partial results with `read.lookup:'timeout'`.

### Decisions left for the architect
- Whether `refresh` is allowed for all callers (antigravity probe can cost a model turn; guarded by billing-trip logic) or only privileged ones (`mcp-caller-policy.ts`).
- Whether the fix for the synthetic-snapshot gap (ledger not consulted) belongs in `lane-limit-lookup.service.ts` (our task) or the shared state engine (other session's area).
- Whether R21 (outcomes as limit evidence) is implemented once in a shared function used by both this tool and the router (recommended) or duplicated.

## Unknowns
- Exact reason grok showed "no usage source" in the 2404 session (needs the before/after `execute_code` experiment above).
- Whether `provider:getPlanLimits` accepts a refresh flag (not read in full).
- Whether stdio surface needs a twin of the new tool.
- Official status of the OpenCode Go usage endpoint (not verified against vendor docs; no web search done).
