# Gate 1 re-review — TASK_2026_2449_e79d

## Verdict

**REVISE** · 0 Blocking, 2 Serious, 2 Moderate, 1 Minor

The revised requirements cover all ten missing parity rows. Two conflicting instructions still affect which parent owns a child and whether keyboard users can reach the remaining sessions. D14–D17 stand. The plan's D17 is a separate numbering scheme (decisions.md D18).

## Finding status

References are to task-description.md unless marked Inventory (parity-inventory.md). Source filenames below are relative to `libs/frontend/canvas/src/lib/canvas-rail/` unless qualified.

| Finding # | Original severity | Resolved | Note |
|---|---|---|---|
| 1 | Serious | Partly | FA-8 and NFR-1 adopt D15 and the D17 Tab path, including header entry and cross-group arrows. Fold repair still conflicts with the shared row stop. See 2. |
| 2 | Serious | Yes | AC-2.7 and plan D14 cover persisted aliases, bounded chains, own SDK bind, failure, retry and restore. The close exception is addressed under finding 3. |
| 3 | Serious | Partly | AC-1.3–4 and AC-2.1–6 settle depth, cycles, malformed sources, precedence and ties. AC-5.4 reverses precedence on close. See 1. |
| 4 | Serious | Yes | AC-1.5, FA-3/4, AC-6.5, AC-12.5 and Inventory 8–12, 52 separate membership, visibility, jumps and all-dot order. |
| 5 | Serious | Partly | AC-9.3–10 preserve split and outside focus, cancellation and real-DOM coverage. The survivor intersection can be empty on a nonempty visible rail. See 3. |
| 6 | Serious | Partly | AC-4.11–13 and Inventory 25–27 preserve distinct counts, tooltip, naming and tint. The promised tint fixture is missing. See 4. |
| 7 | Moderate | Yes | AC-7.1–8 distinguish silent shortcuts from board refusals and specify both flat permutations, reload, position and focus. |
| 8 | Moderate | Yes | AC-4.10, FA-10 and NFR-3 cover visible geometry, extras, controls, one transition, identity and lookup bounds. |
| 9 | Moderate | Yes | AC-11.3–6 and Inventory 50–51 apply D16. With a 368 px rail and 336 px dock, 1200 leaves 496 px and 1264 leaves 560 px, the beside threshold (canvas-inspector-dock.component.ts:17,287–288). |
| 10 | Moderate | Yes | FA-12 and Inventory 1, 7, 8 distinguish tiles, chips and cross-workspace admission. |
| 11 | Moderate | Yes | Inventory 1–2, 7, 10, 19, 22, 28, 30, 36, 38, 43, 49, 56, 61 separate existing evidence from required checks. NFR-4.2 covers static exceptions. |
| 12 | Minor | Partly | Prior corrections and cross-references applied. One new chain citation stops before the guard. See 5. |

**Missing parity rows** — Verified consecutive IDs 1–72. Inventory:94–103 maps all ten entries in order to 63 press tracking, 64 detail routing, 65 compact actions, 66 callout forms, 67 suppression, 68 editors and Stop, 69 dots, 70 pane navigation, 71 animation interruption and 72 creation, empty state and write failure. Each says keep and adds a tree case. Spot checks include `../canvas-card-click.ts:1–10`, `canvas-rail.component.ts:371–385,433–452`, `canvas-rail-card.component.spec.ts:1602–1624` and `canvas-rail-flip.spec.ts:170–175`.

## New issues

1. **Serious — FA-5 AC-5.4 and plan D10 (325–327, 606).** Closing A leaves a direct organization match B and confirmed successor C. AC-2.1(d) and AC-2.7 (188–195, 226–230) choose B. “Successor first” chooses C. Replace both close instructions with “Re-run AC-2.1(a–e) on surviving tiles. Use AC-2.7 only after all direct matches miss. Otherwise an unmatched child becomes an orphan.” Assert B wins on close and after reload, then C wins when B disappears. Include malformed origin with and without valid organization, conflicting IDs and duplicate SDK ties in the resolver fixtures.
2. **Serious — FA-8/9 and NFR-1.5 (375–384, 398–410, 431–432, 517).** Fold the group holding the keyboard row while another group stays open. AC-9.6 moves the *keyboard row* to a toggle outside every tree. That leaves no treeitem designated for D17 actions. Assign displaced **DOM focus** to the toggle and the **roving row** to the next visible row, else previous. Allow zero roving rows only when none are visible. For outside Escape with a hidden selection, focus the visible roving row or the toggle if all folded. Test both folds and reverse Tab. Explicitly give other rows' actions tabindex −1 and limit activation to the originating row (decisions.md D17). The existing separation is visible in `canvas-rail.component.ts:595–604`.
3. **Moderate — FA-9 AC-9.3–5 (421–430).** Close the only visible parent P with folded child C. Before is [P], after is [C]. There is no common neighbor, folded group or empty board. Keep the intersection rule, then use the first post-close visible row for lost rail focus and a removed single-pane selection before the toggle and empty-board fallbacks. Preserve split and outside focus. Add this real-rail case to AC-9.10. See `canvas-rail-grouping.util.ts:77–90` and `canvas-board-focus.ts:84–93`.
4. **Moderate — Inventory 26 (57) and revision-gate1.md:25.** Row 25 adds a count fixture. Row 26 still cites only a relation predicate. Extend the same fixture to assert hover/focus tint in both directions and the accessible parent name with stale organization after handoff. Verify the resolved successor wins and the predecessor loses the association. Cover the organization fallback when no board parent resolves.
5. **Minor — Verified facts (92–93).** Add `session-handoff.service.ts:1637–1646` to `:1582–1584`. The latter records a possibly empty caller ID. The former actually skips the append at line 1640.

Static re-review only. No builds, tests, rendered UI checks or source edits.
