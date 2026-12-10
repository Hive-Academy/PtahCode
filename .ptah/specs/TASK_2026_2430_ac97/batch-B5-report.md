# Batch B5 Report — Child sessions honour caps, opt-in keyword promotion, and `RoutingRulesModelCap` (issue #1734 item 5)

Worktree: `/home/amun/ptah-extension/.claude-worktrees/lane-routing-burn-1734` (branch `feat/lane-routing-burn-1734`).
All edits are strictly inside `libs/backend/lane-routing`. Neither `libs/backend/platform-core` nor `libs/backend/cli-agent-runtime` needed edits (`agentOrchestration.childKeywordPromotion` with default `false` already existed from B1; `child-setting-resolution.ts` and `child-setting-router.port.ts` stay untouched).

## Skill availability

- The plan mentions `nx-workspace-architect`, `zod`, `typescript-advanced-types`, and `javascript-typescript-jest`. None of those skills were available in this session's `<skills>` list (only built-in Antigravity skills were present); reported per lane policy.

## Files changed

### Created
- `libs/backend/lane-routing/src/lib/scope/routing-rules-model-cap.ts`: `RoutingRulesModelCap` implementing `ScheduledModelCapPort` (`@ptah-extension/shared`).
- `libs/backend/lane-routing/src/lib/scope/routing-rules-model-cap.spec.ts`: unit tests covering global caps, tier-3 clamping, clamp-down-only semantics, ignored scoped rules, precedence, `workspaceRoot` forwarding, and error degradation.
- `.ptah/specs/TASK_2026_2430_ac97/batch-B5-report.md`: this report.

### Modified
- `libs/backend/lane-routing/src/lib/child-session/child-model-tier.ts` (+ `.spec.ts`):
  - Exported `MODEL_TIER_TO_CHILD_TIER` (`haiku: 0, sonnet: 1, opus: 2`) and `modelTierToChildTier(tier)`.
  - Extended `childModelCandidates(models, floor, maxTier?)` so both the effective floor and fallback tiers in `TIER_ORDER` are clamped to `<= maxTier` when `maxTier` is supplied (preventing upward promotion above the cap and never admitting tier-3 pin-only models).
- `libs/backend/lane-routing/src/lib/child-session/child-setting-rule.ts` (+ `.spec.ts`):
  - Added `maxTier?: ChildModelTier` and `keywordPromotion?: boolean` to `ChildSettingInput`.
  - Gated the `deep-work-text` keyword branch behind `keywordPromotion === true` (default OFF per D7).
  - Clamped `tier = Math.min(tier, maxTier)` after rule selection and passed `maxTier` to `childModelCandidates`.
- `libs/backend/lane-routing/src/lib/child-session/child-setting-router.service.ts` (+ `.spec.ts`):
  - Added optional constructor parameters `rules?: Pick<RoutingRulesSetting, 'read'>` and `settings?: ChildSettingRouterSettings` (`{ keywordPromotion(): boolean }`), preserving backwards compatibility for existing callers and `platform-cli`/`cli-engine`.
  - Awaits `rules.read(workspaceRoot?)` and matches via `matchRoutingRule({ kind: validPhaseKind }, 'FEATURE', rulesWithoutTaskType)` when `phaseKind` is a `PHASE_KINDS` member, or matches global rules (`match: {}` with no `kind`/`shape`/`taskType`/`role`) when `phaseKind` is absent or not in `PHASE_KINDS`.
  - Maps `set.maxTier` via `modelTierToChildTier`, clamps `floor` and `modelOptions` so the decision model cannot pick above the cap, and extends `clampChildSettingDecision` to reject decision-model selections above `maxTier` or tier-3 pin-only models (while preserving explicit `input.model` pins with `modelSource: 'pin'`).
  - Degrades to uncapped ranking with a warning log if reading routing rules throws.
- `libs/backend/lane-routing/src/lib/scope/routing-toggle-settings.ts`:
  - Added `ChildKeywordPromotionSetting` reading `ptah.agentOrchestration.childKeywordPromotion` (strict `=== true`, default `false`, degrades to `false` with warning on error).
- `libs/backend/lane-routing/src/lib/di/tokens.ts`:
  - Added `LANE_ROUTING_TOKENS.ROUTING_RULES_MODEL_CAP`.
- `libs/backend/lane-routing/src/lib/di/register.ts`:
  - Shared one per-container `WorkspaceRoutingOverridesReader` (optional `FILE_SYSTEM_PROVIDER`) and one per-container `RoutingRulesSetting` across `RouteDecideService`, `ChildSettingRouterService`, and `RoutingRulesModelCap`.
  - Wired `RoutingRulesSetting` and `ChildKeywordPromotionSetting` into `CHILD_SETTING_ROUTER` and registered `ROUTING_RULES_MODEL_CAP`.
