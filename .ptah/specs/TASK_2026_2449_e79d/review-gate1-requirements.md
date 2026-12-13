# Gate 1 requirements review — TASK_2026_2449_e79d

## Verdict

REVISE

**0 Blocking · 6 Serious · 5 Moderate · 1 Minor**

The two-level tree within the four existing groups and the 384 / 368 / 352 px bands match context.md:5–8,16–26 and decisions.md D10. The parent brief explains roll-up, orphan hints, keyboard, themes and motion. D9 explicitly adds renderer handoffs. I found no unexplained expansion of product scope and no explicit removal in parity-inventory.md:95–100. Keyboard access, off-board relationships and close behavior could still disappear under the current wording. Resolve the six Serious findings before architecture.

Reviewed all 12 functional areas, the non-functional requirements, all 62 inventory rows and the cited renderer, store, shared and backend paths. This is a static review for the Electron renderer in `apps/ptah-extension-webview`. I checked spec names and selected assertions. No builds, tests, diagnostics or visual checks ran.

**Logic questions**

- **How can this fail silently?** A folded child's state can drop out of group placement or its hidden request can still suppress a snackbar.
- **What user action exposes it?** Fold a parent, jump to the already selected child, then close a nearby row. The selected id may never change and mounted hidden cards can receive the next focus attempt.
- **Which input produces a wrong answer?** A discarded origin with a valid organization parent, duplicate SDK tabs, or a null SDK id matched against another draft.
- **What if a dependency fails?** A pre-launch handoff event can leave a visible failed tab. Lost renderer history can leave no provable successor after restart.
- **What is missing?** A consistent interaction model, explicit data precedence under failure and parity evidence for the behaviors listed below.

## Findings

References use task-description.md unless prefixed by Inventory (parity-inventory.md). Rail, Board and Card mean `canvas-rail.component.ts`, `canvas-rail-board.component.ts` and `canvas-rail-card.component.ts`. A spec suffix means the corresponding `.spec.ts` file. CompactSession and CompactRail mean `compact-session-card.component.ts` and `compact-rail-card.component.ts`.

1. **Serious — Keyboard entry and exit conflict.** AC-8.1–10, AC-9.1–2, NFR-1.1–5, R4 and plan D7 (244–267, 313–319, 373, 398), Inventory 39–42. Separate trees can share bespoke navigation, but D7 leaves some named trees with no entry point. AC-8.7 sends the next Tab out of the rail while R4 sends it to inner actions. Card.spec:1602–1624 explicitly preserves select then trigger on the roving dot. Rail:673–681 changes keyboard focus independently of pane selection. The outer handler in `orchestra-canvas.component.ts:200–218` passes pre-group order and a selection action.

   **Fix** — Settle decisions.md D8 here. Recommended model is one named Sessions tree with status sections that add no session level. Keep header toggles independently reachable outside the owned treeitems. Define root positions across exposed roots, child positions among siblings, levels 1 and 2, and one tabbable **row** across all open groups. Tab can reach that row's actions then the next chrome control, Shift+Tab reverses this and Escape returns from an action to its row after overlay handling. Keep `aria-current` on the pane selection. Row arrows clamp and change focus only, Enter/Space selects, and inner controls never also select or fold the row. Specify an all-folded header fallback. Test forward and reverse across a folded group, menus, dot actions and empty groups. Preserve outside-card Left/Right wrap in Board.orderedTiles order with pane selection, outside-card Escape, modifier, overlay, tablist, horizontal-scroll, inactive-host and handled-event guards. If retaining per-group trees, spell out entry into each tree and revise the roving rule consistently.

