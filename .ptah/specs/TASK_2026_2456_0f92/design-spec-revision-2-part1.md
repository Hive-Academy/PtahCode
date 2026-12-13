# Revision 2, part 1: layout and labels (TASK_2026_2456_0f92)

Scope: review round 2 items 1 (Blocking, layout) and 2 (Blocking, label rule), plus item 10 (round-then-validate for plates) and the root-plate reserve from item 11. Part 2 owns contrast, cache key, dimming, wiring, voice and compact-plate policy. S = `design-spec.md`, P = `prototype/index.html`. All numbers come from the prototype `selfCheck()` (headless Chromium 1280x900, DPR 1, seed 20261212) unless stated.

## Item 1: layout (Blocking)
| Review point | Fix | Where |
|---|---|---|
| Fallback discards supported ids; `|| true` always passes | Grid, cluster discs and the leaf-drop loop deleted. `admit()` ports scene-layout.ts:117-152; overflow is only what it excludes. | S section 6 items 2-3, D12; P `admit`, `packLayout`, `solve` |
| 22 children of x0 lost 13, binary tree lost 20 at 640x400 | Free footprint packer (nearest feasible lattice point per node, tops by size/rank/id, descendants BFS). Reproduced first with the same fixtures; now 24/24 placed. | P `fixtures()`; S section 6 item 3 |
| Counts only surviving geometry | Self-check compares placed ids with admitted ids and prints `dropped`; below 640x400 asserts `placed + unplaced == admitted` | P `accounting()`, `selfCheck()` |
| Round then validate (item 10) | `roundPlaced` rounds ring results; packer works on integers; plates round x,y first and use `ceil(getBoundingClientRect())`; `verifyPlates()` re-reads the DOM transforms | P `roundPlaced`, `placePlates`, `verifyPlates`; S section 6 items 2 and 5 |
| Root plate had width zero (item 11, layout part) | `rootReserve` 196x64 rectangle kept free; `violations` checks `excl(node)` from it | P `rootReserve`, `violations`; S section 6 item 5, D15 |

Measured (`violations: 0`, `dropped: 0`): 25 projected 1280x610 (pack x1) and 640x400 (pack x0.8); 17 nodes both sizes; seven siblings + owner and nested owner both sizes; review tree 22 children 1280x610 (pack x1), 640x400 (pack x0.8); binary 1280x610 (pack x1), 640x400 (pack x0.9); chain 640x400 (pack x0.8); 400 random solves (200 trees of 3..24 nodes, five shapes, both sizes) and 120 solves of 25..40 projected nodes with a selected id; 480x300 with 22 children places 22 and reports 2 unplaced (accounted). Root plate shown at 640x400 with listening voice: 14 nodes (196x60), 17 nodes (196x44), 25 projected, 22-children tree, and 1280x610; final DOM transforms 0 violations in all five. Timing: isolated solve p50 1 ms, worst 75 ms, 400 solves 2.1 s; the page's whole battery line reads 4.9 s for 535 accounted solves (includes validation and accounting).

Not changed here and visible in the output: `hidden priority plates` is 1 (14 nodes) and 3 (25 projected) at 640x400. These are the compact/hidden plate policy and work-list handoff of part 2 (review item 4); the reserve guarantees only the root plate.

## Item 2: labels (Blocking)
| Review point | Fix | Where |
|---|---|---|
| Canonically equivalent names | `NORM` (NFC, strip zero-width/bidi/control, collapse whitespace, empty -> `Untitled`); compare and paint the same string | S section 7 item 1; P `NORM`, `visKey` |
| Case | Compared case-sensitively because the plate shows case (D13); `codex cli` vs `Codex CLI` stay untagged and are visibly different | S D13; P suite "case only" |
| Unbounded chip (27 chars, 189 px) | Chip is 4..5 id-tail characters, else a 5-character FNV-1a hash chip, ordinal `.2`..`.99`: at most 9 characters, 66.2 px (cap 10/72; `#abcdef.99` measured 72.21, hence tails stop at 5) | S section 7 items 2 and 5, D14; P `hashChip`, `bumpChip`, `labelDisplays` |
| Chip can overflow the plate | Chip reserved first, title re-fitted into `104 - tagWidth`; last resort `…`+last grapheme, then `…`; plate CSS `max-width:104px` with `truncate`; DOM check `scrollWidth <= clientWidth` | S section 7 items 2, 3, 9; P `.plate .t`, `fitMiddle`, `selfCheck` |
| Visible text unique only within a group | Final global pass (<= 6 rounds) over title + chip of all plates | S section 7 item 6; P `labelDisplays` step 3 |
| "Short labels unchanged" over-claim | Qualified: only labels that need no chip | S section 7 item 8, AC-T1 |

Measured: 8 suites, 28 cases (original 8, canonical equivalence 3, long shared tail 3, whitespace/zero-width 4, literal chip look-alike 3, empty 3, case-only 2, root look-alike 2): identical visible labels 0, clipped title spans 0, widest title + chip 102 px of 104, widest chip 48.1 px, longest chip 6 characters; 24 plates of look-alike labels: identical 0. The chips of the original pair `same-id` / `same_id` are now two hash chips rather than `#meid` / `#meid.2`.

## Decisions (reversible, evidence in S Decisions D12-D15)
Packer replaces the grid; case-sensitive comparison; hash chip and 4..5 tail characters; root-plate reserve 196x64. Selection can change `admit()` when projected > 24 (as in scene-layout.ts); the prototype calls it with `view.selected` at relayout, production must recompute the layout on selection change when the projection exceeds the cap.

## Deferred to implementation (exact acceptance tests in S section 12)
AC-L1 (jest, `layoutScene`, all fixtures and the seeded battery above), AC-T1 and AC-T3 with the production plate markup (real icon and provider mark). Unchanged by this part: contrast, cache key, dimming, interaction wiring, voice patterns, compact policy, `README.md` and the two PNGs (part 2 re-captures them).
