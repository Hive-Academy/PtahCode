# Rail design spec (P1c, TASK_2026_2403_92eb)

Scope: the Command Center right rail: selected-node header, Live / Work / Stats / Display tabs,
node detail, work list, rail display. Fixes trial item #8 (a selected worker shows the
orchestrator's chat). Built in PR 2. Electron first.

Inputs: `context.md` (P1c bullet, trial table), `rail-parity-inventory.md` (every capability
below maps to a row there), current components in `libs/frontend/command-center/src/lib/components/`.
Prototype: `rail-prototype/index.html`, screenshots in `rail-prototype/screenshots/`.

Design system applied: the existing Ptah tokens. No new colour, radius or type value is
introduced.

| Token source | Values used here |
|---|---|
| `libs/frontend/ui/src/lib/tokens/ptah-tokens.css` | `--ptah-space-1` 4 px, `-2` 8 px, `-3` 12 px, `-4` 16 px, `-6` 24 px; type roles section-title 1rem/1.5rem 600, group-title 0.875rem/1.25rem 600, body 0.875rem/1.25rem 400, label 0.75rem/1rem 500, hint 0.75rem/1rem 400, caption 0.6875rem/1rem 500, code 0.8125rem/1.25rem; `--ptah-radius-surface`, `--ptah-radius-chip`, `--ptah-radius-pill` |
| daisyUI themes in `apps/ptah-extension-webview/tailwind.config.js` | dark `ptah-glass`, light `anubis-light`: `base-100/200/300`, `base-content`, `base-content-muted`, `state-run/done/need/err/idle` (Tailwind `text-state-*`, see `command-state-icon.ts`) |
| `--glass-radius-inner` 14 px (`styles.css` glass block) | card radius |

## 1. Layout architecture

```
┌ aside.rail (flex column, overflow hidden) ───────────────┐
│ resize handle (absolute, left edge)                      │
│ ┌ header.rail-header  FIXED  block-size 7rem (112 px) ─┐ │
│ │ row1 16px  kind label ............ Updated 4s ago    │ │
│ │ row2 24px  Node label (truncate) ....... ◌ Running   │ │
│ │ row3 16px  Provider  ◆ Anthropic │ Elapsed 2m 45s    │ │
│ │ row4 16px  Task  Compare Grok, Kimi and Codex on…    │ │
│ └──────────────────────────────────────────────────────┘ │
│ ┌ nav.rail-tabs  STICKY  block-size 2.5rem (40 px) ────┐ │
│ │ [ Live ] [ Work ] [ Stats ] [ Display 2 ]            │ │
│ └────────────────────── 1px divider ───────────────────┘ │
│ ┌ div.rail-scroll  THE ONLY SCROLL REGION  flex:1 ─────┐ │
│ │ .rail-notices (write failure, pending input card)    │ │
│ │   bounded: max-block-size 45%, own scroller, shrink 0│ │
│ │ active tab panel                                     │ │
│ └──────────────────────────────────────────────────────┘ │
└──────────────────────────────────────────────────────────┘
```

Rules:

- **Fixed header.** `block-size: 7rem` (padding `--ptah-space-3` 12 px top/bottom; rows 16 + 24 +
  16 + 16 px; row gaps 4, 8, 4 px = 112 px). The height does not depend on node kind, state or
  data. Every field row renders for every node; a field with no value shows a muted `—` with
  `<span class="sr-only">not available</span>`. The header never scrolls and never wraps: each
  value is one line, `text-overflow: ellipsis`, full text in `title` and in the accessible name.
  The header is flat: no border, no tile background, separated from the tabs by the tab bar's
  bottom divider only.
- **Sticky tab bar.** Directly under the header, `block-size: 2.5rem`, padding-inline 12 px,
  1 px bottom divider `base-300`. It is outside the scroll region, so nothing scrolls under it
  and nothing can overlap it.
- **One scroll region.** `.rail-scroll` is the only element with `overflow-y: auto` for Work,
  Stats and Display. For Live, `.rail-scroll` gets the class `live` and is
  `display: flex; flex-direction: column; overflow: hidden`, and exactly one Live scroller fills
  the remaining height (`flex: 1 1 auto; min-height: 0`):
  - `tab` binding: `SessionEmbedComponent`'s own transcript scroller (unchanged).
  - `subagent` binding: `ptah-subagent-lane`'s `#laneBody` (`min-h-0 flex-1 overflow-y-auto` in
    both presentations, `subagent-lane.component.ts:121-125`).
  - `lane` binding: `ptah-agent-card` in `presentation="flat"` has no scroller of its own
    (`agent-card.component.ts:63-67,131`; `cli-agent-output.component.ts:96-97` scroll only in
    `card`). `command-live-panel` therefore wraps it in `div.lane-scroll`
    (`display: flex; flex-direction: column; flex: 1 1 auto; min-height: 0; overflow-y: auto;
    overscroll-behavior: contain`). `CliAgentOutputComponent` already finds its scroller with
    `findScrollingAncestor` in flat mode and pins to the bottom while the user is within 48 px of
    it (`cli-agent-output.component.ts:286-297`), so the wrapper must carry `overflow-y: auto`
    when the card mounts. No `@ptah-extension/chat` change is needed for the lane.
  - `none` binding: the empty state + Brief card sit in `.rail-scroll`, which is then a normal
    scroller (no `live` class), because there is no transcript.
  `overscroll-behavior: contain` on whichever element scrolls.
