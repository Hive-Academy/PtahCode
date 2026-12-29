# Batch E · Plan limits

Implemented decisions 13a and 13b in the shared UI card and ring row and their specs. Updated the §1 card row in design-spec.md and the usage-only row in parity-inventory.md under TASK_2026_2482_d8c6 with the dated decision. No VM, RPC or identifier changes.

## Behavior and tests

- The dashboard adapter’s `apiKeyUsageOnly` emits the `API key · ` summary prefix for both connected and legacy owners. The frozen VM has no owner flags, so the card relies on this prefix. Keep it stable if the adapter copy changes. Empty API cards retain the usage reason and a single header badge and replace the muted placeholder metric with the existing compact PtahStatePanelComponent. Specs cover both empty summaries, populated spend, promoted usage and genuine no-source cards.
- Rings use `row.percent`. A confirmed hit shows 100% in the center and accessible value, even with a previous 60% estimate or no measurement. Neither case gets an estimated cue. Ordinary estimates keep their visible and accessible cues. Tests use fake windows.

## Checks from the worktree root

```sh
npx jest --config libs/frontend/ui/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/ui/src/lib/plan-limits/plan-limit-card.component.spec.ts libs/frontend/ui/src/lib/plan-limits/plan-limit-ring-row.component.spec.ts
npx tsc --noEmit --project libs/frontend/ui/tsconfig.lib.json
npx eslint libs/frontend/ui/src/lib/plan-limits/plan-limit-card.component.ts libs/frontend/ui/src/lib/plan-limits/plan-limit-card.component.spec.ts libs/frontend/ui/src/lib/plan-limits/plan-limit-ring-row.component.ts libs/frontend/ui/src/lib/plan-limits/plan-limit-ring-row.component.spec.ts
```

1. Jest exited 0. Both suites passed, 46 tests total.
2. TypeScript exited 0 with no diagnostics.
3. ESLint exited 0. It skipped `@nx/enforce-module-boundaries` for all four files because the cached project graph was unavailable.

## Coordinator visual check

Rendered app capture remains with the coordinator. Use Analytics with comfortable density and rings. Capture the whole article or ring row including the following elements.

- For both `API key · usage unavailable` and `API key · no spend recorded`, use a muted primary, empty cells, no spend rows and no pools. Capture `ptah-plan-limit-card article.plan-limit-card--quiet` containing the following panel, followed by `ptah-plan-limit-usage-rows [data-testid="plan-limit-usage-reason"]`. Verify a single `header [data-testid="plan-limit-status"]`, readable reason and no metric, spend table or ring.

```html
<ptah-state-panel data-testid="plan-limit-usage-empty" state="empty" density="compact" body="No usage recorded yet" />
```

- Check `[data-testid="plan-limit-usage-empty"] section[data-density="compact"] p` for “No usage recorded yet”. Compare a true no-source card at `article[data-testid="plan-limit-card"]:not(.plan-limit-card--quiet)` with a reason and no panel. Populated API cards should also omit the panel.
- Capture `ptah-plan-limit-ring-row [data-testid="plan-limit-ring-row"]` for confirmed hits with measuredPercent 60 and null. Check `ptah-ring [role="meter"][aria-valuenow="100"][aria-valuetext="100% · At limit"]` for a full ring and 100% center, with `[data-badge="at-limit"]` and no “Estimated usage”. Compare an ordinary estimated 32% row with `ptah-ring [role="meter"][aria-valuenow="32"]` and a visible `<span class="text-base-content-muted">Estimated usage</span>`.
