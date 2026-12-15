# Implementation plan — TASK_2026_2449_e79d (session rail two-level tree)

Author: software-architect (claude lane). Revision: Gate 2 round 1 (all 15 findings of
`review-gate2-architecture.md` applied; see `revision-gate2.md`), plus the user scope addition
FA-13 (decisions.md D25, D26, D29), the parent routing D28 for B1, and Gate 2 fix round 2
(re-review issues 1-7 of `review-gate2-rereview.md`; D32 lineage hunks, D33 orphan-parent ruling;
see `revision-gate2.md` "Fix round 2"). Inputs: `task-description.md`
(Gate 1 APPROVED), `parity-inventory.md` (72 rows), `design-spec.md` (Gate 1.7 APPROVED),
`decisions.md` (D9, D10, D14-D17, D20-D22, D24-D33 binding), `prototype/README.md` (illustration only).

Path aliases (as in the task files): **Rail** / **Board** / **Card** =
`libs/frontend/canvas/src/lib/canvas-rail/canvas-rail.component.ts` /
`canvas-rail-board.component.ts` / `canvas-rail-card.component.ts`. **CompactRail** =
`libs/frontend/chat-ui/src/lib/molecules/compact-session/compact-rail-card.component.ts`.
**CompactSession** =
`libs/frontend/chat/src/lib/components/molecules/compact-session/compact-session-card.component.ts`.
**Orchestra** = `libs/frontend/canvas/src/lib/orchestra-canvas.component.ts`.
`RAIL/` = `libs/frontend/canvas/src/lib/canvas-rail/`.

---

## 1. Overview and boundaries

### 1.1 What changes

The canvas rail builds a two-level tree over the same board tiles it shows today. A facts
source indexes the tabs of the board's own workspace once per change. One pure resolver finds
each tile's parent among the board tiles (AC-2.1 (a)-(e), AC-2.7). One pure builder places each
tree into one status group, sorts roots and children, and derives the complete order. The tree
object carries structure and tile references only. Counts, summaries, relationship totals and
orphan hints are separate computed values that always read current data.

The Rail renders one `role="tree"` per non-empty status group. It owns the fold state, the
visible order, the roving row, focus ownership across remounts, passive focus repair, and the
consumption of explicit reveal requests. The Board reads the tree from the Rail through a query
token for move, close and status jump, and synchronizes a close with the Rail's next render.
The successor tab of a handoff stores a renderer-local lineage `handoffFrom`. The tab manager
writes it on adoption, clears it when the tab stops being that successor, and validates it on
restore.

### 1.2 Nx projects that change

| Project | Tag | Change |
|---|---|---|
| `chat-types` (`libs/frontend/chat-types`) | `type:util` | `TabHandoffLink`, `TAB_HANDOFF_LINEAGE_MAX`, `TabState.handoffFrom?` |
| `chat-state` (`libs/frontend/chat-state`) | `type:data-access` | Write lineage in `adoptHandoffTab` / `buildHandoffTab`; clear it in `markSessionStartFailed`, `resetTabToFresh`, `detachSessionAndMarkLoaded` and `attachSession` (lineage clear only); validate it in `sanitizeRestoredTab` (exactly the D28 + D32 scope) |
| `chat-ui` (`libs/frontend/chat-ui`) | `type:feature` | CompactRail tree mode: `relation` + `nameId` inputs, relation slot, no `.rc-select` in tree mode |
| `chat` (`libs/frontend/chat`) | `type:feature` | CompactSession pass-through inputs, tree-mode bypass of the legacy `relation()`, row-focus tint; export `shortenParentLabel`, `UNKNOWN_PARENT_LABEL` |
| `notification-center` (`libs/frontend/notification-center`) | `type:feature` | `AttentionPermissionActionsComponent.tabbable` input (default `true`) on every interactive control (D17) |
| `canvas` (`libs/frontend/canvas`) | `type:feature` | Facts source, resolver, tree builder, view token, keyboard, focus owner, reveal planner, FLIP, geometry, Card, Rename sessions, Clear finished (FA-13), Rail tree markup, widths, store reveal request, Board move/close/jump/threshold, Orchestra keyboard |

`notification-center` is needed because D17 requires `tabindex="-1"` on the inner controls of
every row except the roving row. The permission controls of `AttentionPermissionActionsComponent`
(`libs/frontend/notification-center/src/lib/components/attention-permission-actions.component.ts:19-58`:
visible actions, More, overflow actions, denial reason input, Send denial, Cancel) have no way to
set it today. The new input defaults to `true`, so its other hosts do not change.

### 1.3 Dependency direction (no new edge)

All six `project.json` files use `scope:webview`. Existing edges, confirmed by imports:

| Edge | Evidence |
|---|---|
| `canvas` → `chat` | `Rail:19`, `Card:18-30`; `chat/src/index.ts:15` forwards services |
| `canvas` → `chat-ui` | `Rail:21-24` |
| `canvas` → `chat-state` | `canvas/src/lib/canvas-session-overrides.ts:2-6` imports `TabManagerService` directly |
| `canvas` → `chat-types` | `canvas/src/lib/canvas.store.ts:14` |
| `canvas` → `notification-center` | `Card:39-40` |
| `chat` → `chat-ui` | `compact-session-card.component.ts:31,177` |
| `chat` → `chat-state` | `chat/src/lib/services/index.ts:34-38` |
| `chat-state` → `chat-types` | `tab-persistence.ts:58,64`; `chat-types/src/index.ts:1` re-exports the edited module |

Every new import in this plan follows one of these edges:

- `canvas` reads `TabState.handoffFrom` through `TabManagerService` and declares its own
  structural `RailHandoffLink` type, so the pure canvas files need no chat-types import.
- `canvas` imports `CompactRailRelation` from `@ptah-extension/chat-ui` (B2 adds the export to
  `chat-ui/src/index.ts` beside lines 91-106).
- `canvas` imports `shortenParentLabel`, `UNKNOWN_PARENT_LABEL`, `SessionOrganizationCache`,
  `ChatStore` from `@ptah-extension/chat` (B2 adds one export line to
  `chat/src/lib/services/index.ts`).
- `chat` (CompactSession) imports `CompactRailRelation` from `@ptah-extension/chat-ui`.

No library gains a dependency on a library that depends on it. The tree, resolver and view token
stay canvas-internal: no change to `canvas/src/index.ts` and no new barrel. The CI
`validate-deps` gate and the pre-push di-lint hook check this.

### 1.4 No backend, RPC or `libs/shared` change (D9 confirmed)

- The renderer already receives `SessionHandoffOpenedPayload.fromTabId` / `fromSessionId`
  (`libs/shared/src/lib/types/messages/session-handoff.ts:11-29`), and `adoptHandoffTab` already
  locates the source tab (`tab-manager.service.ts:1259-1290`). The lineage is built from these
  values plus the source tab's own `handoffFrom`. No new message, field or RPC is needed.
- A successor is "confirmed" when its own `claudeSessionId` is nonempty AND it still carries
  lineage. The tab manager clears the lineage on every path where the tab stops being that
  successor (§2.1), so a later unrelated binding never qualifies.
- `TileIntent` and the canvas layout schema stay unchanged. The only new persisted field is the
  renderer-local `TabState.handoffFrom`, written by the existing `projectTabForPersist`
  (`tab-persistence.ts:119-137` spreads `...tab`) and validated by `sanitizeRestoredTab`
  (`tab-persistence.ts:373-384`).
- Registry-authoritative child ownership stays out of scope (D14). No follow-up issue is needed.

---

## 2. Contracts

All types below are the contract between batches. A lane may add private helpers. A lane must
not change an exported name or shape without a report to the orchestrator.

### 2.1 Renderer handoff lineage (`chat-types`, `chat-state`) — AC-2.7, D14, D20

```ts
// libs/frontend/chat-types/src/lib/chat-types.ts
/** One predecessor of a handoff successor tab (TASK_2026_2449). Renderer-local. */
export interface TabHandoffLink {
  /** The predecessor's resolved local tab id (the tab adoptHandoffTab located). */
  readonly tabId: string;
  /** The payload `fromTabId` when it differs from `tabId` (e.g. the SDK id of a resumed session); else null. */
  readonly aliasId: string | null;
  /** The payload `fromSessionId` when nonempty; else null. */
  readonly sessionId: string | null;
}
/** Oldest links beyond this count are dropped (task D20). */
export const TAB_HANDOFF_LINEAGE_MAX = 8;

export interface TabState {
  // ... existing fields ...
  /**
   * Handoff predecessors of this tab, newest first: [0] is the tab this one was handed off
   * from, [1] that tab's predecessor, and so on. Persisted; validated on restore. Absent on a
   * tab that is not (or no longer) a handoff successor.
   */
  handoffFrom?: readonly TabHandoffLink[];
}
```

```ts
// libs/frontend/chat-state/src/lib/tab-handoff-lineage.ts (new, pure)
import { TAB_HANDOFF_LINEAGE_MAX, type TabHandoffLink, type TabState } from '@ptah-extension/chat-types';

/** Lineage for a successor adopted from `source` with the payload ids. */
export function buildHandoffLineage(
  sourceTabId: string,
  source: Pick<TabState, 'handoffFrom'> | null,
  payloadFromTabId: string,
  payloadFromSessionId: string | null,
): readonly TabHandoffLink[];
// = [{ tabId: sourceTabId,
//      aliasId: payloadFromTabId && payloadFromTabId !== sourceTabId ? payloadFromTabId : null,
//      sessionId: nonEmpty(payloadFromSessionId) ? payloadFromSessionId : null },
//    ...(source?.handoffFrom ?? [])].slice(0, TAB_HANDOFF_LINEAGE_MAX)

/**
 * Lineage to keep when a session id is written to `tab`. Keep on the first bind after adoption
 * or restore (current id null/empty) and on a write of the same id; otherwise undefined (the tab
 * now holds an unrelated session).
 */
export function lineageOnSessionWrite(
  tab: Pick<TabState, 'claudeSessionId' | 'handoffFrom'> | undefined,
  nextSessionId: string | null,
): readonly TabHandoffLink[] | undefined;
// = !tab ? undefined
//   : (!nonEmpty(tab.claudeSessionId) || tab.claudeSessionId === nextSessionId) ? tab.handoffFrom
//   : undefined
// It never adds lineage: it returns the tab's own lineage unchanged or undefined (clear only).

/** Restore validation. Not an array, or any invalid link → undefined (dropped). Longer than the cap → first 8 kept. */
export function restoredHandoffLineage(raw: unknown): readonly TabHandoffLink[] | undefined;
// link valid ⇔ object, tabId nonempty string, aliasId nonempty string | null, sessionId nonempty string | null.
// An empty array restores as undefined.
```

**Write path.** In `adoptHandoffTab` (`tab-manager.service.ts:1259-1290`), after
`locateSessionTab` returns `source`, read the source tab once
(`this.findTabByIdAcrossWorkspaces(source.tabId)?.tab ?? null`) and pass
`handoffFrom: buildHandoffLineage(source.tabId, sourceTab, payload.fromTabId, payload.fromSessionId)`
into `buildHandoffTab` (new third parameter, `tab-manager.service.ts:1419-1443`).

**End condition (eligibility lifecycle).** The lineage stays while the tab can still become, or
is, that successor. It is cleared (`handoffFrom: undefined` in the same `updateTabInternal`
partial) on every path where the tab stops being that successor:

| Path | Code | Lineage |
|---|---|---|
| Adoption, launch pending (`claudeSessionId: null`, `status: 'streaming'`) | `buildHandoffTab` `:1426` | kept |
| First bind of the successor's own SDK id | `attachSession` `:2272-2276` via `lineageOnSessionWrite` (B1 hunk below; current id null) | kept (confirmed) |
| Same id written again | `attachSession` with the bound id | kept |
| Restore (confirmed or pending) | `sanitizeRestoredTab` | kept after validation |
| Definitive failed launch | `markSessionStartFailed` `:1305-1329`, only on the `true` path | **cleared** (B1) |
| Reset to a fresh tab ("new chat" reuse of the tab) | `resetTabToFresh` `:1690-1730` | **cleared** (B1) |
| New conversation draft in the same tab | `applyNewConversationDraft` `:2225-2248` | no production caller (only the definition; `ptah_grep` over `libs/frontend`), so no reuse path exists; not edited (D28) |
| Another saved session opened in the tab | `applyResumingSession` `:3099-3125` | no production caller; not edited (D28) |
| Session file gone (resume validation) | `detachSessionAndMarkLoaded` `:2641-2647` (caller `message-sender.service.ts:1095`) | **cleared** (B1, D32): bound id ≠ `null`, so `lineageOnSessionWrite` returns undefined |
| New conversation bound after that | `attachSession` `:2272-2276` | stays absent (already cleared); never re-added |
| A different id attached over a bound id | `attachSession` `:2272-2276` | **cleared** (B1, D32) |
| Rewind/fork rebind of the same conversation | `rebindTabSession` `:2993-3010` | kept (AD15) |

**D32 hunks (exactly one added line each, inside the existing `updateTabInternal` partial;
the object literal is evaluated before the update, so the helper reads the tab before the
write):**

- `attachSession` (`tab-manager.service.ts:2272-2275`):
  `handoffFrom: lineageOnSessionWrite(this.findTabByIdAcrossWorkspaces(tabId)?.tab, sessionId),`
- `detachSessionAndMarkLoaded` (`tab-manager.service.ts:2641-2646`):
  `handoffFrom: lineageOnSessionWrite(this.findTabByIdAcrossWorkspaces(tabId)?.tab, null),`

Nothing else in these two methods changes (the command-center rekey and records of
`attachSession` `:2276-2289` stay as they are). `message-sender.service.ts` is NOT edited.

Scope rule (decisions.md D28 + D32, binding): B1 edits in `chat-state` only `adoptHandoffTab`,
`buildHandoffTab`, `markSessionStartFailed` (lineage clear only), `resetTabToFresh` (lineage
clear only), `detachSessionAndMarkLoaded` (one line, lineage clear only), `attachSession` (one
line, lineage clear only), `tab-persistence.ts` `sanitizeRestoredTab`, and the new
`tab-handoff-lineage.ts`. Every Gate 2 finding-3 test (failed B, bound retry B′, unrelated reuse
of B, restart) and the D32 stale-successor path are met inside this scope: no reuse path of a
successor keeps its lineage.

**Restore path.** `sanitizeRestoredTab` (`tab-persistence.ts:373-384`) adds
`handoffFrom: restoredHandoffLineage(tab.handoffFrom)`. `projectTabForPersist` needs no change.
Cycles are kept on restore and rejected by the resolver (§2.2), so the restore stays a shape
check.

### 2.2 Pure parent resolver (`RAIL/canvas-rail-parent-resolver.ts`, new) — FA-1, FA-2, FA-5

```ts
/** The tile fields the rail tree reads. `TileIntent` satisfies it. */
export interface RailTreeTile { readonly tabId: string; readonly order: number; }

/** Structural twin of chat-types `TabHandoffLink` (pure canvas code needs no chat-types import). */
export interface RailHandoffLink {
  readonly tabId: string;
  readonly aliasId: string | null;
  readonly sessionId: string | null;
}

/** What the tree needs from one tab. Read from the board index (§2.4) by map lookup. */
export interface RailTabFacts {
  /** Nonempty bound SDK session id, else null (a draft or unbound tab never matches, AC-2.1b). */
  readonly sessionId: string | null;
  readonly lastActivityAt: number | undefined;
  /** `agentOrigin.parentTabId`; null when there is no origin or restore dropped it (AC-2.3). */
  readonly parentTabId: string | null;
  /** `agentOrigin.parentSessionId`; null when absent or restored invalid. */
  readonly parentSessionId: string | null;
  /** `TabState.handoffFrom ?? []`. */
  readonly handoffFrom: readonly RailHandoffLink[];
  /** FA-13 predicate inputs (§2.12); not read by the resolver. */
  readonly status: string;                  // TabState.status ('loaded' is the only idle terminal status, chat-types.ts:498-517)
  readonly hasQueuedInput: boolean;         // queuedContent nonempty
  readonly hasBackgroundWork: boolean;      // pendingBackgroundTasks.length > 0
}

export interface RailParentIds {
  readonly parentTabId: string | null;
  readonly parentSessionId: string | null;
  readonly organizationParentId: string | null;
}

export type RailParentStep =
  | 'tab-id'              // (a)
  | 'sdk-via-tab-id'      // (b)
  | 'sdk-via-session-id'  // (c)
  | 'organization'        // (d)
  | 'handoff';            // (e) AC-2.7

export type RailParentResolution =
  /** Nested under `rootTabId` (always a level-1 tile after AC-1.3 flattening). */
  | { readonly kind: 'child'; readonly rootTabId: string; readonly step: RailParentStep; readonly ids: RailParentIds }
  /** Has a parent source but no board tile matched (AC-5.1). A level-1 tile; it can also be a parent. */
  | { readonly kind: 'orphan'; readonly ids: RailParentIds }
  /** No parent source at all. */
  | { readonly kind: 'root' };

export interface RailResolverInput<T extends RailTreeTile> {
  readonly tiles: readonly T[];
  /** One entry per tile from the board index. null = tab not in the board workspace. */
  readonly facts: ReadonlyMap<string, RailTabFacts | null>;
  /** Organization `parentSessionId` of an SDK session (AC-2.1 (d)); null when unknown. */
  readonly organizationParent: (sessionId: string) => string | null;
}

export function resolveRailParents<T extends RailTreeTile>(
  input: RailResolverInput<T>,
): ReadonlyMap<string, RailParentResolution>;
```

Algorithm and rules (each rule has a spec in `canvas-rail-parent-resolver.spec.ts`):

1. **Index (one pass, stored order).** Sort a copy of `tiles` by `order` (AC-2.1a: stored order,
   never the Recent display order). Build `byTab: Map<tabId, T>` and
   `bySession: Map<sessionId, tabId>` keeping the FIRST tile in stored order for a shared SDK id
   (AC-2.1a, task D17). Tiles with a null `sessionId` are never put in `bySession` (AC-2.1b).
   Empty strings count as null.
2. **Successor index (one pass over tiles × links, ≤ 8 links each).** For each tile `S` whose
   facts have a nonempty `sessionId` and a nonempty lineage (confirmed, D14, §2.1 end
   condition), and whose lineage is acyclic (no repeated id among `S.tabId` and all link
   `tabId`s — a repeat rejects the whole lineage of `S`): for each link at index `i` and each
   nonempty id in `{tabId, aliasId, sessionId}`, offer the candidate
   `{ tabId: S.tabId, hops: i + 1, order: S.order }`. Per id keep the **best two candidates with
   distinct `tabId`s**, ranked by most `hops` ("newest"), then lowest stored `order` (AC-2.7
   tie, also for equal hops). Constant work per offer.
3. **Per tile `T`, first match wins, a self match is skipped (AC-2.1b):**
   - (a) `byTab.get(parentTabId)`;
   - (b) `bySession.get(parentTabId)`;
   - (c) `bySession.get(parentSessionId)`;
   - (d) `bySession.get(organizationParent(T.sessionId))` — only when `T.sessionId` is nonempty;
   - (e) for each id that (a)-(d) did not match (`parentTabId`, `parentSessionId`, organization
     parent), take the best candidate whose `tabId !== T.tabId` (the second one when the best is
     `T` itself); across those ids pick the best by the same ranking.
   No match: `orphan` when any of the three ids is nonnull, else `root`.
   A dropped `agentOrigin` gives null `parentTabId`/`parentSessionId`, so (a)-(c) skip and (d)-(e)
   still run (AC-2.3).
4. **Cycle rule (AC-1.4).** Treat raw matches as edges child → parent. Detect cycles with one
   iterative colour walk (white/grey/black, O(n)). Remove every edge whose both ends are members
   of the same cycle; each member becomes `root` if it has no other source left, else `orphan`
   with its ids. An edge into a cycle member from a tile outside the cycle stays. Never throws.
5. **Depth flattening (AC-1.3).** For each remaining edge, `rootTabId` is the topmost ancestor
   (memoised walk, O(n) total). The rail never shows a level 3.
6. **Workspace (AC-2.5).** `facts` holds only tabs of the board workspace (§2.4), so a tab of
   another workspace is never a match or a successor candidate.

Work is O(tiles + lineage links) plus one O(n log n) sort. No scan over all tabs.

### 2.3 Pure tree builder (`RAIL/canvas-rail-tree.ts`, new) — FA-1, FA-3, FA-4, FA-6, FA-7

