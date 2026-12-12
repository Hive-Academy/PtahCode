# Task description — TASK_2026_2449_e79d

Session rail two-level tree (Electron canvas "Sessions" panel).

Revision: Gate 1 round 2. It applies the 12 findings of `review-gate1-requirements.md` and the
orchestrator decisions D13, D14, D15 and D16 (`decisions.md`). D15 supersedes D13 (ARIA form) and D16 sets the auto-collapse threshold to 720 px. See `revision-gate1.md` for the change map.

## Context

The user asked (2026-12-12, relayed by the parent session):

> "convert our status based session sidebar and add some recursion so that we have a parent tree
> and child trees; each tree is grouped as it is now, but rather than showing everything in one
> level we should have a 2-level tree, and give the sidebar about 80 px more width to show a
> proper tree grouping."

Today the canvas rail (`libs/frontend/canvas/src/lib/canvas-rail/canvas-rail.component.ts`)
shows one flat list per status group. A child session that a parent started with
`ptah_session_start` shows a "↳" glyph
(`libs/frontend/chat-ui/src/lib/molecules/compact-session/compact-rail-card.component.ts:269-276`),
but it sits in its own status group, mixed with other sessions. The parent card shows only a
"⑂ N" pill (`compact-rail-card.component.ts:280-286`). The user cannot see one orchestrator and
its children as one unit.

The current capabilities are listed in `parity-inventory.md` (72 rows). Every row there must
still work after this task, unless that file marks it as changed.

Path aliases in this file: **Rail**, **Board** and **Card** are `canvas-rail.component.ts`,
`canvas-rail-board.component.ts` and `canvas-rail-card.component.ts` in
`libs/frontend/canvas/src/lib/canvas-rail/`. **CompactSession** is
`libs/frontend/chat/src/lib/components/molecules/compact-session/compact-session-card.component.ts`.
**CompactRail** is
`libs/frontend/chat-ui/src/lib/molecules/compact-session/compact-rail-card.component.ts`.
`canvas.store.ts`, `canvas-board-mode.ts`, `canvas-layout-intent.ts`, `canvas-running-cap.ts`
and `canvas-layout-persistence.service.ts` are in `libs/frontend/canvas/src/lib/`.

### Verified facts

- **Tiles have no parent link.** A tile is `TileIntent {tabId, order, width, rowBreakBefore}`
  (`libs/frontend/canvas/src/lib/canvas-layout-intent.ts:52-57`). The parent link is on the tab:
  `TabState.agentOrigin` (`libs/frontend/chat-types/src/lib/chat-types.ts:604`) with
  `parentTabId` and `parentSessionId` (`chat-types.ts:550-575`), set in
  `TabManagerService.buildAgentSessionTab`
  (`libs/frontend/chat-state/src/lib/tab-manager.service.ts:1403-1405`).
- **The link survives restart, with limits.** `projectTabForPersist` writes a projection of the
  tab that keeps `id` and `agentOrigin`; transient fields are reset
  (`libs/frontend/chat-state/src/lib/tab-persistence.ts:119-137`). On restore
  (`tab-persistence.ts:373-384`), `restoredAgentOrigin` validates the record
  (`tab-persistence.ts:302-335`). When a required field is invalid, the whole origin is dropped.
  When only the optional `parentSessionId` is invalid, it becomes `null` and the rest stays
  (`tab-persistence.ts:324`). Tab ids are persisted unchanged, so `parentTabId` still resolves
  after restart while the parent tab is open. A tab whose origin was dropped is a root only when
  no other source (organization, AC-2.1 step d) gives it a parent.
