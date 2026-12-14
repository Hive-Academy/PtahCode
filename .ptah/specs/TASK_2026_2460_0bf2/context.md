# TASK_2026_2460_0bf2 — context

Redesign the provider plan-limit cards so they are visually elegant, consistent and data-clear.
Host: Electron desktop app only. Branch: `feat/plan-limits-visual-redesign`.
Worktree: `.claude-worktrees/feat-plan-limits-visual-redesign-a7813883615c`.

## What the user asked for (verbatim intent)

The plan-limit cards must be "beautifully designed according to white space, visual elegance, and
proper usage of charts, numbers and progress bars".

Reported problems:

1. Cards of different providers are not alike. The structure, the size and the alignment differ.
2. The typography distracts. Too many font sizes, weights and colors compete.
3. No provider icons or visual identity. The data has no clear hierarchy.
4. The plan cards in the chat stats sidebar needed a visual container.

Explicit exclusion: do **not** add shortcut or action buttons to the cards.

## What already exists (do not revert)

- `TASK_2026_2402_3d80` wrote the current plan-limit design spec. The components cite its
  sections (`design-spec §5`, `§5.1`, `§5.3`, `§5.6`). The data model, the formats, the badge
  catalogue and the color thresholds of that spec stay valid.
- `TASK_2026_2451_91e5` / PR #1789 added the block-shadow container cards in the inspector rail.
  Commit `ee78482c50` is in this branch. Build on top of it.

## Measured evidence for the typography complaint

Type sizes used across the three plan-limit directories (non-spec sources):

| Class | Count |
|---|---|
| `text-xs` | 34 |
| `text-[11px]` | 31 |
| `text-[10.5px]` | 18 |
| `text-[10px]` | 7 |
| `text-sm` | 3 |
| `text-[11.5px]` | 2 |

Six sizes, four of them arbitrary pixel values. Weights in use: `font-semibold`, `font-medium`,
`font-normal`, plus `uppercase tracking-wide` on pool headings.

Card anatomy differs per provider class:

- Limit providers render `header -> pools -> rows -> footer`.
- Usage-only providers (Grok, API-key owners) render `header -> reason sentence -> stat cells ->
  6-column spend table -> footer`. No bars, no primary metric, a different grid.
- Antigravity renders two pools, optionally side by side (`plan-limit-card--wide`,
  `grid-column: span 2`), so its card is twice as wide as its neighbours.

No card has a primary metric. The percent value of each window is `text-xs font-semibold`, the
same prominence as the row label.

## Surfaces in scope

1. `libs/frontend/dashboard/src/lib/components/plan-limits/plan-limits-panel.component.ts`
2. `libs/frontend/ui/src/lib/plan-limits/` (card, pool, row, badge, types)
3. `libs/frontend/chat-ui/src/lib/molecules/session/plan-limits/`
4. `libs/frontend/webview-e2e-harness/src/lib/scenarios/plan-limits/`

## Available primitives (no new chart library, no new token)

`libs/frontend/ui/src/lib/charts/`: `meter`, `ring`, `donut`, `sparkline`, `stat`, `stacked-bar`,
`segment-geometry`, `chart-geometry`.
`libs/frontend/ui/src/lib/native/provider-mark/`: `ptah-provider-mark` with
`provider-marks.data.ts`.

## Phases

| Phase | Deliverable | State |
|---|---|---|
| 1 | `design-spec.md` (ui-ux-designer) | in progress |
| 2 | Shared primitives: tokens, type scale, card anatomy | pending |
| 3 | Analytics panel and inspector rail adoption | pending |
| 4 | Visual capture, review, CI | pending |

## Decisions

See `decisions.md`.