- **Notices.** The session-pointer write failure and the pending input card sit in
  `div.rail-notices`, the first child of `.rail-scroll`, on every tab. They never enter the fixed
  header, so the header height stays constant.
  - `.rail-notices`: `flex: 0 0 auto; max-block-size: 45%; overflow-y: auto;
    overscroll-behavior: contain; display: flex; flex-direction: column; gap: 8px`
    (`--ptah-space-2`). It renders only when a notice exists (no empty box).
  - This replaces today's `.rail-head { max-height: 60%; overflow-y: auto }`
    (`command-center-page.component.css:13`), which exists so a tall question or approval scrolls
    on its own without starving the transcript. 45% (not 60%) because the fixed header and tab bar
    now sit outside the region: 45% of the region leaves the Live scroller at least 55% of it.
  - The Live scroller keeps `min-block-size: 8rem` (128 px, about six transcript lines) so a long
    multi-choice card can never crush it to 0. When the rail is too short for both (region below
    about 15 rem), the notice slot shrinks first, then `.rail-scroll.live` falls back to
    `overflow-y: auto` so nothing is clipped: the pending card's action buttons stay reachable.
  - Nested-scroll exception (the only one): while a pending card is open on Live, the notice slot
    and the Live scroller are siblings, each with its own scrollbar. They are stacked, not nested
    inside each other, and each has `overscroll-behavior: contain`. On Work, Stats and Display the
    notice slot is bounded the same way inside the scrolling `.rail-scroll`.
  - `jumpToPendingCard` / `scrollToNewPendingCard` scroll `.rail-notices` (and `.rail-scroll` to
    its top on non-Live tabs) so a new card is visible.
- **Spacing scale** (only these values): 4 px (`space-1`, label-to-value, icon-to-text),
  8 px (`space-2`, between rows in a list, inside cards), 12 px (`space-3`, rail inline padding,
  card padding, header padding), 16 px (`space-4`, between groups in a panel), 24 px (`space-6`,
  empty-state block padding). Rail inline padding is 12 px everywhere (header, tabs, panels).
- **Type scale in the rail** (only these roles): section-title 1rem/1.5rem 600 for the node label;
  group-title 0.875rem/1.25rem 600 for panel group headings ("This node", "Delegated work");
  body 0.875rem/1.25rem for transcript prose and empty-state sentences; label 0.75rem/1rem 500 for
  field labels and tab labels; caption 0.6875rem/1rem 500 for meta (updated, provider sub-line,
  counts). Numbers use `font-variant-numeric: tabular-nums` in the body face, not monospace.
  No uppercase tracked eyebrows anywhere in the rail.
- **Density rules.**
  - Max nesting depth: one bordered container. A card inside the rail may have a border; nothing
    inside that card may. The rail itself (`aside`) is the frame and does not count, but panels
    must not add a second frame around a list (the Work list loses both of its current frames).
  - Transcript in the rail: rendered with the rail density. In the Live tab, nested bordered
    boxes inside a message (tool cards inside agent bubbles, markdown tables inside cards) drop
    their border and background past depth 1 and use a 2 px `base-300` left rule instead.
    Implemented through the existing `session-embed-chrome.token` (`@ptah-extension/chat`) by
    adding a `rail` chrome variant, not by CSS piercing. `'rail'` is a superset of `'bare'`;
    §7 names the components that read it.
  - Long content: an assistant message taller than 16 lines (20 rem) is clamped with a fade and a
    "Show more" text button; tool output in the rail starts collapsed. Expanding is per message
    and survives tab switches (the embed stays mounted).
  - Rows: list rows are two lines max (label line, meta line). Truncate, never wrap.
  - Radii: cards `--glass-radius-inner` (14 px); chips `--ptah-radius-chip`; tabs
    `--ptah-radius-pill` (unchanged).
- **Widths.** Rail widths stay as today: 300 / 360 / 440 / 540 px by container query
  (`command-center-page.component.css:2-5,32`). At every width row 3 keeps two equal columns
  and each value truncates; the header height never changes with width.