2. **Serious — AC-2.7 lacks an observable success condition and durable chain.** Scope 108,112, AC-2.1/2.7 (135–155), AC-5.3–4, AC-9.4, decisions.md D9. AC-2.1 only resolves tiles, so a “resolved parent” that is not a tile cannot trigger the fallback. `session-handoff.ts:5–29` announces a tab before launch. `tab-manager.service.ts:1259–1290,1419–1443` uses the predecessor for placement and discards it. A launch error can leave the new tab open (1292–1329). `session-handoff.service.ts:1023–1033,1059–1068,1135–1159,1210–1248` permits rollback or incomplete child adoption. Opened alone proves neither success nor the final registry owner.

   **Fix** — Start from unmatched parent identifiers after direct same-board matches. Define the display rule as the newest **confirmed**, reachable successor on this board, with direct matches first. Allow validated renderer-local lineage storage explicitly at line 108 while leaving canvas layout, backend, RPC and shared schemas unchanged. Retain workspace, source tab aliases (including the resolved local id for resumed sessions), nonempty source SDK id when available, destination tab and later SDK id. Preserve transitive aliases when intermediate tabs close. Use observed success evidence such as the resolved SDK pair in `session-handoff.ts:42–51` or the existing `session:handoffChain` reader (`handoff-chain.client.ts:77–87,127–150`) when available. The backend skips chain append without a caller SDK id or chain service (`session-handoff.service.ts:1582–1584,1637–1646`). For a null source SDK id specify whether a locally observed SDK bind on the adopted tab is sufficient for display, and fall back to an orphan when no qualifying evidence survives. Define pending, failed, cyclic, corrupt or unknown lineage as ineligible. Re-evaluate on confirmation, retry and restore. Test A → B → C with A and B closed before restart, a null source SDK id, a failed B still open followed by a successful retry, missing history, a foreign workspace and a cycle. Apply this exception before declaring an orphan on close.

   **Feasibility** — Renderer-only is sufficient for the observed, confirmed display chain with durable local history. No new backend, RPC or shared contract is required for that scope. Opened data alone cannot reconstruct missed history or certify per-child registry transfers. An unconditional guarantee of those facts would need authoritative evidence beyond this payload. Keep that difference explicit under D9's follow-up rule.

3. **Serious — Restore and ambiguous parent matches can produce different trees.** AC-1.1–4, AC-2.1–6, AC-5.1–2 (122–145, 201–205). AC-2.3 forces a root even when organization resolves a valid parent. `tab-persistence.ts:302–335,373–384` discards invalid required fields but normalizes an invalid optional parentSessionId to null. Multiple tabs can share an SDK id (`tab-manager.service.ts:609–629`). An unordered “or” allows the wrong parent or renesting as Recent changes.

   **Fix** — Ignore only the invalid source. Resolve within the board by exact parent tab id, then nonempty SDK matches for parentTabId, then parentSessionId, then organization, then AC-2.7. For duplicate SDK matches specify a stable tie-break, such as first in stored order. Never match null drafts. Test malformed origin with and without valid organization, conflicting ids, duplicate tabs, late organization arrival and foreign partitions. Limit cross-workspace lookup to the label. State that cycle members lose their cyclic edges and become roots, incoming valid edges remain, and AC-1.3 overrides AC-1.1 for deeper chains.

4. **Serious — “Shown” conflates membership with visibility.** Terms and AC-1.5 (116–131), FA-3/4, AC-6.5, AC-8.10, Q3, Inventory 8–12, 38, 52. Folding a parent would violate the row total or remove the children that give it an expand control. A Done child inside Running cannot be found by expanding Finished. Rail:573–591,648–651 uses global Done counts, the tile's own group and a change of selected id. Board:1002–1011 cycles all matches.

   **Fix** — Specify one complete tree order containing every tile once, and a visible order with folded descendants removed. Use complete membership for placement, Recent, roll-ups, group session counts, attention and chip traversal. Count each child once even with several requests. Use visibility for row arrows, scrolling, focus repair and actionable inline suppression. A jump wraps from selection and explicitly reveals the actual owning group and parent even if selection is unchanged. Preserve manual folds on passive updates. Make Inventory 9 require sessions, with any tree count additive. Specify Finished's default threshold against sessions placed there and test three Finished plus a Done child elsewhere. Limit AC-4.3 to the two parent states at expanded rail width. At 56 px preserve one dot and action trigger per tile in complete order regardless of folds, with labels and saved fold choices on return. Leave indentation to design.

