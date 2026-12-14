# Gate 1 revision — TASK_2026_2449_e79d

Round 2 of the Gate 1 requirements. Input: `review-gate1-requirements.md` (REVISE: 0 Blocking,
6 Serious, 5 Moderate, 1 Minor) and `decisions.md` D9-D16.

Result: 12 of 12 findings fixed, 0 disputed. Parity inventory: 62 → 72 rows. Proposed Removals
stays empty.

> [!IMPORTANT]
> `decisions.md` changed during this revision. D15 supersedes D13: one named tree **per
> non-empty status group**, header toggle outside the tree, one tab stop shared across all
> trees (axe-core 4.13.0 `aria-required-children` rejects headings inside a tree group). D16
> sets the auto-collapse threshold to 720 px. This revision applies D15 and D16, not the D13
> and "640 unless Gate 1.7 changes it" wording of the original brief.

## Findings

| Finding # | Severity | What changed (doc + section) | Status |
|---|---|---|---|
| 1 | Serious | task-description.md: FA-8 rewritten (AC-8.1 to AC-8.12): one tabbable row across all trees; ArrowDown from an open group toggle enters its tree; Up/Down clamp and change focus only; Enter/Space select; inner controls never select or fold; Tab goes to the row's actions then the next chrome control, Shift+Tab reverses; Escape returns from an action after overlay handling; all-folded fallback; outside-card Left/Right wrap over `Board.orderedTiles` with all guards (AC-8.11); Tab walk specs (AC-8.12). AC-9.1: `aria-current` = pane selection. NFR-1.1/1.2/1.5/1.9 aligned. R4 rewritten. Decisions: D7 → replaced by D15, D13 superseded, D15 and D19 (root position set) added. Terms section defines pane selection, keyboard row and DOM focus | fixed |
| 2 | Serious | task-description.md: AC-2.7 rewritten under D14: lineage record `handoffFrom` (tab aliases incl. resolved local id, nonempty source SDK id or `null`, predecessor lineage, cap 8), persisted and validated; confirmed = own SDK bind; pending, failed, malformed, cyclic, foreign are ineligible; display rule (direct matches first, newest confirmed successor, stored-order tie); null source SDK id rule; orphan when no proof; re-evaluation on bind, retry, restore and before close; explicit limit (not registry-authoritative); spec list (A → B → C with A, B closed before restart, null SDK id, failed B then retry B′, missing history, foreign workspace, cycle, pending). Scope: out-of-scope line 108 now allows only the renderer-local `handoffFrom` field; registry ownership out. Verified facts: new "renderer sees the successor before it starts" bullet. R9, D14, D20 (cap) added | fixed |
| 3 | Serious | task-description.md: AC-2.1 is an explicit ordered list (a)-(e); AC-2.1a stable tie-break (first in stored order, never Recent order); AC-2.1b null/empty SDK ids never match, self match skipped; AC-2.3 ignores only the invalid source; AC-2.5 cross-workspace lookup only for the label; AC-2.6 late organization re-nests; AC-1.4 cycle edges removed, incoming valid edges stay; AC-1.3 overrides AC-1.1. D2 and D17 updated/added | fixed |
| 4 | Serious | task-description.md: Terms define complete order and visible order. AC-1.5, AC-3.2, AC-3.8, AC-3.9 (group attention, each tile once), AC-4.5 (each child once), AC-4.6 (visible order for suppression), AC-4.7 (reveal also for an unchanged selected id), AC-4.8 (passive updates keep manual folds), AC-4.3 limited to expanded width, AC-4.12 (56 px: one dot + trigger per tile in complete order), AC-6.5 (jump cycles complete order from selection, wraps), AC-12.5 (Finished threshold by placement, test with a Done child elsewhere). D18, D21 added. parity-inventory.md rows 8, 9, 10, 11, 52 amended | fixed |
| 5 | Serious | task-description.md: FA-9 rewritten (AC-9.3 to AC-9.10): neighbor = pre-close visible order ∩ post-close visible survivors; pane selection moves only for the single-pane selection; split survivor and unaffected active pane kept; connected outside focus kept; lost rail focus → neighbor, group toggle or empty-board New session; fold moves a hidden keyboard row to parent or toggle; parent close re-resolves (AC-5.4: successor first, else root by own state and sort); real-rail spec list. parity-inventory.md row 43 notes the stub limit of board spec `:3001` | fixed |
| 6 | Serious | task-description.md: AC-4.2 (board-only count and roll-up), AC-4.11 (total pill, tooltip and accessible count stay where known related sessions are off the board, incl. after the last child tile closes; dedupe by SDK id; off-board children out of navigation), AC-4.13 (FA-2 parent drives tint, in-tree name and roll-up; organization when FA-2 finds none; no double count in the predecessor), AC-9.8, D11. parity-inventory.md rows 25 and 26 amended with "new test required" (zero/some/all tiled, both densities, stale organization after handoff); rows 63-72 added; count and task line 22 updated to 72 | fixed |
| 7 | Moderate | task-description.md: FA-7 rewritten: AC-7.1 Recent (menu items absent, shortcut silent at card, board text kept), AC-7.2 Manual boundary (focusable `aria-disabled` items with group or sibling reasons; shortcut silent), AC-7.3 invalid request text, AC-7.4 root-slot exchange only, AC-7.6 stored-order example [P, X, p1, Q, q1, p2] → [Q, X, p1, P, q1, p2] and p2 up → [P, X, p2, Q, q1, p1], AC-7.8 reload, position text, focus and scroll asserts. D8 updated, D22 (no refusal forwarding) added. parity-inventory.md rows 17-21 amended | fixed |
| 8 | Moderate | task-description.md: AC-4.10 (existing base heights only, no new height), FA-10 rewritten: AC-10.2 block order only when sibling order is unchanged, AC-10.3 one transition when group and rank both change, AC-10.4 fresh fade (120 ms) vs instant reveal, AC-10.6 geometry reads visible cards, subtracts workflow and attention extras, resets on deliberate changes, AC-10.7 zero delta plus nonzero control. NFR-3.1 linear resolution incl. lineage links, sorting separate; NFR-3.2/3.3 lookup-count and identity asserts. parity-inventory.md rows 47, 54 amended | fixed |
| 9 | Moderate | task-description.md: AC-11.3 (dock available width and overlay threshold at md and lg), AC-11.4 (formula retained; T = 720 px per D16; specs 0, 719, 720, small split with dock open, manual preference return, 1119/1120, 1279/1280, 1759/1760, md 1200/1264), AC-11.5 (at 720: rail 352 px, controls reachable, no overlap or clipping), AC-11.6 (same title, font, zoom, state, badges, density in both captures). Verified facts width bullet now states the full rule. Q2 answered; D4 and D16 updated. parity-inventory.md rows 50, 51 amended (threshold change recorded as a change, not a removal) | fixed |
| 10 | Moderate | task-description.md: Verified facts "Board size" corrected; FA-12 rewritten: AC-12.1 one row per board tile (≤ 20), AC-12.2 "N / 9" keeps `runningSessionCount()` and admission rules and may differ from the chip, AC-12.3 chips count board tile states incl. folded children, AC-12.4 tests (duplicate SDK tiles, hidden workspace turn, agent-only activity, untiled parent). D9 rewritten. parity-inventory.md rows 1, 7, 8 amended | fixed |
| 11 | Moderate | parity-inventory.md: evidence amendments applied to rows 1, 2, 7, 10, 19, 22, 28, 30, 36, 38, 43, 49, 56, 61 exactly per the finding's table; uncovered assertions marked **New test required**; rows 22 and 49 marked static or structural. task-description.md NFR-4.2 and D23 state how static absence checks count | fixed |
| 12 | Minor | task-description.md: path aliases section; Verified facts corrected (`chat-types.ts:604`, projection "keeps id and origin", `tab-persistence.ts:324,373-384`, `session-spawner.service.ts:2282-2283`, Card `:229-241`, `session-handoff.service.ts:1154-1159`, Rail `:125-128`, Board `:432-441`, `canvas-running-cap.ts:34-63`, `canvas.store.ts:166-220`, projection walks descendants); AC anchors Rail `:282-287`, `:381-385`, `:569-574`, keyboard `:87-112`, `:50-60,63,73`, motion `:10`, Board `:936-946`. parity-inventory.md: path legend (`../` for store, board mode, layout intent, layout persistence, running cap; full chat, chat-ui and session-relation paths); rows 1, 6, 12, 15, 21, 39-40, 47, 48, 52, 53 anchors; cross-references row 27 → FA-8/NFR-1, 43 → FA-9, 45 and 54 → FA-10, 48 and 50 → FA-11, 52 → AC-8.10/Q3 | fixed |