- **Stacked layout (`@container (max-width: 720px)`, `command-center-page.component.css:33`).**
  The rail stacks under the stage at full width, `.rail` is `overflow: visible` and has no
  height from the grid, so `flex: 1; min-height: 0` alone would collapse or grow without bound.
  The rules port today's bounded heights to the new structure:
  - `.rail-header` and `.rail-tabs`: unchanged (7 rem and 2.5 rem, `flex: none`).
  - `.rail-scroll`: `flex: none; max-block-size: 32rem` (today's `.rail-panel` cap), still
    `overflow-y: auto` for Work, Stats and Display.
  - `.rail-scroll.live`: `flex: none; block-size: 28rem` (today's `.rail-panel.live-panel`
    height), `overflow: hidden`, the Live scroller filling it as above. With a pending card open,
    `.rail-notices` keeps `max-block-size: 45%` of the 28 rem and the transcript keeps its
    8 rem minimum.
  - Work list: no own scroller (it already loses `.work-list-region`); it scrolls inside the
    32 rem `.rail-scroll`.
  - The `.pending-cue` button outside the rail (`command-center-page.component.html:76-84`) stays
    as is: it jumps to the pending card in `.rail-notices`.

## 2. Header field contract

| Row | Left | Right | Orchestrator (root) | Child session | Subagent (SDK) | CLI lane |
|---|---|---|---|---|---|---|
| 1 (caption, muted) | Kind label | `Updated <relative>` | "Orchestrator" | "Child session" | "Subagent" | "CLI lane" |
| 2 | Node label (section-title, truncate) | State: icon + word in `stateColor` | `node.label` | same | same | same |
| 3 (label + value) | `Provider` mark + name | `Elapsed` | provider of root tab | `providerId` | "Anthropic" | CLI provider |
| 4 (label + value) | `Task` (root: `Work`) one line | none | "N delegated, M running": N = `delegatedNodes().length`, M = `stageCounts().running` | first line of `node.task`, else `—` | first line of `node.task`, else `—` | first line of `node.task`, else `—` |

- Row 4 reads `node.task` for every non-root kind. For subagents the projection already maps
  `agent.taskDescription ?? agent.description` into it (`command-center-projection.source.ts:146`),
  so the header never reads the `SubagentRecord` directly.
- Root row 4: `stageCounts()` (`command-center-page.component.ts:155-164`) stays `{ running,
  waiting }`; the total comes from a new computed `delegatedNodes = projection().nodes.filter(n =>
  n.kind !== 'root')`, which `stageCounts()` then iterates (one walk, no duplicate filter). The
  separator is a comma, not a middle dot. With 0 delegated the value is "None delegated".

- Elapsed: running/starting -> live `formatDuration(now - startedAt)`; terminal -> `Ran <duration>`
  (`updatedAt - startedAt`); no `startedAt` -> `—`.
- State words are sentence case: Running, Starting, Waiting for input, Queued, Completed,
  Failed, Cancelled, Idle, Unknown.
- Empty header (no projection yet): row 2 shows "No agent selected" in muted body; rows 1, 3, 4
  show `—`. Same height.

## 3. Selection contract (fix for trial #8)

Selection has one entry point, `CommandCenterStore.select(id)`, and one read,
`page.store.selectedId()`. The page derives one binding from it. Today `liveTarget`
(`command-center-page.component.ts:220-250`) walks up to the nearest `child` node and otherwise
falls back to the **root tab**: an SDK subagent ("Explore") or CLI lane therefore streams the
orchestrator's transcript. That fallback is removed.

New computed in `CommandCenterPageComponent` (replaces `liveTarget`):

```ts
type CommandRailBinding =
  | { kind: 'tab'; nodeId: string; tabId: string }                     // root or open child tab
  | { kind: 'subagent'; nodeId: string; record: SubagentRecord }       // sdk:<parentSession>:<agentId>
  | { kind: 'lane'; nodeId: string; agent: MonitoredAgent }            // cli:<agentId>
  | { kind: 'none'; nodeId: string | null; reason: 'no-session' | 'not-started' | 'ended'; summary: string | null };

railBinding = computed<CommandRailBinding>(...)
```

Resolution by `selectedNode()` (selected id, else root):

| Node | Binding | Live tab shows | Stats tab | Display tab |
|---|---|---|---|---|
| `root`, tab open | `tab` (root tab id) | `SessionEmbedComponent` of the root tab | root `sessionStats` via `ptah-session-stats-summary` | root dock cards |
| `root`, no session | `none` / `no-session` | "Start a command to see live agent output." | "Stats appear after the first turn." | empty |
| `child`, tab open | `tab` (child tab id) | that child's embed | child `sessionStats` + "This node" grid | child dock cards |
| `child`, no open tab | `none` / `ended` + `task` | "No transcript in this window" + Brief card | `childStats()` grid if any, else "No session data for this agent." | empty |
| `agent` + `agentKind:'sdk'` | `subagent`, record from `AgentMonitorStore.subagents()` matched on `record.parentSessionId === node.parentSessionId && (record.agentId ?? record.parentToolUseId) === node.agentId` (fields added to `CommandWorkNode`, see below) | `ptah-subagent-lane` `[record]` `presentation="flat"` `[showStats]="false"` `[readOnly]="true"` `[sessionId]="record.parentSessionId"` | "This node": tokens (`totalTokens`), tool uses (`toolUses`), duration (`durationMs`), last tool (`lastToolName`) from the record (`subagentLaneStats` adapter) | worker empty state (see §4 Display) |
| `agent` + `agentKind:'sdk'`, no record | `none` / `not-started` + `task` | "Explore has no conversation yet." + Brief card | "No session data for this agent." | worker empty state |
| `agent` + `agentKind:'cli'` | `lane`, agent from `AgentMonitorStore.agents()` where `agent.agentId === node.agentId` | `div.lane-scroll` (§1) wrapping `ptah-agent-card` `[agent]` `presentation="flat"` `[showStats]="false"` (flat already hides continue-input and permission cards, `agent-card.component.ts:147-200`) | lane stats from the record | worker empty state |
| `agent` + `agentKind:'cli'`, no record | `none` / `not-started` | "This lane has no output yet." + Brief | as above | worker empty state |

Worker lookup keys. Matching by parsing `node.id` (`sdk:${parentSessionId}:${agentId}`,
`work-projection.ts:190`) is brittle when an id contains `:`. `CommandWorkNode`
(`command-center.store.ts:26-38`) gains two optional fields, set only for `kind: 'agent'`:

```ts
readonly agentId?: string;          // sdk: agent.agentId ?? agent.parentToolUseId; cli: agent.agentId
readonly parentSessionId?: string;  // sdk only: agent.parentSessionId
```

They are filled where the projection already has them (`work-projection.ts:187-202`,
`command-center-projection.source.ts:135-149`). `node.id` keeps its current format, so selection
ids, canvas keys and persisted selection are unchanged.

Worker Live views are read-only, like the root embed (`[readOnly]="true"`,
`command-live-panel.component.ts:82`). `ptah-agent-card` already hides its continue input and
permission cards in `flat`. `ptah-subagent-lane` renders `ptah-subagent-lane-composer`
(steer / follow-up, voice, Stop, Send to background; `subagent-lane.component.ts:207-216`)
unconditionally, so it gains `readOnly = input(false)`; when `true` the composer is not rendered
and `#laneBody` takes the freed height. Reason: the Command Center dock below the stage is the one
composer and voice entry on this page; a second composer and mic in a 300-540 px rail duplicate
controls and change the scroll height. No capability is lost: the rail never showed a subagent
composer, and steering stays available in the chat view's subagent lane.

Invariants:

1. The Live tab never renders a transcript whose owner differs from the selected node. A worker
   with nothing to show gets an explicit empty state, never a parent's transcript.
2. The root `SessionEmbedComponent` stays mounted (hidden, `contentVisible=false`) while another
   node is bound, so its scroll position survives. Worker views mount on demand and are keyed by
   `nodeId` (`@for (id of [nodeId]; track id)`). Decided: surface sync is intentionally deferred
   while the root is hidden. `contentVisible=false` freezes `ChatTranscriptComponent`'s gated
   view model (`transcript-display-feed.ts:33`), so `ptah-ui display` blocks the orchestrator
   streams while a worker is bound reach `DisplayDockState` when the root is shown again (the
   frozen view model catches up on re-selection). Artifacts are unaffected: `ArtifactStore`
   receives them from the backend regardless of visibility. Keeping the root visible-but-hidden
   to sync live would render a full second transcript off screen; that cost is not worth a badge
   the user cannot act on while a worker is selected (a worker's Display tab is always the worker
   empty state, settled question (a)).
3. The header, Live, Stats and Display are scoped to the bound node. Work is the whole session
   (it lists every delegated node and highlights the selected one).
4. Two dock ids, not one:
   - `railDockTabId = binding.kind === 'tab' ? binding.tabId : null`: what the Display tab lists
     and what the Display badge counts.
   - `windowDockTabId`: the last non-null `railDockTabId` (a `linkedSignal` that ignores `null`),
     initially the root tab id. `displayWindow.bindSource({ tabId: windowDockTabId })` and the
     `isUserDisplayOpen` effect read it, so selecting a worker never unbinds or blanks a detached
     Display window that shows the orchestrator's displays.
5. Unseen counts are kept per tab id. `wireDisplayDock` replaces the single
   `seenDisplays = { tabId, total }` (`command-center-page.component.ts:462-476`) with
   `seenDisplays: Map<tabId, total>` and `unseenDisplays: Map<tabId, number>`. Changing
   `railDockTabId` never resets a count; a tab's count resets to 0 only when the Display tab is
   active for that tab id. The badge shows `unseenDisplays.get(railDockTabId) ?? 0`, so it is
   hidden while a worker is bound and the orchestrator's count is back (plus anything the deferred
   sync adds) when the orchestrator is selected again. Closed tabs drop their map entries in the
   existing `forgetTab` effect.