5. **Serious — Close can choose a hidden card or steal focus.** AC-5.4, AC-9.3–6, AC-10.6, Inventory 43–44, 59. Board:966–1000 reads every mounted card before awaiting removal. The stub in Board.spec:79–105 filters folded cards, so the passing scenario described at Board.spec:3001 cannot prove the real DOM behavior. Board preserves the split survivor and only changes single-pane selection on active close. Card:636–658 restores an outside pointer target. `canvas-board-focus.ts:79–96` repairs lost focus conditionally.

   **Fix** — Separate pane selection, keyboard row and DOM focus. On confirmed removal intersect pre-close visible order with post-close visible survivors, preferring next then previous. Retain an unaffected active pane or split survivor and connected outside focus. Repair lost rail focus only, with the group toggle or empty-board New session as fallback. On fold, move displaced keyboard focus to the parent or group toggle. Re-resolve children after parent close and place orphans by their own state and sort, allowing AC-2.7. Test the real rail with a hidden next child, asynchronous cancellation or regrouping, pointer close from the composer, inactive pane, split survivor and last tile.

6. **Serious — Relationship parity is incomplete when only some children are tiled.** AC-1.6, FA-4, AC-5.5, AC-9.5, plan D11 and Inventory 24–27, 95–100. CompactSession:726–765 merges loaded sessions and open tabs by SDK id and uses generating state for the running tooltip. A board roll-up counts tiled children by rail state. One tiled and one off-board child can lose a count, double-count the tiled child or leave the old parent named after handoff. The inventory also omits the independent controls and failure behavior below.

   **Fix** — Make tree count and state roll-up board-only. Preserve the distinguishable total known relationship count, running tooltip and accessible equivalent wherever tree information is incomplete, including after the last tiled child closes. Deduplicate known SDK identities and keep off-board children out of navigation. Define which resolved parent drives tint and accessible naming when sources disagree. Test zero, some and all related children tiled in both densities, including stale organization after handoff. Add the missing rows below and update the inventory total and line 22. Keep Proposed Removals empty only while these behaviors remain.

7. **Moderate — Move refusal and the persisted result are ambiguous.** AC-7.1–8 (227–240), Inventory 17–21. Board:868–889 has distinct Recent and edge messages. Card:356–386,598–608,659–668 omits the Recent menu items, exposes disabled boundary reasons in Manual and short-circuits unavailable shortcuts before the board sees them. “No Move up” and one universal announcement cannot describe all those paths.

   **Fix** — Specify separately the hidden Recent menu, focusable disabled Manual actions with group or sibling reasons, and shortcut behavior. Preserve “Switch the rail to manual order to move sessions.” for a Recent request reaching the board and “This session cannot move in that direction.” for an invalid Manual request. If shortcuts must announce, require forwarding refusal explicitly. Define root swaps by exchanging only root slots and deriving subtree display. For stored [P, X, p1, Q, q1, p2] with X in another group, moving P down writes [Q, X, p1, P, q1, p2]. Moving p2 up swaps only p2 and p1. Assert this after reload, sibling position text, focus and scroll.

