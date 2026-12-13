# TASK_2026_2460_0bf2 — coordinator decisions

Decisions D1-D13 of `design-spec.md` section 13 are accepted as written. The entries below answer
the open questions of section 14 and record the coordinator's own calls.

## C1 — Q5, prototype and Gate 1.7: waived

No interactive prototype is produced. The wireframes of section 10 are complete, and the
`plan-limits-visual` harness renders the real Electron bundle at 280, 360 and 440 px in both
themes. The baseline capture already exists in `screenshots/before/` (60 files), so the
before-and-after comparison replaces the prototype gate. The visual review runs on those
captures.

## C2 — Q1, the `.provider-card` fallback: retire it in this task, not later

The user's first reported problem is that the cards of different providers are not alike. The
fallback path in `provider-lane-limit-tile.component.ts` is the largest structural divergence
that remains: inside one rail, a provider with a card view model renders the shared card, and a
provider without one renders a hand-written four-column grid with its own account chip, its own
badges and its own reset column.

`providerLimitCardVm` already accepts `snapshot: null`, so the adapter can build a card view
model for every provider. Retire the fallback and delete the `.provider-card` template branch.

Fallback if that proves unsafe: keep the branch, apply the type scale only (section 11), and move
the retirement to a follow-up task. Record the reason in the batch report.

## C3 — Q3, scoped caption-token override on the badge: accepted

`PlanLimitBadgeComponent` re-points `--ptah-text-caption-size` and `--ptah-text-caption-weight`
on its own `:host`. The badge has no descendant that reads those tokens for another purpose, so
the blast radius is the badge itself. This is the intended use of a scoped custom property, and
it adds no token and no global change.

## C4 — Q4, bar fill against the dark track: MEASURED, see `contrast-measurements.md`

Resolved. The measurement was taken from the rendered bundle, not from the token sources,
because the track is a `color-mix` whose real color depends on its surface.

The hand-calculated `error` concern was wrong: a reached limit fills the bar completely, so that
fill never meets a track. It measures 4.65:1 in dark and 5.56:1 in light.

The real sub-3:1 pair is `success` against the dark track at 2.85:1. It is pre-existing: the same
two colors measure 2.85:1 in the baseline capture taken before any change in this task.

No token is changed here. `--ptah-meter-track` is global and `ptah-meter` is used product-wide,
so a change affects surfaces this task has not measured. The candidate fix named earlier, raising
the dark track alpha, would move the track toward the green fill and make this pair worse. A
follow-up task should measure the track against every tone and surface and choose one value.

## C10 — The rail section headings stay as they are

Batch 2B flagged `text-[10.5px] font-semibold uppercase` on the "PLAN LIMITS" heading of
`inspector-limits-lanes.component.ts`. Five rail section headings share that exact class string.

Leave all five. They are a rail-wide section-label system one level above card content, and an
uppercase micro-label over a group is a consistent, legitimate pattern. Changing only the
plan-limits one would make the rail less consistent, which is the opposite of this task's goal,
and changing all five would reach sections this task does not own.

## C5 — Q2, glass contrast: out of scope

It stays unmeasured and is inherited from TASK_2026_2451_91e5. No remediation in this task.

## C6 — The ring gauge: not used, against the user's suggestion

The user's brief proposed a radial gauge for the primary window, with the condition "only where
it adds meaning". Decision D2 declines it, because the worst window always also renders as a row
with a bar, so a ring would encode the same percent twice and would add a fourth type size. The
primary metric is a 24 px number instead. The sparkline stays where history data exists.

Report this to the user. It is the one point where the delivered design departs from a specific
suggestion in the request.

## C8 — The italic unofficial-source chip stays

`stats-tile.styles.ts` renders a source chip of an unofficial or estimated source in italic. The
type scale of section 4 names sizes, weights and colors; it does not rule on italic.

Keep the italic. It is a semantic cue that separates an unofficial reading from an official one,
and the design spec's own principle is that color must never carry meaning alone. Removing it
would delete information, which is the opposite of the task. It is one style axis, used for one
meaning, and it does not compete with the size and weight scale.

## C9 — The shared chip constant grows from 10 px to 12 px across the whole rail

`CHIP_BASE` and `sourceChipClass` in `stats-tile.styles.ts` are shared. Moving them onto the
scale also changes `plan-window-detail.component.ts` and `session-stats-summary.component.ts`.

Accepted. Every consumer is inside the chat inspector rail, which the user named as in scope, and
one chip size across that rail is the point of the change. The batch 3 visual review must confirm
that the larger chip does not crowd the session stats summary at the 280 px rail width. If it
does, the remedy is a smaller chip padding, not a return to a fourth type size.

## C7 — Batches

Batch 1 runs two file-disjoint lanes in parallel.

| Lane | Files | Depends on |
|---|---|---|
| 1A | `libs/shared/.../limits-view.ts`, `plan-limit-card.types.ts`, the two new `ui` components, barrels | none |
| 1B | chat-ui type-scale sweep: `stats-tile.styles.ts`, `lane-usage-tile`, `lane-subtotal-tile`, `lane-detail.ts`, `plan-limit-tile.component.ts` | none |
| 2 | `plan-limit-card/pool/row/badge`, dashboard panel and view model, chat-ui adapters, fallback retirement (C2) | 1A |
| 3 | harness fixtures and scenario, contrast spec, forbidden-class guard, capture, visual review | 2 |