6. No auto-open on Electron (remove-proposed, see Open questions 1). Today switching to the
   Display tab calls `dock.open(tabId)` (`command-center-page.component.ts:456-461`), which
   requests and focuses the detached window. On Electron that effect is removed: the user browses
   the card index first and opens the window from a card or "Open Display window". Non-Electron
   hosts keep the effect, because there `dock.open` only opens the inline panel the tab shows.
   The `isUserDisplayOpen` effect (a user open in the Live transcript switches to the Display tab)
   stays on every host.
7. Selecting a node keeps the active tab.
8. The empty-state Brief card offers one secondary action, "Show orchestrator", which calls
   `store.select(rootId)`. It is a ghost button; the rail has no primary action in this state.

Signals involved: `CommandCenterStore.selectedId`, `CommandCenterStore.select`,
`page.projection()` (from `command-center-projection.source.ts`), `selectedNode`,
`railBinding` (new), `railDockTabId` (new), `windowDockTabId` (new), `liveTab` (re-pointed at
`railDockTabId`), `delegatedNodes` (new), `childStats`, `stageCounts`,
`AgentMonitorStore.subagents()`, `AgentMonitorStore.agents()`, `TabManagerService.tabs()`.

Tests the deferred sync and the counts need (page spec): select a worker, publish an orchestrator
display, reselect the orchestrator -> the card appears and the badge shows 1; round-trip
orchestrator -> worker -> orchestrator with 2 unseen -> badge still 2; detached window stays bound
to the root tab while a worker is selected; Electron Display tab switch does not call
`dock.open`.

## 4. Tabs

### Live

Purpose: what the selected node is saying and doing now.
Hierarchy: notices -> transcript (fills) . For non-tab bindings: Brief card -> empty sentence.

```
 Live │ Work │ Stats │ Display 2
───────────────────────────────────
 You  Compare Grok and Kimi on the
      routing benchmark.
 Ptah Starting two investigators.
   ▏ Task  Explore · running         ← depth-1 rule, no nested box
   ▏ Task  Explore · running
 Ptah Both are running. I'll report
      when the first one finishes.
      [Show more]
```

