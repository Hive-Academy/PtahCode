# Fix H — plan limits

Findings 1, 4 and 8 are fixed. All five focused checks passed.

## Changes and regression tests

- **1** — Per decision 9, PlanLimitUsageOnlyVm gains one optional field, `readonly emptyState?: 'no-usage'`. Only the no-spend branch of apiKeyUsageOnly sets it, covering both API connections and legacy owners. The card still requires zero pools, cells and spend rows and an absent or muted primary. The UI spec uses alternate summary copy for no-spend and verifies the unavailable reason and Retry with no empty panel. Dashboard tests cover both owner paths and a record with spend. RPCs, wire data and IDs are unchanged.
- **4** — A missing API key takes priority over no-open-session in the full and compact dashboard models. Both use add-key with Settings and the provider ID. The card discards cached pools. PlanLimitsPanelComponent.runAction routes add-key to openSettings(action.providerId). Tests cover a legacy credential with cached windows and both Claude and Codex CLI sessions retaining Go to chat.
- **8** — The estimated label and badge now use the same adjacentStatus gate. Row tests verify Estimated usage without an OK badge in comfortable and dense layouts and preserve OK for a confirmed reading.

## Exact checks

Ran sequentially from the worktree root. All exited 0.

### UI Jest — 42 tests passed across two suites

```sh
npx jest --config libs/frontend/ui/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/ui/src/lib/plan-limits/plan-limit-card.component.spec.ts libs/frontend/ui/src/lib/plan-limits/plan-limit-row.component.spec.ts
```

### Dashboard Jest — 45 tests passed in one suite

```sh
npx jest --config libs/frontend/dashboard/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/dashboard/src/lib/components/plan-limits/provider-limit-card.view-model.spec.ts
```

### UI TypeScript — no diagnostics

```sh
npx tsc --noEmit --project libs/frontend/ui/tsconfig.lib.json
```

### Dashboard TypeScript — no diagnostics

```sh
npx tsc --noEmit --project libs/frontend/dashboard/tsconfig.lib.json
```

### ESLint — no diagnostics

```sh
npx eslint libs/frontend/ui/src/lib/plan-limits/plan-limit-card.component.ts libs/frontend/ui/src/lib/plan-limits/plan-limit-card.types.ts libs/frontend/ui/src/lib/plan-limits/plan-limit-row.component.ts libs/frontend/ui/src/lib/plan-limits/plan-limit-card.component.spec.ts libs/frontend/ui/src/lib/plan-limits/plan-limit-row.component.spec.ts libs/frontend/dashboard/src/lib/components/plan-limits/provider-limit-card.view-model.ts libs/frontend/dashboard/src/lib/components/plan-limits/provider-limit-card.view-model.spec.ts
```

## Visual check markup

These are expected template fragments for the Electron visual check. Jest exercised the card and row DOM. No live app or screenshot check was run under the lane restrictions.

```html
<!-- Confirmed no-spend, inside .plan-limit-card--quiet on a ring card -->
<ptah-state-panel data-testid="plan-limit-usage-empty" state="empty"
  density="compact" body="No usage recorded yet" />

<!-- Unavailable API connection, no plan-limit-usage-empty element -->
<ptah-plan-limit-usage-rows [usage]="usage" [cardTitle]="c.title" [density]="density()" />
<button data-testid="plan-limit-action">Retry</button>

<!-- Missing legacy key, no cached pools -->
<button data-testid="plan-limit-action">Settings</button>

<!-- Healthy estimate with adjacentStatus enabled in either density -->
<span class="plan-limit-status">
  <span class="text-base-content-muted">Estimated usage</span>
</span>
```

Check that the unavailable reason remains readable beside Retry. For a missing key, verify “API key missing. Add it in Settings.” and Settings in both full and compact views. For CLI sessions without a missing key, verify Go to chat. Check that the estimate label fits alongside any reset text without an OK badge.