- **A fallback by session id exists.** `locateSessionTab` tries the tab id, then a tab whose
  SDK session id equals `parentTabId` or `parentSessionId`
  (`tab-manager.service.ts:1339-1353`; test "finds the parent by parentSessionId when
  parentTabId matches nothing", `tab-manager.agent-adoption.spec.ts:173`). The caller id is the
  SDK session id for a resumed session (`tab-manager.service.ts:1332-1338`). Several tabs can
  share one SDK session id (`tab-manager.service.ts:609-629`).
- **A third source exists.** The current "↳" and "⑂ N" use session organization
  `parentSessionId` keyed by SDK session id (CompactSession `:721-765`,
  `libs/frontend/chat/src/lib/services/session-organization/session-relation.ts:39-55`). The
  relation merges the loaded session list and the open tabs by SDK id (CompactSession
  `:726-765`). The backend records the organization parent when the child binds its SDK session
  (`libs/backend/cli-agent-runtime/src/lib/session-children/session-spawner.service.ts:2282-2283,2300-2316`).
- **The existing child UI is the canvas rail's own card.** `CanvasRailCardComponent` wraps
  `ptah-compact-session-card` (Card `:229-241`), variant `rail`, which renders
  `ptah-compact-rail-card` with `childOf`, `childCount`, `childRunning` (CompactSession
  `:177-195`). There is no other surface for it in the rail.
- **Existing roll-up logic to reuse.** The Command Center builds a parent → children set from
  `agentOrigin.parentTabId` plus organization `parentSessionId`
  (`libs/frontend/command-center/src/lib/components/command-center-projection.source.ts:68-112`).
  That projection also walks descendants, so a reuse must keep the two-level limit (AC-1.3).
  `describeSessionRelation` counts children and running children (`session-relation.ts:39-55`).
- **Depth is at most 1 child level.** The spawner refuses a start from a child: "a child session
  cannot start child sessions (depth is limited to 1)"
  (`session-spawner.service.ts:643-648`). The child contract tells the child the same
  (`libs/backend/cli-agent-runtime/src/lib/session-children/session-child-contract.ts:50-51`).
- **A parent handoff moves children in the backend only, and can fail part way.** The handoff
  service tries to re-parent children to the successor in its registry
  (`libs/backend/cli-agent-runtime/src/lib/session-children/session-handoff.service.ts:1135-1153`).
  A failure leaves some children not adopted (`session-handoff.service.ts:1154-1159`), and a
  failed handoff can roll back (`session-handoff.service.ts:1023-1033,1059-1068`). No frontend
  code rewrites `agentOrigin.parentTabId` after a handoff.
- **The renderer sees the successor before it starts.** The host sends
  `SessionHandoffOpenedPayload` before the new session launches
  (`libs/shared/src/lib/types/messages/session-handoff.ts:1-29`). `adoptHandoffTab` uses
  `fromTabId` / `fromSessionId` only to place the new tab and then discards them
  (`tab-manager.service.ts:1259-1290`). A launch failure leaves the new tab open, idle, with no
  SDK session id (`markSessionStartFailed`, `tab-manager.service.ts:1292-1330`). A tab that binds
  its own SDK session id proves that its session started. `sessionHandoff:linked` carries a
  resolved SDK pair (`session-handoff.ts:42-51`), but the backend skips that chain append when
  the caller has no SDK id (`session-handoff.service.ts:1582-1584` records a possibly empty
  caller id; `:1637-1646` skips the append at line 1640).
- **Width.** The rail width comes from the board width band only: 304 px (xl ≥ 1760, lg ≥ 1280),
  288 px (md ≥ 1120), 272 px (sm), 56 px collapsed (`canvas-board-mode.ts:22-42`). The rail
  template mirrors these values with four literal class bindings (Rail `:125-128`), and a spec
  pins both ("renders the width railWidthPx gives", `canvas-rail.component.spec.ts:401`). The
  board state has no width field (`canvas-board-mode.ts:6-12`) and there is no resizer. The
  width feeds the inspector dock space (Board `:414-420`,
  `canvas-inspector-dock.component.ts:91`). The dock overlays the chat in split mode or when the
  chat space beside the dock is too small (`canvas-inspector-dock.component.ts:287-288`). The
  rail auto-collapses when `containerWidth > 0 && containerWidth < 640`, or when no split is
  displayed, the band is sm and the dock is open (Board `:71,432-441`).
- **Board size.** A board holds at most 20 tiles (`canvas-layout-intent.ts:11`). When the cap is
  reached, an open tab can stay without a tile (`canvas.store.ts:361-365`). The running cap
  constant is 9 (`canvas-running-cap.ts:7`). It is a start guard over all workspaces, not a
  per-board count: the snapshot includes hidden workspaces (`canvas.store.ts:166-220`), and the
  keys are deduplicated by SDK id or tab id and include live agent and subagent work
  (`canvas-running-cap.ts:34-63`).
- **No pointer drag-and-drop exists.** "Move" today is the card menu Move up / Move down and
  Alt+Shift+ArrowUp/Down, manual sort only (Card `:356-386,598-610`).

## Classification

- **Type:** FEATURE (redesign of an existing UI surface with new behavior).
- **Estimate:** L. It touches the grouping util, rail template, keyboard util, FLIP layout key,
  width values, tab persistence (one renderer-local field, D14), and many specs (board spec 3769
  lines, card spec 1804 lines). It needs a design phase and Electron visual review.
- **Priority basis:** direct user request. The Electron desktop app is the priority host
  (CLAUDE.md "Product focus: Electron first"). The change is visible on every canvas session.

## Scope

### In scope

| Item | Reason |
|---|---|
| Two-level tree in the canvas rail: root session, then its direct child sessions | User request |
| Status groups stay; each tree is placed in one group | User: "each tree is grouped as it is now" |
| Expand/collapse of a parent, child count, roll-up of child states | Parent brief |
| Orphan child shows as a root with a "parent: <name>" hint | Parent brief; parent can be off the board |
| Sort (Recent, Manual), move, keyboard, FLIP, reduced motion adapted to the tree | Parity (inventory rows 13-21, 39-47) |
| WAI-ARIA tree semantics: one named tree per status group, one shared tab stop (D15) | Parent brief; decisions.md D15 |
| Renderer-local handoff lineage on the successor tab, persisted with the tab (AC-2.7, D14) | decisions.md D9, D14 |
| Expanded rail +80 px in every band; auto-collapse threshold 640 → 720 px | User request; decisions.md D10, D16 |
| Dark and light themes | Parent brief; both themes ship |
| Spec updates and new specs for every changed behavior | Parity proof |

### Out of scope

| Item | Reason |
|---|---|
| More than two levels | Backend refuses grandchildren (`session-spawner.service.ts:643-648`) |
| Pointer drag-and-drop | Does not exist today; not asked |
| User-resizable or persisted rail width | Not asked; width stays band-based |
| Backend, RPC, shared-contract or canvas layout schema changes | The parent link already exists on the tab. The one allowed persistence change is the renderer-local tab field `handoffFrom` (AC-2.7, D14), written by tab persistence in `libs/frontend/chat-state`. `TileIntent` and the canvas layout stay unchanged |
| Moving a child to another parent, or out of its parent | The link is a fact of the session (`chat-types.ts:545-548`) |
| Changes to the card body (chips, diff counters, menu items) | Not asked; parity only |
| Sidebar session list, Command Center, VS Code host layout | Other surfaces; Electron canvas only |
| Registry-authoritative child ownership after a handoff | The renderer payload cannot certify per-child registry transfers (D14). If it is needed later, it is filed as a follow-up issue (decisions.md D9) |

## Requirements

Terms:

- A **tile** is a canvas tile of the board being shown.
- A **root** is a tile at level 1. A **child** is a tile at level 2 under its parent. A **tree**
  is a root and all of its child tiles.
- A tile's **state** is its `CompactRailState` (`running`, `background`, `needs`, `error`,
  `idle`, `done`). A tile with no state counts as `idle`.
- The **complete order** is the tree order of every tile, each exactly once: groups in AC-3.1
  order, roots in AC-6 order, each root followed by all of its children in AC-6 order. Folds do
  not change it.
- The **visible order** is the complete order without the tiles hidden by a folded group or a
  folded parent. At 56 px the visible order equals the complete order (AC-8.10).
- **Pane selection** is the tile that the pane shows (`CanvasStore` focused tile). The
  **keyboard row** is the one tabbable treeitem. **DOM focus** is the focused element. These
  three are separate (FA-9).

### FA-1 Tree structure

1. AC-1.1: A tile whose resolved parent (FA-2) is another tile on the same board shows at level
   2, directly under that parent, inside the parent's tree.
2. AC-1.2: A tile with no resolved parent on the board shows at level 1.
3. AC-1.3: The rail never shows a level 3. If a resolved parent is itself a child (not possible
   today, see Verified facts), the tile shows at level 2 under the topmost ancestor root. AC-1.3
   overrides AC-1.1 for deeper chains.
4. AC-1.4: A parent link that points to the tile itself is ignored. In a link cycle, the edges
   of the cycle are removed and each cycle member becomes a root. A valid edge into a cycle
   member from a tile outside the cycle stays. No error is thrown.
5. AC-1.5: The complete order contains each tile exactly once. Its length equals the number of
   tiles, whatever the folds. The visible order is a subset of it in the same sequence.
6. AC-1.6: A root with no child tiles looks like a root today (no expand control, no roll-up).
   Its relationship pill follows AC-4.11.

### FA-2 Parent resolution