States: populated (embed); loading (`SessionEmbedComponent` own skeleton); no session
("Start a command to see live agent output."); worker with no conversation:

```
┌ Brief ──────────────────────────┐   one bordered card, 12 px padding
│ Task                            │
│ Compare Grok, Kimi and Codex on │   body, 3-line clamp + Show more
│ the routing benchmark.          │
└─────────────────────────────────┘
 Explore has no conversation yet.     body, muted, centered block 24 px pad
 It appears here when the agent
 sends its first message.
 [ Show orchestrator ]                ghost button
```

Error: the transcript component's own error row; the rail adds none.

### Work

Purpose: every delegated node of the session, to pick one.
Hierarchy: group heading "Delegated work" + count chip -> flat list -> off-canvas footer.

```
 Delegated work  3
 ▌◆ Explore                   ◌      ← selected: 2 px base-content bar
 ▌  Anthropic · Running · 4s ago
  ◆ Explore                   ✓
    Anthropic · Completed · 1m ago
    ⑂ Release review          ◌      ← child: branch icon, indent 12 px
      OpenAI · Running · 12s ago
 Off canvas: 2 completed
```

Row: 2 lines, min-height 44 px, padding 8 px 12 px, indent 12 px per depth (cap 3). Line 1:
provider mark (sm), label (label role, 600, truncate), state icon right. Line 2: caption, muted:
provider · state · updated. Selected: 2 px `base-content` inline-start bar, `--hover` tint,
`aria-current="true"`. Hover: `--hover` tint. No per-row border.
States: empty -> "No delegated work yet. Try “Ptah, review the release plan” or “run a Crucible
on this change.”"; loading -> none (projection is synchronous); error -> not applicable.

### Stats

Purpose: numbers for the bound node, then the session.
Hierarchy: "This node" group (2-column grid of label/value pairs, no card) -> "This session"
group (`ptah-session-stats-summary`, unchanged) only for `tab` bindings.

```
 This node
 Messages      14     Tokens   ~48.2k
 Cost       ~$0.21    Active       1
 This session
 [ptah-session-stats-summary]
```

Grid: two columns, `gap 8px 16px`, label = label role muted, value = body 600 tabular.
Provisional values keep the `~` prefix and the sr-only "estimated". Missing values are omitted
from the grid (it reflows within the panel, which is below the fixed header so nothing shifts
above it).
States: empty ("Stats appear after the first turn."), missing ("No session data for this agent.").

### Display

Purpose: an index of what the bound tab has displayed; open any item in the Display window.
Only `tab` bindings (root, open child tab) have a list: surfaces, artifacts and files carry no
agent or source identity (`DisplaySurface`, `ArtifactRecord`, `DisplayFileItem`; settled
question (a)), so a selected worker (SDK subagent or CLI lane) always gets the worker empty state.
Hierarchy: status/error row -> card list -> "Open Display window" button.

```
 2 new since you last looked           caption, muted
┌──────────────────────────────────┐
│ ▦ Routing benchmark comp…   New  │   card: 12 px pad, 8 px gap, 14 px radius
│   Display                        │   caption meta: kind only
└──────────────────────────────────┘
          8 px
┌──────────────────────────────────┐
│ ◳ Cost report                    │
│   Artifact, 3m ago               │   artifacts add relative createdAt
└──────────────────────────────────┘
┌──────────────────────────────────┐
│ ◰ routing-notes.md               │
│   Markdown file                  │
└──────────────────────────────────┘
 [ Open Display window ]               the tab's only primary-tone button
```

- One card per surface (dock `surfaces`), artifact (`ArtifactStore.panelArtifacts`) and file
  (dock `files`). Card: icon by kind, title (label role 600, one line), meta line (caption),
  a "New" chip (`ptahBadge`) on unseen items. 8 px between cards, 12 px padding, 1 px `base-300`
  border, `--glass-radius-inner`. Nothing nested inside a card. No source or agent segment.
- Title (line 1, truncate, full text in `title`): surface `surface.title ?? 'Display'` (the same
  fallback as `display-panel.component.ts:364`); artifact `artifact.title`; file `file.title`.
- Meta (line 2): the kind label in sentence case. Surface: `Display` (a `DisplaySurface` holds
  a component tree, `content: SurfaceContent`, with no single kind field, `display-surfaces.ts:38-66`;
  the icon is the generic display icon). Artifact: `Artifact, <relativeTime(Date.parse(
  artifact.createdAt), now)>` via `command-relative-time.ts` (an unparsable `createdAt` shows
  `Artifact` alone). File, by `DisplayFileKind` (`display-file-item.ts:1-5`): `markdown-file` ->
  "Markdown file", `image-file` -> "Image", `pdf-file` -> "PDF", `html-file` -> "HTML file", any
  other -> "File"; the icon follows the same mapping. Surfaces and files show no time: they carry
  none, and the rail does not stamp one.