8. **Moderate — Geometry, motion and performance need consistent pass criteria.** AC-4.10, AC-6.3, FA-10, NFR-3, Inventory 45–47,54. AC-4.10 permits new heights while row 54 forbids them. Board:654–684 measures all mounted cards and subtracts attention only. Hidden cards measure zero, workflow adds 20 px and attention varies (Card:84–85,528–536). `canvas-rail-geometry.ts:26–39` compares against the original order until reset. A newly running child can reorder among siblings while moving the entire tree.

   **Fix** — Keep the existing base heights. Measure visible cards, account for workflow and attention extras, and compare against expected visible order after a deliberate layout change. Assert a zero `railShifts` delta for stable frames after folds, reorder and streaming, plus a nonzero control for an unexpected height or order. Specify one transition to final sorted order when state changes both group and sibling rank. Require block-relative order only when sibling order is unchanged. Distinguish a fresh row fade from instant reduced-motion reveal. Bound linear work to indexed parent resolution and aggregation, counting handoff edges too. Allow comparison sorting separately. Use identity and lookup-count assertions alongside the 50-tile result test.

9. **Moderate — Width acceptance omits split and measurement conditions.** AC-11.3–5 (295–300), Q2, Inventory 51. Board:432–441 guards zero width and excludes displayed splits from the small-band dock rule. `canvas-inspector-dock.component.ts:287–288` overlays in split mode or with insufficient chat space. “Checks the pane” gives no pass condition.

   **Fix** — Retain `effectiveCollapsed = railCollapsed || (width > 0 && width < 640) || (!splitDisplayed && sm && dockOpen)`. Verify 0, 639 and 640 px, a small split with dock open, manual preference restoration, and band boundaries 1120, 1280 and 1760. At 640 with dock closed and no manual collapse require a 352 px rail, reachable pane controls and no overlap or horizontal clipping. Verify available width and overlay threshold with the dock. Compare visible title characters using the same long string, font, zoom, state, badges and density in both Electron captures.

10. **Moderate — The running guard and chip counts have different populations.** Verified facts 71–72, AC-12.1, plan D9, Inventory 1,7,8. `canvas.store.ts:166–220` includes hidden workspaces. `canvas-running-cap.ts:34–63` deduplicates by SDK or tab key and includes live agent/subagent work. Nine is a start guard. `canvas.store.ts:361–365` can leave an open tab untiled at 20.

    **Fix** — Specify one row per current board tile, at most 20. Preserve `runningSessionCount()` for N / 9 and existing admission rules. Count the current board's individual tile states in chips, including folded children. Test duplicate SDK tiles, a hidden workspace turn, agent-only activity and an untiled parent. Allow N to differ from the Running chip.

11. **Moderate — Existing names do not prove every inventory claim.** Inventory 1–2,7,10,19,22,28,30,36,38,43,49,56,61 and NFR-4.2. I matched the quoted names in 57 rows, including the parameterized width case. Five rows lack a specific existing name (2,22,28,49,61). Row 10 explicitly identifies a missing badge test. Several real tests exercise a different path.

    **Fix** — Use the evidence amendments below. Mark uncovered assertions as new tests required, distinguish static absence checks from behavioral specs, and specify how NFR-4.2 treats those checks.

    | Inventory | Existing evidence and required addition |
    |---|---|
    | 1, 2, 7, 10 | Board.spec:929 checks node stability. Cite `canvas.store.spec.ts:288,301` for limits and `tab-manager.agent-adoption.spec.ts:74` for origin setup. Add a rail origin fixture. Rail.spec:175–185 covers chips. Assert the actual N / 9 header and folded-group attention separately. |
    | 19, 22, 28, 30 | `canvas-rail-grouping.util.spec.ts:41` cannot assert speech. Include Board.spec:2757–2779 and add exact success/refusal assertions. Mark 22 as source absence. Name Card.spec:549,577 for workflow. Card.spec:1529 covers a nested picker. Add menu wrap and Home/End. |
    | 36, 38, 43 | Rail.spec:91–101 dispatches. Add Rail.spec:143–165 and a focus assertion. Rail.spec:514–524 clicks a chip. Add external selection and same-id reveal. Replace stub-only visibility evidence with the real-rail close case in finding 5. |
    | 56 | Board.spec:1436 proves needs/error transitions. Cite Board:868–889 and :936–945 for moves and sort. Distinguish split or pane announcements at :588,829,851 from ordinary session close at :966–1001, which has no general close announcement. Test the separate paths. |
    | 49, 61 | Mark width persistence and resizer absence as structural, or add a serialized-state and DOM assertion. Cite `tab-manager.persistence.spec.ts:311,326,338` and `tab-manager.agent-adoption.spec.ts:353`, then add a restored pair and restored successor chain in the rail. |