1. AC-2.1: For each tile, the parent is resolved among the tiles of this board, in this order.
   The first step that finds a tile wins:
   - (a) the tile whose tab id equals `agentOrigin.parentTabId`;
   - (b) a tile whose nonempty `claudeSessionId` equals `agentOrigin.parentTabId`;
   - (c) a tile whose nonempty `claudeSessionId` equals `agentOrigin.parentSessionId`;
   - (d) a tile whose nonempty `claudeSessionId` equals the session organization
     `parentSessionId` of this tile's own SDK session;
   - (e) the handoff successor of AC-2.7, from the identifiers that steps (a)-(d) did not match.
2. AC-2.1a: When several tiles share the matched SDK session id, the first tile in stored tile
   order (`TileIntent.order`) wins. The tie-break never uses the Recent display order, so a
   change of activity does not move a child to another parent.
3. AC-2.1b: An empty or `null` `claudeSessionId` (a draft or an unbound tab) never matches and is
   never matched. A step that would match the tile itself is skipped.
4. AC-2.2: After an app restart, a child whose parent tab is open on the same board shows under
   that parent again. A spec restores a persisted tab pair and proves it.
5. AC-2.3: An invalid source is ignored alone. When restore drops a malformed `agentOrigin`,
   steps (a)-(c) are skipped and steps (d)-(e) still apply. When only `parentSessionId` is
   invalid (restored as `null`), step (c) is skipped. The tile is a root only when no step
   matches.
6. AC-2.4: A late-adopted child (status `loaded`, no messages) nests like a live one.
7. AC-2.5: Resolution uses only tiles of the board being shown. A parent tab in another workspace
   partition does not nest the child (it becomes an orphan, FA-5). A lookup across workspaces is
   allowed only for the orphan hint label (AC-5.2).
8. AC-2.6: A change of tiles, tabs, SDK bindings, handoff lineage or organization data updates
   the tree without a reload. A late organization record nests the child when it arrives.
9. AC-2.7 (handoff, in scope per decisions.md D9 and D14): a parent that handed off is replaced
   by its newest confirmed successor on this board.
   - **Lineage record.** When `adoptHandoffTab` adopts a successor tab, the successor stores
     `handoffFrom`: the predecessor's resolved local tab id, the payload `fromTabId` when it is a
     different alias (for example the SDK id of a resumed session), the nonempty
     `fromSessionId` when known (else `null`), and the predecessor's own `handoffFrom`. The chain
     is capped at 8 links; older links are dropped. The record is persisted with the tab and
     validated on restore. A malformed record is dropped and the tab restores without lineage.
     So a closed intermediate tab still resolves.
   - **Confirmed successor.** A successor counts only after it binds its own nonempty
     `claudeSessionId` in the renderer. A pending successor (not bound yet), a failed successor
     (`markSessionStartFailed`), and a successor whose lineage is malformed, cyclic or from
     another workspace partition are not eligible.
   - **Display rule.** Steps (a)-(d) win. Only when they find no tile, the child nests under the
     newest confirmed successor tile on this board whose lineage contains one of the child's
     unmatched parent identifiers (its `parentTabId`, `parentSessionId` or organization
     `parentSessionId`). Newest means the most handoff links from the matched identifier. Ties
     use stored tile order.
   - **Null source SDK id.** When `fromSessionId` is `null`, the tab-id aliases alone match. The
     successor's own SDK bind is the confirmation (D14).
   - **No proof.** When no lineage survives (lost storage, a handoff from before this change, a
     foreign workspace), the child is an orphan (FA-5).
   - **Re-evaluation.** The rule runs again when a successor binds, when a handoff is retried, and
     after restore. It also runs before a close declares a child an orphan (AC-5.4, AC-9.4).
   - **Limit.** This rule shows the renderer-observed, confirmed successor. It does not claim
     that the backend registry moved each child (D14). The tree data comes only from renderer
     state: no backend, RPC or shared-contract change.
   - **Specs prove:** one handoff; A → B → C with A and B closed before a restart; a `null`
     source SDK id; B failed and still open, then a successful retry B′ (child under B′, never
     under B); missing history (orphan); a foreign workspace (orphan); a lineage cycle (ignored,
     orphan); a pending successor (child stays an orphan until the bind).

### FA-3 Group placement

1. AC-3.1: The four status groups and their order stay: Running, Background work, Waiting /
   Needs input / Error / Idle, Finished (`canvas-rail-grouping.util.ts:12-17`).
2. AC-3.2: A whole tree goes to one group, chosen by the highest-ranked state of all its members
   (complete membership, folded children included): `needs` = `error` (rank 1) → Waiting group;
   `running` (2) → Running; `background` (3) → Background work; `idle` (4) → Waiting group;
   `done` (5) → Finished.
3. AC-3.3: A root with no children is placed exactly as today (same group as `railGroupFor`).
4. AC-3.4: Parent `done` and one child `running`: the tree is in Running. The parent badge still
   shows Done and the child badge shows Running.
5. AC-3.5: Parent `running` and one child `needs`: the tree is in the Waiting group.
6. AC-3.6: When a member state changes, the tree moves to its new group as one unit. The FLIP
   motion carries it (FA-10).
7. AC-3.7: Every row keeps its own status badge and dot. No row shows the tree's group state
   in place of its own.
8. AC-3.8: The group header count shows the number of sessions placed in the group (complete
   membership, folded children included). Design may add a tree count next to it; the session
   count stays.
9. AC-3.9: The collapsed group header attention mark ("● N") counts the tiles of the group's
   complete membership that have a needs-you item, folded children included. A tile with several
   requests counts once.

### FA-4 Expand, collapse and roll-up

1. AC-4.1: A root with one or more child tiles has an expand control. Default: expanded.
2. AC-4.2: The parent row shows the child count and a roll-up of child states, for example
   "3 running · 2 done". Zero counts are left out. The roll-up order follows AC-3.2 ranks. The
   count and the roll-up are board-only: they count child tiles of this board.
3. AC-4.3: At the expanded rail width, the roll-up is visible when the parent is expanded and
   when it is folded, in both densities. The 56 px form follows AC-4.12.
4. AC-4.4: Folding a parent hides its child rows. Hidden rows stay mounted (as folded group cards
   do, Rail `:282-287`), so they keep emitting state.
5. AC-4.5: A folded parent with a child in `needs` or `error`, or with a child that has a
   needs-you item, shows an attention mark with the count of such children. Each child counts
   once. The mark has a text alternative ("2 children need input").
