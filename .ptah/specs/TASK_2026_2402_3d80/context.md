# TASK_2026_2402_3d80 — Live-verify Kimi/Grok/agy usage and redesign plan limits

## Request (user, 2026-12-05)
1. Where did the last two days of pricing/usage work go? -> PR #1670 (TASK_2026_2401_881a, merged
   2026-12-05 00:32, plus 3256910f3e retry fix). It fixed Analytics pricing/attribution (Unknown
   provider, sentinel ids, Kimi/Antigravity/Codex pricing, taller plan-limit bars). It did NOT fix
   the items below.
2. Run the Electron dev app and make live calls with low-priced models to Kimi, Grok and
   Antigravity (agy); record what works and what does not in the chat session stats sidebar,
   the Analytics page and the plan-limit section.
3. Replace the plan-limit section with a polished component: proper stats, charts, date/time
   formats, badges, aligned in the available space. Antigravity must show BOTH pools
   ("Gemini Models" and "Claude and GPT models"), each with 5h and weekly windows.

## Investigation findings (read-only, 2026-12-05)
Antigravity pools: backend keeps all 4 windows (distinct keys, modelScope antigravity/gemini and
antigravity/claude-gpt). Collapses are in the UI:
- Analytics card `libs/frontend/dashboard/src/lib/components/plan-limits/provider-limit-card.view-model.ts`
  `MAX_MINI_ROWS = 2` (:39), one primary ring (:433-451), rest "+N more in Details"; rows not grouped by pool.
- Sidebar `libs/shared/src/lib/utils/plan-limits/lane-state.ts:391-400` returns only the worst pool when
  the lane model is unknown; `libs/frontend/chat-ui/.../plan-limits/lane-tiles.ts:296` uses it.
  Narrowing to the lane's own pool (`lane-state.ts:167-170`) is deliberate.
- Window maps keyed by `window.key` only (not key|modelScope) in plan-tile-view.model.ts:34-45,
  provider-limit-card.view-model.ts:430-432, plan-window.model.ts:187 (latent).
Cost/tokens:
- Grok double counted in Analytics: disk rows deduped vs ledger only for Codex/Kimi
  (`usage-summary.service.ts:298-316`).
- Grok sidebar: `readAcpUsageFields` (`acp-session-helpers.ts:14-25`) ignores Grok's
  `cachedReadTokens`/`costUsdTicks`; cache folded into input, overpriced (`grok-acp-profile.ts:105-112`).
- Basis "covered-by-subscription" lost on persistence (`provider-session-usage-capture.ts:59-64`);
  Analytics only shows "estimated at API rates" footnote.
- Sidebar prices with exact table lookup; Analytics re-prices unpriced rows with a looser lookup
  (OpenRouter first) -> sidebar "Cost unavailable" vs Analytics dollars.
- Kimi mid-turn `usage_update` dropped (`flat-stream-projector.ts:280-291`).

## Routing (ptah_route_decide gate-0.1, routeId f80351e3-a1c8-49e8-94a5-cec677681888)
| Phase | Executor |
|---|---|
| live-test | visual-reviewer subagent (opus) |
| design | ui-ux-designer subagent (sonnet) |
| backend-fix | codex lane gpt-6.2-astra |
| frontend-limits | codex lane gpt-6.2-astra |
| review | grok lane grok-4.7 |
Antigravity Claude/GPT pool is at limit at routing time -> live agy calls use a Gemini model.

## Assumptions
- "Limit section" = Analytics plan-limits panel (provider-limit-card) first, then the chat sidebar
  plan-limit tiles reuse the same window/pool view model. Electron only.
- Sidebar provider tile shows every pool, with the pool in use highlighted (recommended option;
  user did not object).