```ts
import type { CompactRailState } from '@ptah-extension/chat-ui';
import type { CanvasRailSort } from '../canvas-board-mode';
import type { RailGroupKey } from './canvas-rail-grouping.util';
import type { RailParentResolution, RailTreeTile } from './canvas-rail-parent-resolver';

/** Fixed group order and labels. Defined here in B3; the old private GROUPS of the grouping util is deleted in B7b. */
export const RAIL_GROUPS: readonly { readonly key: RailGroupKey; readonly label: string }[];

/** Task AC-3.2 ranks: needs = error 1, running 2, background 3, idle 4, done 5. */
export const RAIL_STATE_RANK: Readonly<Record<CompactRailState, number>>;

export interface RailTreeRoot<T extends RailTreeTile> {
  readonly tile: T;
  /** Children in display order (AC-6.3 / AC-6.4). Empty for a leaf root. */
  readonly children: readonly T[];
}

export interface RailTreeGroup<T extends RailTreeTile> {
  readonly key: RailGroupKey;
  readonly label: string;
  readonly roots: readonly RailTreeRoot<T>[];
  /** Sessions placed in the group, folded children included (AC-3.8). Structural. */
  readonly size: number;
}

/** STRUCTURE ONLY. No counts, states, resolutions or labels (they live in separate computeds). */
export interface RailTree<T extends RailTreeTile> {
  /** Non-empty groups in RAIL_GROUPS order (AC-3.1). */
  readonly groups: readonly RailTreeGroup<T>[];
  /** Every tile exactly once: groups → roots → children (AC-1.5). */
  readonly completeOrder: readonly string[];
  /** child tab id → its root tab id. Roots are absent. */
  readonly rootOf: ReadonlyMap<string, string>;
  /** Every tab id → the group of its tree (a child can sit in a group its own state does not map to). */
  readonly groupOf: ReadonlyMap<string, RailGroupKey>;
  /** Group keys, root ids, child ids, in order. Equal key ⇔ same rendered structure. */
  readonly shapeKey: string;
}

export interface RailTreeInput<T extends RailTreeTile> {
  readonly tiles: readonly T[];
  readonly parents: ReadonlyMap<string, RailParentResolution>;
  readonly states: ReadonlyMap<string, CompactRailState>;   // missing = 'idle'
  readonly sort: CanvasRailSort;
  /** From RailTabFacts; no second tab lookup. */
  readonly activity: (tabId: string) => number | undefined;
}

export function buildRailTree<T extends RailTreeTile>(input: RailTreeInput<T>): RailTree<T>;

/** `computed` equality: same shapeKey AND the same tile object at every position. Nothing else. */
export function sameRailTree<T extends RailTreeTile>(a: RailTree<T>, b: RailTree<T>): boolean;

/** Per-tile state counts, one by one, folded children included (AC-12.3). Always fresh. */
export function railStateCounts(
  tiles: readonly RailTreeTile[],
  states: ReadonlyMap<string, CompactRailState>,
): Readonly<Record<CompactRailState, number>>;

/** Next, then previous, then first new visible row after a removal (AC-9.3, AC-9.6). */
export function railNeighbourAfterRemoval(
  previousVisible: readonly string[],
  nextVisible: readonly string[],
  removedId: string,
): string | null;
```

Builder rules:

- **Placement (AC-3.2 - 3.5).** One bucket pass: a tree's top rank is the minimum
  `RAIL_STATE_RANK` over the root and all its children. Rank 1 or 4 → `waiting`, 2 → `running`,
  3 → `background`, 5 → `finished`. A leaf root therefore lands exactly where `railGroupFor`
  puts it today (AC-3.3).
- **Sort (AC-6.2 - 6.4), O(n log n), precomputed keys, no `indexOf` comparator.**
  `manual`: roots by root `order`, children by own `order`. `recent`: a tile's activity is
  `+∞` when its state is `running`, else `activity(tabId) ?? 0`; a root sorts by the maximum
  activity over its tree; children sort by their own activity; ties use stored `order`. This keeps
  the anti-churn rule of `canvas-rail-grouping.util.ts:28-51`.
- **Stable identity (NFR-3.3), structure only.** The Rail's `tree` computed uses
  `{ equal: sameRailTree }`. A state-only update that keeps placement and order returns the
  previous object, so `track` keeps DOM nodes and the FLIP key stays equal. Because the tree
  holds no counts, states or resolutions, a retained tree object can never show stale chip
  counts, roll-ups or orphan hints: those read `states()` and `parents()` directly (§3).

```ts
/** One board child of a root, with its own identity and running state. */
export interface RailBoardChild {
  readonly tabId: string;
  readonly sessionId: string | null;
  readonly running: boolean;
}

/** Per-root board summary (design §3 "board count b"). null for a root without board children. */
export interface RailRootSummary {
  /** Child TILES of this root on this board (by tile, duplicates counted). */
  readonly boardCount: number;
  /** Child states in RAIL_STATE_RANK order (needs, error, running, background, idle, done), zero counts omitted (AC-4.2). */
  readonly rollup: readonly { readonly state: CompactRailState; readonly count: number }[];
  /** Children in needs/error or with ≥ 1 needs-you item, each once (AC-4.5). */
  readonly attentionChildren: number;
}
export function summarizeRailRoot<T extends RailTreeTile>(
  root: RailTreeRoot<T>,
  states: ReadonlyMap<string, CompactRailState>,
  hasNeedsYou: (tabId: string) => boolean,
): RailRootSummary | null;

/** One known child of a session from the relation rows (loaded list + board-workspace tabs, merged by SDK id). */
export interface RailKnownChild { readonly sessionId: string; readonly running: boolean; }

/** Deduplicated relationship total `⑂ N` for one row (design §3, AC-4.11, AC-4.13, D22). */
export interface RailRelationshipTotal {
  readonly total: number;      // N: unique relationship identities
  readonly running: number;    // K: running unique identities, for "(K running)"
  readonly offBoard: number;   // k: relationship identities not on the board
}
export function railRelationshipTotal(input: {
  /** Board children of this row (tree children), one entry per tile. */
  readonly boardChildren: readonly RailBoardChild[];
  /** Known children whose organization parent is this row's SDK id. */
  readonly known: readonly RailKnownChild[];
  /** SDK ids of board tiles that resolved to ANOTHER board parent (e.g. a handoff successor). */
  readonly reassigned: ReadonlySet<string>;
}): RailRelationshipTotal;
// identity(board child) = sessionId ?? `tab:${tabId}`; identity(known) = sessionId.
// set S = (known ids − reassigned) ∪ board identities.     N = |S|
// K = |{ id ∈ S : any board instance of id is running, or its known row is running }|
// b (board count) = boardChildren.length (by tile; summary above)
// k = |S − board identities|   (set difference, not N − b)
// A row with zero board children keeps N and K (off-board-only total, AC-4.11).
```

```ts
/** Visible order (AC-1.5): complete order minus folded groups and folded parents; at 56 px = complete order (AC-8.10). */
export function railVisibleOrder<T extends RailTreeTile>(
  tree: RailTree<T>,
  isGroupOpen: (key: RailGroupKey) => boolean,
  isParentOpen: (rootTabId: string) => boolean,
  collapsedRail: boolean,
): readonly string[];

/** Sibling scope and boundaries for the card menu and the shortcut (AC-7.2). */
export interface RailMoveBounds {
  readonly scope: 'group' | 'parent';
  readonly canMoveUp: boolean;
  readonly canMoveDown: boolean;
}
export function railMoveBounds<T extends RailTreeTile>(tree: RailTree<T>, tabId: string): RailMoveBounds | null;

/** Flat stored-order swap (AC-7.4 - 7.7). null = cannot move (boundary or unknown id). */
export interface RailTreeMove {
  /** The full stored order to pass to CanvasStore.reorderTiles. */
  readonly ids: readonly string[];
  /** 1-based position among siblings at the moved level after the swap. */
  readonly position: number;
  readonly siblingCount: number;
}
export function railTreeMove<T extends RailTreeTile>(
  storedIds: readonly string[],
  tree: RailTree<T>,
  tabId: string,
  direction: -1 | 1,
): RailTreeMove | null;
// Root: siblings = its group's roots in display order; swap ONLY the two root slots in storedIds.
// Child: siblings = its root's children in display order; swap the two child slots.
// AC-7.6: stored [P, X, p1, Q, q1, p2] (p1,p2 under P; q1 under Q; X in another group):
//   move P down  → [Q, X, p1, P, q1, p2], position 2 of 2
//   move p2 up   → [P, X, p2, Q, q1, p1], position 1 of 2

/** Status chip jump (AC-6.5): next tile after `currentId` in the COMPLETE order with `state`, wrapping. */
export function nextRailStatusMatch<T extends RailTreeTile>(
  tree: RailTree<T>,
  states: ReadonlyMap<string, CompactRailState>,
  currentId: string | null,
  state: CompactRailState,
): string | null;
```

### 2.4 Board facts source (`RAIL/canvas-rail-facts.source.ts`, new injectable) — AC-2.5, NFR-3

The only canvas class that reads tab, organization and session-list data for the tree. It is
scoped to one board workspace, indexes once per relevant change, and keeps cross-partition reads
for AC-5.2 labels only.

```ts
/** Index of ONE workspace's tabs. Built in one pass; every read is a map lookup. */
export interface RailBoardIndex {
  readonly workspacePath: string;
  /** Facts of a tab of this workspace, else null. */
  factsFor(tabId: string): RailTabFacts | null;
  /** AC-2.1 (d): organizationFor(id)()?.parentSessionId, else the loaded session-list row (indexed once). */
  organizationParent(sessionId: string): string | null;
  /** Known children per parent SDK id: loaded session rows ∪ this workspace's tabs, merged by SDK id. */
  knownChildren(parentSessionId: string): readonly RailKnownChild[];
}

// RAIL/canvas-rail-needs-index.ts (new, pure, B6)
/**
 * Per-tile needs-you index (Rail, B6; re-review issue 3). Built in one pass per change of
 * `notifications.needsYou()`, the tiles or the board index. It replaces Rail `matches`
 * (`canvas-rail.component.ts:433-439`), which ran an ordered tile scan with one
 * `findTabByIdAcrossWorkspaces` call per tile for each session-only item.
 */
export function buildRailNeedsIndex<I extends { key: string; workspacePath?: string; tabId?: string | null; sessionId?: string | null }>(
  items: readonly I[],               // notifications.needsYou(), request order
  workspacePath: string,
  orderedTileIds: readonly string[], // Rail orderedTiles() order (today's firstMatch order)
  factsFor: (tabId: string) => RailTabFacts | null,
): {
  /** Items of this board in today's `localNeedsYou` order (request order reversed, :371-377). */
  readonly local: readonly I[];
  /** Items per tile id, same order; a tile without items is absent. */
  readonly byTile: ReadonlyMap<string, readonly I[]>;
  /** Owning tile id per item key (for `activate`, :453). */
  readonly tileOfKey: ReadonlyMap<string, string>;
};
// Rules, equal to today's matches():
// 1. drop an item whose workspacePath !== workspacePath;
// 2. item.tabId is a tile id → that tile (exact tiled tab id first);
// 3. else item.sessionId nonempty → the FIRST tile in orderedTileIds whose factsFor(id).sessionId
//    equals it (map sessionId → first tile, built once; duplicate SDK tiles get it only on the first);
// 4. else the item is not on this board.
// Board tiles are tabs of the board workspace (CanvasStore.tilesFor(path)), so factsFor equals the
// old cross-workspace read for every tile.
```

The Rail uses `needsIndex = computed(() => buildRailNeedsIndex(...))`:
`localNeedsYou = computed(() => needsIndex().local)`, `needsFor(tile) = needsIndex().byTile.get(tile.tabId) ?? []`,
and `needsCountFor(tabId) = needsIndex().byTile.get(tabId)?.length ?? 0`. Summaries (`summarizeRailRoot`
`hasNeedsYou`), attention counts and `clearFinishedCounts` read only these. `matches` is deleted in
B6 (its callers are `localNeedsYou` `:375`, `needsFor` `:431` and `activate` `:453`; `activate`
reads `needsIndex().tileOfKey.get(item.key)`).

```ts

@Injectable({ providedIn: 'root' })
export class CanvasRailFactsSource {
  // inject: TabManagerService (chat-state, via @ptah-extension/chat), ChatStore, SessionOrganizationCache

  /**
   * Cached per path (like CanvasStore.tilesFor). The computed reads
   * tabManager.backgroundTabsRevision() (tab-manager.service.ts:248) and then
   * tabManager.getWorkspaceTabs(path) (:892-906; active path reads _tabs()), plus
   * chatStore.sessions(). One indexing pass per change of these inputs.
   */
  boardIndex(workspacePath: string): Signal<RailBoardIndex>;

  /**
   * AC-5.2 orphan hint, shortened by shortenParentLabel. The ONLY method that reads other
   * partitions, called once per orphan row:
   * 1. the newest confirmed successor TAB in the board index whose handoffFrom contains one of the ids;
   * 2. else the parent tab title by parentTabId in any workspace (findTabByIdAcrossWorkspaces);
   * 3. else the title of a tab bound to parentSessionId / organizationParentId (findTabBySessionId);
   * 4. else the session-list name; else UNKNOWN_PARENT_LABEL ("agent session").
   */
  parentLabel(ids: RailParentIds, index: RailBoardIndex): string;

  /** Title of a board tab for "Child of {parent title}" (design §7); index read only. */
  title(tabId: string, index: RailBoardIndex): string;
}
```

Rules:

- **Lineage read.** B1 is accepted before B4 and B5 start (§6 order, D24). The index still
  reads the lineage with a local runtime guard
  `readRailHandoffLinks(tab: object): readonly RailHandoffLink[]` (reads
  `(tab as { handoffFrom?: unknown }).handoffFrom`, keeps only well-formed links, else `[]`), so
  the pure canvas files keep their structural types (AD4) and a malformed in-memory value cannot
  break the tree.
- The legacy per-card `CompactSession.relation()` computed is NOT read in tree mode (§2.5), so
  the organization fallback rows are indexed once here, not once per card.
- `organizationFor(id)()` is read inside `organizationParent`, so a late organization record
  re-runs the Rail's `parents` computed and nests the row without reload (AC-2.6). Only board-tile
  SDK ids are asked (same fetch pattern as CompactSession `:530`, cache bound 64).

### 2.5 Card inputs (`chat-ui`, `chat`, `notification-center`)

```ts
// libs/frontend/chat-ui/src/lib/molecules/compact-session/compact-lane.types.ts (add)
export interface CompactRailRollupItem { readonly state: CompactRailState; readonly count: number; }

/** Board summary of a root with ≥ 1 board child. */
export interface CompactRailBoardSummary {
  readonly boardCount: number;                       // b
  readonly rollup: readonly CompactRailRollupItem[];
  readonly offBoard: number;                         // k
  readonly hiddenAttention: number;                  // folded children that need attention
}

/** The rail tree's view of one row. Passed only by the canvas rail; null elsewhere (today's behaviour). */
export interface CompactRailRelation {
  readonly level: 1 | 2;
  /** Relationship total N and running K; kept when the last tiled child closes (AC-4.11). */
  readonly total: number;
  readonly totalRunning: number;
  /** Level 1 with ≥ 1 board child; else null. Independent of `missingParentLabel`. */
  readonly board: CompactRailBoardSummary | null;
  /** Level 1 orphan (AC-5.1/5.2): the shortened parent label; else null. Independent of `board`. */
  readonly missingParentLabel: string | null;
  /** Level 2: the in-tree parent title for the description "Child of {title}"; else null. */
  readonly parentTitle: string | null;
}
```

```ts
// libs/frontend/chat-ui/src/lib/molecules/compact-session/compact-rail-relation.ts (new, pure)
/** Full roll-up words, design §11: "1 need input · 2 running · 1 done" (+ " · +k off board"). */
export function railRollupText(board: CompactRailBoardSummary): string;
/** Compact form, design §3/§11: "{b} · ●{n} {short} +{rest}", e.g. "4 · ●1 need +3". */
export function railCompactRelationText(board: CompactRailBoardSummary): string;
/**
 * Treeitem accessible name, design §11 rows. A root that is BOTH an orphan and a parent gets the
 * parent row text followed by ", parent: {name}" before branch/task, so no fact is lost.
 */
export function railTreeItemName(parts: {
  readonly title: string; readonly stateLabel: string; readonly relation: CompactRailRelation;
  readonly branch: string | null; readonly task: string | null; readonly asksPermission: boolean;
}): string;
```

```ts
// CompactRail (chat-ui) — new inputs
/** Tree row data from the canvas rail. Non-null switches the card to tree mode. */
readonly relation = input<CompactRailRelation | null>(null);
/** Id of the hidden name span the treeitem references with aria-labelledby. Required in tree mode. */
readonly nameId = input<string | null>(null);
```

Tree mode (`relation() !== null && nameId() !== null`) rules:

- No `.rc-select` button. Render `<span hidden [id]="nameId()">{{ treeName() }}</span>`, where
  `treeName = railTreeItemName(...)`. The card renders no `aria-current` (the treeitem owns it,
  AC-9.1). The non-tree `selectName` and `.rc-select` stay unchanged for other hosts.
- `⑂ N` pill shows `relation.total`, tooltip from `relation.totalRunning` (same strings as
  `childCountTooltip`, CompactRail `:456-467`), hidden when `total === 0`. The `childCount` /
  `childRunning` / `childOf` inputs are ignored in tree mode.
- "↳" glyph before the title when `missingParentLabel !== null` (design D-A8), with
  `title="Child of {missingParentLabel}"`, also when `board !== null`.
- Relation slot, first segment of line 2 in both densities (rendered even when `!hasMeta()`), one
  line, no new height (AC-4.10):
  - `board !== null`: `<b shrink-0>{boardCount}</b> · {railRollupText}`. When
    `missingParentLabel` is also set, the slot keeps the board summary; the parent label is in the
    glyph tooltip and the accessible name (AD13).
  - `board === null && missingParentLabel !== null`: `↳ parent: {missingParentLabel}`, title
    `Child of {missingParentLabel}`.
  - Dense with a callout → compact form (`max-width: 88px`, ellipsis), callout actions laid out
    first, message `flex: 1 1 0; min-width: 0` (design §3 dense callout rule).
- On the active row (`focused()`), the relation, glyph and meta text use `text-base-content`
  (design D-A10).
- `ngDoCheck` focus repair (CompactRail `:511-529`): in tree mode focus
  `host.closest('[role="treeitem"]')` instead of `.rc-select`.
- The existing `innerTabbable` input keeps driving the card's own inner controls (D17).

```ts
// CompactSession (chat) — new inputs, forwarded only for variant 'rail'
readonly railRelation = input<CompactRailRelation | null>(null);
readonly railNameId = input<string | null>(null);
/** Resolved parent SDK id for the related tint (AC-4.13). undefined = use organization (today). */
readonly railTintParentId = input<string | null | undefined>(undefined);
/** Tree mode only: the Rail reports that this card's treeitem row (or a control in it) has focus. undefined = non-tree host. */
readonly railRowFocused = input<boolean | undefined>(undefined);
```

CompactSession rules:

- **Bypass the legacy relation in tree mode.** Bindings read
  `railRelation() ? null : relation().childOf` (and the same for `childCount`, `childRunning`),
  so the `relation()` computed (`:727-765`) is never evaluated while `railRelation()` is set.
- **Tint parent.** `tintParent = railTintParentId() !== undefined ? railTintParentId() : ownParentId()`
  in `relatedHighlight`, `onRelationPointer` and `onRelationKeyboard` (`:766-790`). In tree mode
  `ownParentId()` is not read.
- **Keyboard tint source (AC-4.13, parity 26).** In tree mode an `effect` on
  `railRowFocused()` calls `relationFocus.setKeyboard(id, tintParent)` when true and
  `clearKeyboard(id)` when false; `DestroyRef.onDestroy` clears it (remount, close). The
  descendant `(focusin)`/`(focusout)` handlers (`:197-198`) return at once in tree mode, so
  action-to-row focus moves inside one row cause no flicker. Pointer handling is unchanged.
  Non-tree hosts keep today's descendant listener.

```ts
// libs/frontend/chat/src/lib/services/index.ts (add)
export { shortenParentLabel, UNKNOWN_PARENT_LABEL } from './session-organization/session-relation';
```

```ts
// AttentionPermissionActionsComponent (notification-center) — new input
/**
 * False makes EVERY interactive control tabindex -1: visible action buttons, More, overflow
 * actions, the denial reason input, Send denial and Cancel (the canvas rail's non-roving rows,
 * D17). Pointer use stays enabled. Default true: other hosts unchanged.
 */
readonly tabbable = input(true);
```

### 2.6 Canvas rail card (`Card`)

- Selector `li[ptah-canvas-rail-card]` → `[ptah-canvas-rail-card]` (attribute only, so the
  pre-tree Rail `li` and the tree `div` both match during the interim; keep the existing
  `eslint-disable` comment). Host keeps `data-rail-card`, `data-tab-id`, `data-state`,
  `data-attention-count`, `data-attention-extra`, height binding; adds `data-rail-row` and
  `[attr.data-workflow-extra]="tab()?.workflow && !collapsed() ? 20 : 0"` (AC-10.6). Host
  `role: 'listitem'` is removed (design §7: no list role inside a treeitem).
- New inputs, forwarded to CompactSession: `relation: CompactRailRelation | null`,
  `nameId: string | null`, `tintParentId: string | null | undefined`,
  `rowFocused: boolean | undefined`. They are forwarded to BOTH the expanded card and the
  collapsed state producer (Card `:158-168`), so the 56 px treeitem name resolves.
- New input `moveScope: 'group' | 'parent'` (default `'group'`). Boundary item name and title
  (design §11, D22 note: §11 strings win): `Move up — first in group` /
  `Move up — first under parent`, `Move down — last in group` / `Move down — last under parent`,
  with `aria-disabled="true"`, still focusable (AC-7.2).
