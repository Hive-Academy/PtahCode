# Revision for Gate 1.7 design review — TASK_2026_2449_e79d

Source: `review-gate17-design.md` (REVISE: 1 Blocking, 6 Serious, 4 Moderate, 1 Minor).
Binding decisions applied: D14, D15, D16, D17 (`decisions.md`).
Evidence: Electron captures in `prototype/screenshots/` (26 recaptured + 2 unchanged before images),
measurements and axe results in `.ptah/tmp/rail-tree/shots3.json`.

| # | Severity | What changed (file + section) | Status |
|---|---|---|---|
| 1 | Blocking | `design-spec.md` §7 rewritten to D15: one `role="tree"` per non-empty group, `aria-labelledby` the group label, `h2 > button` (aria-controls/expanded) outside the tree, levels 1/2, neutral outer container, row wrapper replaces the `listitem` host. `prototype/index.html` render rebuilt to that structure. axe-core 4.13.0 in Electron: `aria-required-children` / `aria-required-parent` / `nested-interactive` 0 violations in 6 states. | fixed |
| 2 | Serious | §6 one keyboard contract: row is the activation target (originating row only), `.rc-select` removed in tree mode, nothing focusable under `aria-hidden`; Tab row → its own actions → next chrome control, Shift+Tab reverse, Escape → row (measured Tab order in Electron). §7: accessible name keeps all `selectName` info (permission, branch, task, child counts incl. off-board), `aria-current` for current; in-tree children get `aria-describedby` "Child of {parent}". | fixed with D17 (F2 part declined, reason parity: `canvas-rail-card.component.spec.ts:1602-1624`, attention actions stay one Tab away) |
| 3 | Serious | §8 "56 px form": every session once in flattened tree order ignoring group and parent folds (render and arrows), 32 × 56 cell + 24 px actions cell, per-session need ink, names/tooltips, compact footer icons, folds restored on widening with reveal of a selected child. Prototype: 12 tiles → 12 cells (measured); `proto-rail56-*`, `proto-board640-*`. | fixed |
| 4 | Serious | §5 "Handoff": old parent present → children stay; absent → newest on-board bound successor via renderer lineage; else orphan; same on close. Cases listed: both tiles present, two-hop chain, restart, cycle rejection, unbound successor. D9 renderer-only boundary kept. | fixed |
| 5 | Serious | §3: `⑂ N` pill kept as nonshrinking visible total (parity 25 kept); relation slot always on line 2 (also without meta); off-board suffix `+k off board` distinguishes on-board roll-up; dense-callout rule (actions first, compact relation ≤ 88 px, independent truncation, full text in title/name); measured 352 px case. §11 copy. Captures `proto-dense-callout-352-{expanded,collapsed}-*`. | fixed |
| 6 | Serious | §4 and §10: active-row relation, orphan glyph and small meta use `base-content` (7.90 dark / 9.13 light); muted/active 3.85 pair no longer used. Captures `proto-selected-orphan-*`. §7 notes the axe helper's `anubis` default and requires `ptah-glass` / `ptah-glass-light`. | fixed |
| 7 | Serious | §9 rewritten: block key `tree:{rootId}` on the root treeitem wrapper (gutter, guides, children), one delta/timeline, descendant transforms suppressed; carried = regrouped tree else largest block; card keys for sibling/geometry moves; headers displaced; hidden rects omitted; inserted vs revealed; reduced motion instant reveal, 120 ms fade only for inserts. Prototype `play()` implements it; expanded-family move via `?expand=1` + Simulate. | fixed |
| 8 | Moderate | §8: threshold 720 (D16), width table with the 640 / 352 case labelled counterfactual, md 1120/1200/1264 inspector budgets, boundary checks; captures `proto-board720-*` and `proto-board640-*` (forced 56). Requirements text is owned by the requirements lane (already revised: AC-11.4 = 720). | fixed |
| 9 | Moderate | Prototype CSS `.list[hidden], .children[hidden] {display:none}`; rows stay mounted; focus returns to the toggled header; header count and `● N` mirror the code; §5 attention count rule (each child once across needs/error/matched request, running child with request counts); jump reveal announces once. | fixed |
| 10 | Moderate | Recaptured in Electron: `proto-orphan-*` (orphan scrolled into view), `proto-group-move-*` (dense, Running header with the moved family), `proto-close-parent-*` (both orphans with parent hints). Prototype chip row is the real horizontal scroller (`overflow-x:auto`, hidden scrollbar). `before-*.png` unchanged. | fixed |
| 11 | Moderate | "Implementation handoff": O(n) indexed build (no per-root filter / indexOf), stable identity for state-only updates, 50-tile unit case, 20-tile / 9-running zero-shift Electron check, sibling-relative move announcements, focus and scroll retained after move/nest/fold. Prototype `buildModel` rewritten to the indexed shape. | fixed |
| 12 | Minor | Hover fill now the kebab's 10 % (`canvas-rail-card.component.ts:283`); 12 px step, 60 % cap, 88 px compact cap, 6 px dot, gutter line marked [choice]; elbow derived from border + padding + row/2 + workflow + frame offsets (18 comfortable / 17 dense, measured 18); guide drawn per child so it ends at the last elbow at any row height; scrollbar gutter 8/16 marked estimate (16 measured); title gain 80 − 40 = 40 px stated. | fixed |

## Screenshots recaptured (Electron, dark + light)

expanded, collapsed-attention, dense, orphan, selected-orphan (new), rail56, board720 (new),
board640, group-move, close-parent, dense-callout-352-expanded (new), dense-callout-352-collapsed
(new), row-actions (new) — 13 states × 2 themes = 26 files.

## Decisions

| Decision | Options | Evidence | Reversible |
|---|---|---|---|
| Keep `⑂ N` pill as the visible total instead of a second count in line 2 | new count in relation slot | existing nonshrinking pattern; parity row 25 kept | yes |
| Dense callout always uses the compact relation (deterministic, no measuring) | measure and switch per width | 352 px measurement leaves 65 px for the message | yes |
| Group header attention rule unchanged; parent mark uses the wider needs/error/request rule | change group rule too | header rule is existing parity (code :646-648) | yes |
| Close-parent and group-move captures in dense density | comfortable scrolled | finding 10 allows dense; shows header and both orphans in one frame | yes |
