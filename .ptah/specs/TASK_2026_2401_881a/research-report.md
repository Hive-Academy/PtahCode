# Research report — TASK_2026_2401_881a

Two read-only Explore runs (Claude subagents). Paths are relative to the worktree root.

## R1 Claude API tier dialog "Could not load Claude API's model list"
- Dialog `libs/frontend/chat/src/lib/settings/providers/cli-tier-mapping-modal.component.ts:222-239`
  calls `ProvidersModelsLoader.listModels(providerId)` -> RPC `provider:listModels`.
- `provider:listModels` (`libs/backend/rpc-handlers/src/lib/handlers/provider-rpc.handlers.ts:667-702`)
  reads the global slot `provider.anthropic-api`, which nothing writes. A Ptah CLI instance keeps its
  key in `ptahCli.<agentId>` or the shared `apiKey` credential.
- Result: `ModelListError('no-key')` -> error notice. The instance Test passes because it uses its own key.
- `ptahCli:listModels {id}` (`ptah-cli-rpc.handlers.ts:322-407`) already resolves the right key
  (`resolveAgentKey` :416) and returns `{models, source, failureReason?, savedAt?, notice?, error?}`.
- The HTTP call is correct: `https://api.anthropic.com/v1/models?limit=1000`, `x-api-key`,
  `anthropic-version: 2023-06-01`, paging, `display_name` parsing.
- Pricing: `DEFAULT_MODEL_PRICING` / `ANTHROPIC_RATE_CARD` in `libs/shared/src/lib/utils/pricing.utils.ts`.
  Anthropic has no pricing API. No code reads `anthropic-ratelimit-*` headers or the Admin usage API.

## R2 Analytics attribution
- Rows are written with `providerId: event.providerId ?? 'unknown'`:
  `libs/backend/persistence-sqlite/src/lib/session-store/sqlite-session-usage-sink.ts:248,280,317`
  and `usage-cursor-repository.ts:64`.
- Main-chat Claude: `agent-sdk/.../stream-transformer.ts:1089` passes `capacityRoute?.providerId ?? null`.
  `resolveCapacityRoute` (`session-query-executor.service.ts:191-233`) returns null for proxy routes.
  The adapter knows `providerProfile?.providerId ?? capacityRoute?.providerId`
  (`sdk-agent-adapter.ts:1200,1727`) but does not hand it to the stats owner.
  `session-stats-owner.service.ts:878` hard-codes `providerId: null` (non-billable rows).
- Aliases split one vendor: `claude` (`claude-jsonl-usage-collector.ts:147`), `anthropic`
  (`claude-ledger.source.ts:158`), `claude-cli` (`claude-cli.adapter.ts:378`); `codex`
  (codex lane compositions, `CodexSource`) vs `openai-codex` (`sdk-query-runner.service.ts:405`,
  `ptah-cli-registry.ts:845,954`).
- Replay/live dedup needs an equal `provider_id` (`session-stats-repository.ts:465-493`), so the same
  usage is counted twice under two providers.
- Aggregation: `session-stats-repository.ts:772-800` groups by raw provider; `usage-summary.service.ts:76-77`.
- Renderer label: `libs/frontend/dashboard/src/lib/components/usage-dashboard/usage-formatting.ts:227-256`
  title-cases unknown ids; accent `provider-account-card/provider-accent.ts:21-47`; icon
  `PROVIDER_BRAND_SLUGS` in `libs/frontend/ui/src/lib/native/brand-mark/brand-slugs.ts`.
- Sentinels `__session_residual__` / `__unattributed__` are produced in the sink (:247,:279,:316) and
  the cursor repo (:63,:78). Only `session-stats-ledger-reader.ts:47` maps them; the dashboard passes
  them to `resolveModelDisplayName` (`pricing.utils.ts:713-723`), which returns them unchanged.
- Pricing gaps: the effort fallback in `provider-session-usage-ledger.ts:69-82` strips only
  `-(low|medium|high|xhigh)`; display ids like "Opus 5.5 (medium)" are not normalised; :461 refuses a
  variant resolving to its base. Billing modes (:51-63): antigravity/grok `subscription`, others
  incl. kimi `unknown` -> `calculateExactMessageCost` returns null (`pricing.utils.ts:420`).
  `CliSessionSource('antigravity')` always reports unavailable (`cli-session.source.ts:4-15`).
  Dashboard maps `kimi`, not `kimi-cli`.
- Plan limits stale card: `plan-owner.model.ts:140`, `plan-window.model.ts:121`,
  `provider-limit-card.view-model.ts:207,211`. Duplicate "Selected" not traced
  (`provider-account-grouping.model.ts` suspected).
