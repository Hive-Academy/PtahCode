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

## Re-check after fix pass

Head `d31cc2c91e` (committed). Electron only, same method and temp workspace as "Environment" above (36 carriers, all six lanes populated).

### Environment (re-check)

- Rebuilt under the verify lock: `electron-build-p6c` (`nx build-dev ptah-electron`, exit 0, `.ptah/tmp/vr-build-p6c.log`) and `electron-build-p6c-renderer` (`nx copy-renderer-dev ptah-electron`, exit 0, `.ptah/tmp/vr-build-p6c-renderer.log`).
- Renderer chunk `dist/apps/ptah-electron/renderer/chunk-4JPLYN6I.js` contains `min-w-[240px]`. No renderer chunk contains `min-w-[260px]` any more.
- Launched with `--remote-debugging-port=9335`, driven by Playwright over CDP, widths by `Emulation.setDeviceMetricsOverride` (DPR 1; DPR 3 for card crops). Themes `ptah-glass` and `ptah-glass-light` through the theme menu. Theme restored to `ptah-glass` and verified.
- Cleanup: killed only the PIDs whose command line held port 9335 (env.exe 11032, node.exe 13396, electron.exe 26744 and 10328). One `electron.exe` is still running; it was not started by this check (no 9335 in its command line).
- Screenshots: `screenshots/recheck-*.png` (34 files): `recheck-{dark,light}-{1600,1280}-board.png`, `-1600-board-scrolled-right`, `-1600-tall`, `-card-*` (DPR 3 crops), `-hover-*`.
- Note: `git status` in the worktree shows `task-card.component.ts` and its spec as modified. I did not edit them. The build above came from those working-tree files, not only from the committed head. Please check that this edit is intended before relying on this verdict.

### Verdict: REJECTED (1 visual-breaking, 2 serious, 3 moderate). Score 6/10

The fix pass cleared the status footer and mostly cleared the age row, but moving the age into the backlog/blocked footer broke that footer at the new 240px lane width.

### Per-item results

| # | Item | Result |
| - | ---- | ------ |
| 1 | Six lanes fit at 1600, no horizontal scroll | FAIL (28px) |
| 2 | Age never alone on its own row | PARTIAL (7 of 36 cards still alone) |
| 3 | No status footer line | PASS |
| 4 | Ring track visible | IMPROVED, still under 3:1 |
| 5 | 60% borders, chips, avatar | Dark PASS; light under 3:1 on pills and badges |
| 6 | Dependency, related, updated tooltips | PASS (native `title`) |
| 7 | Todo progress bar | NOT EXERCISED |

### Findings

#### Visual breaking

**B1. Backlog and blocked card footer overflows: the age overlaps the Start button and the executor menu button is cut off.**
- Evidence: `recheck-dark-1600-board.png`, `recheck-dark-card-backlog-plain.png`, `recheck-light-card-blocked-stats.png`. All 20 footer cards (19 backlog and the blocked card) at 1600 and 1280, both themes.
- Measured (card body 190px wide, x 84 to 274): the `time` text spans 170 to 206 and the Start button spans 199 to 265, so 7px of overlap. The updated host is only 37px wide, so its text overflows it. The executor menu button ends at x=294, 20px past the body edge (16px on the blocked card, whose body is 200px). The card clips it. The person-icon button is visibly cut in half.
- Cause: footer content (Isolate toggle 62px + age + Start 66px + menu 30px + gaps) is wider than a 190px body. The row did not fit at 261px before and does not fit at 190px now.
- Fix: `task-card.component.ts` footer row (`data-testid=task-card-actions`). Let the row wrap (`flex-wrap`), or give the age `shrink-0` and move the Isolate toggle or the age to a second row, or hide the age below a container width.

#### Serious

**S1. Horizontal scroll with all six lanes populated at 1600, and the Cancelled lane is cut.**
- Evidence: `recheck-dark-1600-board.png`, `recheck-dark-1600-board-scrolled-right.png`. Lanes are 240px wide at x 64, 316, 568, 820, 1072, 1324. Scroller `scrollWidth 1532` against `clientWidth 1504` (28px scroll, `overflow-x:auto`, 16px side padding). The Cancelled lane ends at x=1564 while the scroller ends at x=1552, so the lane's right 12px (including the count badge "2") is cut. At 1280 the scrollWidth is 1532 against 1184.
- Needs 6 x 240 + 5 x 12 + 32 = 1532 against 1504. The fix needs 28px more space: 6 x 235, or a smaller gap or side padding, or `min-w-[232px]`. Note this sits against the card footer fit in B1, which also needs width.

