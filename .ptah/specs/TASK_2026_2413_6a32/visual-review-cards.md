# Visual Review (Kanban card redesign) - TASK_2026_2413_6a32

Change under review: uncommitted card redesign in worktree `kanban-column-width` (PR #1692), `libs/frontend/tasks-ui`.
Source for expectations: `card-redesign-notes.md`, the user brief, and WCAG 2.x AA (4.5:1 text, 3:1 non-text).
No repository accessibility standard or support policy is declared for this surface, so AA applies and the viewport sample is an audit selection.

## Summary

| Metric            | Value                                                                  |
| ----------------- | ---------------------------------------------------------------------- |
| Overall score     | 8/10                                                                   |
| Verdict           | PASS (APPROVED with moderate follow-ups)                               |
| Visual breaking   | 0                                                                      |
| Serious           | 0                                                                      |
| Moderate          | 4                                                                      |
| Minor             | 4                                                                      |
| Viewports tested  | 1600x1000, 1280x800, plus 1600x2600 (tall, to see whole lanes)         |
| Themes            | ptah-glass (dark), ptah-glass-light                                    |
| Screenshots taken | 31 (see list)                                                          |
| Cards measured    | 36 (every type, estimate, label count, status, executor, rollup case)  |

Why 8: no overflow, clipping or contrast failure on any of the 36 cards in either theme, and every new element renders.
Why not 9: the updated-age row is wasted on most cards, the status is repeated twice, the ring track is nearly invisible, and the todo progress bar could not be exercised.

## Environment

- Built in the worktree under the verify lock: `electron-build-p6b` (`nx build-dev ptah-electron`, exit 0, `.ptah/tmp/vr-build-p6b.log`) and `electron-build-p6b-renderer` (`nx copy-renderer-dev ptah-electron`, exit 0, `.ptah/tmp/vr-build-p6b-renderer.log`).
- Renderer chunk `dist/apps/ptah-electron/renderer/chunk-LNW2WHJC.js` contains `min-w-[260px]`.
- Launched with `launch.js --remote-debugging-port=9335 <temp workspace>`. Driven by Playwright `connectOverCDP` from a throwaway script in `%TEMP%\vr-cards` (outside the repo). The renderer loaded from the worktree's `dist/.../renderer/index.html`.
- Viewport widths came from CDP `Emulation.setDeviceMetricsOverride` at DPR 1, because Electron does not support `Browser.setWindowBounds`.
- Data: temp workspace `%TEMP%\vr-cards\ws` with 36 carriers:
  - all 8 types, plus one with no type;
  - estimates XS, S, M, L, XL;
  - executors claude, codex, backend-developer, frontend-developer, and none;
  - 0, 1, 2, 4 labels, including `kanban-board-layout-regression`, `a-really-really-long-label-name-that-overflows`, and a 1-character label;
  - a 5-line title and an unbreakable 80-character title token;
  - parents with children: 1 of 4 (partial), 2 of 2 (complete), 3 of 12 (stress);
  - dependsOn 1, 2 and 12, and relatesTo 1, 3 and 11;
  - statuses backlog, in_progress, in_review, blocked, done, cancelled;
  - ages from 14 minutes to 1 year.
- Themes were set through the app's own theme menu. `data-theme` read `ptah-glass` and `ptah-glass-light`. The app was restored to `ptah-glass`, the theme the user had set, and verified.
- Cleanup: only the Electron and node processes whose command line held port 9335 were stopped. 0 `electron.exe` processes remain. The user's own installed Ptah processes were not touched.
- Contrast method: in-page. For each element, the background is the composite of every ancestor `background-color` (resolved through a canvas, so `color-mix`/`oklch` is handled), and the foreground is composited over it. Backdrop blur and the glass image behind the lane are not modelled. The card surface (`surface-2`) is opaque in both themes, so this is accurate for card content.

## Screenshots

Folder: `.ptah/specs/TASK_2026_2413_6a32/screenshots/`

| File | Content |
| ---- | ------- |
| `cards-dark-1600-board.png`, `cards-light-1600-board.png` | Full board, 1600x1000 |
| `cards-dark-1280-board.png`, `cards-light-1280-board.png` | Full board, 1280x800 |
| `cards-dark-1600-tall.png`, `cards-light-1600-tall.png` | 1600x2600, whole lanes |
| `cards-{dark,light}-card-parent-partial.png` | Ring 1/4, 2 deps, 3 related, 2 labels |
| `cards-{dark,light}-card-parent-complete.png` | Ring 2/2 (full ring) |
| `cards-{dark,light}-card-stress-stats.png` | 3/12 ring, 12 deps, 11 related, age 1y |
| `cards-{dark,light}-card-long-title-4labels.png` | 3-line clamp, 4 labels (3 chips and `+1`) |
| `cards-{dark,light}-card-deps-related.png`, `-blocked.png`, `-cancelled.png`, `-no-type.png`, `-short-xs.png`, `-xl-unbreakable.png`, `-four-labels.png`, `-devops-two-labels.png` | Other content shapes at 1280 (lane 260, card 232) |
| `cards-{dark,light}-zoom3x-{partial,complete,stress}-meta-stats.png` | Zoom on the meta row, ring and stats |

## Findings

### Visual breaking

None.

### Serious

None.

### Moderate

#### M1. The "updated" age takes its own row on most cards

- Evidence: `cards-dark-card-short-xs.png`, `cards-dark-1600-board.png`. 30 of 36 cards have no other stat. The `ml-auto` updated cell sits alone, right-aligned, in the stats strip (14px of strip, plus the 8px `gap-2`). Measured `statRows=1` and `updAlone=true` on those cards.
- Impact: every plain card is about 22px taller than it needs to be, and the board looks sparser than the "dense, elegant" intent. The age floats under the badges with nothing next to it.
- Fix: `libs/frontend/tasks-ui/src/lib/components/board/task-card-stats.component.ts:113`. Do not give the updated cell its own row. Either:
  - move the cell into the footer row of `task-card.component.ts` (the "In Progress"/"Done" status line) with `ml-auto`; or
  - when the strip has no other cell, render the age inline at the end of the meta row (`task-card.component.ts` around line 440).

#### M2. Status is stated twice on the same card

- Evidence: `cards-dark-card-blocked.png` and `cards-dark-1600-board.png`. The status pill at the top ("In Progress") and the footer line ("In Progress", icon) say the same thing on every card in a non-backlog lane.
- Impact: redundant information that costs 24px of height per card. The lane header already names the status too, so it appears three times.
- Fix: drop the footer status line for lanes whose status equals the pill (`task-card.component.ts`, the footer div with `border-t border-surface-border pt-2`), or keep it only when a card is shown out of its lane (list or filtered views).

#### M3. The sub-task ring track is almost invisible

- Evidence: `cards-dark-zoom3x-partial-meta-stats.png`, `cards-light-zoom3x-partial-meta-stats.png`. The ring is 20x20. Dark track `rgba(255,255,255,0.11)` on `rgb(32,35,41)` is about 1.35:1. Light track `oklch(.236 .054 289 / .14)` on `rgb(238,232,248)` is about 1.4:1. The filled arc passes (green `95,224,160` on `32,35,41`, about 9:1, and light `15,100,52` on `238,232,248`, about 7:1).
- Impact: the 1/4 ring reads as a short arc rather than a gauge, so it does not give the "proper chart" look. The track is below 3:1, but the "1 / 4" text carries the value, so this is a quality gap and not an AA failure.
- Fix: in `task-card-stats.component.ts:54`, on `<ptah-ring>` add `class="[--ptah-ring-track:color-mix(in_oklch,currentColor_28%,transparent)]"` (the ring reads `var(--ptah-ring-track, var(--surface-border-strong))` in `libs/frontend/ui/src/lib/charts/ring.component.ts`). Consider `size` larger than inline (24px) so the 25% arc is more legible.

#### M4. Six populated lanes need horizontal scroll at both widths, and the Cancelled lane is cut off

- Evidence: `cards-dark-1600-board.png`. The lane container has `scrollWidth 1652` against `clientWidth 1504` at 1600, and `1652` against `1184` at 1280. That equals 6 x 260 + 5 x 12 + 32. The Cancelled lane starts at x=1425 and is cut at the edge.
- Impact: with a populated Cancelled lane, the right-most lane is partly off-screen even at 1600. With the empty 58px rail, 5 lanes fit at 1600 (about 1450 needed against 1504 available), but not at 1280.
- Fix: this is a consequence of the new 260px minimum (`task-column.component.ts` host `min-w-[260px]`), so it is by design. If the 1600 case matters, use `min-w-[240px]` (6 x 240 + 62 + 32 = 1534, which still does not fit, so also collapse Cancelled by default) or accept the scroll.

### Minor

- **m1.** Label chips cut hard at `max-w-[7.5rem]`: `blocked-by-infrastruc`, `kanban-board-layout` (`cards-dark-card-blocked.png`). The full text is in the `title`. Fix: `task-card.component.ts:539`, widen to `max-w-[9rem]`, or keep it as is.
- **m2.** The executor avatar initial is `text-[8px]` (`task-card.component.ts:497`). It is `aria-hidden` and repeats the name that follows, so there is no WCAG impact. It is hard to read, though. Fix: `text-[9px]` on a `h-4 w-4` disc.
- **m3.** A 1-character label (`r`) renders as a small circle (`cards-dark-1600-board.png`, third Backlog card). It is legible but looks like a stray dot. Fix: add `min-w-[1.5rem] justify-center` to the chip class in `labelChipClass`.
- **m4.** Non-text edges of the status pill and type badge are faint: dark 2.6 to 3.5:1, light 1.95 to 2.2:1 for the status pill, 1.8 to 2.9:1 for the type badge. The word is the carrier, so the 1.4.11 exemption applies and this is not a failure. If the edge should read as a shape, raise `currentColor_45%` to `_60%` in `task-card.component.ts:261-265` and in `TASK_TYPE_TONES`.

## Contrast (WCAG AA)

Worst case over all 36 cards, each theme (n is the number of measured elements).

| Element | Dark min | Light min | Threshold | Result |
| ------- | -------- | --------- | --------- | ------ |
| Status pill text (11px, over the 10% tint) | 6.25:1 (Blocked, red) | **4.52:1** (In Review, amber `143,82,0` on `229,216,223`) | 4.5 | Pass. Light has 0.02 of headroom; the other statuses pass at 5.2 to 6.7. |
| Type badge text (11px) | 6.25:1 (BUGFIX) | **4.52:1** (RESEARCH, amber) | 4.5 | Pass. Same amber as above; FEATURE is 5.68, BUGFIX 5.34 and DOCUMENTATION about 5.2 in light. |
| Estimate pill (11px mono) | 10.43:1 | 11.56:1 | 4.5 | Pass |
| Executor pill text | 10.43:1 | 11.56:1 | 4.5 | Pass |
| 11px meta: folder id, updated age, stat words (`text-base-content-muted`) | 11.7:1 | 7.86:1 | 4.5 | Pass |
| Footer status line (11px) | 9.49:1 (Done) | 6.06:1 (Done) | 4.5 | Pass |
| Label chips (hand-audited classes) | 6.38:1 (orange) | 6.38:1 | 4.5 | Pass |
| Title (13px) and stat numbers (12px) | 14.05:1 | 14.05:1 | 4.5 | Pass |
| Ring fill vs surface (non-text) | about 9:1 | about 7:1 | 3 | Pass |
| Ring track vs surface (non-text) | about 1.35:1 | about 1.4:1 | 3 | Below 3 (see M3). It is not the information carrier; the text is. |
| Status pill edge (non-text) | 2.61 to 3.52:1 | 1.95 to 2.23:1 | 3 | Below 3. Exempt, since the word carries the status (m4). |
| Type badge edge (non-text) | 2.34 to 2.85:1 | 1.79 to 2.03:1 | 3 | Below 3. Exempt, since the word and glyph carry the type (m4). |

Values below 4.5:1 for text: none. Tell the design owner that the light amber (`143,82,0`) is the weakest pair and sits 0.02 above the line.
Caveat: backdrop blur or a translucent surface under a card was not modelled. The cards sit on opaque `surface-2`, so it does not affect these numbers.

## Layout checks

At 1280 and 1600 the lane is 260px and the card is 232px (242px in the scroll-gutter-free Cancelled lane).

| Check | Result |
| ----- | ------ |
| Any element wider than its card (36 cards x 2 themes x 3 viewports) | 0 |
| Title 3-line clamp | Works. The 5-line title clamps at 3 lines with an ellipsis (`cards-light-card-long-title-4labels.png`). The unbreakable token truncates to `extremely_long_unbreakable_iden` without overflow. |
| Truncated badges | Only long labels (m1). No executor or type badge was clipped. |
| Meta row | 1 row for most. 2 rows when a long executor is present (`backend-developer`): the executor moves to row 2, left-aligned, so the layout stays tidy. |
| Labels | 4 labels show 3 chips and `+1`, over 2 rows. No overflow. |
| Stats strip at 232px | The ring pill, `N dependencies` and `N related`, and the age break onto up to 3 rows (62px) on parents. 12 dependencies and 11 related still fit on one row (`cards-dark-card-stress-stats.png`). No text clips or overlaps. |
| Rings | 1/4 (25 of 100 dash), 2/2 and 3/12 render with the right arc length in both themes. The complete ring is a full circle with no check mark. |
| Estimate ticks | 5 ascending bars, correct count per size (XS to XL), correct in both themes. |
| No-type card | `no type` warn badge with a triangle glyph renders. |
| Cancelled and blocked cards | Pill, badges and footer render in the right tones in both themes. |
| Row alignment | Header, crumb, title, id, meta, labels, stats and footer share left padding. No misalignment found. |

## Prototype fidelity

- Approved prototype: none in the task folder. Not applicable.
- Before/after comparison: the previous pass of this task (`visual-review.md`) holds the lane-width before/after shots. Those were of the old 220px card. A card-level before capture for the new design was not part of this brief, so no regression comparison is claimed beyond the lane-width review.

## Not covered (residual uncertainty)

- **Todo progress bar in the linked-sessions row.** The temp workspace had no linked sessions, so the new bar was not rendered and not verified. The sessions row and its 11px text were not exercised. Please test this with a task that has a linked session with a todo list.
- Hover, focus ring, roving focus and the status dropdown on the new elements were not captured.
- Widths came from CDP emulation, not an OS window resize.
- No test was run, as the brief required.

## Verdict

- Recommendation: **PASS (APPROVE)**, 8/10, confidence MEDIUM-HIGH (HIGH for everything measured, MEDIUM because of the unverified todo bar).
- Key concern: M1 and M2 together make plain cards taller and sparser than they need to be. M3 limits the "chart" feel of the ring.

## Decisions

- **Viewport widths.** Used 1600x1000 and 1280x800 as asked, plus a 1600x2600 view for whole-lane review. Reversible: yes.
- **Contrast backgrounds.** Used the composited card surface and not the glass backdrop. Reason: the card is opaque. Reversible: yes.
- **Stress data.** Added one parent with 12 sub-tasks and 12 dependencies and 11 related (not in the brief) to test strip wrapping at 260px.