12. **Minor — Correct source anchors and cross-references.** Verified facts, FA-4/8, plan D4–5 and Inventory 4–6 (path legend), 1,6,12,15,21,27,39–40,43,45,47–54. Several anchors land on adjacent bindings or outside the stated directory.

    **Fix** — Apply the “No” replacements in the citation table. Resolve canvas store, board mode, layout intent and layout persistence from `../` relative to the inventory's rail directory. Use the full chat, chat-ui and session-relation paths or declare aliases. Point row 27 to FA-8/NFR-1, 43 to FA-9, 45 and 54 to FA-10, 48 and 50 to FA-11, and 52 to AC-8.10/Q3. Update all repeated references.

## Citation spot-check

“Yes” means the cited code supports the stated fact within the scope shown. “No” gives a replacement or narrows an overclaim. Line numbers refer to the reviewed worktree. Each Verified facts bullet is included.

| Citation | Correct | Evidence or correction |
|---|---|---|
| Verified 27–28 · `canvas-layout-intent.ts:52–57` | Yes | TileIntent has no parent field. |
| Verified 29–30 · `chat-types.ts:550–575` | Yes | Origin fields. Add :604 for TabState.agentOrigin. |
| Verified 31–32 · `tab-manager.service.ts:1403–1405` | Yes | Sets both parent identifiers. |
| Verified 33–34 · `tab-persistence.ts:119–137` | Yes | Spread retains id and origin. Replace “whole tab” with “projection preserving id and origin” because transient fields are reset. |
| Verified 35–38 · `tab-persistence.ts:302–335` | No | Required-field failure drops the origin. Optional id failure becomes null at :324. Add :373–384 for restore. Root status still depends on organization. |
| Verified 39–42 · `tab-manager.service.ts:1339–1353` and `tab-manager.agent-adoption.spec.ts:173` | Yes | Ordered fallback and named parentSessionId test exist. |
| Verified 43–46 · CompactSession:721–765 and `session-relation.ts:39–55` | Yes | Organization parent, list/tab merge, relationship counts. |
| Verified 47–48 · `session-spawner.service.ts:2300–2316` | Yes | Qualify with :2282–2283 for SDK binding. |
| Verified 49–52 · CompactSession:177–195 | Yes | Rail variant forwards relation inputs. Add Card:229–241 for the wrapper. |
| Verified 53–56 · `command-center-projection.source.ts:68–112`, `session-relation.ts:39–55` | Yes | Both sources are used. The projection also traverses descendants. Reuse must preserve the two-level limit. |
| Verified 57–60 · `session-spawner.service.ts:643–648` and `session-child-contract.ts:50–51` | Yes | A child start is refused and the child is told the restriction. |
| Verified 61–63 · `session-handoff.service.ts:1135–1153` | Yes | Registry reparent attempt. No frontend origin rewrite found. Add :1154–1159 for partial failure and finding 2 for rollback. |
| Verified 64–65 · `canvas-board-mode.ts:22–42` | Yes | Current bands and 56 px collapsed. :6–12 omits a persisted width. |
| Verified 66, D4 and Inventory 48 · Rail:124–127 | No | Rail:125–128 contains all four width bindings including sm. |
| Verified 67 · Rail.spec:401 | Yes | Parameterized “renders the width railWidthPx gives” exists. |
| Verified 68–69 · Board:414–420 and `canvas-inspector-dock.component.ts:91` | Yes | Band width reaches dock subtraction. |
| Verified 70 · Board:71,432–438 | Yes | 640 px threshold. Include :439–441 and the guards in finding 9. |
| Verified 71 · `canvas-layout-intent.ts:11` | Yes | 20 tiles. |
| Verified 72 · `canvas-running-cap.ts:7` | No | Constant 9 is correct. A per-board invariant does not follow. Use :34–63 and `canvas.store.ts:166–220`. |
| Verified 73–74 · Card:356–386,598–610 | Yes | Manual menu and keyboard paths. No rail pointer drag implementation found. |
| Context 17–19 and Inventory 24–27 · CompactRail:269–276,280–286,294–301,491–493 | Yes | Glyph, pill, comfortable label and accessible relationship. |
| AC-2.7 · `session-handoff.ts:11–29` and `tab-manager.service.ts:1259–1290` | Yes | Payload and adoption only. No persisted chain at these lines. |
| AC-4.4/6/8, D5 and Inventory 11–12 · Rail:285,378–382,567–568 | No | Use :282–287 for display and mounting, :381–385 for shown keys and :569–574 for choice and default. |
| AC-4.10, AC-10.4 · `canvas-rail-geometry.ts:6–8`, Rail:536–538 | Yes | Base height helper and layout equality. |
| AC-8.6 · `canvas-rail-keyboard.ts:64–72` | Yes | Inner Escape and outside-card fallback. |
| AC-8.8–9 and Inventory 39–40 · `canvas-rail-keyboard.ts:84–104,48–49` | No | :87–112 includes wrap and dispatch. :50–60,63,73 covers exclusions. |
| AC-9.3, D8, D10 · `canvas-rail-grouping.util.ts:74–90`, `canvas.store.ts:399–420,385–390` | Yes | Neighbor search, flat reorder and confirmed single close. Caller visibility is separate. |
| Inventory 1,6 · Board:374–384 and Rail:290,540 | No | Use Board:381–390 and Rail:294,512 for ordered input and state forwarding. |
| Inventory 15,21 · `canvas-rail-grouping.util.ts:39` and Rail:295 | No | Manual comparator :41 and move bindings Rail:291. |
| Inventory 47 · `canvas-rail-motion.ts:11` | No | :10 defines the 120 ms reduced fade. |
| Inventory 52–53 · Rail:365,230–234,606–611 | No | Use :235,266 for collapsed styling/header behavior and :225–229,609–614 for the hint. |