**S2. The age is still alone on its own row in 7 of 36 cards.**
- Evidence: `recheck-dark-card-parent-ring-stats.png` ("12h ago" under the dependency and related counts), `recheck-dark-1600-board.png`.
- Pattern: it is correct on all 20 backlog and blocked cards (footer) and on most plain cards (end of the badge row, y within 1px of the badges). It wraps alone when the row before it is full:
  - badge row of type + estimate + executor, at 212 to 222px card width: "Child one of parent", "In review research", "Child two done", "Complete child A", "Complete child B" (5 cards; the age sits 20px below the badges);
  - stats strip with the ring pill (139 to 147px) or with deps + related (100 + 63px): "Parent feature with partial sub-tasks", "Parent with all sub-tasks complete" (2 cards).
- Impact: these cards are about 20px taller than needed. Type + estimate + executor is the common case for any card with an executor.
- Fix: `task-card-updated` should shrink or drop its icon when the row is full, or move to the footer line for all non-backlog cards, or hide the "ago" text and show only the number plus icon.

#### Moderate

**M1. Ring track is still below 3:1.** Track is `currentColor` at 28% (`--ptah-ring-track`). Dark 2.36:1 against `rgb(32,35,41)` (was 1.35). Light 1.79:1 against the card (was 1.4). The filled arc is 9.49:1 dark and 6.06:1 light. The "1 / 4" text carries the value, so this is not an AA failure of information, but the 3:1 non-text target is missed. A track alpha of about 36% in dark and about 50% in light would reach 3:1 (computed, not rendered).

**M2. Light-theme 60% borders are under 3:1.** Border against the adjacent card surface, dark / light:
- status pills: backlog and cancelled 5.13 / 2.97; in progress 3.86 / 2.83; blocked 3.60 / 2.99; in review 4.07 / 2.50; done 4.29 / 2.71;
- type badges: FEATURE and SAAS_INIT 4.67 / 2.80; BUGFIX 3.60 / 2.99; REFACTORING and DEVOPS 3.86 / 2.83; DOCUMENTATION 4.29 / 2.71; RESEARCH and CREATIVE 4.07 / 2.50.
- All dark values pass. In light, every state is under 3:1 (2.50 to 2.99). The text inside meets AA (light minimum 4.52:1 for in review, research and creative; dark minimum 6.25:1), so the border is secondary. Raise the light-theme border mix to about 75% to clear 3:1.

**M3. A truncated label chip is cut on both sides with no ellipsis.** `recheck-light-card-blocked-stats.png` shows "l-by-infrastructure-team-a" for `blocked-by-infrastructure-team-approval`. The chips have `justify-center truncate` with `max-w-[9rem]`, so overflow clips both ends. 2 of 20 chips are truncated (`kanban-board-layout-regression`, `blocked-by-infrastructure-team-approval`). Fix: drop `justify-center`, or put the text in an inner `truncate` span (the title already carries the full text).

#### Minor

- Executor avatar initial is 9px bold in a 16x16 disc. Contrast is 15.7:1 dark and 15.4:1 light, so it passes, but 9px is smaller than the other 11px text. Every executor name here starts with a distinct letter except `claude` and `codex`, which both show "c".
- Executor badge has no border (transparent, so no 60% border). The avatar disc carries its identity. No issue found.
- Label chips, including 1-character ones (`r`, `a`, `b`, `c`, `x`): 24x16, not truncated, text contrast 6.38:1 minimum. Chip borders against the dark card are 1.99 to 3.04 (indigo, red, orange pastel fills); the pale fills, not the borders, set the chip apart. Light borders 4.32 to 6.60.

### Item 3: status footer

0 of 36 cards have a status text line outside the status pill and the dropdown, in both themes and both widths. The `border-t` that remains belongs to the 20 footer rows (Isolate, Start). PASS.

### Item 6: tooltips

