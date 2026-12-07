# Command Center Rail Redesign — Code Logic Review (P1c, PR 2)

- **Task:** `TASK_2026_2403_92eb` (PR 2, phase P1c)
- **Branch / Worktree:** `feat/command-center-rail` (`C:\projects\PtahCode\.claude-worktrees\command-center-rail`)
- **Verdict:** **REVISE**
- **Score:** 6/10 — Core architecture (`railBinding`, read-only worker views, header contract, rail transcript density, Electron Display auto-open removal) is cleanly structured and well-scoped; held back from 7–8 by one serious per-tab Display seen-state defect across node switches (`RR-01`) and three moderate edge-case defects in sticky window dock binding, Display panel tab-stop semantics, and pending-card scroll routing (`RR-02`–`RR-04`).

## Verification Evidence

All focused checks ran against the uncommitted working tree:

- `npx jest --config libs/frontend/command-center/jest.config.ts --runInBand --coverage=false --runTestsByPath ...` (12 suites): **12/12 passed, 167/167 tests passed**.
- `npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath ...` (`execution-node.rail-chrome.spec.ts`, `message-bubble.component.spec.ts`, `subagent-lane.component.spec.ts`): **3/3 passed, 82/82 tests passed**.
- `npx tsc --noEmit --project libs/frontend/command-center/tsconfig.lib.json`: **0 errors**.
- `npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json`: **0 errors**.
- `npx eslint <19 changed/new source files>`: **0 errors** (2 pre-existing warnings: `chat-view.component.ts` `max-lines`, `command-center-page.component.ts:132` `explicit-member-accessibility`).

---

## Findings

### RR-01 — Serious: `RailSeenDisplays` keeps stale "New" chips on repeat visits when leaving a tab via node selection while staying on the Display tab
- **Location:** `libs/frontend/command-center/src/lib/components/rail-seen-displays.ts:22-40`, `libs/frontend/command-center/src/lib/components/command-center-page.component.ts:704-710`
- **What breaks:** During a Display-tab visit (`viewing = true`), `RailSeenDisplays.track()` merges `keys` into `seenByTab` while intentionally keeping `shownByTab` at the pre-visit snapshot so "New" chips remain visible during that visit (D27). `shownByTab` is only advanced to `seenByTab` when `track(tabId, keys, false)` runs for that same `tabId`. However, if the user stays on the `Display` tab and leaves the orchestrator by selecting a worker (`railDockTabId()` becomes `null`, so the page effect at `command-center-page.component.ts:706` returns early) or by selecting a child tab (`railDockTabId()` switches directly to the child tab), `track(previousTabId, ..., false)` is never called. When the user later clicks back to the orchestrator on the canvas while still on the `Display` tab, `track('root-tab', keys, true)` runs `shown = this.shownByTab().get(tabId) ?? known` (`rail-seen-displays.ts:31`) and reuses the stale pre-visit set. Previously seen cards continue displaying "New" chips and `"N new since you last looked"` indefinitely until the user switches away from the Display tab while that tab is selected.
- **Suggested fix:** Track the currently viewed tab id inside `RailSeenDisplays` (e.g., `private viewingTabId: string | null = null`) and expose a method called on every page effect run (including when `railDockTabId()` is `null`, e.g., `sync(tabId: string | null, keys: readonly string[], viewing: boolean)`). Whenever `this.viewingTabId` stops being the active viewed tab (`!viewing || tabId !== this.viewingTabId`), flush `shownByTab.set(prev, seenByTab.get(prev))` for the previous tab before processing the new tab. Add unit tests covering `Display(root) -> select worker -> select root` and `Display(root) -> select child -> select root` while remaining on the Display tab.

### RR-02 — Moderate: `windowDockTabId` stays pinned to a closed/forgotten tab and does not clear on `no-session`
- **Location:** `libs/frontend/command-center/src/lib/components/command-center-page.component.ts:269-273`
- **What breaks:**
  ```ts
  public readonly windowDockTabId = linkedSignal<string | null, string | null>({
    source: this.railDockTabId,
    computation: (next, previous) =>
      next ?? previous?.value ?? this.page.store.markedTabId() ?? null,
  });
  ```
  If the user selects an open child tab (`child-tab`), `windowDockTabId()` becomes `'child-tab'`. When `child-tab` subsequently closes, `railBinding()` transitions to `{ kind: 'none', reason: 'ended' }`, `railDockTabId()` becomes `null`, and the `forgetTab` effect (`:711-725`) deletes `'child-tab'` from `displayDock`. Because `previous?.value` (`'child-tab'`) is truthy and never checked against open tabs, `windowDockTabId()` remains stuck on the closed `'child-tab'` instead of falling back to the open root tab (`markedTabId()`), leaving the detached Display window bound to an empty/forgotten tab. Likewise, if the root session itself ends (`markedTabId()` becomes `null` / `no-session`), `windowDockTabId()` retains the closed root tab id rather than returning `null`.