## Missing parity rows

Add these as keep rows or explicit subrows of the indicated inventory entries. Each spec anchor is existing evidence for the named path. Add tree fixtures for interactions with folds, reparenting and selection. These are the coverage gaps in finding 6, counted once.

| Extend | Capability and destination | Source | Existing spec anchor and remaining proof |
|---|---|---|---|
| 23,37 | Preserve selection and press tracking on the right card through capture loss, blur, hide and teardown. Selected text, controls, menus and backdrops must not open the session. | Board:453–539, Rail:287, Card:488,581–591, `canvas-card-click.ts:1–10` | Board.spec:1477,1572,1593,1637,1705,1773 and Card.spec:586,1551. The hold input alone does not demonstrate frozen text. |
| 23 | Route a specific lane or CLI turn to its detail. Lane overflow focuses the selected lane in the correct pane. Notification overflow opens the bell only once and reports an unavailable bell. | Card:240,559–561, Rail:290,295,358–367, Board:1100–1110 | Card.spec:604,615,662, Rail.spec:126 and Board.spec:1816. Exercise a child in a split. |
| 23,33 | Preserve compact session/CLI permission, question and output actions, request identity and stale-action notice alongside the notification callout. | CompactSession:458–511,802–867, CompactRail:327–390,511–529, Card:569–572 | CompactSession.spec:711,840,1530, CompactRail.spec:403, Card.spec:624. Replace the request while folded. |
| 33–36 | Keep redacted preview, permission choices and denial form, enabled Answer/Allow emphasis with Open fallback, disabled reasons and workspace labels. Reset local form on generation change. | Card:200–222,475–481,528–536, `rail-attention-action.ts:3–13` | Card.spec:350,417,463,496. Reopen with a new generation and no old reason. |
| 33–36 | Scope to workspace. Suppress only the first visible actionable request on an active expanded rail. Release on fold, busy, blocked, hide or destroy. Guard repeat dispatch and handle stale, missing or failing dispatcher. | Rail:371–429,433–480 | Rail.spec:143–165. Add in-flight fold, teardown, duplicate SDK ownership and lost-focus recovery. |
| 29–31 | Preserve draft disabled reasons, Rename composition, Tab containment, single submit and late response isolation. Organize loads excluded sessions and restores focus. Stop targets the right session and announces failure. | Card:625–635,669–772 | Card.spec:848,912,1064,1129,1212,1247,1455. Reparent during an open editor. |
| 39–44,52 | Keep a state-producing card behind each dot, needs-you count and color override, current label, roving select then actions, and pointer close restoration. | Card:158–186,288–293,636–658 | Card.spec:1488,1602–1624 for pointer return and tab order. Add a folded-child dot with attention. |
| 39–44,59 | Keep outside-card Escape, inactive-surface write guards, deferred split repair and visual Tab order into swapped stacked panes, excluding overlays. | `canvas-rail-keyboard.ts:57–73`, Board:366–368,546–601,1041–1099 | `orchestra-canvas.rail.spec.ts:552` and Board.spec:3059,3091,3365. Cover entry from the last visible tree control. |
| 45–47 | Preserve interruption from current visual position, opacity and scale, cleanup on finish/cancel/destroy, late cancellation isolation and fallback without animate. | `canvas-rail-flip.ts:34–43,65–69,97–126`, Rail:417–418,548–567 | `canvas-rail-flip.spec.ts:106,143,170,204`. Interrupt a carried tree by folding it. |
| 57–58,60 | Preserve the host popover anchor and final cap gate, focus/scroll after creation, temporary empty-rail reveal, hero loading, dismissal and reload path, and visible-only layout write failure announcement. | Board:139–212,614–618,949–965 | Board.spec:384,392,1944,2001,2137,2155,2878. Exercise removal of the final tree and a failed move save. |