- `libs/backend/lane-routing/src/index.ts`:
  - Exported `RoutingRulesModelCap`, `type ChildSettingRouterSettings`, and `type ChildModelTier`.

## Design notes

- **Global rules on child sessions without `phaseKind`**: When `phaseKind` is omitted or not a `PHASE_KINDS` member, `matchChildRoutingRule` still matches global rules (`match: {}` with no `kind`/`shape`/`taskType`/`role`) so a global `maxTier: 'sonnet'` rule caps untyped child sessions (matching acceptance). Rules with `match.taskType`, `match.shape`, or `match.role` never match child sessions because child sessions do not carry those attributes.
- **`RoutingRulesModelCap` rule filter & clamped model output**: Cron runs have no phase `kind`, `shape`, `taskType`, or `role`, so only global rules (none of those four match fields set) apply, with first-match-wins precedence (matching `matchRoutingRule` and workspace overlay ordering). When a model's `childModelTier` (including tier-3 Fable/Astra) exceeds `maxTier`, `capModel` returns `{ model: maxTierName, capped: true }` (`'haiku' | 'sonnet' | 'opus'`), which `ModelResolver.resolve` maps to the active provider's concrete model on both native Claude and third-party proxy providers. Models at or below the cap, or unranked ids (`'default'`), return `{ model, capped: false }` (clamp down only).
- **Handoff to B6b**: `LANE_ROUTING_TOKENS.ROUTING_RULES_MODEL_CAP` (and public class export `RoutingRulesModelCap`) are registered in `registerLaneRoutingServices` and ready for B6b to bind to `CRON_TOKENS.CRON_MODEL_CAP` in `apps/ptah-electron/src/di/phase-2-libraries.ts`.

## Checks

1. **Focused Jest tests** — **PASS** (`exit 0`, 6/6 suites, 132/132 tests)
   ```bash
   npx jest --config libs/backend/lane-routing/jest.config.ts --runInBand --coverage=false --runTestsByPath \
     libs/backend/lane-routing/src/lib/child-session/child-model-tier.spec.ts \
     libs/backend/lane-routing/src/lib/child-session/child-setting-rule.spec.ts \
     libs/backend/lane-routing/src/lib/child-session/child-setting-router.service.spec.ts \
     libs/backend/lane-routing/src/lib/scope/routing-rules-model-cap.spec.ts \
     libs/backend/lane-routing/src/lib/di/register.spec.ts \
     libs/backend/lane-routing/src/lib/scope/routing-guidance-setting.spec.ts
   ```
   - `child-model-tier.spec.ts`: PASS
   - `child-setting-rule.spec.ts`: PASS
   - `child-setting-router.service.spec.ts`: PASS
   - `routing-rules-model-cap.spec.ts`: PASS
   - `register.spec.ts`: PASS
   - `routing-guidance-setting.spec.ts`: PASS

2. **TypeScript typecheck (`tsconfig.lib.json`)** — **PASS** (`exit 0`, 0 errors)
   ```bash
   npx tsc --noEmit --project libs/backend/lane-routing/tsconfig.lib.json
   ```

3. **TypeScript typecheck (`tsconfig.spec.json`)** — **PASS** (`exit 0`, 0 errors)
   ```bash
   npx tsc --noEmit --project libs/backend/lane-routing/tsconfig.spec.json
   ```

4. **ESLint on all 12 changed/created files** — **PASS** (`exit 0`, 0 errors, 0 warnings)
   ```bash
   npx eslint \
     libs/backend/lane-routing/src/lib/child-session/child-model-tier.ts \
     libs/backend/lane-routing/src/lib/child-session/child-model-tier.spec.ts \
     libs/backend/lane-routing/src/lib/child-session/child-setting-rule.ts \
     libs/backend/lane-routing/src/lib/child-session/child-setting-rule.spec.ts \
     libs/backend/lane-routing/src/lib/child-session/child-setting-router.service.ts \
     libs/backend/lane-routing/src/lib/child-session/child-setting-router.service.spec.ts \
     libs/backend/lane-routing/src/lib/scope/routing-toggle-settings.ts \
     libs/backend/lane-routing/src/lib/scope/routing-rules-model-cap.ts \
     libs/backend/lane-routing/src/lib/scope/routing-rules-model-cap.spec.ts \
     libs/backend/lane-routing/src/lib/di/tokens.ts \
     libs/backend/lane-routing/src/lib/di/register.ts \
     libs/backend/lane-routing/src/index.ts
   ```

## Open questions / follow-ups

- None blocking. Ready for Wave 4 coordinator union verification and Wave 5 (`B6b`) Electron `CRON_MODEL_CAP` binding.
