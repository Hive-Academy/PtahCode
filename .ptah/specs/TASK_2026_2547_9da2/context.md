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

## Decision: merge A and B, and use the full page width

The user selected the Board (A) with the circle of B. The Command Center session relayed this decision.

- One circle for each provider shows the nearest limit. Bars show the other windows. No number shows twice.
- Two provider columns from 1240 px of container width, else one (the mock used 1080 px, but the bars
  were too short there). Circle: 72 px. Row: about 127 px high.
- The page uses the full container width with a small gutter. Cards stand side by side without large empty areas.
- The look of the existing cards, charts, colors and text does not change.

`analytics-page-mock.html` shows the complete page, dark and light, at 900, 1440 and 1920 px.
It contains Electron captures of a prototype layout with sample data.

### Layout rules

DOM order: A [Daily usage, Cost quality], B [Breakdown, Top sessions], C [Cost share], D [Repository usage].
The DOM order follows the visual column order. There is no JavaScript masonry.

| Container width | Columns | Placement |
| --- | --- | --- |
| Less than 960 px | 1 | A, B, C, D |
| 960 to 1650 px | `2fr / minmax(22rem, 1fr)` | A and B in column 1, C and D in column 2 |
| From 1650 px | `5fr / 4.4fr / minmax(20rem, 2.6fr)` | A, B, C side by side, D across the full width |

Cards stretch to the row height. The Cost share list spreads its rows to fill its card.

Keep these states: loading, error, empty, refresh failed, selected, compact, stale, and repositories without usage.

State: the user approved the mock (relayed by the Command Center session). The Angular code is in this branch.

## Implementation

- `plan-limit-board-row.model.ts` turns a `PlanLimitCardVm` into one board row. `PlanLimitBoardRowComponent` shows it.
- `plan-limits-panel.component.ts` sets the column widths, so all rows and the column heads share them.
- A provider without a reading is a board row with its reason. The "Without usage readings" list is gone.
- `usage-dashboard.component.html` has three stacks. Cards keep their natural height. Only the daily usage chart,
  the cost share donut (148 to 260 px) and the provider rows (80 px maximum) absorb a height difference.
- Without repositories, the cost share stands beside the daily usage and the tables follow.
- `ptah-plan-limit-card` has no user in production now. Remove it in a later task.
- This branch does not need code from PR #1941.