- Inner controls follow the roving row (D17): attention buttons get
  `[tabIndex]="tabStop() ? 0 : -1"`; `ptah-attention-permission-actions` gets
  `[tabbable]="tabStop()"`; `+N more` buttons get the same binding. The kebab already does.
- Host `(keydown)` handler and its Alt+Shift / Enter branches are deleted: in tree mode the
  treeitem (an ancestor of the host) has DOM focus, so the Rail controller owns these keys (§2.7).
  Card `moveUp()` / `moveDown()` stay for the menu items.
- Collapsed 56 px form: the `.rail-collapsed` button keeps its pointer role, gets
  `tabIndex = -1` always, and no `aria-current` (the treeitem has it). Its style hook
  `.rail-collapsed[aria-current='true']` becomes `.rail-collapsed.rail-current`.
- `focusActionTrigger` fallback (Card `:767-772`): trigger, else the closest
  `[role="treeitem"]` (never an arbitrary button).
- **Rename survives a remount by tab id** (AC-10.8, parity 68). Card state `renameOpen`,
  `renameDraft`, `renameError`, `renaming` and the open token move into
  `CanvasRailRenameSessions` (below). The popover template stays in the Card.

```ts
// RAIL/canvas-rail-rename-sessions.ts (new, root injectable)
export interface RailRenameEntry {
  readonly tabId: string;
  readonly token: number;        // bumped per open; a late result with an old token is ignored
  readonly draft: string;
  readonly composing: boolean;   // IME composition active in the Rename field
  readonly renaming: boolean;    // session:rename in flight (field read-only)
  readonly error: string;
}
@Injectable({ providedIn: 'root' })
export class CanvasRailRenameSessions {
  entry(tabId: string): Signal<RailRenameEntry | null>;
  /** Tab ids with an active composition; the Rail holds structural changes while non-empty for its tiles. */
  readonly composing: Signal<ReadonlySet<string>>;
  open(tabId: string, draft: string): number;           // returns token
  setDraft(tabId: string, token: number, draft: string): void;
  setComposing(tabId: string, token: number, composing: boolean): void;
  /** One submission per token; `run` is the existing rename RPC call. Completion applies only to the same token. */
  submit(tabId: string, token: number, run: (name: string) => Promise<RenameResult>): void;
  close(tabId: string, token: number): void;
  /** Drop entries of tabs that left the board (called by the Rail on tile removal). */
  retain(tabIds: ReadonlySet<string>): void;
}
```

Card on init: when `entry(tabId)()` is open, reopen the popover with the stored draft, keep
`readOnly` while `renaming`, and focus the input with the caret at the end. `compositionstart` /
`compositionend` on the input call `setComposing`. A remount therefore keeps the draft and the
pending submit (the service owns the single RPC call), and a stale completion (old token, closed
or replaced entry) changes nothing. The Rail keeps the previous tree shape while a board tile is
composing (AD14), so the composition is not interrupted by a regroup or reparent; the change
applies on `compositionend`.

### 2.7 Keyboard, focus ownership and reveal (canvas DOM helpers)

#### 2.7.1 Tree key controller (`RAIL/canvas-rail-keyboard.ts`) — FA-8, AC-9.6

```ts
export interface RailTreeKeyboardRow {
  readonly id: string;
  readonly parentId: string | null;   // root tab id for a child
  readonly expandable: boolean;       // root with ≥ 1 child tile
  readonly expanded: boolean;
}
export interface RailTreeKeyboardContext {
  readonly surfaceActive: boolean;
  /** Visible order (expanded rail) or complete order (56 px). */
  readonly rows: readonly RailTreeKeyboardRow[];
  readonly collapsedRail: boolean;
  readonly reorderable: boolean;           // sort === 'manual'
  canMove(id: string, direction: -1 | 1): boolean;
  focusRow(id: string): void;              // keyboard row + DOM focus + scroll (block: 'nearest')
  setExpanded(id: string, expanded: boolean, reason: 'key'): void;   // the Rail announces (§2.7.4)
  select(id: string): void;                // pane selection, same as a click
  move(id: string, direction: -1 | 1): void;
  firstRowOfGroup(groupKey: string): string | null;
}
/** Returns true when the event is owned by the tree (event prevented). */
export function handleRailTreeKeydown(event: KeyboardEvent, ctx: RailTreeKeyboardContext): boolean;

/** Focus the treeitem that holds `element` (or the row element itself); falls back to `.rc-select` for a non-tree card. */
export function focusRailRow(element: HTMLElement | undefined): void;
/** @deprecated interim alias of focusRailRow for the pre-tree Rail; deleted in B7b. */
export const focusRailSelectButton: typeof focusRailRow;

/** Unchanged: the exact Alt+Shift+ArrowUp/Down chord. */
export function railMoveKey(event: KeyboardEvent): 'up' | 'down' | null;
```

**Ownership rule.** Both handlers apply the steps in this order.

