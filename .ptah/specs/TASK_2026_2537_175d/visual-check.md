# Visual check — Phase 2 (Electron, 2026-12-19)

Shot: `apps/ptah-electron-e2e/src/design-preview/plan-limits-rail.shot.ts`, 360 px dock, five owner
states (at-limit, missing-key, no-source, stale, usage-only), dark and light themes.
Each step ran under the verify lock: `npx nx build-dev ptah-electron && npx nx copy-renderer-dev ptah-electron`,
then `npx playwright test --config=design-preview.config.ts plan-limits-rail` in `apps/ptah-electron-e2e`.

| Run | State of the code | Result |
|---|---|---|
| before | Phase 1 (`79c970bf66`): lanes component and shot as on that commit | 5 passed, 10 PNGs |
| after (1) | Phase 2 (`1fa1e191c4`) | 5 passed, 20 PNGs |
| after (2) | Phase 2 plus the usage-only fix | 5 passed, 20 PNGs |

PNGs are in `screenshots/` (git-ignored): `before-rail-dense-*`, `after-rail-dense-*`,
`after-rail-ledger-*`.

## Findings

- Dials before and after: the same, except the new "Dials / Bars" group beside the title. The dial
  grid moves down by about 3 px because the header row is taller.
- Bars, at-limit: 5 hour 100 percent fills ten segments in the error ink with the reached glyph.
  Weekly 55 percent fills five segments in the done ink. Grok shows "No source", ten empty
  segments and "n/a". Both themes are legible.
- Bars, stale (not confirmed), 72 percent: seven dashed segments keep their fill and three dashed
  segments are empty. This is decision Q1.
- DEFECT found and fixed: in the usage-only state the Bars view showed "Codex (API)" with nothing
  under it, because the spend tile and the usage digest were only in the closed panel. The dials
  show both on the closed cell (`inspector-limits-dials.component.ts:79–96`). The ledger now shows
  each extra tile as a non-focusable row ("Spend $1.23") and the usage digest outside the panel.

## Phase 3: layout and density (2026-12-19)

Electron design preview, `plan-limits-rail`, prefixes `p3before` and `p3final`: 6 passed.
Six states, both views, closed and open, dark and light.

- Words in the open panel, `families` state: 118 before, 28 after (both views). Counted from the visible text.
- A provider with model families keeps one grid column.
- The Bars row prints the window name only. Before, both rows read "Gemini ...".
- DaisyUI owns the global class `stats` and clipped the panel text. The class is now `limit-table`.
- Known limit: in the Dials view an open panel stretches the neighbour cell in the same grid row.

## Phase 4: the neighbor cell keeps its box (2026-12-19)

Prefix `p4final`: 6 passed, both themes. The harness now compares the neighbor cell box before and after a panel opens.

- The open Dials panel is a grid row of its own below the cells. It repeats the full provider name once (2 more words, 30 in total).
- The inspector scroll area reserves its scrollbar width. Before, the scrollbar narrowed each cell by about 5 px.
- The neighbor stretch that phase 3 recorded is fixed.

## Phase 5: larger dials (2026-12-19)

Prefixes `p5before336`, `p5after336` (default width) and `p5after300` (minimum width): 7 passed each, both themes.

- Two cards per row, each half of the row. The dial takes half of the card width (30 px before, about 60 px at 336 px).
- The ring and the center value scale with the dial. Each card uses one dial size.
- New state `three-cards`: an odd last card keeps the size of the others.
- The harness asserts the box of the neighbor in the same row and the size of each later card.
