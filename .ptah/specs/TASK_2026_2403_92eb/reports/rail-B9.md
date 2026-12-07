# Rail B9: page rail layout integration (binding, counts, structure)

Root: `libs/frontend/command-center/src/lib/`

## Files

- MODIFIED `components/command-center-page.component.ts`: `railBinding` replaces `liveTarget`. Adds `railDockTabId`, `windowDockTabId`, `delegatedNodes`, `nodeStats`/`showNodeStats`, `panelTabindex`, `noneReason`, `liveScroll`, `hasNotice` and `showOrchestrator()`. `wireDisplayDock` now tracks seen keys per tab, and its Electron auto-open effect is deleted. `jumpToPendingCard`/`scrollToNewPendingCard` go through `revealPendingCard`.
- MODIFIED `components/command-center-page.component.html`: new rail structure.
- MODIFIED `components/command-center-page.component.css`: new rail rules. The `.rail-head`, `.rail-body` and `.work-list-region` rules are removed, and the stacked 720px rules are ported.
- MODIFIED `components/command-center-page.component.spec.ts`: updated and new cases (listed below).
- MODIFIED `components/command-rail.testing.ts`: `LivePanelStubComponent` now has a `binding` input and a `showOrchestrator` output, and it prints `tabId` or `<kind>:<nodeId>`. `RailDisplayStubComponent` gains `bindingKind`, `noneReason`, `seenKeys`, a required `now` and a `showOrchestrator` output. New `agentMonitorStub()` and `agentMonitorStubProvider()`.
- MODIFIED `components/command-live-panel.component.ts`: deletes the deprecated `CommandLiveTarget` and the `CommandWorkState` import that only it used.
- Outside the write set:
  - CREATED `components/command-rail-binding.ts`: the pure `resolveRailBinding(node, sources)`, moved out of the page.
  - CREATED `components/command-rail-stats-rows.ts`: the pure "This node" row builders `childStatsRows`, `subagentStatsRows` and `laneStatsRows`.
  - CREATED `components/rail-seen-displays.ts`: `RailSeenDisplays`, which tracks seen keys and unseen counts per tab.
  - Reason for these three: the page went over the `max-lines` limit (723 counted lines; limit 700, and main has no warning). After the moves it is under the limit. The plan's rule "do not bloat large components" also applies.
  - MODIFIED `integration/failure-and-fallback.spec.ts:232` and `integration/accessibility-list.spec.ts:162`: one assertion each changed from `'failed'`/`'completed'` to `'Failed'`/`'Completed'`. B7 made the work rows show sentence-case `stateLabel` words, and these two integration specs were still red from that.

## Wiring

- **Binding** (`resolveRailBinding`):
  - root: `tab` when the marked tab is open, else `none/no-session`.
  - child: `tab` when its `tabId` is open, else `none/ended` with `node.task`.
  - CLI agent: `lane` when `agent.agentId === node.agentId`.
  - SDK agent: `subagent` when `record.parentSessionId === node.parentSessionId && (record.agentId ?? record.parentToolUseId) === node.agentId`.
  - Anything else: `none/not-started`.
  - Every `none` binding carries `label: node.label`. Nothing falls back to the root.
- **Live panel:** `[binding]="railBinding()"` and `(showOrchestrator)="showOrchestrator()"`. `showOrchestrator()` selects the root id, sets the Live tab, and focuses `#command-rail-tab-live` after the next render.
- **Header:** `ptah-command-rail-header.rail-header` binds `node=selectedNode()`, `delegatedCount=delegatedNodes().length`, `runningCount=stageCounts().running`, `now` and `reducedMotion`. `stageCounts` reuses `delegatedNodes`. The page no longer renders `CommandNodeDetailComponent` or the `rail-selected` section. The component itself is kept, because `command-overlay` still uses it.
- **Stats tab:**
  - `ptah-command-node-stats [vm]="nodeStats()"` for every binding except a root `tab`.
  - A `tab` binding also gets a "This session" `h3` and `ptah-session-stats-summary` when a snapshot exists. A root with no snapshot shows "Stats appear after the first turn."
  - VM by binding:
    - child: messages, tokens, cost and active, from `childStats()`, with provisional `~`.
    - subagent: tokens, tool uses, duration and last tool, from the record.
    - lane: tokens (`cliUsageTokenTotal`, provisional when not exact) and Elapsed/Ran.
    - none/no-session: `empty`.
    - none for other reasons: an empty grid, which shows "No session data for this agent."
