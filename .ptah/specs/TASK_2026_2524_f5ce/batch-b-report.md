# Batch B · Frontend UI

## Item 2

The picker counts unknown tool support only when support is false and `toolUseUnknown === true`. All-unknown catalogues say “tool use unknown”. Mixed catalogues append the unknown count. Known catalogues retain their wording and singular/plural rules. Added three picker cases covering each branch, including a supported model with the unknown flag.

## Item 17

`statusBadgeFor` now skips the healthy fallback for striped rows. Explicit badges, stale, error and warning paths keep their precedence. Added the previously absent badge and row specs. They cover estimated and confirmed healthy readings, estimated exhaustion with its existing title, and both dense status renderings.

Workspace grep found two production consumers before editing.

| Consumer | How the estimate is identified |
| --- | --- |
| `PlanLimitRingRowComponent` in `plan-limit-ring-row.component.ts` | Existing `estimated()` checks stripes and a non-null measured percent. The ring prints “Estimated usage” and adds “Estimated reading.” to its accessible name. No change. |
| `PlanLimitRowComponent` in `plan-limit-row.component.ts` | Calls the helper with adjacent status and no status override. This covers dense card headlines and dense pool bars. A card source or tooltip cannot reliably label each mixed-source row. With coordinator approval, the empty badge slot now says “Estimated usage” for undimmed, striped OK readings with a percent. Reset text remains. Overrides and non-adjacent rows bypass the helper. |

For the coordinator’s visual check, use `.plan-limit-row--dense.plan-limit-row--adjacent .plan-limit-status > span.text-base-content-muted` with exact text “Estimated usage” to distinguish the reset span. The markup is `<span class="text-base-content-muted">Estimated usage</span>`. Check both the headline and expanded pool at rail width. The picker uses `[data-testid="provider-model-picker-tooluse-summary"]`. No running app or visual check was used in this lane.

## Focused checks

```sh
npx jest --config libs/frontend/ui/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/ui/src/lib/native/provider-model-picker/provider-model-picker.component.spec.ts libs/frontend/ui/src/lib/plan-limits/plan-limit-badge.component.spec.ts libs/frontend/ui/src/lib/plan-limits/plan-limit-row.component.spec.ts
npx tsc --noEmit --project libs/frontend/ui/tsconfig.lib.json
npx eslint libs/frontend/ui/src/lib/native/provider-model-picker/provider-model-picker.component.ts libs/frontend/ui/src/lib/native/provider-model-picker/provider-model-picker.component.spec.ts libs/frontend/ui/src/lib/plan-limits/plan-limit-badge.component.ts libs/frontend/ui/src/lib/plan-limits/plan-limit-badge.component.spec.ts libs/frontend/ui/src/lib/plan-limits/plan-limit-row.component.ts libs/frontend/ui/src/lib/plan-limits/plan-limit-row.component.spec.ts
```

- Jest passed all 93 tests across 3 suites. The first run had two empty row renderings. Enabling automatic change detection in the new fixture fixed both. The final run passed after aligning the picker fixture with the optional literal-true flag.
- TypeScript exited 0 with no diagnostics for the library.
- ESLint exited 0. It skipped `@nx/enforce-module-boundaries` because no cached project graph was available.