`handleRailTreeKeydown` (called by the Rail's tree wrapper `(keydown)`, before the outer handler):

1. Exclusions first: `!surfaceActive`, `event.defaultPrevented`, target not an `Element`, target
   inside `IGNORED_TARGET` (`canvas-rail-keyboard.ts:51-52`) or `isContentEditable` → return false.
2. `row = target.closest('[data-rail-row-id]')` (the closest row, so a child's control resolves to
   the child, never the parent). No row: an open group toggle
   `[data-rail-group-toggle][aria-expanded="true"]` + plain ArrowDown → `focusRow(firstRowOfGroup)`
   (AC-8.1); else return false.
3. Inner control (`target !== row`): plain ArrowUp/Down/Home/End move relative to `row`; Escape →
   `focusRow(row)` (AC-8.8); everything else → return false (no select, no fold, no move).
4. Row itself: `railMoveKey(event)` is checked BEFORE the generic modifier guard. A chord → if
   `reorderable && canMove` then `move`; in every case prevent and return true (silent when
   invalid, AC-7.1, AC-7.2, task D22).
5. Any other modifier (Alt, Ctrl, Meta, Shift) → return false.
6. Key map:

| Target | Key | Result |
|---|---|---|
| row or inner control | ArrowUp / ArrowDown | previous / next row of `rows`, clamped (AC-8.2) |
| row or inner control | Home / End | first / last row (AC-8.5) |
| row | ArrowRight | expanded rail: folded parent → `setExpanded(true)`; expanded parent → first child. 56 px: parent → first child. Else no-op (AC-8.3, §8) |
| row | ArrowLeft | expanded rail: expanded parent → `setExpanded(false)`; child → parent. 56 px: child → parent. Else no-op (AC-8.4) |
| row | Enter / Space | `select(id)`, no fold (AC-8.6) |

A no-op returns false without prevention; the outer handler still never acts on it (rule below).

`handleCanvasRailKeydown` (outer; Rail wrapper after the tree handler, and Orchestra
`onRailKeydown`):

1. Exclusions first: `!surfaceActive`, `defaultPrevented`, non-element target,
   `IGNORED_TARGET`, `isContentEditable`, empty `orderedIds`.
2. **Any target inside `[data-rail-row-id]` → return.** No ArrowLeft/Right pane wrap and no
   Escape for row targets, including no-op keys (Right on a leaf, Left on a folded parent) and
   inner controls. Inner Escape is owned by the tree handler on its own row.
3. Outside-row Escape → `ctx.focusEscapeTarget()` (board-scoped callback, §2.7.5): the visible
   selected row, else the roving row, else the first folded group toggle (AC-9.6). The overlay
   guard (step 1) and the horizontal-scroll guard (`:85-98`) stay.
4. Outside-row plain ArrowLeft/Right → wrap over `orderedIds` (AC-8.11), unchanged, then
   `ctx.focus(id)` + `ctx.focusRow(id)`.

Context change (re-review issue 6). B4 → B7a: `CanvasRailKeyboardContext`
(`canvas-rail-keyboard.ts:1-9`) gains OPTIONAL `focusRow?(id: string): void` and
`focusEscapeTarget?(): boolean`, and `focusSelectButton` (`:7`) becomes optional and deprecated.
Every focus call goes through one guarded private helper:
`focusRowOf(ctx, id)` = `ctx.focusRow ? ctx.focusRow(id) : ctx.focusSelectButton?.(id)`.
Outside-row Escape: `ctx.focusEscapeTarget` present → call it and prevent default only when it
returns true; absent → today's branch (`:67-68`, `focusRowOf(ctx, ctx.focusedId)`). So the
existing callers (Rail `:679`, Orchestra `:203-218`, which pass only `focusSelectButton`) compile
and behave as today until they migrate (Rail in B6, Orchestra in B7a). B7b makes `focusRow` and
`focusEscapeTarget` REQUIRED, deletes `focusSelectButton` and the guard branches; by then both
callers pass the new callbacks, so `tsc` stays at zero errors with full (unfiltered) output.
The in-card arrow branch (`:72-81`) is removed; rows belong to the tree handler.

#### 2.7.2 Focus ownership across remounts (`RAIL/canvas-rail-focus-owner.ts`, new) — AC-10.8, AC-9.6

Nested `@for` blocks own their views, so a regroup or reparent destroys the row's DOM node even
when its id stays visible.

```ts
export type RailFocusOwner =
  | { readonly kind: 'row'; readonly id: string }
  | { readonly kind: 'action'; readonly id: string }   // any control inside row `id`
  | { readonly kind: 'editor'; readonly id: string }   // Rename field of row `id`
  | { readonly kind: 'header'; readonly key: string }
  | { readonly kind: 'outside' }                        // focus outside this rail
  | { readonly kind: 'none' };

/** Classify a focus target (closest row, header toggle, Rename field). Called on every focusin. */
export function railFocusOwnerOf(target: Element | null, host: HTMLElement): RailFocusOwner;

export interface RailFocusRestoreContext {
  readonly visibleIds: readonly string[];
  readonly previousVisibleIds: readonly string[];
  readonly rootOf: ReadonlyMap<string, string>;
  readonly groupOf: ReadonlyMap<string, string>;
  isGroupOpen(key: string): boolean;
  isParentOpen(rootId: string): boolean;
}
/** Decide where focus goes after a render that lost it. Pure; the Rail performs the focus. */
export function railFocusRestoreTarget(
  owner: RailFocusOwner,
  ctx: RailFocusRestoreContext,
): { readonly kind: 'row'; readonly id: string } | { readonly kind: 'header'; readonly key: string } | null;
```

Restore rules (the Rail applies them in an `afterRenderEffect`, only when the last owner was
inside the rail AND `document.activeElement` is now `body` or disconnected):

- `row` / `action` / `editor` id still visible → that row (an `editor` owner is restored by the
  Card's Rename reopen, §2.6; the Rail only re-selects the row as keyboard row). Scroll
  `block: 'nearest'`.
- Id hidden by its parent fold (`rootOf` + `!isParentOpen`) → the root row.
- Id hidden by a group fold (`groupOf` + `!isGroupOpen`) → that group's toggle.
- Id removed → `railNeighbourAfterRemoval(previousVisibleIds, visibleIds, id)`, else the first
  group toggle.
- `header` still connected → nothing. `outside` → nothing (composer, editor or pane focus is
  never taken).

The Rail tracks the owner continuously with `(focusin)` / `(focusout)` on the tree wrapper, so no
capture before the render is needed.

#### 2.7.3 Reveal planner (`RAIL/canvas-rail-reveal.ts`, new, pure) — AC-4.7 - AC-4.9, NFR-1.8

```ts
/** Explicit selection request. Created only by explicit selection (CanvasStore, §2.10). */
export interface RailRevealRequest {
  readonly workspacePath: string;
  readonly tabId: string;
  readonly revision: number;     // unique per request, also for the same id
}
export interface RailRevealPlan {
  readonly openGroup: string | null;    // tree.groupOf(id) when folded
  readonly openParent: string | null;   // tree.rootOf(id) when folded
  /** `{title} shown: opened {group}[ and {parent}]`, or null when nothing opened. */
  readonly message: string | null;
}
export function planRailReveal(
  tabId: string,
  tree: { readonly rootOf: ReadonlyMap<string, string>; readonly groupOf: ReadonlyMap<string, string> },
  isGroupOpen: (key: string) => boolean,
  isParentOpen: (rootId: string) => boolean,
  labels: { title(id: string): string; groupLabel(key: string): string },
): RailRevealPlan | null;   // null: id not on this board
```

#### 2.7.4 Live region

The Rail has one output `announced = output<string>()`. The Board binds
`(announced)="announce($event)"` (Board `:1028-1030`). Messages (design §11): reveal
`{title} shown: opened {group}[ and {parent}]` (only when a fold opened); keyboard
`setExpanded` → `{title} expanded` / `{title} collapsed`, once per key press. Pointer twisty
toggles do not announce (design §5). Exactly one emission per action.

#### 2.7.5 Board-scoped Escape callback

`CanvasRailView.focusEscapeTarget(): boolean` (§2.11) focuses, in order: the visible row of the
pane selection, the roving row, the first folded group toggle; returns false when none exists.
Orchestra binds it through `focusEscapeTarget: () => board.railView()?.focusEscapeTarget() ?? false`
(B7a). The Rail's own outer call uses the same method (B6). Until those callers migrate the
context field is optional (§2.7.1).

### 2.8 FLIP (`RAIL/canvas-rail-flip.ts`) — FA-10, design §9

DOM contract: a root treeitem `li` carries `data-rail-tree-block` and `data-root-id="{tabId}"`;
the card host keeps `data-rail-card` + `data-tab-id`; each status `section` keeps
`data-rail-group` with its `h2` as a direct child (R7, `canvas-rail-flip.ts:134-139`). Tree
`role="group"` lists use `data-rail-children`, never `data-rail-group`.

```ts
export interface RailFlipSnapshot {
  readonly top: number; readonly opacity: number; readonly scale: number;
  /** Status group of the element at capture (blocks only). */
  readonly group?: string;
  /** Mounted but not rendered (folded): a later appearance is a reveal, not an insert. */
  readonly hidden?: true;
}
export interface RailFlipMove {
  readonly element: HTMLElement; readonly key: string; readonly delta: number;
  readonly kind: 'moved' | 'inserted' | 'revealed';
  readonly opacity: number; readonly scale?: number;
  readonly group?: string;                 // block group after the change
}
// capture(): Map<string, RailFlipSnapshot>   — keys `tree:{rootId}`, `card:{tabId}`, `group:{key}`
// measure(first): RailFlipMove[]
// play(moves): void
```

Rules:

- **Insertion by previous tile id.** An element is `inserted` only when its TILE id
  (`data-root-id` for a block, `data-tab-id` for a card) was absent from `first`. A block key
  that is new while its tile existed (a child promoted to a root, a root that gained children) is
  `moved`, with Δ taken from the tile's previous `card:{tabId}` snapshot. Only genuinely new tiles
  fade (400 ms normal, 120 ms reduced).
- **Nested suppression.** When a block wrapper animates (`moved` or `inserted`), every card move
  and every fresh/inserted animation of its descendants is dropped for that frame.
- Carried element = the block whose group changed, else the block with the largest |Δ|; when no
  block moved, today's carried card (`canvas-rail-flip.ts:68-69`). The Rail's carried styles
  (Rail `:105-117`) also match `[data-rail-tree-block].rail-card-carried`.
- Reduced motion: no transforms; `revealed` appears at once (fold reveals are instant); only
  `inserted` fades (120 ms, `reducedFreshMs`) (AC-10.4). Cleanup, interruption and late-cancel
  isolation stay as today (parity row 71).

**FLIP layout key** (Rail `layoutKey`, AC-10.1, AC-10.5):
`${JSON.stringify(groupChoice)}|${finishedOpenByDefault}|${[...foldedRoots].sort().join(',')}|${tree.shapeKey}`.
A state-only update keeps all four parts, so a running motion is not restarted.

### 2.9 Geometry (`RAIL/canvas-rail-geometry.ts`) — AC-10.6, AC-10.7, NFR-3.4

```ts
/** Sample only rendered cards (no [hidden] ancestor, ≥ 1 client rect); subtract attention and workflow extras. */
export function sampleRailGeometry(cards: readonly HTMLElement[], key: string): RailGeometrySample;
/** True only when sampled ids equal expected ids element by element (same length, same order). */
export function railGeometryOrderMatches(sampledIds: readonly string[], expectedIds: readonly string[]): boolean;
```

`checkRailGeometry` gains an `expectedIds` argument. A frame is complete only when
`railGeometryOrderMatches(sample ids, expectedIds)`. Only complete frames seed a baseline,
including the first baseline after a key reset. An incomplete frame (wrong length OR a
same-length permutation) is skipped and counted in a new `railOrderMismatches` counter. The
Board key becomes `${density}|${collapsed}|${rail.layoutKey()}` and `expectedIds =
rail.visibleIds()`; this replaces `cards.length !== tiles.length` (Board `:672`).

### 2.10 Store: explicit reveal request and widths

```ts
// libs/frontend/canvas/src/lib/canvas.store.ts
/** Last explicit selection request per store (workspace-scoped by its workspacePath field). */
readonly revealRequest: Signal<RailRevealRequest | null>;

/**
 * Explicit selection (default): sets focus and records a reveal request
 * { workspacePath: active path, tabId, revision: ++seq }, also for the same id.
 * Passive repair passes { reveal: false }: focus only, no request.
 */
focusTile(tabId: string, options?: { readonly reveal?: boolean }): void;
```

External callers (`orchestra-canvas.component.ts:449,526,538,560,623`,
`canvas-detail.service.ts:171`, Board `focus` `:788`, open beside `:814`, move `:914`) are
explicit selections and keep the default. Board passive repairs (`:576`, `:586`, `:849`, close
finalize) pass `{ reveal: false }`.

The Rail consumes a request once: an `effect` tracks ONLY `revealRequest()` (input); it ignores a
request whose `workspacePath` differs from the Rail's `workspacePath()` or whose `revision` is
not newer than the last consumed one. Membership, tree and folds are read with `untracked`, so
passive changes (regroup, close, state, resize) never re-run it and never undo a manual fold.
The status-derived `expandGroup(railGroupFor(state))` in `onStatusJump` (Rail `:649-651`) is
removed: the jump goes through `focusTile` and the request opens the tree's actual group.
At 56 px the Rail stores only the last unconsumed request and applies it on widening; a passive
resize alone keeps every fold. After the reveal renders, the Rail sets the keyboard row, scrolls
the row into view, moves DOM focus to it when focus was inside the rail or on `body` (else the
composer keeps focus, AD16), and emits the message once (§2.7.4).

- `railWidthPx` (`canvas-board-mode.ts:34-42`): 384 (xl, lg) / 368 (md) / 352 (sm) / 56.
- Rail literal classes (Rail `:125-128`): `w-[384px]`, `w-[368px]`, `w-[352px]`, `w-[56px]`.
- `RAIL_AUTO_COLLAPSE_PX` (Board `:71`): 640 → 720. Rule form unchanged (AC-11.4).
- Inspector dock: no code change; it follows `leftRailWidth` (Board `:418`,
  `canvas-inspector-dock.component.ts:91,287-288`).

### 2.11 Rail view token (`RAIL/canvas-rail-view.ts`, new)

```ts
export interface CanvasRailView {
  readonly tree: Signal<RailTree<CanvasTile>>;
  readonly visibleIds: Signal<readonly string[]>;
  readonly layoutKey: Signal<string>;
  /**
   * Tile ids of the tree the Rail last RENDERED (close synchronization). While AD14 holds the
   * previous tree during a Rename composition, this is the held tree's ids, not the input.
   */
  readonly consumedTileIds: Signal<ReadonlySet<string>>;
  moveBounds(tabId: string): RailMoveBounds | null;
  focusRow(tabId: string): void;
  focusEscapeTarget(): boolean;
  /** FA-13 (§2.12): current parent title + ordered eligible pairs; null when `parentId` is not a level-1 parent row of this board. Same data as the menu count. */
  clearFinishedView(parentId: string): RailClearFinishedView | null;
  /** FA-13 per-dispatch recheck of one confirm-time candidate against current data (§2.12). */
  clearFinishedCheck(parentId: string, candidate: RailClearCandidate): RailClearCheck;
  /** D30: focus the kebab (`.rail-actions-trigger`) of `parentId`'s row; false when that row or trigger is not rendered. */
  focusClearFinishedTrigger(parentId: string): boolean;
}
export const CANVAS_RAIL_VIEW = new InjectionToken<CanvasRailView>('CanvasRailView');
```

The Rail provides `{ provide: CANVAS_RAIL_VIEW, useExisting: CanvasRailComponent }`. The Board
queries `viewChild(CANVAS_RAIL_VIEW)`. Spec doubles provide the same token (or a template
reference `#railView` that the Board also queries), so a selector-only stub is never silently
missed.

### 2.12 Clear finished children (FA-13, decisions.md D25, D26, D29, D30, D33) — canvas only

```ts
// RAIL/canvas-rail-clear-finished.ts (new)
/**
 * AC-13.2 predicate (re-review issue 1). Finished ⇔ ALL of:
 * - facts present (a tab of this board's workspace; missing facts → false);
 * - rail state 'done' (CompactSession railStateValue :692-708; covers done, stopped and
 *   handed-off sessions, but it also gives 'done' to ANY tab with messages, so it is not enough);
 * - facts.status === 'loaded', the only idle terminal status (chat-types.ts:498-517). This
 *   excludes 'sleeping' (session crons, the session wakes itself), 'awaiting-background',
 *   'streaming', 'resuming', 'switching', 'fresh' and 'draft', also with messages and an empty
 *   pendingBackgroundTasks (tab-manager.service.ts:1991-2003 sets sleeping / awaiting-background
 *   from the turn state; closeTab :1505-1512 treats both as active work);
 * - needsYouCount === 0 (request guard), !facts.hasQueuedInput (queue guard),
 *   !facts.hasBackgroundWork (work guard).
 */
export function isRailFinishedChild(
  state: CompactRailState | undefined,
  facts: RailTabFacts | null,
  needsYouCount: number,
): boolean;

/** One confirm-time candidate: the tile id and the SDK id it held when counted. */
export interface RailClearCandidate {
  readonly tabId: string;
  readonly sessionId: string | null;   // facts.sessionId
}
/** What the Board reads from the Rail (§2.11). */
export interface RailClearFinishedView {
  readonly parentId: string;
  readonly parentTitle: string;        // factsSource.title(parentId, index)
  readonly candidates: readonly RailClearCandidate[];   // display order
}
/** Result of the per-dispatch recheck. */
export type RailClearCheck =
  | 'eligible'
  | 'gone'                  // no open tab / no longer in this board's index → result 'not-open'
  | 'moved'                 // tile no longer a level-2 child of parentId (tree.rootOf), or parentId no longer a parent row
  | 'session changed'       // facts.sessionId !== candidate.sessionId (rebind or new conversation)
  | 'no longer finished';   // isRailFinishedChild is now false (went live, sleeping, request, queue, work)

/**
 * Finished child candidates of one root on this board, in display order. Never the root, never
 * off-board children. Used for BOTH the menu count and the Board's view (one function, one data
 * source: the Rail's tree, states, board index and needs index).
 */
export function railFinishedChildren<T extends RailTreeTile>(
  root: RailTreeRoot<T>,
  states: ReadonlyMap<string, CompactRailState>,
  factsFor: (tabId: string) => RailTabFacts | null,
  needsYouCount: (tabId: string) => number,
): readonly RailClearCandidate[];

/** Pure recheck used by the Rail's clearFinishedCheck; order of tests = order of the union above. */
export function railClearCheck(
  parentId: string,
  candidate: RailClearCandidate,
  tree: { readonly rootOf: ReadonlyMap<string, string>; isParentRow(id: string): boolean },
  states: ReadonlyMap<string, CompactRailState>,
  factsFor: (tabId: string) => RailTabFacts | null,
  needsYouCount: (tabId: string) => number,
): RailClearCheck;

/** Same shape as the sibling close service of D29 (not referenced or imported here). */
export type FinishedCloseResult =
  | { readonly tabId: string; readonly outcome: 'closed' | 'not-open' }
  | { readonly tabId: string; readonly outcome: 'skipped'; readonly reason: string };

/**
 * THE single seam (D29). Today: if no tab with `tabId` is open → `not-open`; else
 * `await store.removeTile(tabId)`; the tab still open afterwards (a per-tab "Keep Open" or a
 * refusal) → `skipped` with reason `'refused'`; else `closed`. `expectedSessionId` is accepted
 * now (unused by today's body) so the later switch to the sibling service is a one-line change
 * inside this function. No other FA-13 code calls removeTile or closeTab.
 */
export function closeFinishedChild(
  store: CanvasStore,
  tabs: TabManagerService,
  tabId: string,
  expectedSessionId: string | null,
): Promise<FinishedCloseResult>;

/**
 * Live-region text (AC-13.5, design §11). N = `denominator` (the confirm-time candidate count,
 * frozen; never recomputed), k = closed results, skipped = results with outcome 'skipped':
 * - k = N → "Closed {N} finished sessions" / "Closed 1 finished session";
 * - k < N and skipped.length ≥ 1 → "Closed {k} of {N} finished sessions; {s} skipped: {reasons}",
 *   {reasons} = each skipped reason in result order joined by ", "
 *   (e.g. "Closed 3 of 5 finished sessions; 2 skipped: draft, live turn"; today's seam "refused";
 *   rechecks "moved", "session changed", "no longer finished", "workspace changed");
 * - k < N and skipped.length = 0 (only closed and not-open results) → the bare
 *   "Closed {k} of {N} finished sessions" with NO suffix; "0 skipped" is never produced;
 * - N = 0 → "No finished sessions to close".
 * A `not-open` result counts as neither closed nor skipped (the tab already left).
 */
export function railClearFinishedMessage(results: readonly FinishedCloseResult[], denominator: number): string;

/** Confirm options, design §11 strings, labels as closeTab (tab-manager.service.ts:1515-1523). */
export function railClearFinishedConfirm(count: number, parentTitle: string): ConfirmationDialogOptions;
```

Parent rows (D33, re-review issue 7a). "Clear finished" belongs to every level-1 row that has
child tiles on this board, INCLUDING an orphan root with its own child tiles (orphan X with
finished child Y shows "Clear finished (1)"; X keeps its own orphan hint and roll-up, AD13). It
is absent on a leaf root, an orphan without child tiles and every level-2 row (design-spec §5
"an orphan without child tiles"). `isParentRow(id)` = `tree` root with ≥ 1 board child.

Flow:

- **Card (B5):** new input `clearFinishedCount = input(0)`. A menu item `Clear finished ({N})`
  (`role="menuitem"`, `data-action="clear-finished"`, `aria-haspopup="dialog"`, title per
  design §11) directly above "Close session" (Card `:414-424`) renders only when the count is
  ≥ 1. New output `clearFinishedRequested = output<string>()` (tab id). Same item in comfortable,
  dense and 56 px menus. The item is in the D17 Tab order (row → kebab → menu).
- **Rail (B6):** one private `finishedOf(rootId)` =
  `railFinishedChildren(root, states(), factsOf, needsCountFor)` (§2.4 needs index; `factsOf`
  reads the computed `facts` map, §3).
  `clearFinishedCounts = computed(Map rootId → finishedOf(rootId).length)` for parent rows only
  (0 elsewhere, passed to the Card). The view methods (§2.11) read the SAME function:
  `clearFinishedView(parentId)` → `{ parentId, parentTitle: factsSource.title(parentId, index),
  candidates: finishedOf(parentId) }` (null when not a parent row);
  `clearFinishedCheck(parentId, c)` → `railClearCheck(parentId, c, tree(), states(),
  factsOf, needsCountFor)`; `focusClearFinishedTrigger(parentId)` → the row's
  `.rail-actions-trigger` (Card `:283`) `.focus()`, true when focused. Forwards the Card output
  as Rail output `clearFinishedRequested`. The count and the view can never disagree: same
  function, same signals, read in the same turn.
- **Board (B7a)** `clearFinished(parentId)`:
  1. **Open.** `view = railView()?.clearFinishedView(parentId)`. Null or no candidates →
     `announce('No finished sessions to close')`, focus the trigger, stop.
  2. **Origin.** `origin = { workspacePath: workspacePath(), parentId }`. The opening view's
     count is used ONLY for the dialog copy.
  3. **Confirm.** `ConfirmationDialogService.confirm(railClearFinishedConfirm(view.candidates.length,
     view.parentTitle))` (`@ptah-extension/chat`, `chat/src/lib/services/index.ts:36`).
     Cancel / Escape (`false`) → nothing closes, no announcement,
     `railView.focusClearFinishedTrigger(parentId)` returns focus to the ORIGINATING Card's kebab
     (D30); if it returns false (row gone), `focusRow(parentId)`, else `focusEscapeTarget()`.
  4. **Freeze at confirm (AC-13.4, Gate 2 final check issue 1).** On acceptance:
     `workspacePath() !== origin.workspacePath` → announce `'No finished sessions to close'`,
     dispatch nothing. Else read `fresh = clearFinishedView(parentId)` once. Null view or no
     candidates → announce `'No finished sessions to close'`, focus per step 6, dispatch
     nothing. Else `frozen = { ...origin, candidates: fresh.candidates, denominator:
     fresh.candidates.length }`. Identities and N never change after this point: a child that
     left eligibility before confirm is not in the set; a child that becomes finished after
     confirm is NOT added.
  5. **Dispatch, one candidate at a time, in frozen order.** Immediately before each dispatch
     (after the previous `await`, which can include a per-tab `closeTab` dialog):
     `workspacePath() !== frozen.workspacePath` → skipped `'workspace changed'`; else
     `check = railView.clearFinishedCheck(parentId, candidate)`: `'eligible'` →
     `await closeFinishedChild(store, tabs, candidate.tabId, candidate.sessionId)`; `'gone'` →
     `{ outcome: 'not-open' }`; any other value → `{ outcome: 'skipped', reason: check }`. Each
     frozen candidate gives exactly one result. Existing per-tab confirmations (`closeTab`
     `:1505-1523`) still appear inside `removeTile`; nothing passes `skipConfirmation`.
  6. **Report.** `announce(railClearFinishedMessage(results, frozen.denominator))` once; focus
     the parent row (`railView.focusRow`, keyboard row + DOM focus, AC-13.6); if the parent row
     is gone, `focusEscapeTarget()`. Each closed tile uses the armed close hold of §6 B7a, but
     the focus target is the parent row, not the neighbour.
- No RPC, no backend, no `chat-state` edit (D25).

#### 2.12a Close blocker and close seam on the shared sibling API (decisions.md D36, D36b)

**Precedence:** §2.12a overrides the older FA-13 text of §2.12 (seam body with `removeTile`,
'refused', per-tab `closeTab` confirmations, `FinishedCloseResult`), §6 and §7.

`closeTab` (`tab-manager.service.ts:1515-1527`) confirms only on `isDirty` (never set true in
production), streaming, resuming, awaiting-background, sleeping or a command-center origin. A
loaded child with a typed composer draft or a pending permission prompt would close without a
prompt, and `ComposerDraftStore` deletes the draft on `onTabClosed`. The `needsYouCount` guard
is not proof that a permission prompt is counted. FA-13 therefore uses the SHARED sibling API
of PR #1775 (parent routing D36b; head 7add0f9009 when routed):

```ts
import { ChildTabCloseBlocker } from '@ptah-extension/chat';
//   @Injectable({ providedIn: 'root' }); blockerOf(tabId: string): ChildTabCloseSkipReason | null
//   order: pending permission prompt -> 'permission-prompt'; then a ComposerDraftStore entry with
//   text, files or images -> 'unsent-input'. ChildTabCloseSkipReason is from '@ptah-extension/shared'.
import { ChildTabCloseService } from '@ptah-extension/chat-state';
//   closeIfSafe(tabId, expectedSessionId, { extraBlocker }) -> ChildTabCloseResult
//   { tabId, outcome: 'closed' | 'not-open' } | { tabId, outcome: 'skipped', reason }
```

- **Candidate set and recheck.** `railFinishedChildren` and `railClearCheck` take one more
  argument `blockerOf: (tabId: string) => ChildTabCloseSkipReason | null`
  (`ChildTabCloseBlocker.blockerOf`, bound by the Rail). A blocked child is NOT a candidate (not
  counted in the menu item, not in the confirm-time set). `railClearCheck` returns
  `{ blocked: reason }` for a blocked candidate, tested after `'session changed'` and before
  `'no longer finished'`; the Board maps it to `{ outcome: 'skipped', reason }`.
- The blocker is NOT part of `facts` (a draft changes on each keystroke; `facts` must not
  re-index, NFR-3). It is read only for children that already pass `isRailFinishedChild`.
- **Seam (D29).** `closeFinishedChild(closer, blocker, tabId, expectedSessionId)` returns
  `closer.closeIfSafe(tabId, expectedSessionId, { extraBlocker: (tab) => blocker.blockerOf(tab.id) })`.
  `closeIfSafe` never prompts, so FA-13 shows no per-tab "Keep Open" dialog any more; the
  "refused" reason of the old seam goes away. `ChildTabCloseResult` replaces the local
  `FinishedCloseResult` (or `FinishedCloseResult` becomes a type alias of it). No FA-13 code calls
  `removeTile` or `closeTab`. The close hold of B7a still arms per closed tile (tile removal
  arrives through the store as today).
- **Reason text.** `railSkipReasonText(code)` maps the sibling codes to the live-region words of
  design §11: `'unsent-input'` -> "draft", `'permission-prompt'` -> "permission request",
  `'live-turn'` -> "live turn", any other code -> the code with `-` replaced by a space. The
  orchestrator's own reasons ("moved", "session changed", "no longer finished", "workspace
  changed") stay as text. Example: "Closed 3 of 5 finished sessions; 2 skipped: draft,
  permission request".
- **NOT added (D36b):** no `ComposerDraftStore` export line, no `canvas-rail-close-blocker.ts`.
- **Merge dependency.** The branch base (e2dd88c4b1) does not contain #1775. When B5 starts,
  the orchestrator checks `origin/main` for `ChildTabCloseBlocker` and `ChildTabCloseService`:
  - merged -> the orchestrator rebases the local, unpushed commits onto `origin/main` once
    (D28 allows a rebase before the FIRST push), reruns the scoped checks of the accepted
    batches, then starts B5 with the full FA-13 wiring;
  - not merged -> the orchestrator tells the parent and HOLDS ONLY the FA-13 close wiring (the
    seam, the `blockerOf` argument, the Board dispatch and their tests); every other part of
    B5-B7a proceeds. The held wiring becomes one small batch after the merge and rebase.

---

## 3. Data flow


```
CanvasStore.tilesFor(path) ──► Board.orderedTiles (flat; Recent/Manual; unchanged)
                                   │ [tiles]          (also: outside-row ArrowLeft/Right wrap, AC-8.11)
Card railState ──► Board.railStates ──► [states]
CanvasStore.revealRequest ──► [revealRequest]      Board.pendingClose ──► [repairHold]
                                   ▼
Rail (workspacePath input)
  index      = factsSource.boardIndex(workspacePath())()        one indexing pass per change
  facts      = computed: Map(tile → index.factsFor(tile.tabId)) n map lookups
  parents    = computed: resolveRailParents({tiles, facts, organizationParent: index.organizationParent})
  tree       = computed(buildRailTree(...), {equal: sameRailTree})     STRUCTURE + tile refs only
               (holds the previous value while a board tile is composing a Rename, AD14)
  counts     = computed: railStateCounts(tiles, states)                fresh (chips)
  foldedRoots= signal<ReadonlySet<string>>  (in memory, per rail instance, start empty = expanded; D5)
  groupChoice= signal (unchanged)
  visibleIds = computed: railVisibleOrder(tree, isGroupExpanded, !foldedRoots.has, collapsed)
  factsOf    = (tabId) => facts().get(tabId)   lookup over the computed `facts` map; the ONLY facts
               reader after `facts` (Gate 2 final check issue 3): needsIndex, railFinishedChildren,
               clearFinishedCheck and every other aggregation use `factsOf`, never `index.factsFor`,
               so the 50-tile production test keeps ≤ 50 `index.factsFor` reads in total
  needsIndex = computed: buildRailNeedsIndex(needsYou, workspacePath, orderedIds, factsOf)  one pass (§2.4)
  summaries  = computed: Map(root → summarizeRailRoot(root, states, hasNeedsYou ← needsIndex))   fresh
  clearFinishedCounts = computed: Map(parent root → railFinishedChildren(…, needsCountFor ← needsIndex).length)
  totals     = computed: Map(row → railRelationshipTotal(boardChildren, index.knownChildren, reassigned))
  relations  = computed: Map(tabId → CompactRailRelation)   reads parents() for missingParentLabel
  focusedRowId = signal (focusin/focusout, closest row)  → Card rowFocused → CompactSession tint
  layoutKey  = computed (FLIP key §2.8)
                                   │ viewChild(CANVAS_RAIL_VIEW)
Board.move / close / jumpTo / geometry read railView.tree(), visibleIds(), layoutKey(), consumedTileIds()
```

| Value | Source | Computed in |
|---|---|---|
| Tile list, stored `order` | `CanvasStore.tilesFor` | Board `orderedTiles` (unchanged) → Rail `tiles` input |
| `CompactRailState` per tile | Card `railState` output → Board `railStates` | Rail `states` input |
| `agentOrigin.parentTabId` / `parentSessionId`, `claudeSessionId`, `lastActivityAt`, `handoffFrom` | `TabManagerService.getWorkspaceTabs(path)` + `backgroundTabsRevision` | `CanvasRailFactsSource.boardIndex` (one pass) |
| Organization parent of an SDK session | `SessionOrganizationCache.organizationFor`, `ChatStore.sessions()` rows (indexed once) | `RailBoardIndex.organizationParent` |
| Known children (for `⑂ N`) | `ChatStore.sessions()` + board-workspace tabs merged by SDK id | `RailBoardIndex.knownChildren` |
| Needs-you per tile | `NotificationService.needsYou()` + board index | Rail `needsIndex` (§2.4; replaces `matches`); `needsFor`, `localNeedsYou`, summaries, attention counts and FA-13 counts read it |
| Chip counts | Rail `tiles` + `states` | Rail `counts` (not the tree) |
| Row resolution, orphan label | Rail `parents()`; `factsSource.parentLabel` | Rail `relations` (not the tree) |
| Explicit reveal | `CanvasStore.revealRequest` | Rail reveal effect + `planRailReveal` |

**Complexity budget (design §Implementation handoff, NFR-3).** Per change of tiles, workspace
tabs or states: index one O(tabs of the workspace + session rows) pass (only on tab/session
change, not on state change); facts n map lookups; resolver O(n + L) with L ≤ 8n links plus one
sort; builder O(n) bucket pass plus one sort per sibling list and per group; counts O(n);
needs index O(n + items); summaries O(n); clear-finished counts O(n); totals O(n + Σ known
children); labels one cross-partition read per orphan row. No `findTabByIdAcrossWorkspaces` call
while facts, parents, tree, counts, needs index, summaries, clear-finished counts or totals
compute. The 50-tile measurement lives on the production path (B6, §7 NFR-3).

Today `Rail.matches` (`:433-439`) scans `orderedTiles` with one `findTabByIdAcrossWorkspaces`
call per tile for each session-only attention item, and `needsFor` repeats it per tile. The
needs index (§2.4) replaces it with the same assignment rules, so the roll-up and FA-13 counts
are inside the budget.

---

## 4. Template and markup plan

### 4.1 Rail tree markup (design §7, D15)

```html
<div (keydown)="onKeydown($event)" (focusin)="onRowFocusIn($event)" (focusout)="onRowFocusOut($event)">
  @for (group of tree().groups; track group.key; let firstGroup = $first) {
    <section [attr.data-rail-group]="group.key" [class.mt-2]="!firstGroup">
      @if (!collapsed()) {
        <h2 class="m-0 text-xs font-semibold">
          <button type="button" [attr.data-rail-group-toggle]="group.key"
            [attr.aria-expanded]="isGroupExpanded(group.key)"
            [attr.aria-controls]="railId + '-' + group.key + '-tree'"
            (click)="toggleGroup(group.key)">
            <span aria-hidden="true">{{ isGroupExpanded(group.key) ? '⌄' : '›' }}</span>
            <span [id]="railId + '-' + group.key + '-label'" class="min-w-0 flex-1">{{ group.label }}</span>
            <!-- collapsed-group attention mark (unchanged rule, complete membership, AC-3.9) -->
            <span class="text-base-content-muted">{{ group.size }}</span>
          </button>
        </h2>
      }
      <ul role="tree" class="rail-tree flex flex-col gap-1.5 pb-2" [class.px-2]="!collapsed()"
        [id]="railId + '-' + group.key + '-tree'"
        [attr.aria-labelledby]="collapsed() ? null : railId + '-' + group.key + '-label'"
        [attr.aria-label]="collapsed() ? group.label : null"
        [hidden]="!collapsed() && !isGroupExpanded(group.key)">
        @for (root of group.roots; track root.tile.tabId; let i = $index) {
          <li role="treeitem" aria-level="1"
            [attr.aria-posinset]="i + 1" [attr.aria-setsize]="group.roots.length"
            [attr.aria-expanded]="root.children.length ? (collapsed() || isParentOpen(root.tile.tabId)) : null"
            [attr.aria-current]="focusedTabId() === root.tile.tabId ? 'true' : null"
            [attr.aria-labelledby]="nameId(root.tile.tabId)"
            [tabIndex]="keyboardFocusTabId() === root.tile.tabId ? 0 : -1"
            [attr.data-rail-row-id]="root.tile.tabId"
            data-rail-tree-block [attr.data-root-id]="root.tile.tabId">
            <div class="rail-row flex gap-1">
              @if (!collapsed()) {
                <span class="rail-gutter" aria-hidden="true">  <!-- 24 px -->
                  @if (root.children.length) {
                    <span data-rail-twisty [title]="isParentOpen(...) ? 'Collapse child sessions' : 'Expand child sessions'"
                      (click)="toggleParent(root.tile.tabId, $event)">⌄ / ›</span>
                    @if (!isParentOpen(...) && summary.attentionChildren) { <span data-rail-parent-attention [title]="…">●{n}</span> }
                  }
                </span>
              }
              <div ptah-canvas-rail-card class="min-w-0 flex-1" [tabId]="root.tile.tabId" … [relation]="relationOf(id)"
                [nameId]="nameId(id)" [tintParentId]="tintParentOf(id)" [rowFocused]="focusedRowId() === id"
                [moveScope]="'group'" [canMoveUp]="bounds.canMoveUp" [canMoveDown]="bounds.canMoveDown" …></div>
            </div>
            @if (root.children.length) {
              <ul role="group" class="rail-children flex flex-col gap-1.5" data-rail-children
                [hidden]="!collapsed() && !isParentOpen(root.tile.tabId)">
                @for (child of root.children; track child.tabId; let j = $index) {
                  <li role="treeitem" aria-level="2" [attr.aria-posinset]="j + 1" [attr.aria-setsize]="root.children.length"
                    [attr.aria-current]="…" [attr.aria-labelledby]="nameId(child.tabId)"
                    [attr.aria-describedby]="descId(child.tabId)" [tabIndex]="…" [attr.data-rail-row-id]="child.tabId">
                    <span hidden [id]="descId(child.tabId)">Child of {{ titleOf(root.tile.tabId) }}</span>
                    <div class="rail-row flex">
                      <div ptah-canvas-rail-card class="min-w-0 flex-1" … [moveScope]="'parent'"></div>
                    </div>
                  </li>
                }
              </ul>
            }
          </li>
        }
      </ul>
    </section>
  }
</div>
```

Rules:

- The outer rail collection stays a neutral `div` (NFR-1.1). The header `h2 > button` is outside
  the tree and controls it (D15). Group header count = `group.size` (AC-3.8).
- `aria-expanded` only on parents; leaves omit it (NFR-1.3). At 56 px parents show `true`
  because every child renders (AC-4.12); folds stay saved.
- `tabindex="0"` only on the keyboard row; every other treeitem `-1`; zero tabbable rows only
  when no row is visible (AC-8.9). `aria-current` = pane selection (AC-9.1).
- `railId` is a per-instance prefix (`rail-${++seq}`) so ids stay unique when several boards
  are mounted. `nameId(id) = railId + '-name-' + id`; `descId(id) = railId + '-desc-' + id`.
- Folds toggle `[hidden]` on retained nodes; the subtree is never replaced (AC-4.4). CSS:
  `.rail-tree[hidden], .rail-children[hidden] { display: none; }` so `display:flex` never
  defeats `hidden`.
- Twisty: `aria-hidden`, pointer only, 24 × 24 target, click toggles and focuses the parent row,
  never selects, never announces (design §5, D-A2). The `click` handler calls
  `event.stopPropagation()`.
- **Both levels have an immediate `.rail-row` wrapper.** Focus rings are scoped to the focused
  item's OWN wrapper with child combinators, so a focused parent never rings its children:
  expanded `[role='treeitem']:focus-visible > .rail-row > [ptah-canvas-rail-card] ptah-compact-rail-card`
  gets the existing 2 px state-ink outline, offset −4 px (design §4); 56 px
  `[role='treeitem']:focus-visible > .rail-row > [ptah-canvas-rail-card] .rail-collapsed`.
  `::ng-deep` in Rail styles, like the existing `rail-card-carried` rule (Rail `:105-117`).
- **56 px layout.** List horizontal padding only when expanded (`[class.px-2]="!collapsed()"`),
  no gutter, so a 32 px cell plus 24 px of rail chrome fits 56 px (Rail `:95-103`, design
  §8 `:271-277`). The child cell shows a 1 px `--surface-border-strong` line 3 px inside its left
  edge. `visibleIds` = complete order. Name id and relation reach the collapsed producer (§2.6),
  so each 56 px treeitem resolves one name.
- Indent guide and elbows: CSS pseudo-elements on `.rail-children > li` at x = 12 px, colour
  `var(--surface-border-strong)`, elbow at the title centre (18 px comfortable, 17 px dense, +20
  with a workflow badge, +1 with an attention frame; design §3). Decorative.
- Child row: card left edge 40 px from the list content edge (root card at 28 px), design §3.
- Every new colour uses tokens (`--state-ink-*`, `base-content` scale, `--surface-border-strong`);
  no literal colour (NFR-2.1).

### 4.2 Widths and dock

- `canvas-board-mode.ts` `railWidthPx` and the Rail literal classes change together in B6
  (AC-11.2). The rail spec "renders the width railWidthPx gives" pins them for every band.
- The dock follows the new `leftRailWidth` with no code change (AC-11.3); its spec constants
  change from 304 to 384 in B6 (same batch as the width change).
- Board `RAIL_AUTO_COLLAPSE_PX = 720` in B7a (AC-11.4, D16).

### 4.3 Motion

Rail `animateGroupChanges` (Rail `:548-568`) keeps its capture/measure/play shape with the new
`layoutKey` (§2.8). Reduced motion is detected in `play` as today.

---

## 5. Parity map (72 rows)

"New" = a case this plan adds. Spec files are in `RAIL/` unless a path is given.

| # | Kept in batch | Proving spec |
|---|---|---|
| 1 | B6, B7a | board spec `:929` (B7a keeps); store spec `:288,301`; **new** rail spec: open tab without a tile is not a row |
| 2 | B3, B5, B6 | **new** `canvas-rail-facts.source.spec.ts` (agentOrigin read from the board index); **new** rail tree spec fixture with `agentOrigin` |
| 3 | B3, B6 | **new** `canvas-rail-tree.spec.ts` group order; rail spec "renders three groups in display order…" |
| 4 | B3 | **new** tree spec: leaf root lands where `railGroupFor` puts it (AC-3.3); grouping util spec "maps every rail state…" |
| 5 | B3 | **new** tree spec: empty groups omitted |
| 6 | B5, B6, B7b | grouping util spec (B7b keeps the `railGroupFor` cases); board spec "updates a collapsed dot…" |
| 7 | B7a | **new** board spec: "N / 9 running" with duplicate SDK tiles, hidden workspace turn, agent-only activity |
| 8 | B3, B6, B7a | **new** tree spec `nextRailStatusMatch`; rail spec jump chip cases; board spec "jumps through status matches…" (complete order) |
| 9 | B6 | rail spec "collapses and expands every status group…" (count = `group.size`) |
| 10 | B6 | **new** rail tree spec: "● N" badge, folded child with several requests counted once |
| 11 | B6 | rail spec "starts Finished collapsed above three cards…"; **new**: three Finished trees + Done child in Running keep Finished open |
| 12 | B6 | rail spec "keeps collapsed Finished cards emitting state…"; **new**: folded parent children keep emitting, snackbar not suppressed |
| 13 | B6, B7a | board spec "toggles and persists the sort…"; rail spec "shows the sort choice…" |
| 14 | B3 | **new** tree spec Recent root by newest member, running = +∞, children own activity, ties stored order; existing `sortRailTiles` cases (Board `orderedTiles` still uses it) |
| 15 | B3 | **new** tree spec manual order |
| 16 | B3, B6, B7b | **new** tree spec `sameRailTree` (structure + tile refs only); **new** rail spec on the real computed (identity kept, fresh chips/orphan text, regroup changes identity); grouping util "compares tile orders by identity" (kept) |
| 17 | B3, B7a | **new** tree spec AC-7.6 examples; board spec "moves only within a displayed group…" (rewritten on tree move) |
| 18 | B5, B6, B7a | board spec "refuses manual moves in recent mode"; **new** rail spec: shortcut silent in Recent |
| 19 | B7a | **new** board spec: exact success text "moved to position i of n" for both AC-7.6 examples, exact refusal text |
| 20 | B5, B6 | card spec "emits the tab id from Open beside, Move up and Move down…"; **new** rail tree keyboard spec Alt+Shift on the row |
| 21 | B5, B6 | rail spec "computes Move up/down…" (sibling bounds); **new** card spec child reasons "first under parent" |
| 22 | B7b | Static: no `dragstart` / `cdkDrag` in Card or Board (approved static exception, `task-description.md:571-573`); B7b lane runs `ptah_grep` and records the result |
| 23 | B2, B5 | CompactSession spec card body suite; card spec "keeps the state producer mounted…" |
| 24 | B2, B5, B6 | CompactRail spec "marks a child with the parent label…" (non-tree, kept); **new** tree mode: orphan glyph + `↳ parent:` hint; in-tree child no glyph; orphan that is also a parent keeps glyph + board summary |
| 25 | B2, B3, B6 | CompactRail spec "shows the child count with a running tooltip…" (kept); **new** `railRelationshipTotal`: zero, some, all tiled, duplicate SDK children, off-board-only total, stale organization after handoff; both densities |
| 26 | B2, B6 | `session-relation.spec.ts` (kept); **new** CompactSession spec: `railRowFocused` + `railTintParentId` drive the keyboard tint, descendant listener ignored in tree mode, cleared on destroy; **new** rail focus spec (real Rail + Card): row and action focus both directions, child under a successor, predecessor untinted, blur, reparent |
| 27 | B2, B6 | **new** `compact-rail-relation.spec.ts` `railTreeItemName` rows (incl. orphan + parent); **new** rail spec treeitem `aria-labelledby` resolves to the full name in both widths |
| 28 | B5 | card spec `:549`, `:577` |
| 29 | B5 | card spec menu order cases (unchanged) |
| 30 | B4 | **new** keyboard spec `handleMenuKeydown` wrap and Home/End |
| 31 | B5 | card spec rename cases (moved onto `CanvasRailRenameSessions`, behaviour unchanged) |
| 32 | B5, B6 | rail spec "passes the board reason…"; board spec "below two sessions…" |
| 33 | B5, B6 | rail spec "projects a request onto its card only…"; card spec "offers every permission option inline…" |
| 34 | B6 | rail spec "prefers tab id and assigns a session fallback…" |
| 35 | B6 | rail spec "suppresses the snackbar…"; **new**: child in a folded parent is not suppressed |
| 36 | B6 | rail spec `:91-101`, `:143-165`; **new**: focus restore after an attention action lands on the row |
| 37 | B5, B6 | board spec "keeps card nodes and order…"; **new** rail spec `aria-current` on the treeitem only |
| 38 | B6, B7a | rail spec "starts Finished collapsed… expands on a Done jump" (rewritten: actual group via request); **new** reveal request cases (same id, other group, inactive workspace, passive regroup, resize) |
| 39 | B4, B6 | **new** keyboard spec tree keys; rail spec "moves DOM focus through collapsed cards…" (rewritten for treeitems) |
| 40 | B4, B7a | keyboard spec outside-row cases (kept); `orchestra-canvas.rail.spec.ts:552` (B7a) |
| 41 | B4 | keyboard spec "returns from an inner button…" (Escape → own row) |
| 42 | B6 | rail spec "drops the cards of a collapsed group…"; **new**: folded parent children drop out |
| 43 | B6, B7a | rail spec neighbour case; **new** real-rail board close cases of AC-9.10 incl. P/B/C |
| 44 | B4, B7a | `canvas-board-focus.spec.ts` (retargeted to treeitems); **new**: group toggle fallback |
| 45 | B4, B6 | flip spec cases (kept); **new** block carry by group change, promotion is a move |
| 46 | B4 | flip spec "resumes a scaled mid-lift card…" (kept) |
| 47 | B4, B6 | flip spec "drops fresh cards in and only fades them under reduced motion" (kept); **new** revealed rows appear at once; nested suppression |
| 48 | B6 | rail spec "renders the width railWidthPx gives" with 384/368/352/56 |
| 49 | B7a | **new** board spec: serialized board state has no width key; no resizer element |
| 50 | B6, B7a | `canvas-inspector-dock.component.spec.ts` with `width - 384` (B6); board dock specs (B7a); **new** md 1200 (overlay) and 1264 (beside) |
| 51 | B7a | board spec 639/640 cases → 719/720; **new** width 0, small split with dock open, manual preference return, 1119/1120, 1279/1280, 1759/1760 |
| 52 | B5, B6 | rail spec "drops the horizontal list padding…", "gives the collapse toggle…"; card spec 56 px hover; **new** 56 px: every tile once in complete order with folds; one ring; no clipped action |
| 53 | B6 | rail spec "toggles density…" |
| 54 | B4, B7a | geometry spec (kept); **new** `sampleRailGeometry`, `railGeometryOrderMatches` (permutation) cases; **new** board spec zero `railShifts` after fold, reorder, streaming + nonzero controls |
| 55 | B7a | geometry spec anchor; board spec anchor + restore scroll (kept) |
| 56 | B6, B7a | board spec "announces needs and error transitions…"; **new** move, sort, split, pane close, reveal and expand/collapse texts via `announced`; no text on an ordinary close |
| 57 | B6, B7a | rail spec zero-state cases; board spec empty-board reload (kept) |
| 58 | B6 | rail spec footer cases (kept) |
| 59 | B7a | board spec pane cases (kept) |
| 60 | B7a | board spec "C3: a write failure after a reorder…"; **new** failed save after a tree move |
| 61 | B1, B6 | `tab-manager.persistence.spec.ts:311,326,338`, `tab-manager.agent-adoption.spec.ts:353` (kept); **new** lineage round trip; **new** rail spec restored pair and restored A→B→C chain through the real sanitizer |
| 62 | B3 | `tab-manager.agent-adoption.spec.ts` (kept); **new** resolver steps (b)/(c) mirror `locateSessionTab` order |
| 63 | B5, B6, B7a | board spec `:1477,1572,1593,1637,1705,1773`; card spec `:586,1551`; **new** frozen text during a hold on a child row; fold during a press |
| 64 | B5, B7a | card spec `:604,615,662`; rail spec `:126`; board spec `:1816`; **new** child row in a split |
| 65 | B2, B5 | CompactSession spec `:711,840,1530`; CompactRail spec `:403`; card spec `:624`; **new** request replaced while its child is folded |
| 66 | B5 | card spec `:350,417,463,496`; **new** reopen with a new generation and no old reason |
| 67 | B6 | rail spec `:143-165`; **new** fold during an in-flight dispatch, teardown, duplicate SDK ownership, lost-focus recovery |
| 68 | B5, B6 | card spec `:848,912,1064,1129,1212,1247,1455`; **new** `canvas-rail-rename-sessions.spec.ts`; **new** rail focus spec: draft, composition and single submission survive a reparent and a status regroup |
| 69 | B5, B6 | card spec `:1488`, `:1602-1624` (rewritten: treeitem then kebab); **new** folded child's dot with attention at 56 px |
| 70 | B7a | `orchestra-canvas.rail.spec.ts:552`; board spec `:3059,3091,3365`; **new** Tab from the last visible tree control into the panes |
| 71 | B4 | flip spec `:106,143,170,204`; **new** interrupt a carried tree by folding it |
| 72 | B7a | board spec `:384,392,1944,2001,2137,2155,2878`; **new** removal of the final tree; failed save after a tree move |

---

## 6. Batches

Lane rules for every batch (repeat them in each lane brief, per CLAUDE.md):

- Work only in the worktree
  `/home/<user>/projects/PtahCode/.claude-worktrees/feat-session-rail-tree-1615d53700b1`.
  Electron first; the renderer is `apps/ptah-extension-webview`.
- Do not run `nx`, `npm run verify`, builds, serve, e2e or workspace-wide checks. Run only:
  `npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`,
  `npx tsc --noEmit --project <tsconfig>`, `npx eslint <changed files>`. Write long output to
  `.ptah/tmp/<batch>.log` and filter the FILE afterwards; keep the full exit code of each command
  in the report.
- Never run git that changes the tree; never commit or push. Report changed files and results.
- Do not read the large specs whole: `canvas-rail-board.component.spec.ts` (3769 lines) and
  `canvas-rail-card.component.spec.ts` (1804 lines). Use `ptah_grep` / `ptah_read_symbol` on the
  `it(...)` titles named in §5.
- Each batch leaves its projects compiling with zero `tsc` errors (§2.6 attribute selector and
  §2.7.1 interim alias keep the pre-tree consumers valid). `tsc` output is never filtered to "own
  files". A suite listed under "Deferred" is not run by the lane; it runs in the integrated
  check after B7b.

`Required Skills:` line for every lane brief: `Required Skills: angular-developer (load if
listed; do not stop if absent)`. UI batches B2, B5, B6 add `ui-ux-designer` (tokens reference
only, if listed).

### Order and parallel groups (decisions.md D24, binding)

| Step | Batches | Rule |
|---|---|---|
| P1 | B1 ∥ B2 ∥ B3 | Three lanes, no Nx project shared (P1 starts after Gate 2 is APPROVED, D28): B1 = chat-types + chat-state, B2 = chat-ui + chat + notification-center, B3 = canvas |
| 2 | B4 | canvas; starts only after ALL P1 acceptances (B1, B2 AND B3 accepted by the orchestrator) |
| 3 | B5 | canvas; after B1, B2, B3 AND B4 are accepted |
| 4 | B6 | canvas; after B5 |
| 5 | B7a | canvas; after B6 |
| 6 | B7b | canvas; after B7a |
| 7 | Integrated checks (orchestrator) | after B7b |

- No two lanes edit the same Nx project at the same time, and the orchestrator does not start a
  check of a project while a lane edits it (CLAUDE.md). Heavy checks run one at a time under the
  repository verify lock.
- **D24 barrier (binding, re-review issue 6).** No canvas batch after B3 starts while any P1
  batch is unaccepted. There is no "start B4 or B5 without B1" path: the earlier D27 bypass is
  superseded by D28 (B1 is in P1) and removed from this plan.
- Sequential batches may touch the same file only where listed: B7b edits
  `canvas-rail-keyboard.ts` / its spec (B4 files) to delete the interim alias.
- The orchestrator commits each accepted batch locally. **It pushes nothing until B7b is accepted
  and the integrated checks pass**: `npm run verify -- --related -p canvas,chat,chat-state,chat-types,chat-ui,notification-center`
  (Nx project names from each `project.json`), then
  `npm run verify -- -t lint,typecheck -p <same six>`, then
  `npm run verify -- -t typecheck-templates -p ptah-extension-webview`. Plain `tsc` does not
  prove Angular template validity; the template check is mandatory after B5, B6 and B7a changes
  and runs once on the integrated state. Every "Deferred" suite runs in this integrated step.
- **B1 scope (D28, D32).** B1 is the only batch that edits `libs/frontend/chat-state` or
  `chat-types`. Its hunks are exactly: `chat-types.ts` (`TabHandoffLink`,
  `TAB_HANDOFF_LINEAGE_MAX`, optional `TabState.handoffFrom`); `chat-state` new
  `tab-handoff-lineage.ts` (+ spec); `tab-manager.service.ts` `adoptHandoffTab` (one read + one
  argument), `buildHandoffTab` (one parameter + one field), `markSessionStartFailed` (one
  `handoffFrom: undefined`), `resetTabToFresh` (one `handoffFrom: undefined`),
  `detachSessionAndMarkLoaded` (one `lineageOnSessionWrite` line, D32), `attachSession` (one
  `lineageOnSessionWrite` line, D32); `tab-persistence.ts` `sanitizeRestoredTab` (one field);
  specs `tab-manager.handoff-adoption.spec.ts`, `tab-restore-sanitize.spec.ts`,
  `tab-manager.persistence.spec.ts`. No other batch edits `chat-state`; FA-13 edits nothing in
  `chat-state` (D25); `message-sender.service.ts` is not edited.
- Between B4 and B7a the canvas rail is not shippable (keyboard ownership and Card key removal
  land before the tree markup). That interim state is never pushed.

---

### B1 — Handoff lineage (chat-types, chat-state)

- **Goal:** `TabState.handoffFrom` written on adoption, cleared at the end condition, persisted,
  validated on restore.
- **Write set:**
  - `libs/frontend/chat-types/src/lib/chat-types.ts` (`TabHandoffLink`, `TAB_HANDOFF_LINEAGE_MAX`, `handoffFrom?`)
  - `libs/frontend/chat-state/src/lib/tab-handoff-lineage.ts` (new)
  - `libs/frontend/chat-state/src/lib/tab-handoff-lineage.spec.ts` (new)
  - `libs/frontend/chat-state/src/lib/tab-manager.service.ts` (ONLY: `adoptHandoffTab` 1259-1290, `buildHandoffTab` 1419-1443, `markSessionStartFailed` 1305-1329 lineage clear only, `resetTabToFresh` 1690-1730 lineage clear only, `attachSession` 2272-2290 one line lineage clear only, `detachSessionAndMarkLoaded` 2641-2647 one line lineage clear only; decisions.md D28 + D32 forbid any other method)
  - `libs/frontend/chat-state/src/lib/tab-persistence.ts` (`sanitizeRestoredTab` 373-384)
  - `libs/frontend/chat-state/src/lib/tab-manager.handoff-adoption.spec.ts` (adoption + lifecycle cases + the D32 stale-successor regression)
  - `libs/frontend/chat-state/src/lib/tab-restore-sanitize.spec.ts`
  - `libs/frontend/chat-state/src/lib/tab-manager.persistence.spec.ts` (round trip case)
  - Nothing else in `chat-state` (decisions.md D28, D32); `message-sender.service.ts` is not edited. `tab-manager.agent-adoption.spec.ts` and `tab-manager.intent-mutators.spec.ts` (calls `attachSession` / `detachSessionAndMarkLoaded`, `:852-853`) are run, not edited.
- **Read set:** `chat-types.ts:545-610`; `tab-manager.service.ts:1240-1460, 1685-1735, 2268-2292, 2636-2648`; `tab-persistence.ts:110-140,295-390`;
  `libs/shared/src/lib/types/messages/session-handoff.ts:1-51` (read only).
- **Contract:** §2.1.
- **Depends on:** none (P1).
- **Verify:**
  - `npx jest --config libs/frontend/chat-state/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat-state/src/lib/tab-handoff-lineage.spec.ts libs/frontend/chat-state/src/lib/tab-manager.handoff-adoption.spec.ts libs/frontend/chat-state/src/lib/tab-restore-sanitize.spec.ts libs/frontend/chat-state/src/lib/tab-manager.persistence.spec.ts libs/frontend/chat-state/src/lib/tab-manager.agent-adoption.spec.ts libs/frontend/chat-state/src/lib/tab-manager.intent-mutators.spec.ts`
  - `npx tsc --noEmit --project libs/frontend/chat-types/tsconfig.lib.json`
  - `npx tsc --noEmit --project libs/frontend/chat-state/tsconfig.lib.json`
  - `npx tsc --noEmit --project libs/frontend/chat-state/tsconfig.spec.json`
  - `npx eslint <changed files>`
  - Deferred: none.
- **Acceptance:** AC-2.7 lineage record (one handoff; A → B → C chain carries [B, A]; cap 8;
  alias only when different; `null` source SDK id); end condition inside D28: pending adoption
  keeps it, first bind keeps it, failed launch (B) clears it (and a later bind of B is not
  confirmed), `resetTabToFresh` clears it; `lineageOnSessionWrite` unit cases (keep on first
  bind and same id, clear on a different id and on `null` over a bound id, undefined for a
  missing tab, never adds lineage); D32 regression in `tab-manager.handoff-adoption.spec.ts`:
  successor B adopted from A (lineage [A]) → first bind S1 keeps it → same-id write S1 keeps it →
  `detachSessionAndMarkLoaded(B)` (lost session file) clears it → `attachSession(B, S2)`
  (unrelated conversation) leaves it absent, so B is no longer a confirmed successor and A's old
  children are no longer adopted (resolver step (e) needs lineage, §2.2); a pending successor
  (`claudeSessionId` null) passed through `detachSessionAndMarkLoaded` keeps its lineage;
  `attachSession` over a different bound id clears it;
  AC-2.3 / AC-2.7 restore (valid kept, malformed dropped, > 8 truncated, empty → undefined);
  AC-2.2 persistence round trip.
- **Size:** M (4 source files: `chat-types.ts`, `tab-handoff-lineage.ts`,
  `tab-manager.service.ts` (6 methods, D28 + D32), `tab-persistence.ts`; 4 specs).

### B2 — Card tree mode (chat-ui, chat, notification-center)

- **Goal:** CompactRail and CompactSession accept the tree row data; tree mode bypasses the
  legacy relation and takes the keyboard tint from the row; permission actions can leave the Tab
  order on every control.
- **Write set:**
  - `libs/frontend/chat-ui/src/lib/molecules/compact-session/compact-lane.types.ts`
  - `libs/frontend/chat-ui/src/lib/molecules/compact-session/compact-rail-relation.ts` (new)
  - `libs/frontend/chat-ui/src/lib/molecules/compact-session/compact-rail-relation.spec.ts` (new)
  - `libs/frontend/chat-ui/src/lib/molecules/compact-session/compact-rail-card.component.ts`
  - `libs/frontend/chat-ui/src/lib/molecules/compact-session/compact-rail-card.component.spec.ts`
  - `libs/frontend/chat-ui/src/index.ts` (export `CompactRailRelation`, `CompactRailBoardSummary`, `CompactRailRollupItem`, the three text functions)
  - `libs/frontend/chat/src/lib/components/molecules/compact-session/compact-session-card.component.ts`
  - `libs/frontend/chat/src/lib/components/molecules/compact-session/compact-session-card.component.spec.ts`
  - `libs/frontend/chat/src/lib/services/index.ts` (export `shortenParentLabel`, `UNKNOWN_PARENT_LABEL`)
  - `libs/frontend/notification-center/src/lib/components/attention-permission-actions.component.ts`
  - `libs/frontend/notification-center/src/lib/components/attention-permission-actions.component.spec.ts`
- **Read set:** CompactRail `1-531` (template 250-430, class 431-531); CompactSession
  `160-210, 520-535, 700-800`; `session-relation.ts:1-95`; `attention-permission-actions.component.ts`
  (whole, small); `design-spec.md` §3, §4, §10, §11.
- **Contract:** §2.5.
- **Depends on:** none (P1).
- **Verify:**
  - `npx jest --config libs/frontend/chat-ui/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat-ui/src/lib/molecules/compact-session/compact-rail-relation.spec.ts libs/frontend/chat-ui/src/lib/molecules/compact-session/compact-rail-card.component.spec.ts`
  - `npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/components/molecules/compact-session/compact-session-card.component.spec.ts libs/frontend/chat/src/lib/services/session-organization/session-relation.spec.ts`
  - `npx jest --config libs/frontend/notification-center/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/notification-center/src/lib/components/attention-permission-actions.component.spec.ts`
  - `npx tsc --noEmit --project libs/frontend/chat-ui/tsconfig.lib.json`
  - `npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json`
  - `npx tsc --noEmit --project libs/frontend/notification-center/tsconfig.lib.json`
  - `npx tsc --noEmit --project libs/frontend/chat-ui/tsconfig.spec.json` (and the `chat`, `notification-center` `tsconfig.spec.json`)
  - `npx eslint <changed files>`
  - Deferred: none.
- **Acceptance:** AC-4.2, AC-4.3, AC-4.10 (no new height in either density, also for an orphan
  that is a parent), AC-4.11 (`⑂ N` from `relation.total`, tooltip "(K running)", kept with zero
  board children), AC-4.13 (tint override; `railRowFocused` sets/clears keyboard focus; descendant
  listener ignored in tree mode; cleared on destroy), tree mode never evaluates `relation()` (spy
  on `organizationFor` / the computed), AC-5.5 / NFR-1.6 (design §11 name rows incl. orphan +
  parent), AC-3.7 (own badge), D17: with `tabbable=false` every control (actions, More, overflow
  actions, reason input, Send denial, Cancel) has `tabindex -1` with the editor open, pointer use
  still works; default `true` unchanged; design D-A8, D-A9, D-A10; non-tree mode unchanged.
- **Size:** M (7 source files, 4 specs).

### B3 — Tree core (canvas, pure)

- **Goal:** resolver, builder, `RAIL_GROUPS`, counts, summaries, totals, visible order, move,
  jump, neighbour.
- **Write set:**
  - `RAIL/canvas-rail-parent-resolver.ts` (new)
  - `RAIL/canvas-rail-parent-resolver.spec.ts` (new)
  - `RAIL/canvas-rail-tree.ts` (new; defines `RAIL_GROUPS`)
  - `RAIL/canvas-rail-tree.spec.ts` (new)
- **Read set:** `RAIL/canvas-rail-grouping.util.ts:1-111` (import `railGroupFor`,
  `RailGroupKey`; do NOT edit, its private `GROUPS` stays until B7b);
  `libs/frontend/canvas/src/lib/canvas-board-mode.ts:1-4`;
  `tab-manager.service.ts:1332-1353` (order of `locateSessionTab`); `task-description.md`
  FA-1 - FA-7.
- **Contract:** §2.2, §2.3.
- **Depends on:** none (P1).
- **Verify:**
  - `npx jest --config libs/frontend/canvas/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-parent-resolver.spec.ts libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-tree.spec.ts`
  - `npx tsc --noEmit --project libs/frontend/canvas/tsconfig.lib.json`
  - `npx tsc --noEmit --project libs/frontend/canvas/tsconfig.spec.json`
  - `npx eslint <changed files>`
  - Deferred: none.
- **Acceptance:** AC-1.1 - AC-1.6, AC-2.1, AC-2.1a, AC-2.1b, AC-2.3, AC-2.5, AC-2.7 display
  rule (two distinct candidates, equal-hop ties), AC-3.1 - AC-3.5, AC-3.8, AC-4.2, AC-4.5 counts,
  AC-4.11 / AC-4.13 totals (N/K by identity, b by tile, k by set difference), AC-5.1, AC-5.3
  (resolver part), AC-5.4 resolver fixtures, AC-6.2 - AC-6.5, AC-7.4 - AC-7.7, AC-9.3 neighbour,
  AC-12.3 counts, NFR-3.1 - NFR-3.3 pure cases (see §7).
- **Size:** M (2 source files, 2 specs; ~550 lines source).

### B4 — DOM helpers: keyboard, focus owner, reveal, FLIP, geometry, focus, view token (canvas)

- **Goal:** tree key controller with the ownership rule, focus-owner and reveal planners, block
  FLIP, ordered geometry sample, treeitem focus targets, the Rail view token. Additive and
  compatible: the pre-tree Rail and Orchestra still compile and run.
- **Write set:**
  - `RAIL/canvas-rail-keyboard.ts`, `RAIL/canvas-rail-keyboard.spec.ts`
  - `RAIL/canvas-rail-focus-owner.ts` (new), `RAIL/canvas-rail-focus-owner.spec.ts` (new)
  - `RAIL/canvas-rail-reveal.ts` (new), `RAIL/canvas-rail-reveal.spec.ts` (new)
  - `RAIL/canvas-rail-flip.ts`, `RAIL/canvas-rail-flip.spec.ts`
  - `RAIL/canvas-rail-geometry.ts`, `RAIL/canvas-rail-geometry.spec.ts`
  - `RAIL/canvas-board-focus.ts`, `RAIL/canvas-board-focus.spec.ts`
  - `RAIL/canvas-rail-view.ts` (new; token + interface incl. the FA-13 methods `clearFinishedView`, `clearFinishedCheck`, `focusClearFinishedTrigger`, no spec: types only). The FA-13 types (`RailClearCandidate`, `RailClearFinishedView`, `RailClearCheck`) are declared in this file in B4 and re-exported by `canvas-rail-clear-finished.ts` in B5, so B4 does not depend on B5.
- **Read set:** `RAIL/canvas-rail-keyboard.ts:1-113`; `RAIL/canvas-rail-flip.ts:1-179`;
  `RAIL/canvas-rail-motion.ts:1-59`; `RAIL/canvas-rail-geometry.ts:1-40`;
  `RAIL/canvas-board-focus.ts:1-97`; Orchestra `195-225` (read only; edited in B7a); B3 exports;
  design §6, §9, §11.
- **Contract:** §2.7.1 - §2.7.3, §2.8, §2.9, §2.11. `focusNeighbourCard` → focus the row's
  treeitem via `focusRailRow`; no neighbour → first `[data-rail-group-toggle]` of a folded group
  → empty-board New session → footer New session (AC-9.5). `survivingSessionControl` falls back
  from `.rail-actions-trigger` to the treeitem. `checkRailGeometry` takes `expectedIds`; callers
  that pass none keep today's behaviour until B7a (optional parameter).
- **Depends on:** all P1 acceptances (B1, B2, B3), D24 barrier.
- **Verify:**
  - `npx jest --config libs/frontend/canvas/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-keyboard.spec.ts libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-focus-owner.spec.ts libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-reveal.spec.ts libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-flip.spec.ts libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-geometry.spec.ts libs/frontend/canvas/src/lib/canvas-rail/canvas-board-focus.spec.ts`
  - `npx tsc --noEmit --project libs/frontend/canvas/tsconfig.lib.json`
  - `npx tsc --noEmit --project libs/frontend/canvas/tsconfig.spec.json`
  - `npx eslint <changed files>`
  - Deferred: `orchestra-canvas.rail.spec.ts` cases that press arrows inside a card (the in-card
    branch is removed) → B7a rewrites them; `canvas-rail.component.spec.ts` keyboard cases → B6.
- **Acceptance:** optional context fields (§2.7.1): a context with only `focusSelectButton`
  behaves as today (arrow wrap and outside Escape); with `focusRow` / `focusEscapeTarget` the new
  callbacks are used and `focusSelectButton` is not called; Escape with `focusEscapeTarget`
  returning false does not prevent default. Ownership rule (exclusions first; chord before modifier guard; closest row;
  every row target excluded from the outer wrap incl. no-ops; outside Escape → callback;
  overlay and scroll guards), AC-8.1, AC-8.2 - AC-8.6, AC-8.8, AC-8.10, AC-8.11, AC-7.1 / AC-7.2
  shortcut silence, AC-9.5 fallbacks, focus-owner restore matrix (visible, parent fold, group
  fold, removed, header, outside), reveal plan (actual group, parent, message text, null when
  nothing opens), AC-10.1 - AC-10.4 (promotion is a move, nested suppression, carried block),
  AC-10.6 sample + order match (permutation rejected, first baseline), parity rows 30, 39, 41,
  44 - 47, 54, 71.
- **Size:** M-L (7 source files, 6 specs; each helper is small).

### B5 — Rail card, facts source, Rename sessions, Clear finished core (canvas)

- **Goal:** Card becomes the tree row wrapper with tree inputs, roving inner controls and
  remount-safe Rename; the facts source indexes the board workspace.
- **Write set:**
  - `RAIL/canvas-rail-card.component.ts`
  - `RAIL/canvas-rail-card.component.spec.ts` (replace the `focusRailSelectButton` import `:45` with `focusRailRow`; rewrite `:725-735` and the shortcut case `:829` for the treeitem host; keep text-selection and press regressions)
  - `RAIL/canvas-rail-facts.source.ts` (new)
  - `RAIL/canvas-rail-facts.source.spec.ts` (new)
  - `RAIL/canvas-rail-rename-sessions.ts` (new)
  - `RAIL/canvas-rail-rename-sessions.spec.ts` (new)
  - `RAIL/canvas-rail-clear-finished.ts` (new; predicate, set, seam, message, confirm options, §2.12)
  - `RAIL/canvas-rail-clear-finished.spec.ts` (new)
- **Read set:** after the rebase, `@ptah-extension/chat` `ChildTabCloseBlocker` and
  `@ptah-extension/chat-state` `ChildTabCloseService` (§2.12a, D36b); Card `1-798` (menu `:398-424`); `chat-state/src/lib/confirmation-dialog.service.ts:1-40`;
  `tab-manager.service.ts:1505-1530`; CompactSession `:670-710` (railStateValue); CompactSession `160-210, 520-535, 700-800`;
  `session-relation.ts:1-60`; `session-organization-cache.store.ts:120-140`;
  `tab-manager.service.ts:240-250, 600-700, 885-910, 1339-1353`;
  `tab-workspace-partition.service.ts:100-115, 320-355`; card spec titles in §5 rows 20, 21,
  28-33, 63-69 (by `ptah_grep`), `:1602-1624`, `:725-735`, `:826-832`.
- **Contract:** §2.4, §2.6, §2.12 (Card item + pure file); consumes §2.1 shape by runtime guard only,
  §2.2 types, §2.5 inputs, §2.7.1 `focusRailRow`.
- **Depends on:** B1, B2, B3 and B4 accepted (D24 barrier; no bypass).
- **Verify:**
  - `npx jest --config libs/frontend/canvas/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-card.component.spec.ts libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-facts.source.spec.ts libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-rename-sessions.spec.ts libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-clear-finished.spec.ts`
  - `npx tsc --noEmit --project libs/frontend/canvas/tsconfig.lib.json`
  - `npx tsc --noEmit --project libs/frontend/canvas/tsconfig.spec.json`
  - `npx eslint <changed files>`
  - Orchestrator after B5: `npm run verify -- -t typecheck-templates -p ptah-extension-webview`.
  - Deferred: `canvas-rail-board.component.spec.ts` cases that drive Card Alt+Shift / Enter
    keys (host keydown removed) → B7a.
- **Acceptance:** AC-7.2 boundary names (group / parent), D17 inner controls `tabindex -1` off
  the roving row (attention buttons, permission actions via `tabbable`, `+N more`, kebab),
  AC-4.12 56 px cell (pointer button, `tabindex -1`, name id and relation forwarded to the
  producer), AC-10.6 `data-workflow-extra`; facts source: one indexing pass per tab/session
  change, `backgroundTabsRevision` triggers a reindex, foreign-workspace tab absent from the
  index, `factsFor` is a map read, AC-2.1 (d) organization source with late record, organization
  rows indexed once, `knownChildren` merge (dedupe by SDK id), AC-5.2 label fallbacks (successor
  tab in the board index, parent tab any workspace, bound tab, session list, "agent session") with
  cross-partition reads only in `parentLabel`; Rename sessions: draft, composing and
  in-flight submit keyed by tab id, one RPC per token, stale token ignored, `retain` drops
  removed tabs; Card reopen from an entry; card spec `:1602-1624` rewritten (the test host wraps
  the card in a treeitem; Tab order row → kebab holds); FA-13 Card part: AC-13.1 item shown only
  for count ≥ 1, absent otherwise, above "Close session", keyboard path row → kebab → item,
  output emits the tab id; predicate (AC-13.2): missing facts → false; `done` + `loaded` with
  messages → true for a done, a stopped and a handed-off fixture; `done` + `sleeping` with
  messages, empty `pendingBackgroundTasks` and no queue → false; `done` + `awaiting-background`
  with messages and empty tasks → false; each other excluded state (needs, error, running,
  background, idle) and status (streaming, resuming, switching, fresh, draft); needs-you count
  1; queued input; background work; `railFinishedChildren` returns `{tabId, sessionId}` in
  display order, never the root or an off-board child; `railClearCheck` returns each union value
  (eligible, gone, moved incl. parent no longer a parent row, session changed, no longer
  finished); D33: orphan root X with finished child Y is a parent row and yields `[Y]`, an orphan
  without child tiles yields none; seam results via a `ChildTabCloseService` double (closed; not-open; skipped with the sibling
  reason; `extraBlocker` is called with the found tab and returns `ChildTabCloseBlocker.blockerOf(tab.id)`;
  the seam is the only FA-13 caller of `closeIfSafe` and FA-13 never calls `removeTile` / `closeTab`, §2.12a);
  `railSkipReasonText` maps 'unsent-input' → draft, 'permission-prompt' → permission request; a
  blocked child (blocker double) is not a candidate and its recheck gives `{ blocked }`, message texts with the frozen denominator
  (AC-13.5 all forms incl. the skipped-reason list; 3 closed + 2 not-open of 5 → exactly
  "Closed 3 of 5 finished sessions" with no suffix and no "0 skipped"), confirm strings
  (design §11).
- **Size:** M (4 source files, 4 specs).

### B6 — Rail tree markup, state, focus, reveal and widths (canvas)

- **Goal:** per-group trees, folds, roving row, focus ownership, tint row focus, reveal request
  consumption, live-region output, attention, 56 px form, widths, store reveal request.
- **Write set:**
  - `RAIL/canvas-rail.component.ts`
  - `RAIL/canvas-rail.component.spec.ts` (existing cases: selectors from `.rc-select` / `li[ptah-canvas-rail-card]` to treeitems; update `CardStub` `:15-43` to `[ptah-canvas-rail-card]` with the new inputs `relation`, `nameId`, `tintParentId`, `rowFocused`, `moveScope`, `clearFinishedCount` and the output `clearFinishedRequested`, plus a `.rail-actions-trigger` button as the `focusClearFinishedTrigger` target; provide a `CanvasRailFactsSource` double)
  - `RAIL/canvas-rail.tree.spec.ts` (new: tree DOM, ARIA, keyboard walks, folds, repair, reveal, identity, 50-tile production path, restore fixtures, FA-13 view methods)
  - `RAIL/canvas-rail-needs-index.ts` (new, pure, §2.4 `buildRailNeedsIndex`), `RAIL/canvas-rail-needs-index.spec.ts` (new)
  - `RAIL/canvas-rail.focus.spec.ts` (new: real Rail + real Card + real CompactSession: remount focus, Rename survival, tint, denial editor Tab walk)
  - `RAIL/canvas-inspector-dock.component.spec.ts` (`width - 304` → `width - 384` `:122`; md 1200 / 1264)
  - `libs/frontend/canvas/src/lib/canvas-board-mode.ts` (`railWidthPx` 384/368/352)
  - `libs/frontend/canvas/src/lib/canvas.store.ts` (`revealRequest`, `focusTile(tabId, options?)` `:459-463`)
  - `libs/frontend/canvas/src/lib/canvas.store.spec.ts`
- **Read set:** Rail `1-683`; `RAIL/canvas-rail-grouping.util.ts:74-90`; design §3 - §9, §11;
  B3/B4/B5 exports; `canvas.store.ts:150-160, 375-395, 455-470`;
  `canvas-inspector-dock.component.ts:80-95,280-292`.
- **Contract:** §2.3 (consumer), §2.7 (focus owner, reveal, live region, Escape target), §2.8
  key, §2.10, §2.11 (Rail provides `CANVAS_RAIL_VIEW`), §3, §4.1, §4.2. New Rail inputs:
  `revealRequest = input<RailRevealRequest | null>(null)`, `repairHold = input(false)` (passive
  repair waits while true, B7a close). New outputs `announced`, `clearFinishedRequested`
  (§2.12; `clearFinishedCounts` computed, count passed to parent rows only, D33). The Rail
  implements the §2.11 FA-13 methods `clearFinishedView`, `clearFinishedCheck` and
  `focusClearFinishedTrigger` from the same `finishedOf` function as the count. `needsIndex`
  (§2.4) replaces `matches` in `localNeedsYou`, `needsFor` and `activate`. The Rail's outer
  keyboard call (`:679`) passes `focusRow` and `focusEscapeTarget` (§2.7.1).
- **Depends on:** B5.
- **Verify:**
  - `npx jest --config libs/frontend/canvas/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/canvas/src/lib/canvas-rail/canvas-rail.component.spec.ts libs/frontend/canvas/src/lib/canvas-rail/canvas-rail.tree.spec.ts libs/frontend/canvas/src/lib/canvas-rail/canvas-rail.focus.spec.ts libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-card.component.spec.ts libs/frontend/canvas/src/lib/canvas-rail/canvas-inspector-dock.component.spec.ts libs/frontend/canvas/src/lib/canvas.store.spec.ts libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-needs-index.spec.ts`
  - `npx tsc --noEmit --project libs/frontend/canvas/tsconfig.lib.json`
  - `npx tsc --noEmit --project libs/frontend/canvas/tsconfig.spec.json`
  - `npx eslint <changed files>`
  - Orchestrator after B6: `npm run verify -- -t typecheck-templates -p ptah-extension-webview`.
  - Deferred: `canvas-rail-board.component.spec.ts` (RailStub, `groupRailTiles` import, widths)
    and `orchestra-canvas.rail.spec.ts` (real Rail footer now injects the facts source) → B7a.
- **Acceptance:** AC-1.1 - AC-1.6 (render), AC-2.2 (restored pair renders nested), AC-2.4
  (late-adopted `loaded` child with no messages nests), AC-2.6 (late organization record nests
  without reload), AC-2.7 render (A → B → C after restart through the real sanitizer), AC-3.6 -
  AC-3.9, AC-4.1, AC-4.4 - AC-4.9 (reveal request: same id twice, child in another status group,
  inactive workspace ignored, passive regroup keeps a manual fold, resize with and without a
  request, exact message count and text), AC-4.12, AC-5.1 - AC-5.5 (render, orphan X with its own
  children in both densities), AC-8.1 - AC-8.10, AC-8.12 (Tab / Shift+Tab walks incl. an open
  denial editor), AC-9.1, AC-9.2, AC-9.6, AC-10.1, AC-10.5, AC-10.8 (focus, draft, composition and
  single submission across a reparent and a regroup), AC-11.1, AC-11.2, AC-11.3 (dock spec),
  AC-12.1, AC-12.3 (fresh chips on a retained tree), AC-12.5, AC-12.6, NFR-1.1 - NFR-1.8, NFR-3.1
  - NFR-3.3 (production path, incl. the needs index: a session-only notification and duplicate
  SDK tiles assigned to the first ordered tile only; zero `findTabByIdAcrossWorkspaces` calls
  through summaries AND clear-finished counts), needs index units (exact tiled tab id first;
  untiled `tabId` falls back to its `sessionId`; first ordered tile per SDK id; foreign
  workspace dropped; today's reversed request order; `tileOfKey` for `activate`; parity with
  today's attention-callout cases), AC-13.1 counts per parent (0 / some / all finished, leaf,
  orphan without child tiles → none, orphan X with finished child Y → "Clear finished (1)"
  (D33), child row) and output forwarding; FA-13 view methods: `clearFinishedView` returns the
  current parent title and the same ordered `{tabId, sessionId}` pairs whose length equals the
  menu count in the same turn, null for a leaf/child row; `clearFinishedCheck` returns
  `session changed` after a rebind and `no longer finished` after a child turns `sleeping`;
  `focusClearFinishedTrigger` focuses exactly that row's kebab and returns false when the row
  is gone.
- **Size:** L (4 source files, 6 specs; the rail template and its wiring are the largest edit).

### B7a — Board, Orchestra, threshold, test-double migration (canvas)

- **Goal:** Board move/close/jump/geometry on the tree with synchronized close, passive repair
  without reveal, live-region binding, 720 px threshold; Orchestra ownership rule and Escape
  callback; migrate tree-dependent board cases to the real Rail.
- **Write set:**
  - `RAIL/canvas-rail-board.component.ts` (`RAIL_AUTO_COLLAPSE_PX` :71; template bindings :140-162 incl. `[revealRequest]`, `[repairHold]`, `(announced)`; passive repair :545-592; geometry :640-685; `move` :868-903; `close` :966-1001; `jumpTo` :1002-1012; `viewChild(CANVAS_RAIL_VIEW)`; `railView` public signal)
  - `RAIL/canvas-rail-board.component.spec.ts` (targeted edits: replace the `groupRailTiles` import `:66`; `RailStub` `:73-106` provides `CANVAS_RAIL_VIEW` with current inputs, `visibleIds`, `layoutKey`, `consumedTileIds`, `moveBounds`, `focusRow`, `focusEscapeTarget`, `clearFinishedView`, `clearFinishedCheck`, `focusClearFinishedTrigger` (each a configurable jest fn); the prototype fixture `:352-415` gets the same query double; migrate tree-dependent cases (move, close, jump, geometry) to the real Rail; update the store fake, focus targets and geometry rect fixtures `:956-1002`, `:2720-2734`, `:2957` onward; 639/640 → 719/720; `[640, 300]` row `:1363`; dock `1400 - 304` `:1106`; keep text-selection and press regressions)
  - `RAIL/canvas-rail-board.tree.spec.ts` (new: real-rail close incl. P/B/C, tree moves with reload, texts, widths, `railShifts`)
  - `libs/frontend/canvas/src/lib/orchestra-canvas.component.ts` (imports 43-44, `onRailKeydown` 200-218: `focusRow: (id) => board.railView()?.focusRow(id)`, `focusEscapeTarget: () => board.railView()?.focusEscapeTarget() ?? false`; `focusSelectButton` removed from this call)
  - `libs/frontend/canvas/src/lib/orchestra-canvas.rail.spec.ts` (mandatory: board double `:81-111` provides `CANVAS_RAIL_VIEW` / real Rail with compatible service doubles for `CanvasRailFactsSource`, `getWorkspaceTabs`, `backgroundTabsRevision`, `ChatStore.sessions`, `SessionOrganizationCache`; rewrite `:105-111`, `:552-574`; new bubbling cases)
- **Read set:** Board `60-75, 136-165, 330-445, 540-600, 640-720, 860-1032`;
  `chat-state/src/lib/confirmation-dialog.service.ts:1-40`; Orchestra
  `40-50, 195-225, 440-630`; B3/B4/B5/B6 exports; board spec titles in §5 rows 7, 17-19, 43, 49-51,
  54-56, 59, 60, 63, 64, 70, 72 (by `ptah_grep`); board spec `:60-110, 340-420, 620-670,
  950-1010, 2715-2740, 2950-2970`; Orchestra spec `:75-115, 200-280, 545-580`.
- **Contract:** §2.3 `railTreeMove`, `nextRailStatusMatch`, `railNeighbourAfterRemoval`; §2.7.1
  outer rule, §2.7.4, §2.7.5; §2.9; §2.10; §2.11.
  - **Close (synchronized, AC-5.4, AC-9.3 - AC-9.10; re-review issue 5).**
    1. **Arm before dispatch.** Capture `request = { requestId: ++closeSeq, workspacePath,
       removedId, previousVisible: railView.visibleIds(), wasSelected, wasSplit, survivor,
       focusOwner }` and set `pendingClose.set(request)` BEFORE `await store.removeTile(id)`.
    2. **Suppress competing repair while armed** (for this `removedId` only): the Rail gets
       `[repairHold]="true"` (passive Rail repair waits); the Board's passive repair effect
       (`:546-592`) makes no `focusTile` write and no first-tile choice (`:573-577`) and does not
       update `lastFocusedId` for the transition that drops `removedId`; the `focusedId`
       computed (`:403-409`) does not fall back to `tiles[0]` for the removed id, it returns the
       provisional `railNeighbourAfterRemoval(previousVisible, previousVisible ∩ current ids,
       removedId)` (display only, no store write) or null. The split collapse of `:579-589` is
       left to step 5 (one announcement).
    3. **Release without finalize** (hold off, no focus or selection change): after the await
       the tile is still in `orderedTiles()` (cancel / per-tab Keep Open); `removeTile` rejects
       (`try/finally` releases the hold; the rejection still propagates as today); `requestId !==
       closeSeq` (superseded) or `workspacePath()` changed (invalidated). On release the passive
       repair effect re-runs once with current data.
    4. **Finalize only on the rendered projection.** An `afterRenderEffect` runs while the
       request still matches and finalizes once `railView.consumedTileIds()` (the tree the Rail
       RENDERED, incl. an AD14-held tree, §2.11) no longer holds `removedId` AND
       `railView.visibleIds()` excludes it. An intervening render that still shows the id, or an
       AD14 composition hold, keeps waiting.
    5. **Apply.** `next = railNeighbourAfterRemoval(previousVisible, railView.visibleIds(),
       removedId)` (may be null). Split → collapse, the survivor stays selected, one
       "Split closed…" announcement. Single pane and `wasSelected`: `next` non-null →
       `focusTile(next, { reveal: false })`; `next` null (no visible survivor, e.g. only folded
       survivors) → no explicit write; the passive rule picks a tile after release with
       `{ reveal: false }`, so nothing unfolds. An inactive pane's close moves no selection.
       Focus: an outside owner that is still connected (composer) keeps focus; a lost rail focus
       goes to `next`'s row, else the first folded group toggle `[data-rail-group-toggle]`, else
       the empty-board New session (AC-9.5, `focusNeighbourCard` chain of B4), once. Then
       `pendingClose = null`.
  - **Move.** `railTreeMove(storedIds, railView.tree(), id, dir)`; Recent → "Switch the rail to
    manual order to move sessions."; null → "This session cannot move in that direction.";
    success → `${title} moved to position ${position} of ${siblingCount}.`; reset the geometry
    baseline; focus the moved row (`railView.focusRow`) and anchor it. With no `railView()` (no
    double), move announces the refusal text; this is a guard, not a test path: every move test
    uses the real Rail or the token double.
  - **Jump.** `nextRailStatusMatch` → `focus(id)` (explicit `focusTile`, the request drives the
    reveal).
  - **Passive repair.** `:576`, `:586`, `:849`, `:993`, `:997` call
    `focusTile(id, { reveal: false })`.
  - **Clear finished (§2.12).** `(clearFinishedRequested)="clearFinished($event)"`: read
    `railView.clearFinishedView` on open (its count is for the dialog copy only), confirm, read
    the view again at confirm and freeze THOSE identities and N (empty → "No finished sessions
    to close", no dispatch), recheck each candidate with `clearFinishedCheck` immediately before its dispatch,
    sequential `closeFinishedChild` (each close uses the armed hold above), one announcement
    with the frozen denominator, focus the parent row; Cancel / Escape →
    `focusClearFinishedTrigger(parentId)` (the originating kebab, D30).
- **Depends on:** B6.
- **Verify:**
  - `npx jest --config libs/frontend/canvas/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-board.component.spec.ts libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-board.tree.spec.ts libs/frontend/canvas/src/lib/orchestra-canvas.rail.spec.ts`
  - `npx tsc --noEmit --project libs/frontend/canvas/tsconfig.lib.json`
  - `npx tsc --noEmit --project libs/frontend/canvas/tsconfig.spec.json`
  - `npx eslint <changed files>`
  - Orchestrator after B7a: `npm run verify -- -t typecheck-templates -p ptah-extension-webview`.
  - Deferred: none new; the integrated step reruns every deferred suite.
- **Acceptance:** AC-4.7 (jump and external selection reveal via the request), AC-6.5,
  AC-7.1 - AC-7.8, AC-8.8 - AC-8.11 at the Orchestra level (bubbling: Right on a leaf, Left on a
  folded parent, inner controls, valid and silent boundary moves never wrap panes; outside Escape
  → visible selection, → roving row when the selection is hidden, → folded header when no row is
  visible), AC-9.3 - AC-9.10 (real-rail close: P/B/C, folded-only parent, delayed regroup,
  cancellation, composer focus kept, inactive pane, split, empty board), AC-10.6, AC-10.7
  (`railOrderMismatches`, zero `railShifts` after fold/reorder/streaming, nonzero controls for a
  wrong height and a same-length permutation), AC-11.4 (719/720), AC-12.2, AC-12.4, NFR-3.4 unit
  part; close hold (issue 5): an intervening Board render between arm and the `removeTile`
  resolution makes no `focusTile` call and `focusedId` never shows `tiles[0]` for the removed id;
  an AD14-held projection delays finalize until `compositionend`, then focus moves once;
  folded-only survivors → focus on the folded group toggle, nothing unfolds, no reveal message;
  null neighbour guarded (no `focusTile(null)`); cancel, rejection and workspace change release
  the hold with no focus change; AC-13.3 - AC-13.7 (real Rail and token double: the Board reads
  `clearFinishedView` exactly on open and at confirm, and calls `clearFinishedCheck` once before
  each dispatch; confirm text with the opening-view count and the current parent title; between
  open and confirm one candidate leaves eligibility and another child enters it → the frozen set
  is the confirm-time set and N is its size; the set is empty at confirm → "No finished
  sessions to close", no `closeFinishedChild` call; Escape and Cancel → `document.activeElement` is exactly the
  originating parent row's `.rail-actions-trigger`, no close, no `announce` call; sequential
  close where `closeIfSafe` skips one tab with 'unsent-input' → "…; 1 skipped: draft"; no
  per-tab dialog opens (§2.12a); while the FIRST child's `closeIfSafe` promise is pending, a
  SECOND frozen child turns live (status `streaming`) →
  skipped "no longer finished", or rebinds to a new SDK id → skipped "session changed", and is
  never closed; a child that becomes finished after the confirm is not added and N stays; a
  workspace switch during the loop → remaining candidates skipped "workspace changed"; closed
  plus already-gone only → bare "Closed k of N finished sessions"; orphan X with finished child
  Y (D33) → item, confirm, Y closed; focus on the parent row; roll-up, board count, `⑂ N` and
  chips update; no child left → AC-9.8), parity rows 7, 17-19, 40, 43, 49-51, 54-56, 59, 60, 63, 64, 70, 72.
- **Size:** L (2 source files, 3 specs; board spec edits are targeted).

### B7b — Cleanup (canvas)

- **Goal:** delete replaced grouping code and the interim keyboard alias; record the static
  check of parity row 22.
- **Write set:**
  - `RAIL/canvas-rail-grouping.util.ts` (delete `groupRailTiles`, `sameGroupMoveIds`, private `GROUPS`, `neighbouringVisibleId`; keep `railGroupFor`, `RailGroupKey`, `sortRailTiles`)
  - `RAIL/canvas-rail-grouping.util.spec.ts`
  - `RAIL/canvas-rail-keyboard.ts` (delete `focusRailSelectButton` alias, the optional `focusSelectButton` context field and the guarded fallbacks; make `focusRow` and `focusEscapeTarget` REQUIRED, §2.7.1; sequential revisit of a B4 file, declared in §6)
  - `RAIL/canvas-rail-keyboard.spec.ts`
- **Read set:** the four files; `ptah_lsp_references` on every deleted symbol (must be zero
  consumers after B6/B7a).
- **Contract:** none new.
- **Depends on:** B7a.
- **Verify:**
  - `npx jest --config libs/frontend/canvas/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-grouping.util.spec.ts libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-keyboard.spec.ts`
  - `npx tsc --noEmit --project libs/frontend/canvas/tsconfig.lib.json`
  - `npx tsc --noEmit --project libs/frontend/canvas/tsconfig.spec.json`
  - `npx eslint <changed files>`
  - `ptah_grep` for `dragstart|cdkDrag` in Card and Board: zero hits (parity row 22).
- **Acceptance:** zero references to deleted symbols; `focusRow` / `focusEscapeTarget` required
  with zero `tsc` errors in full output (Rail and Orchestra already pass them); parity rows 6, 16
  (kept util cases), 22.
- **Size:** S (2 source files, 2 specs).

### After the batches (orchestrator, not a lane)

- Integrated checks (§6 Order step 7), then push and PR CI.
- Electron visual review (before/after, `ptah-glass` and `ptah-glass-light`): 384/368/352 and
  56 px; board 719/720 with the pane controls; md 1200/1264 dock; dense callout at 352 px with
  the board-count prefix (D22 note b); selected orphan; orphan that is also a parent; long-title
  AC-11.6 comparison with identical inputs (child at 352 vs root at 272 today).
- FA-13 (AC-13.7): the parent row menu with `Clear finished (N)` and the confirm dialog, dark
  and light, comfortable and 56 px.
- Electron motion and geometry run (NFR-3.4, design `:418-419`): 20 tiles, 9 running, scroll
  and state updates; record `railShifts` and `railOrderMismatches` stay zero.
- Electron axe (NFR-1.9): use the single-theme axe runner of
  `apps/ptah-electron-e2e/src/support/axe.ts` after applying each product theme (`ptah-glass`,
  `ptah-glass-light`), not the helper's default pair (`axe.ts:47-52,141,258`). Five states:
  expanded parent, folded parent, folded group, dense callout, 56 px. Part of the visual review,
  not an e2e target run.

---

## 7. Test plan (per AC group)

| AC group | Spec file | Cases |
|---|---|---|
| FA-1 | `canvas-rail-tree.spec.ts`, `canvas-rail-parent-resolver.spec.ts` | level 1/2; level-3 chain flattened to topmost root; self link ignored; 2-cycle and 3-cycle → roots, outside edge into a member stays; complete order length = tile count for any folds; leaf root has no children |
| FA-2 resolver | `canvas-rail-parent-resolver.spec.ts` | each step (a)-(e) alone; precedence when several match; duplicate SDK id → first in stored order, not Recent order; draft/null/empty SDK id never matches or is matched; malformed origin (null ids) with and without a valid organization parent; only `parentSessionId` invalid → (c) skipped; foreign workspace parent (absent from facts) → orphan; **B vs C**: organization match B on board + confirmed successor C → B; remove B → C; reload (same facts) → same result; **A → B → C**: A and B absent, C lineage [B, A] → C; restart fixture → same; **failed B / retry B′ / reuse / restart**: B failed (lineage cleared by B1, no SDK id) + retry B′ bound → B′; later unrelated reuse of B (new SDK id, no lineage) → still B′; restart (restored facts) → B′; pending successor (unbound) → orphan until bound; **two distinct candidates**: the best candidate for an id is the child itself → the second distinct candidate wins; **equal-hop tie** → lowest stored order; null `fromSessionId` (tab-id alias only) → match; lineage cycle → ineligible, orphan; missing lineage → orphan |
| NFR-3 pure | `canvas-rail-tree.spec.ts` | 50 tiles (10 roots × 4 children + orphans + 2 handoff chains) built from maps: correct groups/order; `sameRailTree` true for a state-only update with the same tile refs, false for a regroup or a new tile ref |
| NFR-3 production (50 tiles) | `canvas-rail.tree.spec.ts` | real `CanvasRailFactsSource` with spies on `getWorkspaceTabs`, `findTabByIdAcrossWorkspaces` and the index `factsFor`; exactly 50 tiles incl. orphans and two chains: correct placement; one indexing pass (`getWorkspaceTabs` once) per change; `factsFor` ≤ 50 reads in total, no extra reads for lineage links (the needs index, summaries, finished counts and clear checks read the computed `facts` map through `factsOf`, §3); zero `findTabByIdAcrossWorkspaces` calls during facts/parents/tree/counts/needs index/summaries/clear-finished counts/totals; the fixture includes one session-only notification (no `tabId`) for an SDK id held by two duplicate tiles and one notification whose `tabId` is not tiled: the item is assigned to the first ordered tile of that SDK id only (roll-up and attention count on that tile, not on the duplicate), and both aggregations (summaries and clear-finished counts) make zero cross-partition calls; label reads ≤ 1 per orphan row; a state-only change re-indexes nothing |
| Identity (AC-2.6, AC-5.1, AC-12.3, NFR-3.3) | `canvas-rail.tree.spec.ts` | on the Rail's actual `tree` computed: state change needs → error inside Waiting keeps the same tree object, chips update, no FLIP restart; a root becoming an orphan / changing its missing parent keeps the tree object and updates the hint text and accessible name; then a regroup returns a new object |
| FA-3 | `canvas-rail-tree.spec.ts`, `canvas-rail.tree.spec.ts` | rank table; parent done + child running → Running, badges stay (AC-3.4); parent running + child needs → Waiting (AC-3.5); idle vs needs both in Waiting; header count includes folded children; group "● N" counts a child with 3 requests once |
| FA-4 | `canvas-rail.tree.spec.ts`, `compact-rail-relation.spec.ts`, `compact-rail-card.component.spec.ts` | default expanded; roll-up words and order, zero omitted; relation slot in both densities, expanded and folded; folded children stay mounted and emit state; parent mark ●N + text alternative; hidden child request not suppressed; passive update keeps a manual fold; group fold/unfold restores each parent fold; no height change (`railCardHeight`); `⑂ N` zero/some/all tiled, duplicate SDK children (N by identity, b by tile, k by set difference), off-board-only total kept after the last tiled child closes; stale organization after handoff (predecessor not counted twice); orphan X with its own board child: glyph, board summary, accessible name with "parent: …", both densities; 56 px every tile once with folds saved |
| Reveal (AC-4.7 - 4.9, NFR-1.8) | `canvas-rail-reveal.spec.ts`, `canvas-rail.tree.spec.ts`, `canvas.store.spec.ts`, `canvas-rail-board.tree.spec.ts` | request per explicit `focusTile`, also same id (new revision); `{ reveal: false }` makes none; Rail: same-id request twice reveals twice after a re-fold; child whose own status maps to another group opens the tree's actual group only; request for an inactive workspace ignored; passive regroup and close do not re-run the reveal; resize to 56 px and back with no request keeps folds; with a request at 56 px, widening reveals only that row; message count = 1 and exact text; no message when nothing opened |
| FA-5 | resolver spec, `canvas-rail-facts.source.spec.ts`, `canvas-rail.tree.spec.ts` | orphan cases: parent closed, other workspace, parent untiled (cap 20), handed off without confirmed successor; label fallbacks; successor tab named; hint in accessible name; parent reappears → nests without reload |
| FA-6 | `canvas-rail-tree.spec.ts`, board spec | Recent root by newest member, running = +∞, ties stored order; children own activity; Manual stored order; jump cycles complete order and wraps |
| FA-7 | `canvas-rail-tree.spec.ts`, `canvas-rail-board.tree.spec.ts`, card spec, `canvas-rail.tree.spec.ts` | AC-7.6 both examples (exact arrays); boundary items focusable with `aria-disabled` and group/parent reasons; Recent: no items, shortcut silent, board text when a request reaches it; invalid request text; success text "moved to position i of n"; after move: stored order after reload, keyboard row + DOM focus on the moved row, scrolled into view; failed save after a tree move announces only while visible |
| FA-8 | `canvas-rail-keyboard.spec.ts`, `canvas-rail.tree.spec.ts`, `canvas-rail.focus.spec.ts`, `orchestra-canvas.rail.spec.ts` | Up/Down across tree and group boundaries, clamp; Home/End rail-wide; Right/Left matrix (folded parent, expanded parent, child, leaf); Enter/Space select only; header ArrowDown entry; inner control never selects or folds; nested child control resolves to the child row; Alt+Shift on the row moves, on an inner control does nothing; **Tab walk** from the keyboard row: row → its kebab / attention actions → next group toggle → … → footer, across a folded group, an empty group, an open menu, a dot action, an OPEN denial editor (reason input, Send denial, Cancel only on the originating row, incl. a nested child), moving the roving stop away and back; **Shift+Tab** reverse at each step; Escape from an action → own row; **Orchestra bubbling**: no-op keys, inner controls, valid and silent boundary moves never wrap panes; outside Escape to the three destinations; outside-row ArrowLeft/Right wrap and all guards; 56 px Up/Down complete order and "select then actions"; expand/collapse keys emit one `announced` message |
| FA-9 | `canvas-rail.tree.spec.ts`, `canvas-rail.focus.spec.ts`, `canvas-rail-board.tree.spec.ts`, `canvas-board-focus.spec.ts`, `canvas-rail-focus-owner.spec.ts` | `aria-current` = pane selection only; select does not fold; **fold repair paths**: parent fold with keyboard child → parent gets row + focus; group fold with keyboard row inside while another group is open → focus stays on toggle, row moves to next visible (else previous); fold the last open group → zero tabbable rows, focus on toggle; Shift+Tab after each fold; pointer action on another row moves the roving stop; **remount**: focused row reparented (child → root of another tree) and regrouped keeps DOM focus on the same row, scrolled into view; focused action whose node is replaced falls back to its row; hidden target → parent row / group toggle by actual `groupOf`; header and outside focus untouched; **Rename** open with a draft, composition active and a pending submit survive a parent change and a status regroup, exactly one submission, a stale completion after close changes nothing; **tint**: row focus and action focus tint related rows both directions, child under a successor tinted, predecessor untinted, blur clears, reparent re-sets it once; **real-rail close** (no stub): direct P, surviving organization B and confirmed successor C: close P → B, reload → B, remove B → C; hidden next child skipped; parent P with folded child C → C; async cancel (nothing changes); regroup during the wait; workspace switch during the wait drops the request; pointer close from the composer keeps composer focus; inactive pane; split survivor stays selected; last tile → empty-board New session; group-toggle fallback |
| FA-10 | `canvas-rail-flip.spec.ts`, `canvas-rail.tree.spec.ts`, `canvas-rail-board.tree.spec.ts`, `canvas-rail-geometry.spec.ts` | layout key changes on nest/un-nest/fold/tree move, not on state-only update; block carry by group change with descendants suppressed; child promoted to root animates as a move, not a fade; simultaneous group + rank change plays one transition; nested fresh animation suppressed under a moving block; reduced motion: revealed instant, only new tiles fade 120 ms; interrupt a carried tree by folding; geometry: sample ignores hidden cards and subtracts workflow (20) and attention extras; a same-length permutation is skipped and counted; first baseline after a reset only from a matching frame; zero `railShifts` after fold, reorder, streaming; nonzero controls for a wrong height |
| FA-11 | `canvas-rail.component.spec.ts`, board specs, dock spec | `railWidthPx` + classes for collapsed/xl/lg/md/sm (384/368/352/56); **width 719 → collapsed, 720 → 352 px expanded**, 0 → no auto-collapse; small split with dock open not collapsed by the sm rule; manual preference returns after auto-collapse ends; 1119/1120, 1279/1280, 1759/1760 bands; dock md 1200 overlays, 1264 beside |
| 56 px (AC-4.12, AC-8.10, parity 52, 69) | `canvas-rail.tree.spec.ts`, card spec | list padding only when expanded; one focus ring per focused item (no ring on a focused parent's child dots); one resolved name per treeitem; no clipped action; complete order with folds saved |
| FA-12 | `canvas-rail.tree.spec.ts`, board spec | one row per tile, untiled tab is not a row; "N / 9 running" with duplicate SDK tiles, hidden-workspace turn, agent-only activity; chips count tiles one by one incl. folded children; Finished fold uses Finished placement (3 trees + Done child in Running → open); empty board, density, hint, footer unchanged |
| Lineage (AC-2.7 store side) | B1 specs | listed in B1 acceptance (pending adoption, first bind, same-id write, failed B, reset, restore, cap; `lineageOnSessionWrite` units; D32 lost file → unrelated bind → old children no longer adopted; pending successor through detach keeps lineage) |
| FA-13 clear finished | `canvas-rail-clear-finished.spec.ts`, card spec, `canvas-rail.tree.spec.ts`, `canvas-rail-board.tree.spec.ts`, `canvas-rail-board.component.spec.ts` (token double) | AC-13.7: item visibility (parent with 0 / some / all finished children, leaf, orphan without child tiles → absent, orphan X with finished child Y → present (D33), child row; all three densities); predicate: missing facts; positive done / stopped / handed-off (`done` + `loaded`); `sleeping` and `awaiting-background` EACH with messages and empty tasks → excluded; other states needs, error, running, background, idle; statuses streaming / resuming / switching / fresh / draft; needs-you; queued input; background work; close blocker (D36): a pending permission prompt or a stored draft with text, files or images → not a candidate, and a draft or prompt that appears after confirm → skipped "draft" / "permission request" with no `removeTile` call, an empty draft does not block; candidates and denominator frozen at confirm (a child leaving or entering eligibility between open and confirm is reflected; a change after confirm never adds a candidate; empty at confirm → "No finished sessions to close", no dispatch); rechecks (moved, session changed, no longer finished, gone → not-open, workspace changed); a SECOND child going live or rebinding while the FIRST per-tab dialog is open → skipped with its reason; per-tab confirmations kept; Board reads `clearFinishedView` on open and at confirm, and calls `clearFinishedCheck` once per dispatch; confirm title, message and labels; Escape / Cancel → focus exactly on the originating kebab, nothing closes, no announcement; texts "Closed 5 finished sessions", "Closed 1 finished session", "Closed 3 of 5 finished sessions; 2 skipped: draft, live turn" (reasons from fixture results), "Closed 4 of 5 finished sessions; 1 skipped: refused" (today's seam), bare "Closed 3 of 5 finished sessions" (closed + already gone only, never "0 skipped"), "No finished sessions to close"; focus on the parent row after the action; keyboard path row → Tab → kebab → item → Enter |
| NFR-1 axe | Electron visual review (not a spec) | `aria-required-children`, `aria-required-parent`, `nested-interactive` in both product themes via the single-theme runner, five states (§6 "After the batches") |
| NFR-2 | Electron visual review | dark/light before/after; contrast pairs of design §10 on the real build |

---

## 8. Risks

| # | Risk | Owner | Mitigation |
|---|---|---|---|
| A1 | The treeitem becomes the focus target, so card-level key handling and `.rc-select` focus paths (Card `:593-613`, `canvas-board-focus.ts:39`, Board `:897`, CompactRail `:511-529`, Orchestra `:203-216`) break silently | B4/B5/B6/B7a lanes | §2.6 / §2.7 list every path; `focusRailRow` is the single focus helper; B7b deletes the alias only after `ptah_lsp_references` shows zero consumers |
| A2 | Board specs stub the rail by selector, so the new query misses the stub or move/jump tests pass through a no-op guard | B7a lane | `CANVAS_RAIL_VIEW` token on every double; tree-dependent cases migrate to the real Rail; the no-Rail guard is not a test path |
| A3 | The interim state between B4 and B7a behaves wrongly (Card keys removed before the tree markup; Orchestra spec deferred) | Orchestrator | D24: sequential canvas lanes; each batch compiles (attribute selector, interim alias, optional parameters); deferred suites listed per batch and rerun in the integrated step; **no push before B7b + integrated checks** |
| A4 | Attention buttons and the denial editor become `tabindex -1` on non-roving rows, which changes today's Tab order | Orchestrator | Binding decision D17 and AC-8.7; `tabbable` covers every control; Tab-walk specs with an open editor (AC-8.12); pointer use unchanged |
| A5 | `aria-labelledby` points into a nested component; an id clash across mounted boards breaks names | B6 lane | Per-instance `railId` prefix; spec asserts each treeitem's name resolves to its own span in both widths |
| A6 | FLIP block plus card keys double-animate a moved tree; a promoted child fades in like a new tile | B4 lane | Nested suppression and insertion by previous tile id (§2.8); flip spec cases |
| A7 | Recent sort over tree members churns when a child streams | B3 lane | `running` = +∞ for the whole tree; ties on stored order; tree spec with two streaming trees |
| A8 | Relationship total double-counts after a handoff or with duplicate SDK tiles | B3/B5 lanes | `reassigned` set; identity-based N/K, tile-based b, set-difference k (§2.3); specs |
| A9 | `SessionOrganizationCache.organizationFor` may start a fetch per asked id | B5 lane | Same per-session pattern CompactSession uses today (`:530`); cache bound 64; only board-tile SDK ids are asked; tree mode stops the per-card legacy reads |
| A10 | Board count prefix does not fit at 352 px dense | Visual reviewer | D22 note (b): verify in Electron; the board count is `shrink-0`, roll-up words truncate |
| A11 | Close finalize runs on a stale Rail projection or races passive repair | B7a lane | Request armed BEFORE `removeTile`; Board first-tile fallback and passive writes suppressed for that removal; release on cancel / rejection / invalidation; finalize only when the rendered projection (`consumedTileIds`, AD14-held tree included, and `visibleIds`) excludes the id; null neighbour guarded; specs for an intervening render, a held projection and folded-only survivors; real-rail P/B/C spec |
| A12 | A remount loses focus or Rename input during regroup/reparent | B5/B6 lanes | Continuous focus-owner tracking + post-render restore; `CanvasRailRenameSessions` by tab id; composition hold (AD14); real Rail + Card focus spec |
| A13 | A successor tab is reused for an unrelated session and steals children | B1 lane | Lineage end condition (§2.1) on every reuse path; `lineageOnSessionWrite`; failed B / B′ / reuse / restart specs |
| A14 | A reveal effect re-runs on passive changes and undoes a manual fold | B6 lane | Request consumed once by revision; effect tracks only the request; folds/membership read untracked; passive regroup and resize specs |
| A15 | A confirmed successor whose session file is gone (`detachSessionAndMarkLoaded`, caller `message-sender.service.ts:1095`) binds a new conversation, or `attachSession` writes a different id, and the tab keeps adopting the old parent's children | B1 lane | Closed by D32: one `lineageOnSessionWrite` line in each of the two methods clears the lineage; first bind and same-id writes keep it; D32 regression spec in `tab-manager.handoff-adoption.spec.ts`; `message-sender.service.ts` untouched |
| A16 | Clear finished closes a child that became live, sleeping or rebound, or races the close synchronization | B5/B7a lanes | Strict predicate (facts + `done` + `loaded` + request/queue/work guards, §2.12); confirm-time identities and N frozen; per-dispatch recheck of workspace, parent membership, session id and eligibility through the Rail view; one tab at a time through the D29 seam; armed close hold per close; board specs with a second child going live or rebinding during the first per-tab dialog |

## Decisions

| # | Decision | Options | Evidence | Reversible |
|---|---|---|---|---|
| AD1 | The Rail owns the tree; the Board reads it through `viewChild(CANVAS_RAIL_VIEW)` and synchronizes a close with the Rail's next render | Board computes and passes the tree as an input / both compute | The Rail already owns grouping, folds and `visibleIds` (Rail `:530,576`); one projection avoids two visible orders; `CanvasStore.removeTile` drops the tile after an await (`canvas.store.ts:386-391`), so finalize waits for `consumedTileIds` | yes |
| AD2 | Lineage is a flat newest-first array `handoffFrom: TabHandoffLink[]`, capped at 8 | Nested `{…, from}` record (D14 wording) | Same information as D14's "predecessor's own handoffFrom"; flat array validates with one loop and walks without recursion (NFR-3.1) | yes |
| AD3 | On restore, > 8 links are truncated to 8; any invalid link drops the whole record | Drop when > 8 | AC-2.7 caps at 8 and drops older links; "malformed" is read as a shape error | yes |
| AD4 | Pure canvas files declare structural `RailHandoffLink` / `RailTabFacts`; only the facts source touches Angular services | Import chat-types types into the pure files | Keeps the pure files testable without TestBed; `TabHandoffLink` is assignable | yes |
| AD5 | Do not reuse `command-center-projection.source.ts:68-112` | Extract and share | It walks descendants with a fixed-point loop over all tabs (O(n²)) and has no stored-order tie-break; NFR-3.1 and AC-1.3 need a different algorithm | yes |
| AD6 | Explicit reveal = workspace-scoped `revealRequest {workspacePath, tabId, revision}` from `focusTile` (default); passive repair uses `{ reveal: false }` | Global `focusRevision` counter (rejected at Gate 2) / Board-only signal | External callers (`orchestra-canvas.component.ts:449,526,538,560,623`, `canvas-detail.service.ts:171`) are explicit selections; Board passive writes `:576,586,849,993,997` must not reveal (design `:283-286`) | yes |
| AD7 | The treeitem `li` is the focus and activation target in both widths; the 56 px `.rail-collapsed` button stays as a pointer target with `tabindex -1` | Keep the dot button as the roving target | Design §6 "the row is the activation target"; one key controller for both widths; Tab order row → kebab keeps parity row 69 | yes |
| AD8 | Treeitem name via `aria-labelledby` to a `hidden` span rendered by CompactRail (`railTreeItemName`) | Compute the name in the Rail | The name needs branch, task and callout data that only CompactSession/CompactRail compute (CompactRail `:490-493`); `hidden` referenced nodes still contribute to the name | yes |
| AD9 | Add `AttentionPermissionActionsComponent.tabbable` (default `true`) bound on every interactive control | DOM tabindex patch from the Card / `inert` | D17 requires `tabindex -1` off the roving row; the component has a reason input and form buttons (`:19-58`); `inert` would also block pointer use | yes |
| AD10 | Boundary menu copy follows design §11 (`Move up — first in group`) | Keep today's `Move up, first in group` | decisions.md D22 note (a): §11 strings win where they differ | yes |
| AD11 | Tree group lists use `data-rail-children`; `data-rail-group` stays on sections only | Reuse `data-rail-group` | Risk R7; FLIP header lookup `canvas-rail-flip.ts:134-139` | yes |
| AD12 | One pure `railNeighbourAfterRemoval` (next, previous, first new visible) for Rail lost-focus repair and Board close | Special case in Board `close`; edit `neighbouringVisibleId` | AC-9.3 applies to both paths; one function keeps them equal; the old util is deleted in B7b | yes |
| AD13 | An orphan root that is also a parent keeps the "↳" glyph (tooltip `Child of {label}`) and shows the board summary in the relation slot; the parent label is in the accessible name | Show both texts in the slot (adds width pressure) / drop one fact | AC-4.10 forbids new height; design §11 has separate parent and orphan name rows; the combined name keeps every fact | yes |
| AD14 | While a board tile's Rename field has an active IME composition, the Rail keeps the previous tree shape; the change applies on `compositionend` | Let the remount break the composition | A remount destroys the input element and its composition; the hold is short and only during composition; draft and submit survive by tab id in all cases | yes |
| AD15 | `rebindTabSession` keeps the lineage | Clear it on every new id | It rewinds or forks the same conversation in the same tab (`tab-manager.service.ts:2985-3010`); `attachSession` over a different id and `detachSessionAndMarkLoaded` clear it (D32); `applyResumingSession` and `rebindTabSession` are not edited | yes |
| AD16 | After a reveal the Rail moves DOM focus to the row only when focus was inside the rail or on `body`; otherwise it sets the keyboard row and scrolls | Always move DOM focus | Notification open and external `focusTile` must not steal composer focus (parity AC-9.8 composer case); design "focus and scroll" is met by the roving row + scroll | yes |
| AD18 | FA-13 "finished" = facts present AND rail state `done` AND status `loaded` AND no needs-you item, no queued input, no background work | Exclude only streaming / resuming / switching (round 1) / include `idle` | `railStateValue` gives `done` to any tab with messages (`compact-session-card.component.ts:692-708`); `sleeping` (session crons) and `awaiting-background` are idle agent states with pending work (`chat-types.ts:502-507`, `tab-manager.service.ts:1991-2003`) that `closeTab` treats as active (`:1505-1512`); `loaded` is the only idle terminal status | yes |
| AD19 | FA-13 runs in the Board (confirm, loop, announce, focus); the Card only shows the item and emits; the Rail counts, forwards and answers the view methods (`clearFinishedView`, `clearFinishedCheck`, `focusClearFinishedTrigger`) from one function | Run it in the Card / the Rail | The Board owns close synchronization and the live region (§6 B7a); the seam lives in one canvas file (D29) | yes |
| AD20 | One per-tile needs index (`buildRailNeedsIndex`) replaces Rail `matches` | Keep `matches` outside the budget (round 1) | `matches` calls `findTabByIdAcrossWorkspaces` per tile per session-only item (`canvas-rail.component.ts:433-439`) and feeds summaries and FA-13 counts; same assignment rules, one pass | yes |
| AD21 | FA-13 reads a fresh view at confirm and freezes ITS candidates and N (the opening view's count is dialog copy only); each dispatch rechecks against current Rail data and skips changed candidates with a reason; nothing is added after confirm | Freeze at dialog open (round 1); recompute per dispatch | AC-13.4 says the set is computed at confirm time; a set frozen at open can close a child that left eligibility while the dialog was open, and a per-dispatch recompute could add tabs the user did not confirm while a per-tab `closeTab` dialog is open | yes |
| AD17 | Every batch keeps its projects compiling (Card attribute selector, interim `focusRailSelectButton` alias, optional `focusSelectButton`, optional `focusRow` / `focusEscapeTarget` with guarded fallback through B7a, optional `expectedIds`), B7b makes the new callbacks required and deletes the interim pieces | Accept a broken interim and filter `tsc` | D24 and CLAUDE.md: no filtered `tsc`; deferred suites only where a consumer test must change in a later batch | yes |

## Open questions

None. The D28 + D32 routing (parent, binding) settles the B1 scope: B1 edits in `chat-state`
exactly `tab-manager.service.ts` `adoptHandoffTab`, `buildHandoffTab`, `markSessionStartFailed`
(lineage clear only), `resetTabToFresh` (lineage clear only), `detachSessionAndMarkLoaded` and
`attachSession` (one lineage-clear line each); `tab-persistence.ts` `sanitizeRestoredTab`; the
new `tab-handoff-lineage.ts` (+ spec); the specs `tab-manager.handoff-adoption.spec.ts`,
`tab-restore-sanitize.spec.ts`, `tab-manager.persistence.spec.ts`; plus `chat-types.ts`. No
lineage reuse path stays open. D33 settles the orphan-parent rule for FA-13. Nothing is removed,
no backend/RPC/shared change is needed, and every behaviour change (720 px threshold,
roving-only inner controls, boundary copy, composition hold, reveal focus rule, FA-13 predicate
and frozen candidates) is decided in D16, D17, D22, D25-D33 or the AD rows above and is
reversible.
