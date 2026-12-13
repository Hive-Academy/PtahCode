# Batch 2 lane brief — card, pool, row, badge, hosts and adapters

Depends on batch 1A (`PlanLimitPrimaryVm`, `PlanLimitCardVm.primary`, removal of
`PlanLimitCardVm.wide`, `LimitRowVm.amountText`, `pickPrimaryRow`, `buildLimitPrimary`, and the
two new components `ptah-plan-limit-metric` and `ptah-plan-limit-usage-rows`).

Read `design-spec.md` sections 1, 1.1, 2.2, 4, 5, 6, 8, 10, 11 and `decisions.md` C2 and C3.

## Files

| Group | Files |
|---|---|
| ui primitives | `plan-limit-card.component.ts`, `plan-limit-pool.component.ts`, `plan-limit-row.component.ts`, `plan-limit-badge.component.ts` and their specs |
| dashboard | `plan-limits-panel.component.ts`, `provider-limit-card.view-model.ts` and their specs |
| chat-ui | `provider-limit-card-vm.ts`, `provider-lane-limit-tile.component.ts`, `stats-limit-view-model.ts`, `stats-limit-view-model.types.ts` and their specs |

## Work

1. **Card** (`plan-limit-card.component.ts`): restructure into the four zones of section 1. The
   header keeps the mark, the title, the account line or chip and the `Selected` badge only. Zone
   2 is `ptah-plan-limit-metric` carrying the status badge. Zone 3 is the pools or
   `ptah-plan-limit-usage-rows`; the notice becomes the last body item. Zone 4 is a real footer in
   BOTH densities (dense: source badge, updated text, info icon). Remove
   `.plan-limit-pools--wide` and its 40 rem container query. Apply the section 5.1 gap tokens.
2. **Pool**: heading becomes `text-xs font-semibold` in sentence case. Change the heading text to
   sentence case, not only the class.
3. **Row**: grid column 3 becomes a fixed `3rem`. Line 3 starts with `amountText` when present.
   `No reading` moves to line 2. Delete `paceWarn` and `[class.text-warning]`. Dense keeps the
   reset text and badges only; the percent left and the pace move into the tooltip.
4. **Badge**: scoped `:host` re-point of `--ptah-text-caption-size` to `0.75rem` and
   `--ptah-text-caption-weight` to `600` (decision C3). No template change.
5. **Dashboard**: remove `wide` from both construction sites and the `plan-limit-card--wide`
   rule, the container query and the class binding. Build `primary` with the shared helper for
   limit cards, and per the section 2.2 case table for the usage-only, API-key and spend cases.
   Omit the promoted cell from `cells`. Update the loading skeleton to the four zones.
6. **chat-ui**: build `primary`, drop `wide`. **Retire the `.provider-card` fallback branch**
   (decision C2): `providerLimitCardVm` already accepts `snapshot: null`, so build a card view
   model for every provider and delete the hand-written branch, its `.provider-card` styles and
   its `.plan-window-row` grid. Keep the `.plan-limit-block` wrapper of TASK_2026_2451_91e5
   untouched, and keep every message the branch showed alive through `notice`.
   If retirement proves unsafe, keep the branch, apply the type scale only, and say why.

## Rules

Electron only. Type scale: only `text-2xl`, `text-sm`, `text-xs`; only `font-semibold` and
`font-normal`; only `text-base-content` and `text-base-content-muted`. No arbitrary pixel size,
no `font-medium`, no `uppercase`, no `tracking-wide`, no `text-warning` on text. No new token, no
new colour, no new chart library, no ring. Do not add any action button or shortcut. Write full
literal Tailwind class strings, never built by interpolation. Do not swallow errors. No real home
path in a committed file.

Workers run focused checks only (`npx tsc --noEmit --project <tsconfig>`,
`npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`,
`npx eslint <files>`). Never nx, never `npm run verify`, never build, serve, commit or push.