6. AC-4.6: A needs-you request of a hidden child is not shown inline, so its snackbar is not
   suppressed. Suppression uses the visible order (same rule as `railShownKeys`, Rail
   `:381-385`).
7. AC-4.7: Selecting a hidden child (status chip jump, notification open, `focusTile` from
   elsewhere) expands the owning group and the parent, then moves the keyboard row to the child
   and scrolls it into view. This also happens when the child is already the pane selection (the
   selected id does not change).
8. AC-4.8: Expand state is per root tab id, in memory only, per rail instance (same model as
   `groupChoice`, Rail `:569-574`). A restart shows all trees expanded. A passive update (state,
   activity, regroup, nest) never resets a manual fold. Only AC-4.7 reveals a folded parent.
9. AC-4.9: Folding a status group still hides all its trees. Expanding the group restores each
   tree's own expand state.
10. AC-4.10: Parent and child rows keep the existing base card heights (`railCardHeight`,
    `canvas-rail-geometry.ts:6-8`). The roll-up and the relation slot add no line and no new
    height.
11. AC-4.11: Relationship parity where the tree is incomplete. When a session has known related
    sessions that are not child tiles of this board, the existing total relationship pill
    ("⑂ N" with its "(K running)" tooltip, CompactRail `:280-286,456-467`) and its accessible
    equivalent (CompactRail `:491-493`) stay. This includes a parent after its last child tile
    closed. N counts known children once, deduplicated by SDK id (loaded list and open tabs
    merged, CompactSession `:726-765`). Off-board children never enter keyboard navigation.
12. AC-4.12: At 56 px every tile keeps one dot and one action trigger in the complete order,
    whatever the folds. Labels and saved fold choices come back when the rail expands again.
    Indentation in the 56 px form is a design choice.
13. AC-4.13: Tint and naming source. The FA-2 resolved parent (with AC-2.7) drives the in-tree
    accessible name, the related-session tint (CompactSession `:766-790`) and the parent roll-up.
    When FA-2 finds no parent on the board, the organization relation drives the tint and the
    orphan hint, as today. A child that nests under a successor is not counted again in the
    predecessor's relationship pill on this board.

### FA-5 Orphan children

1. AC-5.1: A tile with an `agentOrigin` (or organization parent) whose parent is not a tile on
   this board, and that AC-2.7 does not nest, shows as a level-1 root with a "parent: <name>"
   hint.
2. AC-5.2: `<name>` is the parent tab title when the parent tab exists in any workspace
   (`findTabByIdAcrossWorkspaces`), else the session list name, else "agent session"
   (`UNKNOWN_PARENT_LABEL`, `session-relation.ts:9`). It is shortened by `shortenParentLabel`.
   When lineage names a confirmed successor tab in the same workspace, the hint names that
   successor.
3. AC-5.3: Cases that each produce an orphan, each with a spec: parent tab closed; parent tab in
   another workspace; parent tab open but without a tile (tile cap 20 reached); parent handed
   off and no confirmed successor tile on the board (with one, AC-2.7 nests the child).
4. AC-5.4: When the parent tile appears later (opened again, adopted, successor confirmed), the
   orphan nests under it without a reload. When the parent tile closes, each child re-runs
   AC-2.1 (a)-(e) on the surviving tiles. AC-2.7 applies only after all direct matches miss. A
   child that is still unmatched becomes an orphan root placed by its own state (AC-3.3) and sort
   order (FA-6). Specs: a surviving direct organization match B wins over a confirmed successor
   C on close and after reload; C wins when B disappears; plus resolver fixtures for a malformed
   origin with and without a valid organization parent, conflicting ids and a duplicate SDK tie.
5. AC-5.5: The hint is part of the row's accessible name.

### FA-6 Sorting

1. AC-6.1: The sort toggle (Recent, Manual) and its persistence stay (Board `:936-946`).
2. AC-6.2: Recent: roots in a group sort by the newest activity of any tree member. A `running`
   member ranks the tree as most recent. Ties keep the stored order. This keeps the current
   anti-churn rule (`canvas-rail-grouping.util.ts:28-51`).
3. AC-6.3: Recent: children under one parent sort by their own activity with the same rule.
4. AC-6.4: Manual: roots follow the stored order of the root tile. Children follow their own
   stored order under the parent.
5. AC-6.5: A status chip jump cycles through the complete order. It starts after the current
   pane selection and wraps. It reveals the target by AC-4.7.

### FA-7 Move

1. AC-7.1: Recent sort. The card menu has no Move up and no Move down items (Card `:356`). The
   Alt+Shift+Arrow shortcut does nothing at the card and announces nothing (Card `:598-608`). A
   move request that still reaches the board announces "Switch the rail to manual order to move
   sessions." (Board `:869-871`).
2. AC-7.2: Manual sort, boundary. Move up and Move down stay in the menu. At a boundary the item
   stays focusable, with `aria-disabled="true"` and a reason in its name and title (Card
   `:364-367,378-381`). A root uses the group reasons ("first in group" / "last in group"). A
   child uses sibling reasons ("first under parent" / "last under parent"). The Alt+Shift+Arrow
   shortcut at a boundary does nothing and announces nothing, as today.
3. AC-7.3: Manual sort, invalid request. A move request that reaches the board and cannot apply
   announces "This session cannot move in that direction." (Board `:875-878`).
4. AC-7.4: Moving a root swaps it with the adjacent root in the same group. Only the two root
   slots of the stored order are exchanged. Child slots stay; the subtree display is derived.
5. AC-7.5: Moving a child swaps its stored slot with the adjacent sibling under the same parent.
   A child cannot leave its parent.
6. AC-7.6: The move writes one flat order through `CanvasStore.reorderTiles` (no new persistence
   field). Tiles not in the swap keep their stored slots. Example: stored order
   [P, X, p1, Q, q1, p2], where p1 and p2 are children of P, q1 is a child of Q, and X is in
   another group. Moving P down writes [Q, X, p1, P, q1, p2]. Moving p2 up from the original
   writes [P, X, p2, Q, q1, p1].
7. AC-7.7: The success announcement names the position among siblings at the new level, for
   example "moved to position 2 of 4". Roots count within their group; children count under
   their parent.
8. AC-7.8: After the move the moved row keeps the keyboard row and DOM focus and is scrolled into
   view. Specs assert the stored order after a reload, the sibling position text, the focus and
   the scroll for both examples of AC-7.6.

### FA-8 Keyboard

Each non-empty status group holds one named tree (D15). One keyboard controller spans all trees, so the rail acts as one navigation surface. This FA and NFR-1 describe the same model.

