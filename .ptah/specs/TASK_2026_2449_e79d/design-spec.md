# Design spec — Session rail two-level tree (TASK_2026_2449_e79d), revision 2

Design system applied: the renderer's existing tokens (daisyUI themes `ptah-glass` /
`ptah-glass-light` in `apps/ptah-extension-webview/tailwind.config.js`, `--surface-*` in
`src/styles.css`) and the existing rail/card patterns. No new token is introduced.
(`DESIGN.md` / `PRODUCT.md` at the root describe the landing page, not the app; not used.)
Prototype: `prototype/index.html`, screenshots in `prototype/screenshots/` (README lists them).
Revision 2 answers `review-gate17-design.md` (12 findings) under orchestrator decisions D14–D17;
the per-finding table is `revision-gate17.md`.

Value sources are tagged: **[code file:line]** existing code, **[token]** theme token,
**[motion]** `RAIL_HAND_MOTION` in `canvas-rail-motion.ts:3-21`, **[measured]** measured in the
Electron prototype (`.ptah/tmp/rail-tree/shots3.json`), **[choice]** a new design choice of this task.

## 1. Audience and goals

Developers running an orchestrator session that starts child sessions. Goals: see an
orchestrator and its children as one unit; still scan by status; never miss a hidden child that
needs input; no loss of any current rail capability (parity inventory).

## 2. Current-state evidence

`before-dark.png` / `before-light.png` (Electron, HEAD `e2dd88c4b1`): 288 px rail (md band),
header "Sessions · 0 / 9 running · Recent · ≡ · ‹", jump chips, one "Finished 1" group, one
card. Today children sit flat in a group with "↳" and the parent shows "⑂ N"
(`compact-rail-card.component.ts:269-286`).

## 3. Layout and hierarchy

```
rail 384 (lg) ─ list padding 8 ─────────────────────────────────┐
⌄ Running                                                    9  │  group header = h2 > button (outside the tree)
[⌄]  ┃● Orchestrator: session rail tree   ⑂ 5   Done  ⋮ │  root row: 24 gutter + 4 gap + card; ⑂ N = visible total
 │   ┃●2 running · ●2 done · +1 off board · TASK… · …       │  line 2: relation slot (on-board roll-up) + meta
 ├──  ┃● Design lane: tree row spec          Running ⋮ │  child row: card 40 px from list content edge
 └──  ┃● Review: keyboard util                  Done ⋮ │  last guide ends at this elbow
[›]  ┃● Fix auth refresh loop         ⑂ 2  Running ⋮ │  collapsed parent
●1   ┃●1 need input · ●1 running · …                   │  attention mark under the chevron
     ┃● ↳ Migrate state inks…                Running ⋮ │  orphan root
     ┃↳ parent: Release prep 2026.12 · …                │
```

- **Root row**: `[gutter 24 px][gap 4 px][card]`. The gutter is on every root (also leaf roots), so
  root cards align. Gap 4 px = `gap-1` [code canvas-rail.component.ts header row]. Gutter 24 px =
  the WCAG 2.5.8 target size [choice].
- **Child row**: card left edge 40 px from the list content edge (root card at 28 px): a 12 px
  visible step [choice]. Children sit in `ul role="group"` with the list's 6 px gap (`gap-1.5`)
  [code canvas-rail.component.ts:282]; first child 6 px below the parent card.
- **Title centre (elbow y)**, measured from the top of the child row:
  `workflow (20 if a workflow badge, else 0) + attention-frame border (1 if the card sits in
  rail-attention-frame, else 0) + card border 1 + padding-top 4 + title row / 2`
  = **18 px comfortable** (26 px row), **17 px dense** (24 px row), no workflow, no frame.
  Sources: border/padding [code compact-rail-card.component.ts:46,62], rows [code :118,122], workflow
  +20 [code canvas-rail-card.component.ts:85,188-192], frame [code :195]. Prototype measured 18
  [measured]. The chevron centre uses the same value on the root (18 measured).
- **Indent guide**: 1 px at x = 12 px (chevron centre), `--surface-border-strong`. Drawn per child:
  a segment from 6 px above the child (the gap) down to its elbow, and for every child but the last
  a segment from its elbow to its bottom; a 24 px horizontal elbow at the title centre. The guide
  therefore always ends at the last child's elbow, even when an attention frame or workflow badge
  makes that row taller. Decorative (indent + ARIA carry the hierarchy).
- **Card**: unchanged component and heights 128 / 56 [code compact-lane.types.ts:86-87]. Root and
  child cards are identical (AC-3.7: each keeps its badge).