- **Display:** `ptah-command-rail-display` binds `[tabId]="railDockTabId()"`, `[bindingKind]="railBinding().kind"`, `[noneReason]="noneReason()"`, `[seenKeys]="railSeenKeys()"`, `[now]="page.now()"` and `(showOrchestrator)`.
- **Counts** (`RailSeenDisplays`): keys come from B8's `railDisplayKeys(dock.tab(id), artifactStore.records()[id])`.
  - Baseline: the first sighting of a tab seeds its seen set and reports 0.
  - Unseen = current keys not in the seen set. Keys merge into the set only while Display is active for that tab.
  - During a visit, the `seenKeys` passed to the display keeps the set from before the visit, so the "New" chips stay until the user leaves.
  - Changing `railDockTabId` never resets anything. Closed tabs are dropped in the existing forget effect.
  - Badge = `unseen.get(railDockTabId)`. It is hidden while a worker is bound.
- **Dock ids:**
  - `railDockTabId` = the binding's `tabId`, or null.
  - `windowDockTabId` = a `linkedSignal` that keeps the last non-null value, initially `markedTabId`. It feeds `displayWindow.bindSource({ tabId })` and the `isUserDisplayOpen` dock view.
  - The `isUserDisplayOpen` flip to Display happens only when `railDockTabId() !== null`.
- **Layout:**
  - Order: `aside.rail` → resize handle → `.rail-header` (flex none; the 7rem height comes from the component) → `nav.rail-tabs` (2.5rem, 12px inline padding, 1px `base-300` divider) → `.rail-scroll`.
  - `.rail-scroll` is the only scroll region (`overflow-y:auto; overscroll-behavior:contain`).
  - `.rail-scroll.live` applies when Live is active and the binding is not `none`. The live panel then takes `flex:1 1 auto; min-block-size:8rem`.
  - `.rail-notices` is the first child of `.rail-scroll`, holding the write warning and the pending card (`max-block-size:45%`, its own scroller, `flex:0 0 auto`).
  - Stacked layout at 720px and below: `.rail-scroll { flex:none; max-block-size:32rem }` and `.rail-scroll.live { block-size:28rem }`.
- **Panel tabindex:**
  - live: `0` only for `none/no-session`.
  - work: none when there are delegated rows, else `0`.
  - stats: always `0`.
  - display: none when the bound tab has cards, else `0`.
- **Pending card:** `revealPendingCard` resets `.rail-scroll` to its top on a scrolling (non-Live) tab, then runs `card.scrollIntoView({block})`.

## Removed

- `liveTarget`, `seenDisplays {tabId,total}` and the single-number `unseenDisplays`.
- The Electron Display-tab auto-open effect (`dock.open(tabId)` on switching to Display), per D15. See deviation 1.
- The `rail-head`/`rail-body` wrappers, the `rail-selected` section, the page's `CommandNodeDetailComponent` import, and the `.work-list-region` wrapper and its CSS.
- `CommandLiveTarget`, deleted from the live panel. Nothing references it any more.

## Spec changes (page)

- Rewritten:
  - The child-detail cases now cover the header text and the Stats `ptah-command-node-stats` rows, including provisional `~`.
  - The CSS case now checks the header, tabs, scroll, notices and live rules, the stacked rules, the absence of `.work-list-region`, and the DOM order of the aside children.
  - The binding case: child tab, subagent matched by keys, same agent id under another session → `none/not-started` with label, CLI lane, closed child → ended. Selecting a node keeps the active tab.
  - The closed-child case asserts `railBinding()`.
  - The tabindex case is now conditional per panel.
  - The dock badge case asserts `dock.open` is not called on Electron, and that during a visit `seenKeys` stays the pre-visit set, `tabId` is root and `bindingKind` is `tab`.
