# Context: Analytics plan limits redesign

Request: the user dislikes the Plan Limits section of the Analytics page. It looks condensed into a
small space. The user wants two different designs to select from. No Angular code before the selection.

## Why it looks condensed (measured in Electron, six sample providers)

- Container width is not the cause. The panel is 1312 px wide in a 1440 px window (page maximum 1400 px).
- The grid uses `minmax(20rem, 1fr)` with `auto-fill` (`plan-limits-panel.component.ts`), so it makes three
  columns of 416 px at 1440 px, and two columns of 461 px at 1100 px.
- Each card puts rings of 96 to 112 px in a centered group. A family provider needs two rows of rings.
- Cards stretch to the tallest card in the row. At 1440 px a card is 469 px high, but the content of a
  one-row card ends at 230 px. About half of the card is empty.
- The status and the reset are 12 px text below each ring, so the numbers that matter are small.

## Shared components

- `ptah-plan-limit-card` (ring layout) is used only by the Analytics page in production code.
- The sidebar has its own Dials and Bars components. It shares `ptah-plan-limit-usage-rows`,
  `ptah-provider-mark` and the plan-limit engine in `libs/shared`.
- A change of the card or the grid does not change the sidebar. A change of the usage rows does.

## Designs

`analytics-plan-limits-designs.html` shows both designs and the current look, dark and light, at 1100 px and
1440 px.

- A. Board: one row per provider, segment bars, one column for 5 hours and one for Weekly. Row height: 96 px.
- B. Gauge cards: two columns, the fullest window in a large ring, all windows in a list. Card height: 324 px.

State: waiting for the user to select a design.