- **Two separate values (finding 5, re-review issue 2, AC-4.2/4.11/4.13)**:
  - **Relationship total `⑂ N`** — every root with ≥ 1 known child keeps the existing pill on the
    title line (`shrink-0`) [code compact-rail-card.component.ts:280-286]. N is the deduplicated
    relationship total: the union, merged by SDK identity, of the children known to the session
    relation [code session-relation.ts:49-53] and the on-board children resolved by FA-2, minus
    children reassigned to a handoff successor (they count for the successor, not the
    predecessor). It keeps the existing `(K running)` tooltip and its accessible equivalent. It
    never shrinks or truncates. Parity row 25 is kept, not superseded.
  - **Board count `b`** — the number of the root's child tiles on this board (the tree's
    children). It is shown explicitly as the first item of the relation slot, before the roll-up,
    and is reserved before any ellipsis.
  - Off-board children `k` = (relationship set) minus (board children), by set difference.
- **Relation slot** (line 2, both densities, first segment): parent = `{b} · {on-board roll-up}`,
  for example `4 · 1 need input · 2 running · 1 done`; orphan = `↳ parent: <name>`.
  `flex: 0 1 auto; max-width: 60 %` [choice]; the board count is `shrink-0`, the roll-up words
  truncate after it; the rest of the meta line follows after a muted "·" and truncates. Rendered
  even when the card has no meta (dense `!hasMeta()`). When k > 0, the full roll-up ends with a
  muted `· +k off board`. A root whose children are all off the board has no tree, no chevron and
  no relation slot; it shows the `⑂ N` pill as today.
- **Dense callout line (finding 5)**: in dense density a callout occupies line 2
  [code compact-rail-card.component.ts:242-249,309-326]. Rule, in this order:
  1. callout actions are `shrink-0` and laid out first (Allow/Deny/Open 3 × min 39 px + gaps
     [code :159-168]; measured 117 px [measured]);
  2. the relation slot switches to its **compact form** (`max-width: 88 px` [choice], ellipsis);
  3. the callout message takes the rest (`flex: 1 1 0; min-width: 0`, ellipsis).
  Relation and message truncate independently. Compact form: parent `{b} · ●{n} {short} +{rest}`
  for the highest-ranked state (short words need/err/run/bg/idle/done), e.g. "4 · ●1 need +3"
  (board count first, never cut); orphan `↳ {name}`. Full text on hover (`title`) and in the row's accessible name.
  Measured at 352 px, parent card 292 px: title 141, `⑂ 6` 21, relation 58, message 65, actions
  117 [measured]. Comfortable density is unaffected (callout lives in the 54 px lanes row).
- **Successor parent (AC-2.7, D14, finding 4)**: see §5 "Handoff".

## 4. Components and tokens