## Missing parity rows

| Review row (extends) | Inventory row |
|---|---|
| 23, 37 selection and press tracking | 63 |
| 23 lane, CLI and notification overflow | 64 |
| 23, 33 compact permission, question and output actions | 65 |
| 33-36 preview, choices, emphasis, generation reset | 66 |
| 33-36 suppression scope and dispatch guards | 67 |
| 29-31 draft, Rename, Organize, Stop | 68 |
| 39-44, 52 dot behavior | 69 |
| 39-44, 59 outside-card Escape, guards, split repair, pane Tab order | 70 |
| 45-47 FLIP interruption and cleanup | 71 |
| 57-58, 60 popover, creation focus, empty-rail, write failure | 72 |

Every added row is `keep`. Each row names its existing spec anchors and a **New test required**
item for the tree case. All source and spec anchors were checked in this worktree.

## Open items for the orchestrator

- **Inner-action keyboard mode.** Gate 1 finding 1 asks for "Tab from the row reaches that row's
  actions". Gate 1.7 finding 2 proposes an F2 action mode with inner controls at `tabindex=-1`.
  D15 does not settle this. AC-8.7 follows Gate 1 finding 1 and the brief. If the orchestrator
  adopts F2, change AC-8.7, AC-8.8, AC-8.12 and R4 together.
- **Gate 1.7 findings 2-7, 9 and 10** are design items. AC-4.12 (all dots at 56 px), AC-2.7
  (old parent keeps children while present) and AC-10.2 to AC-10.4 (motion) already match
  them. Gate 1.7 finding 2 also asks to keep the resolved parent name as an accessible
  description of a nested child. NFR-1.6 does not require it yet.

## Decisions

| Decision | Options | Evidence | Reversible |
|---|---|---|---|
| Apply decisions.md D15 and D16 over the brief's D13 and "640 unless Gate 1.7 changes it" | Follow the brief / follow the newer decisions.md | decisions.md rows D15, D16 (written during this run, "SUPERSEDES D13"); review-gate17-design.md ARIA and D-A6 rulings | yes |
| Renumber this file's new plan decisions to D17-D23 in task-description.md | Reuse D15-D21 / renumber | decisions.md already uses D15 and D16 | yes |
| Keep AC-8.7 Tab-into-actions (not F2) | Tab into actions / F2 action mode | Gate 1 finding 1 and the brief; D15 is silent; reported to the orchestrator | yes |