- Order (stable, no fabricated timestamps): three groups in a fixed order, each group in its own
  native order, newest first inside the group.
  1. Surfaces, by `updatedSeq` descending, ties by `createdSeq` descending
     (`display-surfaces.ts:52-54`). A surface updated in place moves to the top of its group.
  2. Artifacts, by `Date.parse(createdAt)` descending, ties (and unparsable dates, which sort
     last) by `revision` descending, then `id`.
  3. Files, reverse insertion order of dock `files` (last added first).
  Groups are not interleaved, because sequence numbers and wall-clock times are not comparable.
  The order is a pure function of the three lists, so cards never reorder on tab switch, theme
  change or re-render; only a publish or update moves a card. Groups have no headings (the meta
  line names the kind).
- Activating a card (button, whole card) selects the item in the dock (`dock.select(tabId,
  selection)`) and opens/focuses the Display window (`dock.open(tabId)` /
  `DisplayWindowSync.focus()`). This and "Open Display window" are the only paths that open the
  window on Electron (§3 invariant 6). The selected item has the same 2 px bar as the Work list.
- Electron shows the card list. Non-Electron hosts keep the inline `ptah-display-panel` below
  the list (unchanged behaviour).
- States: empty "Nothing displayed yet. Tables, charts and files the agent shows appear here.";
  detached status "The Display window is open." (cards stay); window/store/link errors as a
  `role="alert"` row at the top; worker empty state "This agent has not shown anything. Displays
  from the orchestrator are under the Orchestrator." + "Show orchestrator" ghost button.

## 5. Status indicator placement

- The header row 2 state (icon + word) is the rail's only status indicator. The Live panel's
  "Streaming" line (`command-live-panel.component.ts:54-69`) is removed from the panel; its
  states map to the header words (Streaming -> Running).
- Running motion: the `LoaderCircle` icon spins (1 s linear); off under reduced motion, where the
  icon is static and the word carries the meaning.
- The header has a fixed height and the tab bar sits outside the scroll region, so no status
  text can overlap tabs or content at any width.

## 6. Accessibility

- Contrast criterion: WCAG 2.2 AA, 4.5:1 for text (the project states none for this surface;
  the dock spec in this task uses the same). Measured (sRGB hex from the theme files):

| Pair | Dark (`ptah-glass`) | Light (`anubis-light`) |
|---|---|---|
| base-content on base-200 (rail bg) | 14.05 | 14.21 |
| base-content-muted on base-200 | 11.70 | 5.39 |
| base-content-muted on base-300 (selected/hover tint worst case) | 10.13 | 5.01 |
| state-run on base-200 | 8.22 | 5.42 |
| state-done on base-200 | 9.49 | 5.09 |
| state-need on base-200 | 8.74 | 5.21 |
| state-err on base-200 | 7.54 | 5.47 |
| state-done on base-300 (worst state pair) | 8.21 | 4.74 |
| base-300 border on base-200 | 1.16 | 1.08 |
| selected tab border `secondary` on base-200 (non-text, 3:1) | 10.85 (`#efd48c`) | 3.67 (`oklch(58% 0.132 75)` ≈ `#a76c00`) |
| "Open Display window": `primary-content` on `primary` (`--ptah-btn-primary-bg`) | 9.88 (`#1b1403` on `#e4b94a`) | 6.81 (`oklch(36% 0.078 188.216)` ≈ `#004a45` on `oklch(85% 0.138 181.071)` ≈ `#44ebd3`) |

  The selected tab keeps today's `border-color: oklch(var(--s))` (`command-rail-tabs.component.ts:46`);
  it passes WCAG 1.4.11 (3:1) in both themes and is backed by `aria-selected` and the weight
  change, so it is not the only cue. Light-theme oklch values were converted to sRGB with the
  OKLab matrices; dark values are hex in `tailwind.config.js`.

  All text pairs pass 4.5:1. The `base-300` border is decorative and fails 3:1, so no state may
  depend on it: the selected row and selected card use the 2 px `base-content` bar
  (14.05 / 14.21) plus `aria-current`; focus uses the existing 2 px `base-content` outline.
- Tabs: unchanged WAI-ARIA tablist (`command-rail-tabs.component.ts`): roving tabindex,
  arrow/Home/End, `aria-controls` only for mounted panels (`command-rail-tabs.component.ts:116-118`).
  Each panel is `role="tabpanel"`, `aria-labelledby` its tab, `tabindex="0"` only when the panel
  has no focusable content. This is a change: today every panel has an unconditional
  `tabindex="0"` (`command-center-page.component.html:239,261,291,327`). Live with a transcript,
  Work with rows and Display with cards drop it (their first control or the transcript scroller is
  the tab stop); empty states and the Stats grid keep it. §7 lists the spec updates.
- Header: `<header aria-label="Selected work">` (today's name, kept: the selected node can be
  the Orchestrator or a Child session, not only an agent) with a `<dl>`; the label is an `h2`. The kind
  label and state are part of the `h2` accessible description (`aria-describedby`).
- Focus: selecting a node from the canvas does not move focus into the rail. Switching tabs
  keeps focus on the tab. "Show orchestrator" moves focus to the Live tab after rebinding.
- aria-live policy: the rail adds no new live region. Existing ones stay: the page caption
  announcer and the Work list's polite state announcer. The header state is not live (the Work
  announcer already reports state changes). Display "New" counts are in the tab's accessible
  name only.
- Reduced motion: no spin, no panel fade, no embed swap fade (existing `reduced` classes and
  `prefers-reduced-motion`).
- Forced colors: the selection bar uses `CanvasText`; borders use `CanvasText` at 1 px.
- Themes: dark `ptah-glass`, light `anubis-light`; only existing tokens. Glass on: the header
  and tab bar take no glass tile (flat on the rail); cards keep `data-glass-surface="tile"`.