Hovering the stat on the card in both themes: `:hover` true, and `elementFromPoint` at the stat centre returns the stat, so the card's stretched link does not cover it.
- Dependencies: `Depends on: TASK_2026_9001_pa1, TASK_2026_9004_pa4` (also on the blocked card: `Depends on: TASK_2026_9006_pa6`).
- Related: `Related: TASK_2026_9005_pa5, TASK_2026_9006_pa6, TASK_2026_9007_pa7`.
- Updated: `Updated 12/6/2026, 6:42:23 AM` (hit area 59x14; 37x14 on plain cards).
- These are native `title` tooltips drawn by the OS, so CDP screenshots cannot capture the bubble. Screenshots `recheck-*-hover-*.png` show the card with the pointer on the stat. The tooltip text was verified from the attribute, not from a rendered bubble.

### Item 7: todo progress bar

Not exercised. The bar needs a linked session that reported todos. Links come from the host RPC (`TaskSessionLinksService`) and the host's session store, and the temp workspace has none. I could not seed that without creating real sessions or touching the user's data, so I did not. The sessions row and the bar remain unverified.

### Not covered

- Widths came from CDP emulation, not an OS window resize.
- Native tooltip bubbles (see item 6).
- No test was run.

## Re-check 2

Head `e0b253899e` (committed; `git status` clean). Electron only, same temp workspace (36 carriers, all six lanes populated), same CDP method as above (DPR 1 for boards and measurements, DPR 3 for card crops). Themes `ptah-glass` and `ptah-glass-light` through the theme menu; the app was restored to `ptah-glass` and verified.

### Environment (re-check 2)

- Rebuilt under the verify lock: `electron-build-p6d` (`nx build-dev ptah-electron`, exit 0, `.ptah/tmp/vr-build-p6d.log`) and `electron-build-p6d-renderer` (`nx copy-renderer-dev ptah-electron`, exit 0, `.ptah/tmp/vr-build-p6d-renderer.log`).
- Renderer chunk `dist/apps/ptah-electron/renderer/chunk-3N6ZXWJN.js` contains `task-card-stat-updated` (2 hits) and `min-w-[240px]`. The source shows `<ptah-task-card-updated>` inside `task-card-header-end` (`task-card.component.ts:313`), and `compactAge` in `task-card-stats.component.ts:74`.
- Launched with `--remote-debugging-port=9335`. Killed only the PIDs of this launch (node 1452, electron 14356, 27224, 25036); none remain.
- Screenshots: `screenshots/recheck2-*.png` (32 files): `recheck2-{dark,light}-{1600,1280}-board`, `-1600-tall`, `-1600-board-sim-spinner-warn`, and DPR 3 card crops (`-card-backlog-plain`, `-backlog-long-labels`, `-backlog-deps-related`, `-one-char-label`, `-four-labels`, `-ring-stats`, `-progress-plain`, `-in-review-ring`, `-blocked-stats`, `-in-review-plain`, `-sim-in-progress`, `-sim-in-review`).
- Measurement: per card, rects of every header item (checkbox, status pill, spinner, outcome, age, warning, menu) and every footer item, tested for containment in the card body and for pairwise overlap; `scrollWidth > clientWidth` for the pill label, the age and footer cells. Contrast uses the composited card surface as before. Raw data: `%TEMP%\vr-cards\recheck2.json`.
- Limitation: no carrier in the temp workspace has a pending write or invalid frontmatter, so the spinner and the warning triangle were simulated by inserting elements with the template's own classes into the header of every In Progress and In Review card (7 cards, both themes, both widths). The spinner shows as a plain dot in the crop because the simulation is a DOM insert. The layout result is valid, but the real spinner and warning states were not rendered by the app.

### Verdict: PASS. Score 9/10

All four prior findings are fixed. One minor remains, plus the already known board-level scroll.

### Per-item results

| # | Item | Result |
| - | ---- | ------ |
| 1 | B1: header and footer overflow or overlap | PASS |
| 2 | S2: age exactly once, in the header | PASS |
| 3 | M1: ring track at least 3:1 | PASS (dark 4.58, light 3.15) |
| 4 | M3: long label chips ellipsize, keep the start | PASS |
| 5 | No regressions on the rest of the card | PASS |

### 1. B1 header and footer