1. AC-8.1: The rail has one tabbable row (the keyboard row) across all trees of all open groups.
   All other rows have `tabindex="-1"`. ArrowDown on a focused, open group header toggle moves
   focus into the first row of that group's tree and makes it the keyboard row. A tree that
   does not hold the keyboard row has no tab stop. Entry into it is by ArrowDown from its header
   toggle, by ArrowUp / ArrowDown across a tree boundary, by a click, or by a jump (AC-4.7). The
   keyboard row follows the pane selection when it is visible; otherwise it is the nearest
   visible row (`neighbouringVisibleId`), and it moves when its tree is folded (AC-9.6).
2. AC-8.2: ArrowDown / ArrowUp on a row move the keyboard row and DOM focus through the visible
   order, across tree and group boundaries (a product extension of the APG tree pattern). They clamp at the first and last row. They do not change the
   pane selection.
3. AC-8.3: ArrowRight on a folded parent expands it. On an expanded parent it moves focus to the
   first child. On a child or a leaf root it does nothing.
4. AC-8.4: ArrowLeft on an expanded parent folds it. On a child it moves focus to the parent. On
   a folded parent or leaf root it does nothing.
5. AC-8.5: Home and End go to the first and last row of the visible order of the whole rail.
6. AC-8.6: Enter or Space on a row selects the session (pane selection), as a click on the select
   button does today. It does not fold or expand the row. An inner control (menu trigger,
   attention action, dot action) never also selects or folds its row.
7. AC-8.7: Tab from the keyboard row goes to that row's inner actions in DOM order, then to the
   next focusable chrome control after the row (a later group header toggle or the footer).
   Shift+Tab reverses this path. Group header toggles stay tab stops outside the treeitems.
8. AC-8.8: Escape from an inner action returns DOM focus to its row. An open menu, popover or
   dialog handles Escape first (as today, `canvas-rail-keyboard.ts:64-72`).
9. AC-8.9: All-folded fallback. When no row is visible (every group folded), no row is
   tabbable. The group header toggles stay reachable by Tab, and focus repair holds focus on a
   group toggle until rows come back.
10. AC-8.10: The 56 px rail keeps ArrowUp / ArrowDown over its dots in the complete order. The
    roving dot keeps "select first, action trigger second" in Tab order
    (`canvas-rail-card.component.spec.ts:1602-1624`).
11. AC-8.11: Outside-card keys stay. When focus is not on a row (document body, rail chrome,
    board chrome), ArrowLeft / ArrowRight cycle with wrap over `Board.orderedTiles` order and
    change the pane selection (`orchestra-canvas.component.ts:200-218`,
    `canvas-rail-keyboard.ts:87-112`). Escape outside a card returns to the selected row. These
    guards stay: modifier keys, overlays and inputs (`canvas-rail-keyboard.ts:50-60`), tablists
    (`:63,73`), horizontal scroll regions, a target outside the host, an inactive surface, and an
    event that is already handled (`:57`).
12. AC-8.12: Specs walk Tab forward and Shift+Tab backward across a folded group, an empty
    group, an open menu, a dot action and the footer, and assert where focus lands at each step.

### FA-9 Selection, focus and close

1. AC-9.1: Clicking a row selects its tile in the pane. `aria-current` marks the pane selection,
   not the keyboard row. A keyboard move does not move `aria-current` (Rail `:673-681` changes
   the keyboard row only).
2. AC-9.2: Selecting a parent row does not expand or fold it. Only the expand control,
   ArrowRight and ArrowLeft do.
3. AC-9.3: Close neighbor. Before the close, the board keeps the visible order. After a confirmed
   removal, it takes the next survivor of that order that is still visible, else the previous
   one. Hidden cards are never a neighbor, also when they are mounted. When that intersection
   is empty but the rail still has visible rows (example: closing the only visible parent P with
   a folded child C; before [P], after [C]), the neighbor is the first post-close visible row.
   This fallback applies to lost rail focus and to a removed single-pane selection, before the
   group-toggle and empty-board fallbacks of AC-9.5. Split survivors and outside focus stay as
   AC-9.4 / AC-9.5 say. AC-9.10 includes this real-rail case
   (`canvas-rail-grouping.util.ts:77-90`, `canvas-board-focus.ts:84-93`).
4. AC-9.4: Pane selection after a close. Only a close of the single-pane selection moves the
   selection to the neighbor. A split survivor and an unaffected active pane stay selected (Board
   `:977-998`).
5. AC-9.5: DOM focus after a close. Focus that is still connected outside the rail stays (for
   example the composer after a pointer close). Focus lost from the rail goes to the neighbor
   row, else the group toggle of a folded group, else the empty-board New session
   (`canvas-board-focus.ts:79-96`).
6. AC-9.6: On a fold that hides the keyboard row: a parent fold moves the keyboard row and DOM
   focus to the parent. A group fold moves DOM focus to that group's toggle, and moves the
   keyboard row (the one `tabindex="0"` treeitem) to the next visible row, else the previous
   visible row. The rail has zero keyboard rows only when no row is visible (AC-8.9). Escape
   outside a card while the selected row is hidden focuses the keyboard row, or the group toggle
   when every group is folded. Specs: fold the keyboard row's group while another group is open,
   fold the last open group, and walk Shift+Tab back after each fold. Other rows' actions stay
   `tabindex="-1"`, and activation stays on the originating row (decisions.md D17). Today's
   separation of keyboard row and selection: Rail `:595-604`.
7. AC-9.7: Closing a parent does not close its children. They resolve again by AC-5.4.
8. AC-9.8: Closing the last child tile of a parent removes the parent's expand control and
   roll-up. AC-4.11 keeps the relationship pill when known children remain off the board.
9. AC-9.9: A cancelled close (confirm dialog) changes nothing in the tree, the selection or the
   focus. A regroup during the wait does not change the neighbor rule.
10. AC-9.10: Specs use the real rail DOM (not a stub that filters folded cards): a hidden next
    child, an asynchronous cancellation, a regroup during the wait, a pointer close from the
    composer, an inactive pane, a split survivor and the last tile.

### FA-10 Motion and geometry

1. AC-10.1: The FLIP layout key includes the tree shape (parent of each row) and each parent's
   expand state, so a nest, un-nest, tree move or fold animates once.
2. AC-10.2: When a state change moves a tree to another group and does not change sibling order,
   the rows keep their relative order during the motion.
3. AC-10.3: When one state change changes both the group and a sibling rank, the rail plays one
   transition to the final sorted order. It does not play two motions.
4. AC-10.4: Under `prefers-reduced-motion: reduce`, nothing slides. A new tile fades in
   (120 ms, `canvas-rail-motion.ts:10`). Rows that a fold or expand reveals appear at once, with
   no fade.