## 7. Component mapping

| Component | Change |
|---|---|
| `command-center-page.component.html/.css/.ts` | New rail structure (fixed header, sticky tabs, `.rail-scroll` with `.rail-notices` slot, §1 incl. the 720 px stacked rules); `liveTarget` replaced by `railBinding` + `railDockTabId` + `windowDockTabId`; `delegatedNodes` added; `wireDisplayDock` keeps per-tab `seenDisplays` / `unseenDisplays` maps and drops the Display-tab auto-open on Electron (§3 invariants 4-6, pending approval); `tabindex="0"` on panels only when empty of focusable content (spec cases in `command-center-page.component.spec.ts` that assert an unconditional `tabindex` are updated); Work panel loses `.work-list-region` frame |
| `model/command-center.store.ts`, `model/work-projection.ts`, `components/command-center-projection.source.ts` | `CommandWorkNode` gains optional `agentId`, `parentSessionId` for `kind: 'agent'` (§3 worker lookup keys); `node.id` format unchanged |
| `command-rail-header.component.ts` (new) | Fixed-height header, field contract §2; replaces the `rail-selected` section; `aria-label="Selected work"` kept |
| `command-node-detail.component.ts` | Removed after its fields move (header + Stats "This node"); spec cases move with them |
| `command-live-panel.component.ts` | Input becomes `CommandRailBinding`; renders embed / `ptah-subagent-lane [readOnly]` / `div.lane-scroll > ptah-agent-card` / empty+Brief; status line removed; root embed kept mounted |
| `@ptah-extension/chat` `subagent-lane.component.ts` | New `readOnly = input(false)`; `true` skips `ptah-subagent-lane-composer` (§3). Default keeps every current caller unchanged |
| `command-work-list.component.ts` | Flat list, single selection treatment, 2-line rows, no own scroller, fade cue removed (pending approval), state border removed (pending approval) |
| `command-node-stats.component.ts` (new) | Stats "This node" grid for child / subagent / lane |
| `command-rail-display.component.ts` | Card index on Electron (title, meta and ordering rules of §4 Display), worker empty state for every `subagent` / `lane` / `none` binding, errors row |
| `command-rail-display-card.component.ts` (new) | One display card: icon, title, meta, New chip; no source segment |
| `command-rail-tabs.component.ts` | Unchanged behaviour; padding and divider only |
| `command-state-icon.ts` | Add `stateLabel(state)` for sentence-case words; `stateBorder` removed if approved |
| `command-relative-time.ts` | Unchanged |
| `@ptah-extension/chat` `session-embed-chrome.token` | `SessionEmbedChrome` becomes `'full' \| 'bare' \| 'rail'` (`session-embed-chrome.token.ts:8-12`). `'rail'` implies everything `'bare'` does. Add a helper `isBareChrome(c) = c !== 'full'` in the token file |
| `@ptah-extension/chat` `chat-view.component.ts` | Reads `isBareChrome(chrome)` where it reads `chrome !== 'bare'` today (`chat-view.component.ts:551-560`), so `'rail'` keeps hiding the session header, the "This session" inspector and the install migration notice |
| `@ptah-extension/chat` `message-bubble.component.ts` | Injects `SESSION_EMBED_CHROME` (optional, default `'full'`). On `'rail'`: assistant prose taller than 20 rem is clamped with a fade and a "Show more" / "Show less" text button (`aria-expanded`); expand state is per message id, kept in a signal map on the component's embed so it survives tab switches |
| `@ptah-extension/chat` `execution-node.component.ts` | Injects `SESSION_EMBED_CHROME`. On `'rail'`: nodes at depth > 1 drop border and background and render a 2 px `base-300` left rule; tool output starts collapsed. It is the one place that knows nesting depth, so the depth-1 rule lives here, not in CSS |
| `command-live-panel.component.ts` provider | Provides `SESSION_EMBED_CHROME` = `'rail'` for the root / child embed (today `'bare'`) |

## Decisions

