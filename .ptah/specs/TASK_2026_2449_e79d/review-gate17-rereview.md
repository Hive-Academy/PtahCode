# Gate 1.7 design re-review for TASK_2026_2449_e79d

## Verdict

**REVISE** — 7 findings resolved, 5 partly resolved. The original tree ownership blocker is closed. Three Serious conflicts remain in the revised handoff. They affect where children go on close, which children the count represents and which Move controls keyboard users can reach.

Scope was limited to the 12 findings and their fixes. I used the approved `task-description.md` under D20 and applied D15–D17 from `decisions.md`. This was a static review of the Electron design for `apps/ptah-extension-webview`. I opened existing captures and inspected saved results. I did not launch an app or run tests.

## Finding status

| Finding # | Original severity | Resolved | Note |
|---|---|---|---|
| 1 | Blocking | Yes | D15. Header buttons are siblings of named trees, children are grouped at level 2 and there is one shared row stop. See `design-spec.md:168–216` and `prototype/index.html:333–362`. Axe evidence below. |
| 2 | Serious | Yes | D17 settles Tab to own actions, then chrome. Escape returns to the row. Activation is isolated and nested children have parent descriptions. F2 was explicitly declined. See `design-spec.md:138–166,204–209` and `prototype/index.html:313–323,460–465,480–533`. See issue 4 for a separate pointer-to-keyboard transition. |
| 3 | Serious | Partly | Both folds are ignored for compact rendering and navigation. All 12 sessions have cells and actions, and the footer fits. Selecting dots can still discard saved folds. See issue 5. |
| 4 | Serious | Partly | The old tile wins when present. Two hops, restart, cycles and unbound successors are covered. The close instruction still skips a surviving direct match. See issue 1. |
| 5 | Serious | Partly | At 352 px the compact summary, message and permission actions fit both ways. The total still conflates populations and loses the running tooltip. See issue 2. |
| 6 | Serious | Yes | `prototype/index.html:98–100,116` applies base content to selected hints, glyphs and metadata. Both selected-orphan captures show the change. The spec calls for real renderer themes in the production audit. |
| 7 | Serious | Yes | `design-spec.md:269–290` and `prototype/index.html:403–455,564,578` cover the whole moving wrapper, sibling and header paths, hidden rects, expanded simulation and instant reduced-motion reveals. Motion assessed from source. |
| 8 | Moderate | Yes | D16, AC-11.4, inventory row 51 and `design-spec.md:234–251` agree. The 640 comparison is marked counterfactual and the md budgets cover 1120, 1200 and 1264. Both pane labels are correct. |
| 9 | Moderate | Partly | The hidden override, header focus, complete counts, distinct attention rules and single reveal announcement are present. The revised fold guidance and mock still disagree on focus and node retention. See issue 4. |
| 10 | Moderate | Yes | Both themes now show the orphan, moved family and both close survivors. `prototype/index.html:56–58` supplies the horizontal chip scroller. The before files remain present. |
| 11 | Moderate | Partly | `design-spec.md:375–401` assigns indexed resolution, identity, 50-tile and 20-tile/9-running checks, focus and scrolling. The new move text omits the required position. See issues 3 and 6. |
| 12 | Minor | Yes | `design-spec.md:43–60,90,227–231` documents choices, elbow offsets, hover, scrollbar estimates and the 40 px gain. `prototype/index.html:80–89` ends the last guide at the elbow. |

**Axe evidence.** `prototype/README.md:47–53` and `design-spec.md:211–216` agree with `.ptah/tmp/rail-tree/shots3.json:30–91`. Each axe-core 4.13.0 entry has an empty violations array and passes for `aria-required-children`, `aria-required-parent` and `nested-interactive`. The six cases are expanded, parent folded, dense 352 open and folded, 56 px and light expanded. This supports the scoped prototype claim. NFR-1.9 still requires the real renderer audit including a folded status group in both themes. The saved Tab trace at lines 133–138 confirms the action then header. It ends on a button, so Escape from an action was checked in source.

## New issues

1. **Serious — A close can send a child to the wrong tree.** `design-spec.md:111,126–136,385` directs children to the successor or an orphan “in place”. AC-2.1 and AC-5.4 (`task-description.md:189–196,325–331`) explicitly cover a surviving organization match B and confirmed successor C. Replace the close row and qualify step 1 with “rerun (a)–(d) on surviving board tiles”. B wins, including after reload. Only on four misses use the newest eligible C per AC-2.7. If none qualifies, place the orphan by its own state and sort with the AC-5.2 hint. Include B versus C in the listed cases.

