# Batch B1 report - Shared facts + settings

## Files (all under libs/)
CREATED (shared/src/lib): types/lane-facts.types.ts, types/model-cap.types.ts, utils/lane-health.ts, lane-burn.ts, lane-billing.ts, lane-facts.ts + specs lane-health/lane-burn/lane-billing/lane-facts.spec.ts.
MODIFIED: shared/src/index.ts (export the two new type files; there is no types/index.ts), shared/src/lib/utils/index.ts (exports), utils/lane-limit-evidence.ts (outcomes row `& {durationMs?: number | null}`, optional), backend/platform-core/src/file-settings-keys.ts, file-settings-manager.ts (ROUTING_KEYS += burnRatePenalty, laneHealthBreaker, routingGuidance), file-settings-keys.spec.ts.

## Design notes
- Health: newest-first walk in the lookback; crash/auth, or failed/no-deliverable with durationMs <= 60s count; delivered/unverified end the streak; other outcomes are skipped. Unhealthy while streak >= 3 and now < newestFailure + 15 min. Missing/null durationMs = not fast (F3).
- Burn: undefined when usedPct/resetsAt/duration is missing, or the reset already passed (so the burn term is 0, D8). Thresholds as in the plan.
- Plan deviation: `laneBillingMode` reads `statusReason` (not `status`) for 'api-key-no-subscription-quota'; `status` is a different type, and the plan's field name did not compile.
- `LaneLimitState` values are 'at-limit' | 'near-limit' | 'confirmed-room' | 'unknown'.
- `formatLaneFactsCompact(facts, now?)` takes an optional `now` so the reset text can be rendered.
- Settings: defaults burnRatePenalty=true, laneHealthBreaker=true, routingGuidance='', childKeywordPromotion=false, cron.defaultModel=''. The 1000-char clamp of routingGuidance is for the reader (B3).
- lane-limit-evidence dependents: the widening is optional only, so existing callers compile; lane-routing, vscode-lm-tools, platform-cli and cli-engine typecheck is green.

## Verify
- `npm run verify -- --related -p shared,platform-core`: 2/2 tasks succeeded (an earlier run failed on the `status` typo; fixed).
- `npm run verify -- -t lint,typecheck -p shared,platform-core,lane-routing,vscode-lm-tools,platform-cli,cli-engine`: 12/12 tasks succeeded (6 projects x 2).