Narrowest card body: 190px (a lane with a vertical scrollbar; lanes without one are 200px). Measured on all 36 cards, both themes, both widths (144 card measurements):

- Header: 0 items outside the body, 0 overlaps, 0 clipped pill labels or ages. Header height 32px on every card. The smallest gap from the pill to the next item is 20px.
- Footer (20 backlog and blocked cards: Isolate, Start, assign): 0 items outside the body (right edge 190 at 190px bodies), 0 clipped cells or buttons. Footer height 33px on every card. Items at the 190px body: Isolate 0 to 62, Start 95 to 161, assign 160 to 190. The only overlap the script flags is the 1px join between Start and the assign button (a split button that shares its border; by design).
- Narrowest header with the longest pills plus a spinner and a warning (simulated, 7 cards): checkbox 0 to 20, pill 30 to 100 (70 wide), spinner 108, age 124, warning 142, menu 158 to 190. 0 overlaps, 0 outside, header still 32px. The pill gives way: "In Progress" shows about 39 to 47 of 59px (ends in an ellipsis), "In Review" shows 39 to 46 of 50px at 190px. With the spinner alone or the warning alone the pill has room. The truncation is the documented design (comment at `task-card.component.ts:189`), not a defect. Crops: `recheck2-dark-card-sim-in-progress.png`, `recheck2-light-card-sim-in-review.png`.
- No horizontal protrusion of any element beyond the card (`protrude` empty on all 144 measurements).

### 2. S2 age placement

36 of 36 cards, in every theme and width: exactly 1 `task-card-stat-updated`, and it is inside the header. 0 cards show an age outside the header (regex over the body text without the header). The stats strip has no age cell. Compact values seen: `1h 3h 6h 13h 1d 2d 3d 5d 7d 9d 10d 12d 19d 20d 1mo 2mo 3mo 1y`; no ` ago` suffix. Plain cards no longer carry a lone age row (card height 123 to 254px at 1600; the shortest was 123).

### 3. M1 ring track

Track `--ptah-ring-track: color-mix(in oklch, currentColor 50%, transparent)`, ring 20x20.

| Theme | Track vs card surface | Fill vs card surface | Surface |
| ----- | --------------------- | -------------------- | ------- |
| Dark | 4.58:1 (was 2.36) | 9.49:1 | rgb(32,35,41) |
| Light | 3.15:1 (was 1.79) | 6.06:1 | rgb(238,232,248) |

Both reach 3:1. Light has 0.15 of headroom.

### 4. M3 label chips

18 chips per theme and width. 2 are truncated (`kanban-board-layout-regression`, 172px of text in a 134px box; `blocked-by-infrastructure-team-approval`, 218px in 134px). Both: `text-overflow: ellipsis`, `overflow: hidden`, `white-space: nowrap`, text starts at the left edge of the text box (offset 0), the chip is 144px wide and inside the card. Crop: `recheck2-dark-card-backlog-long-labels.png`, `recheck2-dark-card-blocked-stats.png` (the "blocked-by-infrast…" chip). 1-character chips (`r`, `a`, `b`, `c`, `d`, `x`): 24x16, not truncated, text centred (offsets 3.9 to 4.9), text contrast 6.38:1 minimum over all chips. The "+1" overflow chip still renders.

### 5. Regressions

None found. Type badge, estimate, executor, ring, dependency and relation stats, title clamp and the parent crumb rendered as before in the crops. Light and dark board shots match the prior pass apart from the removed age row.

### Findings

#### Visual breaking

None.

#### Serious

None.

#### Moderate

None new. The board still scrolls horizontally with all six lanes populated (`scrollWidth 1532` against `clientWidth 1504` at 1600, and `1184` at 1280). This is the earlier S1 and is outside this card check; I did not re-assess it.

#### Minor

- The status pill's word is ellipsized when the spinner and the warning show together on a card in the In Progress or In Review lane (9 to 20px of the word is lost). The lane and the dropdown still name the status, and the pill keeps its title. Simulated, not rendered by the app.
- Light ring track margin is 0.15 above 3:1. A theme tweak could drop it below.

### Not covered

- Real pending-write spinner and frontmatter-warning states (simulated by DOM insert, see above).
- The todo progress bar and the linked-sessions row remain unexercised, as before.
- Widths came from CDP emulation, not an OS window resize. No test was run.