5. AC-10.5: A state change that does not change the layout does not restart a running motion
   (same rule as `railLayout`, Rail `:536-538`).
6. AC-10.6: Geometry check. The geometry sample reads only visible cards. It subtracts the
   workflow extra (20 px) and the attention extra (Card `:84-85,528-536`). It compares against
   the expected visible order. A deliberate layout change (fold, expand, move, sort, nest,
   density, collapse) resets the baseline.
7. AC-10.7: Specs assert a zero `railShifts` delta over stable frames after a fold, a reorder and
   streaming updates. A control spec with an unexpected height or order shows a nonzero delta.
8. AC-10.8: The keyboard row is scrolled into view after expand, fold, nest and move.

### FA-11 Width

1. AC-11.1: Expanded widths become: 384 px (xl, lg), 368 px (md), 352 px (sm). Collapsed stays
   56 px.
2. AC-11.2: `railWidthPx` and the rail's literal width classes change together. The spec that
   pins them passes for every band.
3. AC-11.3: The inspector dock available width follows the new rail width. The dock specs that
   hard-code 304 are updated. Specs check the available width and the overlay threshold
   (`canvas-inspector-dock.component.ts:287-288`) at md and lg with the dock open.
4. AC-11.4: The collapse rule stays in this form: `effectiveCollapsed = railCollapsed ||
   (width > 0 && width < T) || (!splitDisplayed && sm && dockOpen)`. T changes from 640 px to
   720 px (decisions.md D16, design D-A6), so the narrowest expanded pane keeps 368 px. This is
   a behavior change, not a removal: a board of 640-719 px now shows the 56 px rail, and the
   toggle is auto-disabled there. The auto override stays unpersisted. Specs verify width 0 (no
   auto-collapse), 719 (collapsed), 720 (expanded), a small split with the dock open (not
   collapsed by the sm rule), the return of the manual collapse preference after auto-collapse
   ends, and the band boundaries 1119/1120, 1279/1280 and 1759/1760. Dock specs check md at 1200
   (default dock overlays) and 1264 (dock beside the chat).
5. AC-11.5: At width 720, with the dock closed and no manual collapse, the rail is 352 px. The
   pane controls are reachable, and nothing overlaps or clips horizontally. Electron visual
   review records this case and the 719 px case (56 px rail).
6. AC-11.6: Child rows are indented. A child title at 352 px shows at least as many characters as
   a root title does today at 272 px. Both Electron captures use the same long title, font, zoom,
   state, badges and density.

### FA-12 Header, chips and empty states

1. AC-12.1: The rail shows one row per current board tile, at most 20. An open tab without a tile
   is not a row.
2. AC-12.2: "N / 9 running" keeps `runningSessionCount()` and the existing admission rules
   unchanged. N can differ from the Running chip.
3. AC-12.3: The status chips count the states of this board's tiles one by one, folded children
   included. Duplicate SDK tiles count once per tile.
4. AC-12.4: Specs cover duplicate SDK tiles, a running turn in a hidden workspace, agent-only
   activity, and an untiled parent.
5. AC-12.5: The Finished group starts folded when more than 3 sessions are placed in Finished.
   The count uses Finished placement, not the global Done count. A spec places three Finished
   trees plus a Done child in Running and shows Finished open.
6. AC-12.6: Empty board, "No sessions yet", density toggle, large-list hint, footer New session
   and Previous sessions behave as today.

### FA-13 Clear finished children (USER scope addition 2026-12-12, decisions.md D25-D26)

1. AC-13.1: A parent row with N ≥ 1 finished child tiles on this board offers "Clear finished
   (N)" in its row actions menu (decisions.md D26). A parent with no finished child tile, a leaf
   root and a child row do not show it. The item is reachable by keyboard in the D17 order (row ->
   its actions menu -> item).
2. AC-13.2: A finished child is a child tile of that parent in the tree (FA-1, FA-2, AC-2.7) whose
   session is done, stopped or handed off. It is never a child that is live (streaming,
   resuming, background work), waiting for input, in error with a pending request, or awaiting
   permission, and never a child with a needs-you request. Architecture defines the exact
   predicate over `CompactRailState` and tab status with code evidence; off-board children and
   the parent itself are never closed.
3. AC-13.3: Choosing the item opens a confirm that names the count, for example "Close 5
   finished sessions?". Cancel closes nothing and returns focus to the menu trigger of that row.
4. AC-13.4: Confirm closes each finished child through the existing renderer close path, one tab
   at a time (`CanvasStore.removeTile` -> `TabManagerService.closeTab`, `canvas.store.ts:386-391`).
   No RPC, backend or `libs/frontend/chat-state` change for this feature. The set is computed when
   the user confirms: a child that became live after the menu opened is skipped. An existing
   per-tab confirm or refusal of `closeTab` stays as it is; a tab that stays open is not counted.
5. AC-13.5: The live region announces the result once, with the number really closed: "Closed 5
   finished sessions" (singular "Closed 1 finished session"); when some stay open: "Closed 3 of 5
   finished sessions", followed by the skipped tabs with their reason when a reason is known
   (for example "; 2 skipped: draft, live turn"). The close call goes through one canvas seam
   function (decisions.md D29): today it uses `CanvasStore.removeTile` (a tab that stays open
   counts as skipped); when the sibling `ChildTabCloseService.closeIfSafe` merges, only the seam
   changes.
6. AC-13.6: After the action, the parent row keeps its place; focus returns to the parent row
   (keyboard row and DOM focus); the roll-up, board count, `⑂ N` relationship total (AC-4.11) and
   chips update without a reload; with no child tile left, AC-9.8 applies.
7. AC-13.7: Specs: menu item visibility (parent with 0 / some / all finished children, leaf, child
   row); the predicate (each excluded state); confirm text and cancel; sequential close with one
   per-tab refusal; a child that turns live during the confirm; the announcement texts; focus
   after the action; keyboard path from the row. Electron visual review covers the menu and the
   confirm in dark and light.

## Non-functional requirements

### NFR-1 Accessibility (WAI-ARIA tree pattern)

1. Each non-empty status group has one `role="tree"`, named by the group label
   (`aria-labelledby`) (D15). The group header (`h2` > toggle button) stays outside the tree and
   keeps `aria-expanded` and `aria-controls` (it controls the tree). The outer rail collection
   stays neutral. Status groups add no session level.