| Element | Spec | Source |
|---|---|---|
| Chevron (twisty) | `⌄`/`›`, 14 px glyph in a 24 × 24 area, centre at the title centre (§3); `aria-hidden`, pointer only | glyphs [code canvas-rail.component.ts:272]; colour `text-base-content-muted`, hover `text-base-content` + `hover:bg-base-content/10` (the kebab's 10 % [code canvas-rail-card.component.ts:283]) |
| `⑂ N` pill | unchanged | [code compact-rail-card.component.ts:280-286] |
| Roll-up | rank order needs, error, running, background, idle, done; zero counts omitted; `<6 px dot><n word>` joined by " · "; 11 px, weight 500 | text `text-base-content` [token]; dots `--state-ink-*`, background = existing 55 % mix [code compact-rail-card.component.ts:96-100]; 6 px dot [choice] |
| Off-board suffix | ` · +k off board`, weight 400 | `text-base-content-muted`; on the active row `text-base-content` |
| Attention mark | `●N`, 11 px semibold tabular, in the gutter 14 px below the title centre, on the rail surface; only on a collapsed parent | `text-state-need` [code canvas-rail.component.ts:275]; count rule §5 |
| Orphan hint | "↳" glyph before the title (existing) + relation `↳ parent: <name>` (weight 400) | `text-base-content-muted`; **on the active row `text-base-content`** (finding 6) |
| Active-row small text | relation, glyph, meta, lanes and foot text on the current row | `text-base-content` (finding 6, NFR-2.3) |
| Indent guide / elbow | 1 px | `--surface-border-strong` [token] |
| Focus ring (treeitem) | 2 px outline on the row's card, offset −4 px, row's state ink | existing rule [code compact-rail-card.component.ts:178-184] retargeted to `[role=treeitem]:focus-visible > row > card` |
| Current row | existing focus frame + `--rail-active-fill`, `aria-current="true"` on the treeitem | [code compact-rail-card.component.ts:192-201] |

## 5. Interaction and state map

| Event | Result |
|---|---|
| Click chevron | Toggle that parent; focus to the parent row; does not select |
| Click card / row | Select (focus tile in pane), `aria-current`. Activation is handled on the **originating** row only (a child's click never also selects its parent). Never toggles (AC-9.2) |
| Click a row action (kebab, callout, attention) | The action only; does not select |
| Group header toggle | Toggle the status group; its tree gets `hidden`; rows stay mounted; **focus stays on the header** after render |
| Select a hidden session (chip jump, notification, `focusTile`) | Open the destination tree's **actual** group (the root's group, which can differ from the child's own status) and the parent, focus and scroll it into view, announce once `{title} shown: opened {group}[ and {parent}]`. Arrow-key expand announces `{title} expanded/collapsed` once |
| Child changes state | Tree re-ranks; a group change moves the whole tree as one block (§9) |
| Close parent | Each child re-runs AC-2.1 (a)-(d) on the surviving board tiles; a surviving direct match B wins, also after reload. Only when all four miss, the newest eligible successor C of AC-2.7 takes the child. Else the child becomes a level-1 orphan placed by its own state and sort, with the AC-5.2 hint `↳ parent: <name>` (AC-5.4) |
| Close last child | Chevron, guide and roll-up disappear; the `⑂ N` pill stays while known children exist |
| Close cancelled | Nothing changes |
| Clear finished (FA-13, D25, D26) | **Where:** a menu item in the parent row's existing actions menu (kebab), placed in the last menu section directly **above** "Close session" (after the separator, `canvas-rail-card.component.ts:414-424`), so the single-session "Close session" stays the last item. Same item look as its neighbours: `role="menuitem"`, `ptahButton variant="ghost" size="sm" density="compact" align="start"`, `class="font-normal"`, `data-action="clear-finished"`, `aria-haspopup="dialog"` (as Rename, `:333`). **Shown** only on a level-1 parent row with N ≥ 1 finished child tiles on this board (done / stopped / handed off; predicate owned by the plan, AC-13.2); **absent** (not disabled) on a parent with N = 0, a leaf root, an orphan without child tiles and a child row (an orphan root that has its own child tiles is a parent row and shows the item when N ≥ 1 — decisions.md D33). Same item in the comfortable, dense and 56 px forms (the 56 px `⋮` opens the same menu). **Keys (D17):** row → Tab → kebab → Enter/Space opens the menu → ArrowUp/Down to the item → Enter. **Confirm:** the global `ConfirmationDialogService.confirm()` / `ptah-confirmation-dialog` (`libs/frontend/chat/src/lib/components/molecules/confirmation-dialog.component.ts:38-89`, modal-box `max-w-sm`, ghost Cancel + `btn-error` confirm, initial focus on Cancel, Escape cancels), called exactly as `TabManagerService.closeTab` calls it (`tab-manager.service.ts:1515-1523`: `confirmLabel 'Close'`, `cancelLabel 'Keep Open'`, `confirmStyle 'error'`); strings in §11. No new dialog style. **Cancel / Escape / backdrop:** nothing closes; focus to that row's kebab (AC-13.3; the dialog's own opener-restore targets the menu item, which is gone once the menu closes, so the card focuses its trigger explicitly). **Confirm:** recompute and freeze the set and its count N at confirm time, then check each candidate again just before its close (a child that became live, rebound or left the parent is skipped with a reason, AC-13.4); close one tab at a time through the single close seam (today `CanvasStore.removeTile` → `closeTab`, decisions.md D29); a per-tab confirm of `closeTab` (dirty tab) can appear in sequence and its "Keep Open" leaves that tab open; then announce once (§11) and focus the parent row (roving stop + DOM focus, AC-13.6). The parent keeps its place; roll-up, board count, chips and `⑂ N` update; with no child left AC-9.8 / "Close last child" apply. **Heights:** no card, row or menu-trigger size changes (AC-4.10); the menu grows by one item of the same height as "Close session". Prototype: `?band=xl&expand=1&menu=orch` (menu) and `&confirm=orch` (dialog); screenshots `proto-clear-finished-{dark,light}.png` (menu) and `proto-clear-finished-confirm-{dark,light}.png` (confirm); contrast pairs in `design-delta-fa13.md` (all ≥ 4.5:1) |
| Move (Manual sort) | Root: whole tree swaps with the adjacent root tree in its group. Child: swaps with the adjacent sibling. In Manual sort both menu items stay focusable; at a boundary the item has `aria-disabled="true"` and its name and `title` give the reason ("first in group" / "last in group" for a root, "first under parent" / "last under parent" for a child). In Recent sort the items are hidden. Alt+Shift+Arrow at a boundary or in Recent sort is ignored silently (as today, the card short-circuits); refusal messages are only for requests that reach the board (AC-7.1-3). After a valid swap announce `{title} moved to position {i} of {n}` (one-based rank among the group's roots, or among that parent's children); focus and scroll stay on the moved row (AC-7.7-8) |
| Recent sort | Roots by newest member (running = most recent); children by own activity; ties keep stored order |
| Status group collapsed | All its trees hidden; re-expanding restores each tree's own expand state |
| Collapsed parent | Children hidden but mounted; hidden child requests are not inline; snackbar not suppressed |

**Attention counts (finding 9).**
- Parent mark `●N`: count each **child once** if it is `needs` or `error` **or** has ≥ 1 matched
  needs-you request (a running child with a request counts). Shown only while the parent is collapsed.
- Group header `● N` (collapsed group): unchanged rule, sessions in the group with ≥ 1 matched
  needs-you item, children included, each once [code canvas-rail.component.ts:274-278,646-648].
- Group header count: sessions in the group, children included [code :278].

**Handoff (AC-2.7, D14, finding 4).** Renderer-only (D9). Resolve a child's parent in this order:
1. Run AC-2.1 (a)-(d) on the board tiles (on a close: on the surviving tiles). A direct match is
   on the board → the child stays under it, **even if a successor of that parent is also on the
   board** (both tiles present: children stay with the old tile; the successor is an ordinary
   root). A surviving organization match B also wins over a successor C.
2. All four direct matches miss → follow renderer predecessor links (`handoffFrom` lineage) forward
   to the **newest on-board successor that has bound its own SDK session id**; nest under it.
3. Otherwise → orphan with `↳ parent: <name>` (name via AC-5.2 fallbacks).
Cases to specify in tests: both tiles present (rule 1); surviving organization match B versus
successor C on close and after reload (B wins; C wins when B is gone); two-hop chain A→B→C with A and B closed
(nest under C); restart (lineage persisted with the tab, same result after reload); cycle in the
lineage (visited set, reject the cycle and orphan); unbound or failed successor (ineligible). The same
rule runs when a parent closes. A successor renders as an ordinary root row; no new visual element.

## 6. Keyboard map (D15 + D17)

One roving tab stop (`tabindex="0"`) shared by every status tree; all other rows `-1`.

| Key | Action |
|---|---|
| ArrowDown / ArrowUp (row) | Next / previous visible row in display order, **crossing tree (status group) boundaries**, skipping headers and hidden rows; clamps at ends. Documented as the product's cross-tree extension of the APG tree pattern |
| Home / End (row) | First / last visible row of the rail |
| ArrowRight (row) | Collapsed parent: expand. Expanded parent: first child. Leaf: nothing |
| ArrowLeft (row) | Expanded parent: collapse. Child: focus parent. Collapsed parent or leaf: nothing |
| Enter / Space (row) | Select (as click), originating row only |
| Tab (row) | To **that row's own** actions (kebab, callout and attention actions, which are `tabindex 0` only on the roving row), then to the next chrome control outside the trees (the next status header toggle or the footer) — D17, parity with `canvas-rail-card.component.spec.ts:1602-1624` |
| Shift+Tab | Reverse of the above (action → row → previous chrome control) |
| Escape (row action) | Back to its row |
| Alt+Shift+ArrowUp/Down (row) | Move (Manual sort) |
| ArrowDown (open status header toggle) | Enter that tree's first row and take the roving stop |

- Header toggles stay in the Tab order. Focus repair has distinct paths (AC-9.6):
  - **Parent fold** that hides the keyboard child: DOM focus AND the roving stop go to the parent.
  - **Group fold**: DOM focus stays on that group's toggle; the roving stop moves to the next
    visible row in the prior visible order, else the previous one, else none (every group closed:
    no row is tabbable and focus stays on the disclosure until rows return).
  - A fold that does not hide the focused row leaves focus and the stop on it.
  - Folds toggle `hidden` on the retained nodes; they never replace the subtree (AC-4.4).
  - A pointer action (Allow / Deny / Answer) on another row moves the roving stop and its
    `tabindex 0` actions to the row that receives focus. If a regroup then hides it, the visible
    focus repair above runs.
- Rows never contain a hidden focusable select button: the `.rc-select` button is removed in tree
  mode (it is already pointer-transparent, [code compact-rail-card.component.ts:144-150]); the row
  is the activation target. Nothing focusable is ever under `aria-hidden`.
- Off-row ArrowLeft/Right wrap behaviour and the input/menu/dialog/tablist/popover/horizontal-scroll
  exclusions (`canvas-rail-keyboard.ts:50-105`) are unchanged.
- F2 action mode (review ARIA ruling) is **not adopted** (D17: parity of today's select-then-trigger
  Tab order; attention actions stay one Tab away).
- Measured in Electron: from the roving row, Tab → "Session actions for Design lane…", Tab → the
  next status header "Background work" [measured].

## 7. ARIA form (D15, finding 1)

One named `role="tree"` per non-empty status group; the header sits outside the tree:

```html
<section data-rail-group="running">
  <h2><button type="button" data-rail-group-toggle="running"
      aria-controls="rail-running-tree" aria-expanded="true">
    <span aria-hidden="true">⌄</span><span id="rail-running-label">Running</span> … 9
  </button></h2>
  <ul id="rail-running-tree" role="tree" aria-labelledby="rail-running-label">
    <li role="treeitem" aria-level="1" aria-posinset="1" aria-setsize="3"
        aria-expanded="true" tabindex="-1" aria-label="…">
      <div data-rail-row>[gutter][card data-rail-card data-tab-id]</div>
      <ul role="group" data-rail-children>
        <li role="treeitem" aria-level="2" aria-posinset="1" aria-setsize="4"
            tabindex="0" aria-current="true" aria-label="…" aria-describedby="desc-des">
          <span id="desc-des" hidden>Child of Orchestrator: session rail tree</span>
          <div data-rail-row>[card]</div>
        </li>
      </ul>
    </li>
  </ul>
</section>
```

- Outer rail collection is neutral (`div`). `aria-expanded` on parents only; leaves omit it.
  `aria-current="true"` only on the active session. `aria-setsize/posinset` among siblings (roots in
  their status tree, children in their parent).
- Collapsed status group: the tree `ul` gets `hidden`; collapsed parent: its `role="group"` gets
  `hidden`. CSS must include `.list[hidden], .children[hidden] { display: none }` so an author
  `display:flex` never defeats `hidden` (finding 9).
- `data-rail-group` stays on the section; the `h2` is its direct child (R7 / FLIP header lookup
  `:scope > h2` [code canvas-rail-flip.ts:134-139]). The existing `li[ptah-canvas-rail-card]` host
  with `role="listitem"` [code canvas-rail-card.component.ts:55-89] moves to the inner row wrapper
  (`div[data-rail-row]`, no list role) inside the treeitem `li`; no nested `li` without a list.
- **Accessible name** keeps all of `selectName` [code compact-rail-card.component.ts:490-493]:
  title, state, child info (`{N} child sessions: {roll-up}` + `, {k} not on the board`), orphan
  parent, hidden attention (`, {k} children need input`), branch, task, `, asks permission`. The
  current state moves to `aria-current` (", in focus" dropped from the name).
- **Nested child description**: in-tree children get `aria-describedby` → `Child of {parent title}`,
  so a user landing directly on a child (jump, notification) hears whose child it is.
- **56 px form**: headers are not rendered (as today); each tree is named by `aria-label` = group label.
- axe-core 4.13.0 in Electron on the prototype: `aria-required-children`, `aria-required-parent`,
  `nested-interactive` — **0 violations** in 6 states (expanded, collapsed parent, dense 352 both
  fold states, 56 px, light) [measured]. Production must still run the Electron helper
  (`apps/ptah-electron-e2e/src/support/axe.ts`) with the renderer's real theme names
  `ptah-glass` / `ptah-glass-light`: the helper's default switch sets `anubis` / `anubis-light`
  [code axe.ts:47-52] — pass/override the theme so both product themes are audited (NFR-1.9).

## 8. Responsive widths

| Band | Board width | Rail | Root card (gutter 8 / 16) | Child card (8 / 16) | Today root card (8 / 16) |
|---|---|---|---|---|---|
| xl, lg | ≥ 1280 | 384 | 332 / 324 | 320 / 312 | 280 / 272 |
| md | ≥ 1120 | 368 | 316 / 308 | 304 / 296 | 264 / 256 |
| sm | 720–1119 | 352 | 300 / 292 | 288 / 280 | 248 / 240 |
| collapsed | < 720 (auto) or user | 56 | 32 cell + 24 actions | same | same |

Card = rail − 16 list padding − scrollbar gutter − 28 root gutter (child − 12 more). The scrollbar
gutter is an **estimate**: 8 px for a styled thin scrollbar, 16 px measured with Chromium's default in
the prototype (root 324, child 312 at 384) [measured]. Relative title gain with equal gutters is
80 − 40 = 40 px for a root and 28 px for a child. AC-11.5 holds either way: child at 352
(280–288) > root today at 272 (240–248).

**Auto-collapse threshold 720 px (D16, finding 8).** Below 720 px board width the rail is forced to
56 px (was 640). Width budgets before gaps (compact inspector 56 px):

| Board and mode | Left rail | After rail | Chat with compact inspector |
|---|---:|---:|---:|
| sm 640 today (272 rail) | 272 | 368 | 312 |
| sm 640 with 352 rail **(counterfactual, not shipped)** | 352 | 288 | 232 |
| sm 640, this design (forced 56) | 56 | 584 | 528 |
| sm 720, this design | 352 | 368 | 312 |
| md 1120 today / this design | 288 / 368 | 832 / 752 | 776 / 696 |
| md 1200, this design | 368 | 832 | 776 |

At md 1200 a default 336 px dock leaves 496 px (< the 560 px guard) so the dock overlays; it sits
beside chat again from 1264 (368 + 336 + 560). Boundary checks: 719/720, 1119/1120, 1200, 1264.
Unchanged: positive-width guard, sm dock-open rule with split exception, user collapse preference,
unpersisted automatic override, no persisted pixel width. The behaviour change for 640–719 px boards
(forced 56 px, manual expand disabled with the existing reason [code canvas-rail.component.ts:174-190])
is recorded in AC-11.4 / parity by the requirements lane. Captures: `proto-board720-*` (352 rail, 368
pane), `proto-board640-*` (forced 56).

**56 px form (finding 3).**
- Every session appears **once**, in flattened tree order (root, then its children), **ignoring
  saved status-group and parent folds** for rendering and for Up/Down/Home/End. Left on a child
  focuses its parent; Right on a parent focuses its first child; folding keys do nothing (no chevron).
- Each row keeps the 32 × 56 cell + 24 px actions cell (kebab, `h-14` [code
  canvas-rail-card.component.ts:171,283-285]). Child: 6 px dot + 1 px `--surface-border-strong`
  line 3 px inside the cell's left edge [choice].
- Per-session attention: the dot uses `--state-ink-need` when the session has a request or needs
  input (as today [code canvas-rail-card.component.ts:182]); no parent ring is needed because no
  child is hidden.
- Names, `title` tooltips and treeitem names as in §7. Footer uses the existing compact icons
  (`+`, history icon) with `aria-label`/`title` [code canvas-rail.component.ts:315-334].
- Folds are kept in memory and are NOT changed by navigation or selection in the 56 px rail
  (AC-4.7-9, AC-4.12, NFR-1.8). On widening the saved folds return; only the final, explicitly
  selected session is revealed (its parent / group opens) when a fold hides it. Only that actual
  reveal is announced. A passive resize alone keeps every manual fold.
- Measured: 12 tiles → 12 cells in tree order [measured].

## 9. Motion (finding 7)

Reuse `RAIL_HAND_MOTION` [motion] and extend `canvas-rail-flip.ts`:
- **Measured elements**: (a) one block per root, key `tree:{rootTabId}`, element = the root treeitem
  `li` (contains gutter, chevron, guides and the children group); (b) each card row, key
  `card:{tabId}`; (c) each section's `:scope > h2`, key `group:{key}`. Hidden rectangles (zero
  client rects) are omitted [code canvas-rail-flip.ts:146-151].
- **Block moves**: when a block's delta ≥ 1 px, animate the block wrapper only, with one delta and one
  timeline; descendant card transforms are suppressed for that frame. The carried block is the tree
  whose **group changed**, else the largest block delta (today: largest single card
  [code canvas-rail-flip.ts:68-69]). Carried: `clamp(750 + |Δ|·0.3, 700, 1000)` ms, linear, lifted
  (z-index 1, shadow); other blocks: displaced 600 ms after 80 ms, travel easing [motion].
- **Card moves** (sibling swap, geometry change inside a block that did not move): per-card displaced
  frames as today.
- **Headers** displaced by a block move use displaced frames as today.
- **Inserted vs revealed**: a row whose tab id was never rendered is *inserted*; a mounted row that was
  hidden (parent expand, group open, jump reveal) is *revealed*. Normal motion: both use fresh frames
  (400 ms [motion]). **Reduced motion**: no transforms at all; revealed rows appear instantly;
  only inserted rows fade, 120 ms (`reducedFreshMs` [motion]).
- Prototype simulation: "Simulate: answered" moves the folded auth family from Waiting to Running as
  one carried block; with `?expand=1` the expanded family moves as one block (chevron, guide and
  children together).

## 10. Accessibility criteria and measured contrast

Criterion: WCAG 2.2 AA — 1.4.3 (4.5:1 text), 1.4.11 (3:1 needed non-text), 2.5.8 (24 × 24), 1.4.1
(state words accompany state colours in visible text or tooltip/name). Token pairs from
`.ptah/tmp/rail-tree/contrast.cjs` (solid surfaces; glass off):

| Pair | Dark | Light |
|---|---|---|
| Roll-up / relation / orphan hint / glyph / small meta on the **active fill** (`base-content`) | 7.90 | 9.13 |
| Roll-up text (`base-content`) / rail `base-100` | 15.71 | 15.39 |
| Orphan hint, chevron, off-board suffix, meta (`base-content-muted`) / `base-100` | 13.07 | 6.49 |
| Attention mark (`--state-ink-need`) / `base-100` | 9.77 | 5.69 |
| State inks (dots) / `base-100` (run, need, err, done, idle) | 9.19, 9.77, 8.43, 10.61, 13.07 | 7.23, 5.69, 6.90, 6.63, 6.09 |
| Pill text (`⑂ N`, state) / active fill | 5.80 | 6.00 |
| Indent guide (`--surface-border-strong`) / `base-100` | 1.94 | 1.58 |
| `base-content-muted` / active fill (no longer used on the active row) | 6.57 | 3.85 |

- Finding 6: the light 3.85 pair is removed from the active row; relation, orphan glyph and small
  meta use `base-content` there (9.13). Captures `proto-selected-orphan-{dark,light}.png`.
- Callout text sits on the existing callout tint (unchanged pair [code compact-rail-card.component.ts:222-228]).
- Indent guide stays below 3:1 by design: redundant with indent and ARIA levels (1.4.11 not required).
- Targets: chevron 24 × 24; kebab 24 × 24; callout actions 39 × 18 + 3 px vertical hit extension
  (existing [code :159-173]); 56 px cell 32 × 56.

## 11. Copy

| Item | String |
|---|---|
| Visible total | `⑂ {N}`; title `{N} child session(s)` (existing) |
| Roll-up | `{n} need input`, `{n} error`/`{n} errors`, `{n} running`, `{n} background`, `{n} idle`, `{n} done`, joined by ` · `; off-board suffix ` · +{k} off board` |
| Compact roll-up | `{n} need` / `err` / `run` / `bg` / `idle` / `done` + ` +{rest}`; title = full roll-up |
| Attention mark | `●{n}`; title `{n} child needs input` / `{n} children need input` |
| Orphan hint | `↳ parent: {name}`; compact `↳ {name}`; title `Child of {name}`; name via `shortenParentLabel`, fallback `agent session` |
| Chevron title | `Expand child sessions` / `Collapse child sessions` |
| Treeitem name, parent | `{title}, {state}, {N} child sessions ({K} running), {b} on this board: {roll-up words}[, {k} not on the board][, {h} children need input][, branch …][, task …][, asks permission]` |
| Treeitem name, orphan | `{title}, {state}, parent: {name}[, branch …][, task …][, asks permission]` |
| Treeitem name, in-tree child | `{title}, {state}[, branch …][, task …][, asks permission]`; description `Child of {parent title}` |
| Live region | `{title} expanded` / `{title} collapsed` (keys); jump reveal `{title} shown: opened {group}[ and {parent}]`; move `{title} moved to position {i} of {n}` (siblings at that level); board refusals unchanged: `Switch the rail to manual order to move sessions.` (Recent) and `This session cannot move in that direction.` (Manual), only for requests that reach the board |
| Move menu at a boundary | name / title `Move up — first in group` (root) or `Move up — first under parent` (child); same pattern for `Move down — last …`; `aria-disabled="true"` |
| Relationship total tooltip | existing `{N} child session(s) ({K} running)` |
| Board count | `{b}` in the relation slot; in the accessible name `{b} on this board` |
| Group header | label + session count (children included), unchanged |
| Clear finished — menu item (FA-13) | label `Clear finished ({N})`; `title` `Close the {N} finished child sessions of this session` (N = 1: `Close the 1 finished child session of this session`); no `aria-label` (the visible label is the name) |
| Clear finished — confirm | title `Close {N} finished sessions?` (N = 1: `Close 1 finished session?`); message `Closes the tabs of the {N} finished child sessions of “{parent title}” on this board. The parent and its running or waiting children stay open.` (N = 1: `Closes the tab of the 1 finished child session of “{parent title}” on this board. The parent and its running or waiting children stay open.`); buttons `Keep Open` (cancel, ghost) and `Close` (confirm, `confirmStyle: 'error'`) — same labels as `closeTab` (`tab-manager.service.ts:1520-1522`) |
| Clear finished — live region | all closed: `Closed {N} finished sessions` / `Closed 1 finished session`; some stay open: `Closed {k} of {N} finished sessions` (N = the set at confirm time); set empty at confirm: `No finished sessions to close`. Cancel announces nothing |

## 12. Parity decisions

| Rows | Home |
|---|---|
| 1-6 tile source, groups, state map, empty groups, rail state | Unchanged; tree built over the same tiles; placement by top-ranked member |
| 7-8 header, chips | Unchanged; chips stay a horizontal scroller (`overflow-x-auto`, hidden scrollbar) [code canvas-rail.component.ts:194]; jump reveals per §5 |
| 9-12 group header, attention, open state, mounted hidden cards | Header outside the tree (§7); same rules for a collapsed parent (§5) |
| 13-22 sort, move, no drag | §5; menu Move up/down per sibling level; no drag-and-drop |
| 23 card content | Unchanged card |
| 24 "↳" glyph / "↳ parent" | Kept for orphans; in-tree children show indent + description |
| 25 "⑂ N" pill | **Kept** on every parent (visible total), including off-board-only parents |
| 26 related tint | Unchanged |
| 27 select name | Moves to treeitem `aria-label` with all its information (§7) |
| 28-36 workflow badge, menu, rename, open beside, attention callout, snackbar, action status | Unchanged, per row; actions reachable by Tab from the row (D17) |
| 37-44 selection, focus, keyboard, Escape, neighbour focus, focus repair | §6, §7; neighbour list = prior visible tree order |
| 45-47 FLIP, timings, reduced motion | §9 |
| 48-51 widths, no resizer, dock, auto-collapse | §8; threshold 720 (D16) |
| 52 56 px form | §8: every session once, flattened |
| 53-58 density, height contract, scroll anchor, live region, empty board, footer | Unchanged; live strings §11 |
| 59-62 focus area, flat order, restart link, fallback | Unchanged (architecture) |
| Later rows of the revised inventory (63+) | Governed by `task-description.md`; nothing here removes them |

## Proposed Removals

None.

## Decisions

| # | Decision | Options | Evidence | Reversible |
|---|---|---|---|---|
| D-A1 | (Superseded by D15) One named tree per status group, header outside | rail-wide tree with headers inside | axe 4.13.0 `aria-required-children`; Electron axe run 0 violations | yes |
| D-A2 | Chevron in a 24 px gutter, pointer-only (keyboard by arrows) | inside card / focusable button | APG twisty is not a tab stop; 2.5.8 | yes |
| D-A3 | On-board roll-up in the line 2 relation slot, `base-content`; visible total by the kept `⑂ N` pill | supersede pill / new line | finding 5; AC-4.10 card height | yes |
| D-A4 | Attention mark in the gutter under the chevron | on the card | gutter is on `base-100`, never on the active fill | yes |
| D-A5 | Group header count = sessions only | add a tree count | AC-3.8 | yes |
| D-A6 | Auto-collapse 640 → 720 px (accepted as D16) | keep 640 | §8 width table | yes |
| D-A7 | 56 px: all sessions flattened, folds ignored and restored on widening | keep folds | finding 3; forced collapse disables widening | yes |
| D-A8 | In-tree children drop "↳"; keep "Child of {parent}" as accessible description | name only / level only | finding 2 | yes |
| D-A9 | Dense callout: actions first, compact relation (88 px cap), independent truncation | hide relation / new line | measured 352 px case | yes |
| D-A10 | Active-row small text uses `base-content` | keep muted (3.85 light) | finding 6; NFR-2.3 | yes |
| D-A11 | FLIP carries one block per root id; reduced motion: reveal instantly, fade only inserts | per-card carry | finding 7; canvas-rail-flip.ts:68-90 | yes |
| D-A12 | Keyboard: Tab from the roving row reaches its own actions, then chrome (D17); no F2 mode | F2 action mode | D17 parity, canvas-rail-card.component.spec.ts:1602-1624 | yes |

## Implementation handoff

**Architecture (assign to software-architect):**
- Relationship build: a pure function over the tile list. Indexing, parent resolution and
  aggregation are **O(tiles + lineage links)**: one pass to index tiles by tab id and SDK id, one
  pass to resolve and bucket children by parent (lineage walks bounded by the cap and a visited
  set), one bucket pass into status groups. Sorting is separate, **O(n log n)**: one sort per
  sibling list and per group's roots, with a precomputed position map (no `indexOf` comparator, no
  per-root `filter`). The prototype's `buildModel` is illustrative only, not production guidance.
- **Stable identity**: when tiles change state only (no parent change, no add/remove), the function
  returns the same tree/group object identities for unchanged shapes (structural sharing), so
  `track` keeps DOM nodes and layout stays equal for state-only updates.
- Handoff resolution per §5 inside the same pass (lineage map, visited set for cycles).
- Fold state: `Map<railId, Set<rootTabId>>` in memory, start expanded, reset on restart (D5).

**Verification (assign to senior-tester):**
- Unit: 50-tile case (10 roots × 4 children + orphans + handoff chains): assert at most one tab
  lookup per tile plus one per lineage link; identical output identity for a state-only update
  that leaves the layout unchanged; cycle rejection; two-hop handoff; both-tiles-present; B versus C
  on close.
- Electron: 20 tiles with 9 running; for state-only updates with an unchanged layout, the
  `railShifts` delta is zero (NFR-3) — AC-10.4–10.6.
- Electron axe (real themes `ptah-glass`/`ptah-glass-light`) with expanded and collapsed parents, a
  collapsed group, dense callout and 56 px.
- Boundary widths 719/720, 1119/1120, 1200, 1264.

**Focus and announcement invariants:**
- After a move (Manual), fold, unfold, nest (re-parent) or group change, focus stays on the same
  session row and that row is scrolled into view (`block: nearest`); the roving stop never lands on a
  hidden row. Move announcements give the position among siblings at that level
  (`{title} moved to position {i} of {n}`, AC-7.7). Focus repair follows the distinct paths of §6.
- Group toggle keeps focus on its header. Jump reveal announces once.

**Files:**
- `canvas-rail.component.ts`: per-group tree markup per §7; widths 384/368/352/56 as literal classes and
  `railWidthPx`; threshold 720; gutter, guide, chevron, attention mark; `[hidden]` CSS; 56 px flattening.
- `canvas-rail-card.component.ts`: host becomes the row wrapper (no `listitem` role inside a treeitem);
  actions `tabindex 0` only on the roving row; Escape returns to the row.
- `compact-rail-card.component.ts`: relation slot input (full/compact), `⑂ N` unchanged, dense-callout
  line layout, active-row `base-content`; `.rc-select` removed in tree mode.
- `canvas-rail-keyboard.ts`: §6 targets `[role=treeitem]` across trees; header ArrowDown entry.
- `canvas-rail-flip.ts`: §9 block keys and inserted/revealed split.