| Decision | Options | Evidence | Reversible |
|---|---|---|---|
| Header fixed at 7rem with `—` placeholders | auto height; fixed height | User asked for a predictable view; trial shows layout shift when Task/Running/Updated appear | yes |
| Child stats move from header to Stats tab | keep in header; move | Header height must not depend on data | yes |
| One status indicator in the header | keep Live "Streaming" line; header only | Trial: "Streaming" line overlaps tabs | yes |
| Workers bind to their own transcript via existing `ptah-subagent-lane` / `ptah-agent-card` | new transcript component; reuse | Both exported from `@ptah-extension/chat` (`components/index.ts:54,138`) and support `presentation="flat"`, `showStats` | yes |
| Root embed stays mounted while a worker is bound | unmount; keep | Existing pattern keeps scroll and feeds the dock (`command-live-panel.component.ts` doc comment) | yes |
| Tab order unchanged (Live, Work, Stats, Display) | reorder scoped tabs first | Muscle memory; header copy already scopes them | yes |
| Display tab on Electron becomes a card index + "Open Display window" | keep pointer text only; cards | User asked for small predictable cards; data already in dock + ArtifactStore | yes |
| Sentence-case labels, no uppercase eyebrows | keep "SELECTED · ORCHESTRATOR" | Density and readability at 11 px | yes |
| CLI lane Live scroller is a wrapper in `command-live-panel` | (a) `div.lane-scroll` wrapper; (b) new scrollable flat option on `AgentCardComponent` | `CliAgentOutputComponent` already locates a scrolling ancestor in flat mode (`cli-agent-output.component.ts:286-297`); (a) needs no shared-lib change | yes |
| Pending notices in a bounded slot (`max-block-size: 45%`), transcript min 8 rem | keep `.rail-head` 60%; let `.rail-scroll` scroll on Live | Today's 60% cap exists for the same reason (`command-center-page.component.css:13`); the header and tabs now sit outside the region | yes |
| Worker lookup by new optional `agentId` / `parentSessionId` on `CommandWorkNode` | parse `node.id`; add fields | Ids can contain `:` (`work-projection.ts:190`) | yes |
| Worker Live views are read-only (`ptah-subagent-lane [readOnly]`) | keep the lane composer in the rail | One composer per page (the dock); flat `ptah-agent-card` is already read-only | yes |
| Orchestrator surface sync deferred while a worker is bound | keep root `contentVisible=true` | Rendering a hidden full transcript costs more than a badge the worker view cannot act on; artifacts still arrive | yes |
| Unseen counts per tab; detached window bound to the last tab dock | one `seenDisplays`; `null` dock for workers | `seen.tabId !== tabId` resets the badge on every round trip (`command-center-page.component.ts:462-476`) | yes |
| Display cards: no source segment; time only on artifacts; grouped order surfaces, artifacts, files | invent a source / stamp times locally | Settled questions (a) and (b) of the review: no item carries an owner; only `ArtifactRecord.createdAt` is a time | yes |
| Header aria-label stays "Selected work" | rename to "Selected agent" | The node can be the Orchestrator or a Child session | yes |
| Root row 4 reads "N delegated, M running" | middle-dot join | `frontend-design` calls dotted meta joins a template tell; a comma reads as a sentence | yes |

## Open questions

1. Removals need approval (inventory rows marked remove-proposed): the node-detail subtitle, the
   Work row state-coloured left border, the Work list fade + "Scroll list ↓" cue, and (Electron
   only) the Display-tab switch auto-opening the Display window (§3 invariant 6). Recommended:
   approve all four. If the auto-open removal is declined, the effect stays and the card index is
   still shown behind the window.
2. Should a selected worker with no record yet show the orchestrator's mention of it (a jump to
   the Task card in the root transcript) instead of "Show orchestrator"? Recommended: keep the
   simple "Show orchestrator" for PR 2.

Settled by the review (now design rules, §3 and §4 Display): (a) surfaces, artifacts and files
carry no agent or source identity, so workers always get the Display empty state and cards have no
source segment; (b) titles are `surface.title ?? 'Display'`, `artifact.title`, `file.title`, and
only artifacts carry a time (`createdAt`).

## Revision log

Round 1 (review `rail-design-spec-review.md`, verdict REVISE):

| # | Severity | Change |
|---|---|---|
| 1 | Blocking | §1 One scroll region: per-binding Live scroller; CLI lane wrapped in `div.lane-scroll` (flat `ptah-agent-card` has no scroller); §3 lane row; §7 live panel; Decisions row |
| 2 | Serious | §1 Notices: `.rail-notices` slot `max-block-size: 45%`, own scroller; Live scroller `min-block-size: 8rem`; short-rail fallback; stacked-sibling scroll exception; layout diagram |
| 3 | Serious | §3 invariants 2, 4, 5, 6: deferred surface sync documented; `railDockTabId` + sticky `windowDockTabId`; per-tab unseen maps; Electron Display-tab auto-open removal (remove-proposed, Open questions 1); test list; §7 page row |
| 4 | Moderate | §3 worker lookup keys (`agentId`, `parentSessionId` on `CommandWorkNode`); §2 row 4 reads `node.task` for all non-root kinds, root uses `delegatedNodes().length` + `stageCounts().running`; §7 model row |
| 5 | Moderate | §3 read-only worker views: `ptah-subagent-lane` gains `readOnly`; §7 row |
| 6 | Moderate | §1 Stacked layout rules at `max-width: 720px` (32 rem cap, 28 rem Live, notices inside) |
| 7 | Moderate | §7: `'rail'` implies `'bare'` via `isBareChrome`; `ChatViewComponent`, `MessageBubbleComponent`, `ExecutionNodeComponent` named with their part of the rule |
| 8 | Minor | Prototype: `aria-controls` only on the selected (mounted) tab; selected tab border uses `secondary`; "Open Display window" uses `primary` / `primary-content`; §6 contrast rows added; §6 + §7 `tabindex` change noted; header label kept "Selected work"; inventory gains the `.pending-cue` row |
| Settled (a), (b) | — | §4 Display: no source segment, worker empty state for every worker, title/meta rules, stable grouped ordering; ASCII and prototype cards updated; old Open questions 2 and 3 removed |

Prototype round 1: new "Notice" toggle (pending question in the bounded `.rail-notices` slot),
cards with the new meta and order, root row 4 comma copy. Screenshots re-taken:
`light-520-orch-display.png`; new: `dark-380-orch-live-pending.png` (finding 2),
`dark-380-worker-display.png` (settled (a), badge hidden for a worker). The other four
screenshots predate the selected-tab border change (`secondary` instead of `base-content`); the
prototype is the reference for that detail.