## Decisions

These are review recommendations for the requirements author. No source, requirements, task state or design decision was changed.

| Decision | Options considered | Evidence | Reversible |
|---|---|---|---|
| Recommend a single named row navigation model and reachable card actions. | One tree across groups, or independently entered per-group trees. | AC-8.1/7, R4, plan D7, decisions.md D8, Card.spec:1602. | Yes, before design sign-off if all interaction rules change together. |
| Accept D9 for confirmed renderer-observable successors with local history. | Retain confirmed lineage, infer from every opened tab, or require registry-authoritative ownership. | `session-handoff.ts:5–29,42–51`, `tab-manager.service.ts:1292–1329`, rollback and partial adoption in finding 2. | Yes, derivation and stored aliases can be revised without changing the flat canvas layout. |
| Use complete membership for grouping and visible order for focus. Preserve all dots and distinguish off-board counts. | Complete membership or fold-dependent membership. | AC-3.2/8, AC-4.4–7, Inventory 24–27,52, CompactSession:726–765. | Yes, derived at render time. |
| Keep flat order, fixed heights and band-based width. Preserve existing menu and keyboard moves. | Derived sibling swaps or new stored structure, fixed or variable base heights, existing controls or new drag/resizer. | context.md:5–8,16–26, decisions.md D10, Inventory 17–22,48–54,60. No pointer drag or persisted width surfaced. | Yes, within the renderer. |
| Keep the scope at Gate 1. | Review specified behavior and parity now, or also judge presentation and implementation. | decisions.md D11 reserves separate review. Visual choices such as dot indentation remain with design. | Yes, later gates can verify the rendered result. |
