# TASK_2026_2401_881a — Provider pricing, usage and Claude API model list

## Request (user, 2026-12-04)
1. Claude API-key provider: load models properly ("Could not load Claude API's model list" in the
   Ptah CLI tier mapping dialog), and check pricing and usage with the saved key.
2. Pricing, costs, analytics and usage for Antigravity (agy), Kimi and other CLI tools; usage cards;
   "Unknown" provider shown for Anthropic models in analytics.
3. Kimi and Antigravity not priced in chat stats sidebar or analytics page.

Screenshots: tier-mapping dialog error; Plan limits (duplicate "Claude account / Selected",
"Used: unknown", "Source unknown"); Cost share 89.9% "Unknown"; Breakdown rows "Opus 5.5 Unknown",
"__session_residual__", "__unattributed__", Antigravity models cost "—".

## Classification
- Type BUGFIX, depth Partial (ptah_route_decide pre-flight, model source, confidence 0.85/0.80).
- Pack: software. Phases: research (Explore) -> implement batches -> review -> tests -> completion.

## Gate 0.1
- Preference source: memory (cost-mode memory expired 2026-11-27; no current preference) ->
  lanes `enabled`. Approval: lane-review.
- ptah_agent_list: codex (room, weekly 29%), antigravity, opencode, grok, kimi (usage paused),
  Anubis Code (ptah-cli, Claude API); claude cli disabled.

## Known external facts
- Anthropic `GET /v1/models` (x-api-key + anthropic-version) lists models with a normal key.
- Anthropic has no pricing API; prices come from a local table.
- Usage/cost reports (`/v1/organizations/usage_report/messages`, `cost_report`) need an Admin key
  (`sk-ant-admin...`); a normal key only exposes `anthropic-ratelimit-*` response headers.
