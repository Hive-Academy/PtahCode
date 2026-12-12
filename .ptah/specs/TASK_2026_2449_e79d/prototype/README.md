# Prototype — session rail two-level tree (revision 2)

Static, self-contained `index.html` (no build). Tokens copied from the renderer themes
`ptah-glass` / `ptah-glass-light` (`apps/ptah-extension-webview/tailwind.config.js`) and
`src/styles.css`; glass blur is off. Spec: `../design-spec.md`. Revision notes: `../revision-gate17.md`.

## Open

Open `index.html` in the Ptah Dev Electron window (or any Chromium). URL parameters:
`theme=ptah-glass|ptah-glass-light`, `band=xl|md|sm|c`, `board=720|719|640`, `density=dense`,
`expand=1` (all families open), `fold=<rootId,...>`, `current=<id>`, `scene=dense352`
(mixed states + permission callouts at 352 px), `reduced=1` (reduced-motion path),
`menu=<parentId>` (that row's actions menu open on "Clear finished (N)"), `confirm=<parentId>`
(the Clear finished confirm, FA-13).

## What it models

- One named `role="tree"` per status group; header `h2 > button` outside the tree (D15).
- One roving row stop across all trees; Up/Down/Home/End cross groups; Right/Left fold and move in a
  family; Enter selects; Tab from the row reaches that row's own actions, then the next header or
  footer; Shift+Tab reverses; Escape from an action returns to the row (D17).
- `⑂ N` visible total, on-board roll-up, off-board suffix, compact relation beside a dense callout.
- Selected orphan with `base-content` hint on the active fill.
- 56 px rail: every session once, flattened, folds ignored (restored on widening).
- Board 640 → forced 56 px; 720 → 352 px rail (D16).
- FLIP: one carried block per root (Simulate: answered); reduced motion reveals instantly and fades
  only inserted rows.
- Manual sort moves (Alt+Shift+Up/Down) with sibling-relative announcements.
- FA-13 Clear finished (D25, D26): kebab menu item "Clear finished (N)" above "Close session" on a
  parent with finished children only; confirm in the global confirm-dialog look (Keep Open / Close);
  Cancel or Escape returns focus to the kebab; Close removes the finished children, announces
  `Closed N finished sessions` and focuses the parent row.

## Screenshots (Electron "Ptah Dev", CDP, 1320 × 860)

| File (dark / light) | State |
|---|---|
| `before-dark.png` / `before-light.png` | Live app before the change (HEAD e2dd88c4b1), unchanged |
| `proto-expanded-*` | 384 px, all families open, focus on the Orchestrator row |
| `proto-collapsed-attention-*` | Auth family folded in Waiting: `●1` mark, `⑂ 2` |
| `proto-dense-*` | Dense density, 384 px |
| `proto-orphan-*` | 368 px, orphan row scrolled into view with its parent hint |
| `proto-selected-orphan-*` | Selected orphan: hint and glyph in `base-content` on the active fill (finding 6) |
| `proto-rail56-*` | 56 px: 12 sessions = 12 cells, compact footer icons (finding 3) |
| `proto-board720-*` | Board 720: 352 px rail, 368 px pane |
| `proto-board640-*` | Board 640: forced 56 px rail, expand disabled with reason |
| `proto-group-move-*` | After "answered": destination Running header (9) with the moved family (dense) |
| `proto-close-parent-*` | After closing the parent: both orphans visible with `↳ parent: Fix auth refresh loop` (dense) |
| `proto-dense-callout-352-expanded-*` | 352 px dense, mixed states, permission callouts on parent and children, family open |
| `proto-dense-callout-352-collapsed-*` | Same, family folded: compact relation "●1 need +3", `⑂ 6`, `●3` |
| `proto-row-actions-*` | Tab from the roving row lands on its own actions (D17) |
| `proto-clear-finished-*` | FA-13: Orchestrator's actions menu open, focus on "Clear finished (2)" above "Close session" |
| `proto-clear-finished-confirm-*` | FA-13: confirm "Close 2 finished sessions?" with Keep Open (focused) / Close |

Capture script: `.ptah/tmp/rail-tree/shots3.cjs`; measurements and axe results:
`.ptah/tmp/rail-tree/shots3.json`. FA-13 captures and keyboard checks:
`.ptah/tmp/rail-tree/shots-fa13.cjs` -> `shots-fa13.json`.

## Axe (axe-core 4.13.0, inside Electron, scope `#rail`)

`aria-required-children`, `aria-required-parent`, `nested-interactive`: 0 violations in 6 states
(expanded, collapsed parent, dense 352 open and folded, 56 px, light theme).

## Lane-introduced constraints

none — every rule here is either `[project-rule]` (existing rail/card code cited in the spec, parity
inventory rows) or an orchestrator decision (D14–D17 in `../decisions.md`). See
`../parity-inventory.md` for row cross-references.

## Spec precedence (Gate 1.7 fix round 2)

The prototype is an illustration. Where it differs from `design-spec.md` or the approved
`task-description.md`, the documents govern. Known differences after fix round 2 (orchestrator,
re-review `review-gate17-rereview.md` issues 1-6):

- Relation slot: the spec shows the board count first (`4 · 1 need input · …`, compact
  `4 · ●1 need +3`). The mock shows only the roll-up and `⑂ N`.
- `⑂ N` is the deduplicated relationship total with the `(K running)` tooltip. The mock adds
  off-board children.
- Move: the spec keeps boundary menu items focusable with `aria-disabled` and a reason, ignores
  Recent and boundary shortcuts silently, and announces `moved to position {i} of {n}`. The mock
  hides edge items and announces rejected shortcuts.
- Focus repair and folds: the spec has separate parent-fold and group-fold paths, retains nodes
  on fold, and keeps folds unchanged during 56 px navigation. The mock replaces subtrees and
  clears folds on dot selection.
- Close parent: the spec re-runs direct matches on the surviving tiles before the successor rule.
