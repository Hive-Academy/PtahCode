# Frontend implementation — `TASK_2026_2401_881a`, batch C2 (fix 2 remainder: analytics labels)

Continues the stopped batch C subagent (handoff `.ptah/subagent-handoffs/toolu_01PPThXsR22HQ3VoMxxetoPN.md`).
Fix 1 and the fix 2 colour/brand-slug edits were already done by the predecessor and were not redone.

**Tasks completed**: provider display names, canonical-provider grouping, sentinel model labels, specs; verification of predecessor's ui and chat edits.

## Files

All under `C:\projects\PtahCode\.claude-worktrees\pricing-usage-providers\libs\frontend\dashboard\src\lib\components\usage-dashboard\`:

- MODIFIED `usage-formatting.ts` — `providerDisplayName` now maps the id through `canonicalUsageProviderId` first. Names: `unknown` -> "Unattributed", `openai-codex` (and aliases `codex`, `codex-cli`) -> "Codex", `kimi-cli` -> "Kimi", `antigravity`/`antigravity-cli` -> "Antigravity", `anthropic` (and `claude*` aliases) -> "Anthropic". `kimi` stays "Kimi Code". Dropped the now-unreachable `claude-cli`/`codex` entries. Added `usageModelDisplayName(modelId, availableModels)` = `usageSentinelModelLabel(modelId) ?? resolveModelDisplayName(...)`.
- MODIFIED `usage-summary-fold.ts` — `foldUsageSummary` keys the provider map, model key, and model `providerId` by `canonicalUsageProviderId(fact.providerId, fact.modelId)`. This means aliases merge into one provider row, one cost-share slice, one daily legend series and one breakdown row. All of these derive from the fold. The day top-model label uses `usageModelDisplayName`.
- MODIFIED `usage-summary.view-model.ts` — model rows and top sessions use `usageModelDisplayName`. Top sessions get `providerId: canonicalUsageProviderId(session.providerId, session.modelId)` so their accent and mark match the canonical row.
- MODIFIED `usage-summary.view-model.spec.ts` — 5 new tests:
  - alias names
  - sentinel model labels
  - claude-cli+anthropic and codex+openai-codex merge into one row, one series and one model row each
  - unknown provider -> "Unattributed", with sentinel rows and the day top model labelled
  - unknown provider with a Claude model -> anthropic

`usage-table-rows.ts` and `usage-dashboard.component.ts:116` were not changed. They call `providerDisplayName`, which canonicalises internally. Source ids (`claude-jsonl`, `codex-rollout`, `antigravity`, `kimi`, `claude-ledger`) are not aliases, so their labels do not change.

**Stack observed**: Angular standalone + signals (dashboard lib). These are pure TS view-model functions, with no template change. Helpers come from `@ptah-extension/shared` (`libs/shared/src/lib/providers/usage-attribution.ts`).

**Design fidelity**: no design doc; labels follow the batch brief.

**States covered**: labels only, with no new interactive states. Unknown attribution reads "Unattributed" and uses the neutral fallback mark (predecessor left `unknown` out of the brand slugs on purpose).

## Verification (worktree root, focused commands only)

- `npx jest --config libs/frontend/dashboard/jest.config.ts --runInBand --coverage=false --runTestsByPath` on usage-summary.view-model, usage-formatting, usage-table-rows, usage-dashboard.component and usage-cost-summary.component specs: **5 suites passed, 96 tests passed, 0 failed**.
- `npx jest --config libs/frontend/ui/jest.config.ts --runInBand --coverage=false --runTestsByPath` on brand-mark-barrels, brand-mark.component, brand-slugs, mark-svg.component and monogram-tile.component specs: **5 suites passed, 120 tests passed, 0 failed**.
- `npx tsc --noEmit --project libs/frontend/dashboard/tsconfig.lib.json`: exit 0.
- `npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json`: exit 0. This covers the predecessor's `cli-tier-mapping-modal.component.ts` and `cli-instance-models-loader.service.ts`.
- `npx tsc --noEmit --project libs/frontend/ui/tsconfig.lib.json`: exit 0.
- `npx eslint` on the 4 dashboard usage files, provider-accent.ts, brand-slugs.ts/.spec.ts, and the 4 chat providers files (modal, loader, both specs): **0 errors, 76 warnings**. All warnings are `no-non-null-assertion`, in the existing code and spec style of these files; exit 0.
- Not run (per brief): `npm run verify`, nx, `typecheck-templates` (no template changed), build/serve/e2e.

## Decisions

- `antigravity-cli` and `kimi-cli` are not aliased by the shared `canonicalUsageProviderId`, and `libs/shared` is off-limits. So `antigravity-cli` keeps its own row, labelled "Antigravity". If `antigravity` and `antigravity-cli` both appear, two "Antigravity" rows show. Merging them requires a shared alias (reversible, out of this batch's scope).
- `kimi` ("Kimi Code") and `kimi-cli` ("Kimi") remain distinct ids, as the handoff states.

**Plan deviations**: none.

## Open items / out-of-scope

- Fix 3 (chat stats sidebar labels) and fix 4 (plan-limits Selected/stale text) were not touched; another agent owns them.
- Possible shared follow-up: alias `antigravity-cli` -> `antigravity` (and decide on `kimi-cli` vs `kimi`) in `libs/shared/src/lib/providers/usage-attribution.ts`. That would merge their rows.
- No commit/push. Working tree left dirty.