2. Each row is a `role="treeitem"` with an explicit `aria-level`: 1 for a root, 2 for a child.
   A root's `aria-posinset` / `aria-setsize` count the roots of its tree (its status group). A
   child's count its siblings under the same parent.
3. A parent treeitem has `aria-expanded` (`true` or `false`). A leaf has no `aria-expanded`.
4. The children of a parent are inside an element with `role="group"`.
5. One row has `tabindex="0"` (the keyboard row, AC-8.1); all others have `tabindex="-1"`.
   `aria-current` marks the pane selection (AC-9.1).
6. The accessible name contains the title, state, and the orphan hint. It does not repeat the
   level or position that the tree semantics already give.
7. Expand control and attention mark have text alternatives. Touch target at least 24 × 24 px
   (WCAG 2.5.8), as the collapse toggle today.
8. Expand and fold announce through the existing live region only when a key or jump changes
   what is shown, not on every render.
9. An automated axe check of the rail in Electron (expanded and folded parent, one folded group)
   shows no new violations, `aria-required-children` included. The check uses the renderer's
   actual theme names in both themes.

### NFR-2 Themes

1. All new elements (indent guide, expand control, roll-up, attention mark, orphan hint) use the
   existing theme tokens (`--state-ink-*`, `base-content` scale). No hard-coded colors.
2. Electron screenshots in dark and light themes, before and after, are part of the visual
   review.
3. Text and icons meet WCAG AA contrast in both themes.

### NFR-3 Performance

1. Parent resolution and roll-up aggregation do linear work over tiles plus handoff lineage
   links: indexed map lookups, no nested scan over all tabs per tile. Comparison sorting
   (O(n log n)) is allowed separately.
2. A unit spec builds a tree from 50 tiles (above the 20-tile board cap, for margin). It checks
   the result and asserts the lookup count (at most one tab lookup per tile, plus one per lineage
   link).
3. Streaming updates of one session do not change the tree identity when the shape did not
   change (equal check, as `sameTileOrder`). A spec asserts the identity.
4. With 20 tiles (the board cap) and 9 running, scrolling and state updates show no new layout
   shifts in the `railShifts` metric (AC-10.7).

### NFR-4 Host and quality

1. Electron first. The renderer is `apps/ptah-extension-webview`. Visual review runs in Electron
   only.
2. Every parity-inventory row keeps a passing behavioral spec, or gets a new one. A row whose
   evidence is "static absence" (rows 22, 49) is proved by a source check or a DOM assertion
   named in the row, and does not need a behavioral spec.
3. Lint, typecheck, `typecheck-templates` for the renderer, and the related tests pass in CI.

## Stakeholders

| Stakeholder | Interest |
|---|---|
| User (requester) | Sees orchestrator and child sessions as one unit; wider rail |
| Keyboard and screen reader users | Correct tree semantics and keys |
| Parent orchestrator session | Approves gates; owns commit, push and PR |
| Design (ui-ux-designer) | Visual form of the tree, roll-up, orphan hint, 56 px form |
| Architecture | Tree builder location, parent-source merge, lineage field, FLIP key |
| Reviewers and testers | Checkable acceptance criteria and parity proof |

## Risks

| # | Risk | Owner | Mitigation |
|---|---|---|---|
| R1 | Parent sources disagree (tab id, `agentOrigin.parentSessionId`, organization, lineage) | Architecture | Fixed precedence and tie-break (AC-2.1, AC-2.1a, AC-2.1b); one pure resolver with specs for each source |
| R2 | After a parent handoff the frontend `parentTabId` points to the old tab. Steps (b)-(d) do not help: the successor has a new SDK id and the backend does not update the organization `parentSessionId` | Architecture | AC-2.7 with renderer-local, confirmed lineage (D14) |
| R3 | A tree jumps between groups when one child changes state, which can disorient | Design | Tree-level placement rule (D3) plus one FLIP transition (AC-10.3); design validates with a prototype |
| R4 | Interactive controls inside a `treeitem` (kebab, attention actions) conflict with the tree pattern | Design + Architecture | One keyboard row; Tab reaches that row's actions, then the next chrome control; Shift+Tab reverses; Escape returns to the row (AC-8.7, AC-8.8); axe check (NFR-1.9) |
| R5 | +80 px reduces pane and dock space on sm and md boards | Design | Threshold 720 px (D16); measurable checks at 719/720 and at md 1200/1264 (AC-11.3 to AC-11.5) |
| R6 | Large spec churn in board (3769 lines) and card specs | Team leader | File-disjoint batches; inner-loop related tests only |
| R7 | FLIP motion with nested `role="group"` elements breaks the `[data-rail-group]` header match (`canvas-rail-flip.ts:134`) | Architecture | Keep `data-rail-group` only on status sections; use a different attribute for tree groups |
| R8 | Card height contract breaks if the roll-up adds a line | Design | AC-4.10 forbids a new height; reuse the title line or the dense meta line |
| R9 | A failed or rolled-back handoff makes a child show under a successor that never started | Architecture | Only a successor with its own SDK bind is eligible (AC-2.7, D14) |

## Open questions

| # | Question | Recommendation | Who decides |
|---|---|---|---|
| Q1 | Fix the stale frontend `parentTabId` after a parent handoff in this task? | ANSWERED: yes, renderer-only, with confirmed lineage. See AC-2.7, decisions.md D9 and D14 | Parent session |
| Q2 | Keep the 640 px auto-collapse threshold with the wider rail? | ANSWERED: 720 px (decisions.md D16, design D-A6). See AC-11.4 | Gate 1.7 design review + orchestrator |
| Q3 | Tree form in the 56 px collapsed rail | Flat dots in complete order (AC-4.12, AC-8.10); indentation is a design choice | Design |
| Q4 | Show a tree count in the group header besides the session count? | Session count only (AC-3.8); design may add one | Design |

## Decisions