- **Suggested fix:** Include open tab ids (or `{ dockTabId: this.railDockTabId(), openTabIds, rootTabId: this.page.store.markedTabId() }`) in the `windowDockTabId` `source`. Return `next` when non-null; otherwise return `previous.value` only if it is still in `openTabIds`; otherwise return `rootTabId` if it is in `openTabIds`, else `null`. Add a page spec verifying fallback when a bound child tab closes.

### RR-03 — Moderate: Display `tabpanel` gets `tabindex="0"` when a worker is selected, creating a redundant tab stop before "Show orchestrator"
- **Location:** `libs/frontend/command-center/src/lib/components/command-center-page.component.ts:362-371`
- **What breaks:** Rail spec §6 requires `tabindex="0"` on a `role="tabpanel"` **only** when the panel holds no focusable content. `panelTabindex().display` checks `this.railDisplayKeyList().length > 0 ? null : 0`. When a worker is selected (`subagent`, `lane`, or `none/not-started`), `railDockTabId()` is `null`, so `railDisplayKeyList()` is empty and the panel receives `tabindex="0"`. Yet `CommandRailDisplayComponent` (`command-rail-display.component.ts:207-225`) renders the `isWorker()` empty state with a focusable `<button>Show orchestrator</button>`. This adds an unnecessary tab stop on the panel wrapper before the button and is inconsistent with `panelTabindex().live`, which correctly omits `tabindex` when `none/not-started` or `none/ended` renders "Show orchestrator".
- **Suggested fix:** Omit `tabindex` (`null`) on the Display panel whenever `this.railDisplayKeyList().length > 0` **or** the binding renders the worker empty state (`binding.kind === 'subagent' || binding.kind === 'lane' || (binding.kind === 'none' && binding.reason === 'not-started')`). Add a test in `command-center-page.component.spec.ts` covering Display `tabindex` for a worker binding.