- New:
  - Pending card in `.rail-notices` under the tabs, on both Live and Work.
  - Show orchestrator: selects the root, sets the Live tab, focuses the Live tab button.
  - Per-tab counts while a worker is selected: badge hidden, `windowDockTabId` stays root, a user open does not flip to Display, and reselecting the root shows 3 (2 earlier plus 1 published while the worker was bound).
  - First sighting reports 0 and seeds the seen keys.

## Checks (worktree root)

- `npx tsc --noEmit --project libs/frontend/command-center/tsconfig.lib.json`: exit 0.
- `npx tsc --noEmit --project libs/frontend/command-center/tsconfig.spec.json`: 25 errors, the same count B6 reported. None comes from this PR.
  - 3 are in the page spec at the `as ResizeObserverEntry` casts. Those are untouched tests, and the cast appears 3 times in `main`'s version of the file.
  - The other 22 are in `integration/delegation-and-status.spec.ts`, `integration/session-identity-and-lock.spec.ts`, `scene/*.spec.ts`, `voice/transcript-noise.ts`, `libs/shared` and `libs/worker-protocol`. `git diff main --stat` on those paths is empty, so they are pre-existing.
- `npx eslint` on the 7 changed or created component files and the 2 integration specs: exit 0. One warning remains: the missing accessibility modifier on `activateDisplaySource`, which predates this batch.
- `npx jest --config libs/frontend/command-center/jest.config.ts --runInBand --coverage=false --runTestsByPath` on these 9 specs: page, live-panel, rail-display, overlay, node-detail, rail-header, node-stats, state-icon and work-list. Result: 9 suites, 165 of 165 passed. The page spec alone is 64 of 64.
  - The overlay spec passes, so `CommandNodeDetailComponent` is still rendered there.
- The same jest command on the 5 `integration/*.spec.ts` files: 30 of 30 passed after the two sentence-case fixes.
- Not run, by rule: `npm run verify`, nx, `typecheck-templates` (ngc), build and e2e. Jest compiles the templates in JIT, which does not strictly type-check bindings. The coordinator should run `npm run verify -- -t typecheck-templates -p ptah-extension-webview`.

## Deviations / decisions

1. **The auto-open effect is deleted, not gated.** `wireDisplayDock` only runs when `displayDock` exists, and that is only on Electron (`isElectron ? new DisplayDockState() : null`). A `if (this.isElectron) return;` gate would therefore leave dead code. On other hosts the dock is null, so the effect never ran there anyway. The plan's "non-Electron still calls `dock.open`" test cannot be written, because no host has both a dock and `isElectron=false`; the Electron case is asserted instead. Reversible.
2. **Stats for a root tab show only the session summary**, as in the spec §3 table. A child tab shows the "This node" grid above the summary. All other bindings show the grid alone.
3. **`seenKeys` passed to the Display tab is the pre-visit set** while Display is open, so the "New" chips are visible during the visit. The badge still resets to 0 at once, and the merged set takes effect when the user leaves. Without this, chips could never be seen, because the reset rule merges the keys as soon as Display opens.
4. **Short-rail fallback:** `.rail-scroll.live` uses `overflow-y:auto` rather than `overflow:hidden`. When the live scroller fills the region, nothing overflows, so it does not scroll. When the 8rem transcript floor and the notices do not both fit, it scrolls, so nothing is clipped. That is the spec §1 fallback, without a height query.
5. **`.rail-notices` is always in the DOM** (with the `has-notice` class for spacing). `ptah-command-pending-input` owns a polite announcer that must stay mounted. The box has no visible size when empty.
6. **Display card keys use `artifactStore.records()[tabId]`**, not `panelArtifacts`, because there is no selection in the page. The only difference is a cross-bucket selected artifact, which the user has already seen.
7. **Three helper files were added** outside the write set, for the `max-lines` reason above. Each is pure or a small class with no DI.