| # | Decision | Options | Evidence | Reversible |
|---|---|---|---|---|
| D1 | Exactly two levels; a deeper link attaches to the topmost root | Two levels / recursive N levels | Spawner refuses child starts: `libs/backend/cli-agent-runtime/src/lib/session-children/session-spawner.service.ts:643-648`; contract text `session-child-contract.ts:50-51` | yes |
| D2 | Parent resolution order: tab id → SDK id via `parentTabId` → SDK id via `parentSessionId` → organization `parentSessionId` → confirmed handoff successor (AC-2.1) | `agentOrigin` only / organization only / merged order | `tab-manager.service.ts:1339-1353` (same order for adoption); CompactSession `:721-765` (organization source); `command-center-projection.source.ts:68-112` (both sources) | yes |
| D3 | Tree placed in the group of its highest-ranked member: needs/error → running → background → idle → done. The Waiting group holds both rank 1 (`needs`, `error`) and rank 4 (`idle`), so the rule ranks states, not groups | Rank by state / place by root state only / split tree across groups | `canvas-rail-grouping.util.ts:4,12-26`; user: "each tree is grouped as it is now"; parent brief rule | yes |
| D4 | +80 px to every expanded band (384/368/352); collapsed 56 px unchanged; no persisted width or resizer; auto-collapse threshold 720 px (decisions.md D16) | +80 all bands / only lg+xl / resizable | `canvas-board-mode.ts:22-42`; Rail `:125-128`; `CanvasBoardState` has no width field (`canvas-board-mode.ts:6-12`); decisions.md D10 | yes |
| D5 | Parent expand state in memory, default expanded; passive updates keep manual folds | Persisted / in memory | Group state is in memory today: Rail `:569-574` | yes |
| D6 | Recent sort ranks a tree by its newest member; children sort by own activity | Root activity only / newest member | Anti-churn rule `canvas-rail-grouping.util.ts:28-51`; consistent with D3 | yes |
| D7 | Replaced by D15 (per-group trees, now with one shared tab stop and a rail-wide keyboard controller) | — | decisions.md D8, D13, D15 | — |
| D8 | Moves keep one flat stored order; tree order is derived; a root move exchanges only the two root slots | New tree order field / derived | `canvas.store.ts:399-420` (`reorderTiles` is flat, partial-list safe); AC-7.6 example | yes |
| D9 | Rows are board tiles; status chips count board tile states; "N / 9 running" keeps `runningSessionCount()` (cross-workspace, deduplicated, agent work included) | Sessions / trees / one population for both | `canvas-rail-grouping.util.ts:63-69`; `canvas-running-cap.ts:34-63`; `canvas.store.ts:166-220` | yes |
| D10 | Closing a parent leaves its children open; they re-run AC-2.1 (a)-(e) on surviving tiles, then AC-2.7 only after every direct match misses, else orphan root by own state | Cascade close / keep | `CanvasStore.removeTile` closes one tab (`canvas.store.ts:385-390`); cascade would be a new destructive behavior | yes |
| D11 | No capability removal; "↳" glyph and "⑂ N" pill stay for orphans and for sessions with known related sessions off the board (AC-4.11) | Remove / keep where the tree cannot show the link | `parity-inventory.md` rows 24-25; CompactSession `:726-765` | yes |
| D12 | Performance target uses 50 tiles in a unit spec with identity and lookup-count assertions; the rendered board is capped at 20 | Render 50 / unit-test 50 | `canvas-layout-intent.ts:11` (`MAX_CANVAS_TILES = 20`) | yes |
| D13 | Superseded by D15. Was: one named rail-wide tree with status sections inside | — | decisions.md D13, D15 | — |
| D14 | AC-2.7 uses renderer-local lineage `handoffFrom` on the successor tab, persisted with the tab, capped; only a successor that bound its own SDK id is eligible; registry-authoritative ownership is out of scope | Infer from every opened tab / registry-authoritative / confirmed renderer lineage | decisions.md D14; `session-handoff.ts:1-29`; `tab-manager.service.ts:1259-1330`; `session-handoff.service.ts:1023-1033,1154-1159` | yes |
| D15 | One named `role="tree"` per non-empty status group (`aria-labelledby` = group label); header toggle outside the tree; one tabbable row shared across all trees; Up/Down/Home/End cross trees in visible order; roots `aria-level` 1, children 2 | Rail-wide tree with headers inside (D13, design D-A1) / status groups as level-1 treeitems / this | decisions.md D15; review-gate17-design.md "ARIA form ruling" (axe-core 4.13.0 `aria-required-children` rejects a heading or button inside a tree group); Gate 1 finding 1 allows per-group trees with defined entry; Card spec `:1602-1624` | yes |
| D16 | Auto-collapse threshold 640 → 720 px | Keep 640 / 720 | decisions.md D16; review-gate17-design.md "D-A6 ruling" width table | yes |
| D17 | Duplicate SDK matches resolve to the first tile in stored order; empty SDK ids never match | First in stored order / newest activity / first in display order | `tab-manager.service.ts:609-629` (several tabs share one SDK id); Recent order changes with activity, so it would move children | yes |
| D18 | Complete order drives placement, roll-ups, counts, attention and chip jumps; visible order drives arrows, scroll, focus repair and inline suppression | Fold-dependent membership / complete membership | Gate 1 finding 4; Rail `:381-385` (suppression already uses visible ids); Board `:1002-1012` (jump cycles all ids) | yes |
| D19 | A root's `aria-posinset` / `aria-setsize` count the roots of its own tree (status group) | Count roots across the whole rail / within its tree | With one tree per group (D15), the set of level-1 items is that tree's roots. An open group exposes all its roots; a folded group exposes none | yes |
| D20 | Lineage cap of 8 links | No cap / 8 / 16 | A board holds 20 tiles; 8 handoffs of one parent is far above observed use, and a cap bounds storage and NFR-3 work. No product evidence fixes the exact value | yes |
| D21 | The Finished default fold counts sessions placed in Finished | Global Done count (today) / Finished placement | Today both are equal because Done tiles are always in Finished. With trees a Done child can sit in Running (AC-3.4), so the global count would fold the wrong group | yes |
| D22 | Refused move shortcuts stay silent, as today; no refusal forwarding to the board | Forward the refusal and announce / stay silent | Card `:598-608` returns without emitting; the disabled menu item already gives the reason (Card `:364-367,378-381`) | yes |
| D23 | Static absence rows (22, 49) are proved by a source check or DOM assertion, not a behavioral spec | Behavioral spec for each / static check | Gate 1 finding 11; NFR-4.2 | yes |

No point needs the user's decision: nothing is removed, and the scope follows the user's words
and the parent decisions D9, D10, D14, D15 and D16.

## Handoff

- **Next phase:** Gate 1 re-review. Gate 1.7 already ruled on the ARIA form (D15) and the
  threshold (D16); its other findings go to the design revision.
- Design must cover: tree row and indent at the new widths, expand control, roll-up text,
  attention mark on a folded parent, orphan hint, relationship pill for off-board children
  (AC-4.11), group-move motion, the 56 px form (Q3), the 719/720 px check (AC-11.5), and the
  axe-clean ARIA form of D15 (NFR-1).
- Then: architecture (resolver, lineage field, tree builder, FLIP key, move util) → Gate 2 →
  batches.
- Inputs: this file, `parity-inventory.md`, `context.md`, `decisions.md`.