2. **Serious — Board count and relationship total need separate values.** `design-spec.md:63–81,320–326,364` uses `max(known, on-board)`. `prototype/index.html:220–225,270,279–297,318` instead adds off-board children. The dense example shows `⑂ 6` and `1 need +3` for four tiles and two off-board sessions. A reader must infer four. A maximum also loses a known off-board child when a newly resolved on-board child is absent from the known set. For AC-4.2/11/13 (`task-description.md:272–276,297–310`), show the board count explicitly with the ranked summary, e.g. `4 · 1 need +3`, reserving the count before ellipsis. Keep `⑂ N` for the deduplicated relationship total, including off-board-only cases. Merge by SDK identity, exclude children reassigned to a successor from the predecessor and derive off-board membership by set difference. Restore the existing `(K running)` tooltip and accessible equivalent. Name the board count separately. Keep action widths and card heights.

3. **Serious — Move loses accessible boundary controls and announces the wrong result.** `design-spec.md:114,329,398–400` hides edge items and gives only “above/below”. `prototype/index.html:516,535–545` announces rejected shortcuts. Apply AC-7.1–3/7–8 (`task-description.md:348–358,368–373`). In Manual keep both menu items focusable, with `aria-disabled="true"` and the first/last in group or under parent reason in the name and title at boundaries. Hide them in Recent. Ignore Recent and boundary shortcuts silently, reserving refusal messages for requests reaching the board. After a valid swap announce “{title} moved to position {i} of {n}” using one-based rank among group roots or that parent's children. Keep focus and scroll on the moved row.

4. **Moderate — Focus repair needs distinct paths.** `design-spec.md:155–157,398–401` gives every fold a next/previous fallback while the handoff also promises the same row. Per AC-9.6 (`task-description.md:441–449`), a parent hiding the keyboard child takes both focus and the stop. Only a group fold keeps focus on the toggle and moves the stop next, then previous, then none. Preserve focus on a still-visible row. In `prototype/index.html:357–368,482–489`, toggle hidden state on retained nodes for folds instead of replacing the entire subtree, as AC-4.4 requires. When Allow/Deny is clicked on a different row, synchronize the roving stop and its actions with the visible row receiving focus. If regrouping hides it, use visible focus repair. Otherwise Tab can skip the focused row's remaining actions.

5. **Moderate — Dot selection changes saved folds prematurely.** `design-spec.md:265–266` and `prototype/index.html:468–477,555–563`. At 56 px, selecting an already visible child deletes its saved folds and announces an opening. Selecting another family before widening leaves the first one open. Under AC-4.7–9/12 and NFR-1.8, preserve fold choices during compact navigation and selection. Restore them on widening, revealing only the final explicitly selected target if needed. Announce only an actual key or jump reveal. A passive resize alone must preserve a manual fold.

6. **Minor — Separate the performance budgets.** `design-spec.md:378–392` and `prototype/index.html:238–256` include comparison sorts within a linear-work claim. Specify O(tiles + lineage links) for indexing, resolution and aggregation, plus O(n log n) sorting separately. In the 50-tile check assert at most one tab lookup per tile plus one per lineage link. Limit identity and zero-shift assertions to unchanged layout and record zero `railShifts` delta per NFR-3 (`task-description.md:556–565`).

## Screenshots checked

Opened 20 existing Electron PNGs in `prototype/screenshots/`. Each stem below covers both `-dark.png` and `-light.png`.

| Stem | Observation |
|---|---|
| `proto-selected-orphan`, `proto-orphan` | The “Release prep 2026.12” hint is visible at 368 px in both selection states. |
| `proto-dense-callout-352-expanded`, `proto-dense-callout-352-collapsed` | Four children when open, attention mark 3 when folded. Both show total 6, compact summary and Allow/Deny/Open. |
| `proto-board720`, `proto-board640` | Rail/pane widths read 352/368 and 56/584 respectively. The latter shows automatic collapse. |
| `proto-rail56` | Compact icons and per-row triggers fit. The viewport shows ten full rows. The saved measurement at `shots3.json:139–143` confirms all 12 cells in scroll order. |
| `proto-row-actions` | Visible focus on the Design lane action trigger. |
| `proto-group-move` | Running header counts nine and the folded auth parent shows two running children. |
| `proto-close-parent` | Patch token store and Reproduce bug appear in separate groups. The latter uses the truncated compact parent hint beside permission actions. |