### RR-04 — Moderate: `goToRequest()` bypasses `revealPendingCard()`, and `revealPendingCard()` skips `scrollTop = 0` on short-rail Live
- **Location:** `libs/frontend/command-center/src/lib/components/command-center-page.component.ts:541-550`, `:752-767`
- **What breaks:**
  1. `goToRequest()` (triggered by the dock's "Go to the request" action) calls `card.scrollIntoView?.({ block: 'start' })` directly instead of calling `this.revealPendingCard('start')`, so it does not reset `railScroll.scrollTop = 0` when `.rail-scroll` is scrolled down on Work/Stats/Display.
  2. `revealPendingCard()` (`:765`) guards `region.scrollTop = 0` with `if (region && !this.liveScroll())`. Because `.rail-scroll.live` now uses `overflow-y: auto` for the short-rail fallback (`command-center-page.component.css:18`, D27), a user scrolled down on a short-rail Live view will not have `region.scrollTop` reset by `revealPendingCard()`.
- **Suggested fix:** Call `this.revealPendingCard('start')` inside `goToRequest()` before focusing the first control, and remove the `!this.liveScroll()` guard on `region.scrollTop = 0` (resetting `scrollTop = 0` on `.rail-scroll` is always safe because `.rail-notices` sits at the top of `.rail-scroll`). Add a test exercising `goToRequest()` with a non-zero `railScroll.scrollTop`.

### RR-05 — Minor: `CommandLivePanelComponent.retainedTabId` keeps a closed child tab's `SessionEmbedComponent` mounted on `none/ended`
- **Location:** `libs/frontend/command-center/src/lib/components/command-live-panel.component.ts:243-255`
- **What breaks:** If a user selects an open child tab (`child-1`), `retainedTabId` becomes `'child-1'`. When that child tab closes, `binding` transitions to `{ kind: 'none', reason: 'ended', ... }`. Because `retainedTabId` only clears on `reason === 'no-session'`, `<ptah-session-embed [tabId]="'child-1'" [contentVisible]="false" />` stays mounted for the closed tab until another tab is selected.
- **Suggested fix:** Track `{ nodeId, tabId }` in `retainedTabId` (or pass `openTabIds`) so that when `binding` transitions to `none/ended` for the **same** `nodeId` as the retained tab, `retainedTabId` clears to `null` — while still preserving the retained root embed if the user was on the root tab and clicked an already-ended child node.

### RR-06 — Minor: Missing direct unit tests for pure helper modules (`rail-seen-displays.ts`, `command-rail-stats-rows.ts`, `command-rail-binding.ts`)
- **Location:** `libs/frontend/command-center/src/lib/components/rail-seen-displays.ts`, `command-rail-stats-rows.ts`, `command-rail-binding.ts`
- **What breaks / gap:** None of the three newly extracted pure helper modules has a direct unit spec:
  - `command-rail-stats-rows.ts`: `totalTokens === 0` omission, `provisional` flag on `childStatsRows` and `cliUsageTokenTotal`, `completedAt` (`Ran`) vs live `now` (`Elapsed`), and non-finite inputs (`NaN`/`Infinity`) are untested.
  - `rail-seen-displays.ts`: lack of direct state-transition tests let `RR-01` slip through.
  - `command-rail-binding.ts`: `null` node (`no-session`), agent node missing `agentId` (`not-started`), and SDK `parentToolUseId` fallback when `record.agentId` is undefined are not directly asserted.
- **Suggested fix:** Add lightweight unit specs for `rail-seen-displays.spec.ts`, `command-rail-stats-rows.spec.ts`, and `command-rail-binding.spec.ts`.

---

## Checked and Found Correct

- **`railBinding` & worker lookup keys (`command-rail-binding.ts`, `work-projection.ts`, `command-center.store.ts`, `command-center-projection.source.ts`):**
  - `CommandWorkNode` carries optional `agentId` and `parentSessionId` only on `kind: 'agent'` nodes; `node.id` format is unchanged.
  - `resolveRailBinding` matches SDK subagents by `record.parentSessionId === node.parentSessionId && (record.agentId ?? record.parentToolUseId) === node.agentId` and CLI lanes by `agent.agentId === node.agentId`, never parsing `node.id` and never falling back to the root transcript.
  - Selecting any node preserves `activeTab()`.
- **Worker Live views read-only (`subagent-lane.component.ts`, `command-live-panel.component.ts`):**
  - `ptah-subagent-lane` hides `ptah-subagent-lane-composer` when `[readOnly]="true"` and keeps `#laneBody` scrollable (`flex-1 min-h-0 overflow-y-auto`).
  - CLI lane wraps flat `ptah-agent-card` in `.lane-scroll` (`overflow-y: auto`), and worker views mount on demand keyed by `binding().nodeId`.
  - Root `SessionEmbedComponent` uses `chrome="rail"`, `[readOnly]="true"`, `[retainRailTranscript]="true"`, and stays mounted hidden (`contentVisible=false`, `focused=false`) while a worker is bound.
- **Rail transcript density & D25 `::ng-deep` check (`session-embed-chrome.token.ts`, `chat-view.component.ts`, `message-bubble.component.ts/.html/.css`, `execution-node.component.ts`):**
  - `isBareChrome()` is used in `chat-view.component.ts`; grep confirmed no other `chrome === 'bare'` / `!== 'bare'` checks remain in `libs/frontend/`.
  - `MessageBubbleComponent` only attaches its `ResizeObserver` when `railChrome` is true, cleans it up via `onCleanup(() => observer.disconnect())`, keys expand state by `message().id`, and leaves `full`/`bare` markup untouched.
  - `ExecutionNodeComponent`'s scoped `::ng-deep` rule is gated by `:host(.exec-rail-flat)` where `railFlat = computed(() => this.embedChrome === 'rail' && this.depth() > 1)`, and uses direct child combinators (`> div > :is(...) > :first-child`) — confirmed it **cannot** apply outside `'rail'` chrome or at `depth <= 1`.
- **Electron Display auto-open removal (D15 / D27):**
  - The auto-open effect on Display tab switch is deleted from `command-center-page.component.ts`; on Electron the Display window opens only from card activation (`dock.select` + `dock.open`) or "Open Display window".
  - `isUserDisplayOpen` switches `activeTab` to `'display'` only when `railDockTabId() !== null`, so an external open while a worker is bound does not force the worker's empty Display state into view.
  - Display cards sort deterministically (surfaces by `updatedSeq` desc / `createdSeq` desc, artifacts by parsed `createdAt` desc / `revision` desc / `id` with `NaN` last, files reverse insertion order) with sentence-case meta and no source segment.
- **Rail header, node stats, work list, and focus (`command-rail-header.component.ts`, `command-node-stats.component.ts`, `command-work-list.component.ts`, `command-center-page.component.ts`):**
  - Fixed `7rem` 4-row header renders every row for every node and empty state with `—` + `sr-only` `"not available"`, `h2` with `aria-describedby` pointing to kind + state ids, and reduced-motion-aware spinning icon.
  - Work list removes `stateBorder`, fade/scroll cue, and outer frame; keeps 12 px depth indent (cap 3), 2 px `base-content` selected bar + `aria-current="true"`, polite state announcer, and roving-tabindex ArrowUp/ArrowDown/Enter keyboard navigation.
  - `"Show orchestrator"` selects the root node, sets `activeTab` to `'live'`, and moves focus to `#command-rail-tab-live` in `afterNextRender`.
  - `ResizeObserver` on `.stats-band` (`command-center-page.component.ts:656,728-743`) and `linkErrorTimer` (`command-rail-display.component.ts:427-429`) are properly cleaned up on destroy.
