# Rail parity inventory (P1c, TASK_2026_2403_92eb)

Source: the code on branch `feat/command-center-live-voice` before any P1c change. Paths are
relative to `libs/frontend/command-center/src/lib/` unless stated. Line numbers are the lines
read on 2026-12-05.

Decisions: **keep** = same capability, same place. **move** = same capability, new place.
**remove-proposed** = the designer proposes removal; nothing is removed until the user approves.
Every "test that proves it" names an existing spec file to extend, or a new test case to add
(marked *new*). Test names are proposals for the implementer.

## 1. Rail frame and scrolling

| Capability | Where today (file:line) | Backing RPC / API / store | Decision | New location | Test that proves it |
|---|---|---|---|---|---|
| Rail landmark `aside[aria-label="Command Center rail"]` | `components/command-center-page.component.html:182-186` | none | keep | same | `command-center-page.component.spec.ts` (rail landmark query) |
| Rail resize handle (drag width, `--rail-width`) | `command-center-page.component.html:187`, CSS `command-center-page.component.css:2-5` | `ptah-resize-handle` (ui) | keep | same; rail widths stay 300 / 360 / 440 / 540 px by container query | existing resize spec in the ui lib; *new* page spec: header height constant at 300 px and 540 px |
| Rail head scrolls on its own (`.rail-head` `max-height:60%; overflow-y:auto`) | `command-center-page.component.css:13` | none | move | Header becomes fixed height and never scrolls; the pending-input card moves into the scroll region top (see row "Pending input card") | *new* page spec: `.rail-header` has no overflow and a fixed block size |
| Panel scrolls (`.rail-panel overflow-y:auto`) plus the Live embed's own scroller | `command-center-page.component.css:15`; `command-live-panel.component.ts:70-90` | `SessionEmbedComponent` | move | One scroll region per tab: `.rail-scroll` scrolls for Work / Stats / Display; for Live the transcript scroller *is* the region and `.rail-scroll` does not scroll (embed scroller; `#laneBody` for subagents; `div.lane-scroll` wrapper for CLI lanes, design spec §1) | *new* page spec: exactly one element with `overflow-y:auto` computed per active tab and binding (plus `.rail-notices` while a pending card is open); *new* live-panel spec: lane binding renders `ptah-agent-card` inside a scrolling `.lane-scroll` |
| Stacked layout at `@container (max-width: 720px)`: `.rail-panel` `max-height: 32rem`, `.rail-panel.live-panel` `height: 28rem`, `.work-list-region` `max-height: 24rem` | `command-center-page.component.css:33` | none | move | `.rail-scroll` `max-block-size: 32rem`; `.rail-scroll.live` `block-size: 28rem`; Work list scrolls inside `.rail-scroll` (design spec §1 Stacked layout) | *new* page spec at 700 px container width: bounded `.rail-scroll` heights |
| `.pending-cue` button (only at `max-width: 720px`) jumps to the pending card | `command-center-page.component.html:76-84`; `command-center-page.component.css:31,33` | `page.store.pendingInput()`, `jumpToPendingCard` | keep | Outside the rail, unchanged; its target is now the card in `.rail-notices` | existing page spec for the cue; *new* case: cue scrolls `.rail-notices` |
| Panel enter animation `rail-panel-in` 120 ms | `command-center-page.component.css:15,23-24` | none | keep | same, opacity only (drop the 4 px translate); off under reduced motion | `command-center-page.component.spec.ts` reduced-motion class |
| Session-pointer write warning (`recordWriteFailure`) | `command-center-page.component.html:189-194` | `page.recordWriteFailure()` | move | Notice row inside the scroll region top (above tab content), not in the fixed header | existing page spec for the warning text |
| Pending input card (question / approval) | `command-center-page.component.html:195-202`; `scrollToNewPendingCard` `command-center-page.component.ts:509-519` | `page.store.pendingInput()`, `page.ordinaryChoices()`, `answerPendingInput` | move | `.rail-notices`, the first child of the scroll region on every tab, bounded `max-block-size: 45%` with its own scroller (replaces the 60% `.rail-head` cap); Live transcript keeps `min-block-size: 8rem`; `jumpToPendingCard` scrolls the slot to it | `command-pending-input.component.spec.ts`; *new* page spec: card visible on Work tab too; *new* page spec: tall card on Live leaves the transcript at least 8 rem |

## 2. Selected-node header

| Capability | Where today (file:line) | Backing RPC / API / store | Decision | New location | Test that proves it |
|---|---|---|---|---|---|
| `section[aria-label="Selected work"]` tile with border + bg | `command-center-page.component.html:203-207` | none | move | `ptah-command-rail-header` (new component), flat, no bordered tile (nesting rule) | *new* `command-rail-header.component.spec.ts` |
| Eyebrow "SELECTED · ORCHESTRATOR / child / agent" (uppercase, tracked) | `command-center-page.component.html:209-214` | `CommandWorkNode.kind` | move | Header row 1 kind label in sentence case: "Orchestrator", "Subagent", "CLI lane", "Child session" (from `kind` + `agentKind`) | *new* header spec: label per kind/agentKind |
| Fallback node = root when nothing selected | `command-center-page.component.ts:186-193` (`selectedNode`) | `page.store.selectedId()`, `page.projection()` | keep | same computed feeds the header | `command-center-page.component.spec.ts` |
| Empty header "No node selected. Select a sphere or a row." | `command-center-page.component.html:222-226` | none | keep | Header empty state at the same fixed height | *new* header spec: empty state height equals populated height |
| Node label as `h2` 2xl display font, wraps | `command-node-detail.component.ts:38-42` | `node.label` | move | Header row 2, 1rem/1.5rem semibold, one line, truncated, full label in `title` | `command-node-detail.component.spec.ts` -> header spec |
| Subtitle "Ptah agent child session" / "Delegated engineering work" | `command-node-detail.component.ts:43-47,169-178` | `node.kind` | remove-proposed | Replaced by the row 1 kind label, which says the same thing in fewer words. Reason: two labels for one fact | header spec asserts kind label; user approval needed |
| State pill (icon + uppercase mono state, spin while running) | `command-node-detail.component.ts:48-62`; `command-state-icon.ts:12-46` | `node.state`, `stateIcon`, `stateColor` | move | Header row 2 right: icon + sentence-case state; the rail's only status indicator (replaces the Live "Streaming" line) | header spec: state text and icon per state; reduced motion stops spin |
| Provider (brand mark or monogram + name) | `command-node-detail.component.ts:66-82,149-168` | `node.providerId`, `PROVIDER_BRAND_SLUGS`, `PROVIDER_MARKS` | move | Header row 3 col 1; "—" placeholder when unknown | header spec: known / unknown / null provider |
| Task preview (first line, 160 chars, 2-line clamp) | `command-node-detail.component.ts:83-85,179-187` | `node.task` | move | Header row 4, one line truncated, full text in `title`; full task shown in the Live tab "Brief" for workers. Root shows "Work: N delegated · M running" in the same row | header spec: task row always rendered |
| "Running for X" only while running | `command-node-detail.component.ts:86-88,143-148` | `node.startedAt`, `page.now()`, `formatDuration` | move | Header row 3 col 2 "Elapsed": live while running, "Ran X" when finished, "—" without `startedAt`. Never disappears | header spec: running / finished / no start time |
| "Updated X ago" | `command-node-detail.component.ts:89-91,188-190`; `command-relative-time.ts:4-7` | `node.updatedAt`, `formatRelative` (ui) | move | Header row 1 right, "—" when unknown | `command-relative-time.spec.ts`; header spec |
| Child stats line (messages, tokens, active, cost, `~` provisional) | `command-node-detail.component.ts:92-129`; source `command-center-page.component.ts:120-146` (`childStats`) | tab `sessionStats` via `TabManagerService.findTabByIdAcrossWorkspaces` | move | Stats tab, "This node" section | `command-node-detail.component.spec.ts` cases -> Stats tab spec |

## 3. Tabs

| Capability | Where today (file:line) | Backing RPC / API / store | Decision | New location | Test that proves it |
|---|---|---|---|---|---|
| Tablist Live / Work / Stats / Display, roving tabindex, arrows, Home/End | `command-rail-tabs.component.ts:18-23,58-90,122-146` | `activeTab` signal `command-center-page.component.ts:196` | keep | Sticky tab bar directly under the fixed header; order unchanged | `command-rail-tabs.component.spec.ts` |
| `aria-controls` only for mounted panels | `command-rail-tabs.component.ts:116-118` | none | keep | same | `command-rail-tabs.component.spec.ts` |
| Display badge (count, "Display, N new" accessible name) | `command-rail-tabs.component.ts:83-87,105-110`; count `command-center-page.component.ts:268-279` | `DisplayDockState.tab().surfaceRevision`, `ArtifactStore.records()` | keep | same; badge uses the `ptahBadge` directive; counts kept per tab id (`Map`), so selecting a worker and back no longer resets them; hidden while a worker is bound (design spec §3 invariant 5) | `command-rail-tabs.component.spec.ts`; page spec unseen count; *new* page spec: orchestrator -> worker -> orchestrator keeps the count |
| Auto switch to Display on a user open from the transcript | `command-rail-display-cue.ts:18-39`; effect `command-center-page.component.ts:441-455` | `DisplayDockState` | keep | same, only when the bound target is a chat tab | `command-rail-display.component.spec.ts` / cue spec |
| Overlay "Show in list" jumps to Work and focuses row | `command-center-page.component.ts:537-549` (`focusWorkRow`); `command-work-list.component.ts:187-197` | `CommandWorkListComponent.focusRow` | keep | same | `command-center-page.component.spec.ts` |

## 4. Live tab

| Capability | Where today (file:line) | Backing RPC / API / store | Decision | New location | Test that proves it |
|---|---|---|---|---|---|
| Live target resolution: walk up to nearest `child` node, else the **root tab** | `command-center-page.component.ts:213-250` (`liveTarget`) | `page.store.selectedId()`, `page.projection()`, `TabManagerService.tabs()` | move (defect #8) | Replaced by `railBinding` (discriminated union, see design spec §3). An `agent` node (SDK subagent such as "Explore", CLI lane) never binds to the root transcript | *new* page spec: select `sdk:*` node -> no root embed visible, subagent view or empty state shown; same for `cli:*` |
| Read-only session embed (bare chrome, retained transcript, guards) | `command-live-panel.component.ts:70-90,154-162` | `SessionEmbedComponent` (`@ptah-extension/chat`), `startGuard`, `stopHandler` | keep | Live tab for `tab` bindings (root and open child tabs). Root embed stays mounted while a worker is shown (scroll kept) | `command-live-panel.component.spec.ts` |
| Status line "Streaming / Waiting for input / Idle" with pulsing icon | `command-live-panel.component.ts:54-69,140-146` | `target.state` | move | Header state pill (one indicator, never inside the scroll region). Fixes the overlap seen in the trial | *new* live-panel spec: no `[data-testid=live-status]`; header spec covers states |
| Missing session: "No session data for this agent" + summary | `command-live-panel.component.ts:91-106` | `target.summary` (`node.task`) | keep | Live empty state "no transcript" with Brief card | `command-live-panel.component.spec.ts` (`live-missing`) |
| No session yet: "Start a command to see live agent output." | `command-live-panel.component.ts:107-115` | `hasSession` | keep | same copy, flat empty state | `command-live-panel.component.spec.ts` (`live-empty`) |
| Card actions `openLane` / `openSession` from transcript cards | `command-live-panel.component.ts:128-129,159-162`; `openLane` `command-center-page.component.ts:304-312` | `page.store.select` | keep | same; selecting a lane now shows that lane's own view | page spec `openLane` |
| Embed swap fade 120 ms | `command-live-panel.component.ts:45-51` | none | keep | same, off under reduced motion | live-panel spec |
| SDK subagent own transcript | not shown in rail (exists elsewhere: `ptah-subagent-lane`, `libs/frontend/chat/src/lib/components/organisms/subagent-lane/subagent-lane.component.ts:51,220-224`) | `AgentMonitorStore.subagents()`, `SubagentExecutionStore`, paged sidechain RPC | new | Live tab for `subagent` bindings, `presentation="flat"`, `showStats=false`, new `readOnly=true` (no lane composer in the rail; steering stays in the chat view's lane) | *new* page spec + live-panel spec; *new* `subagent-lane.component.spec.ts` case: `readOnly` hides the composer |
| CLI lane own output | not shown in rail (exists: `ptah-agent-card`, `libs/frontend/chat/src/lib/components/molecules/agent-card/agent-card.component.ts:45,206-209`) | `AgentMonitorStore.agents()` (`stdout`, `segments`, `streamEvents`) | new | Live tab for `lane` bindings, `presentation="flat"`, `showStats=false` | *new* page spec + live-panel spec |

## 5. Work tab

| Capability | Where today (file:line) | Backing RPC / API / store | Decision | New location | Test that proves it |
|---|---|---|---|---|---|
| Double frame: `.work-list-region` tile + `section` tile inside | `command-center-page.component.html` work panel (tabpanel at :260); `command-work-list.component.ts:33-36` | none | move | One flat list, no bordered container around it (nesting rule) | *new* work-list spec: no bordered ancestor inside the panel |
| Heading "Delegated work · N" | `command-work-list.component.ts:37-39` | `delegatedNodes()` | keep | List heading "Delegated work" + count badge | `command-work-list.component.spec.ts` |
| Polite announcer of state changes | `command-work-list.component.ts:40-42,237-249` | `projection()` | keep | same (the rail's only `aria-live` besides the page caption) | `command-work-list.component.spec.ts` |
| Tree rows, depth indent 16 px, depth capped at 3 | `command-work-list.component.ts:60,145-166` | `projection().nodes` | keep | Indent 12 px per level, cap 3 | `command-work-list.component.spec.ts` (tree order) |
| Row content: provider mark, child icon, label, provider · state, Updated | `command-work-list.component.ts:64-108` | node fields | keep | Two-line row: line 1 mark + label + state icon; line 2 provider · state · updated | `command-work-list.component.spec.ts` |
| Selected row: warning border + ring + outline (three treatments) | `command-work-list.component.ts:52-58` | `selectedId` | move | One treatment: 2 px left bar in base-content + `bg` hover tint + `aria-current="true"` | work-list spec: selected row style + aria-current |
| State left border colour per row | `command-work-list.component.ts:51`; `command-state-icon.ts:48-57` | `stateBorder` | remove-proposed | State is already shown by the icon and word; the left edge is reserved for selection. Reason: two signals on one edge | user approval needed; spec asserts icon + text instead |
| Keyboard: Up/Down roving, Enter selects | `command-work-list.component.ts:272-293` | none | keep | same | `command-work-list.component.spec.ts` |
| Click row selects node | `command-work-list.component.ts:267-270`; page `(selection)` -> `page.store.select` | `CommandCenterStore.select` | keep | same; selecting does not change tab | work-list spec |
| Empty "No delegated work yet. Try …" | `command-work-list.component.ts:112-117` | none | keep | same copy, empty-state block | work-list spec |
| Fade + "Scroll list ↓" cue | `command-work-list.component.ts:119-122,206-228` | ResizeObserver | remove-proposed | The list no longer has its own scroller (the tab region scrolls), so the cue has nothing to describe. Reason: single scroll region | user approval needed |
| Off-canvas overflow "N completed · M other" | `command-work-list.component.ts:124-137`; page `overflow()` | projection overflow | keep | Footer line under the list | work-list spec |

## 6. Stats tab

| Capability | Where today (file:line) | Backing RPC / API / store | Decision | New location | Test that proves it |
|---|---|---|---|---|---|
| Session stats summary (`ptah-session-stats-summary`: snapshot, live model stats, compactions, session id, budget) | `command-center-page.component.html` stats panel (tabpanel at :290) | `liveTab().sessionStats`, `liveModelStats`, `compactionCount`, `claudeSessionId`, `sessionBudget` | keep | Stats tab "This session" section, for `tab` bindings | page spec stats panel |
| "Stats appear after the first turn." | same panel | `liveTarget().tabId` | keep | Same copy, flat empty state | page spec |
| "No session data for this agent." (`stats-missing`) | same panel | none | move | For worker bindings the Stats tab shows the worker's own numbers (below); the copy remains for persisted nodes with no data | page spec `stats-missing` |
| Child stats (messages, tokens, active, cost) | header today (see §2) | `childStats()` | move | Stats tab "This node" grid for child sessions | *new* stats spec |
| SDK subagent stats (tokens, tool uses, duration, usage) | not shown in rail | `SubagentRecord.totalTokens / toolUses / durationMs / usage`; adapter `subagentLaneStats` (`libs/frontend/chat/src/lib/utils/lane-stats.adapters.ts`) | new | Stats tab "This node" grid | *new* stats spec |
| Stage stats band (`ptah-command-session-stats`: cost, tokens, agents, duration) | `command-center-page.component.html:139-142`; `command-session-stats.component.ts:23-91` | root `sessionStats` | keep | Stage, not the rail; out of P1c scope (duration defect #7 is P1) | `command-session-stats.component.spec.ts` |

## 7. Display tab

| Capability | Where today (file:line) | Backing RPC / API / store | Decision | New location | Test that proves it |
|---|---|---|---|---|---|
| Electron: "Displays open in a separate window." + "Open Display" | `command-rail-display.component.ts:69-75,204-209` | `DisplayWindowSync` (`@ptah-extension/chat`), `DisplayDockState.open` | move | Display tab becomes an index of compact cards (one per surface, artifact, file); "Open Display window" stays as the tab's one primary action | `command-rail-display.component.spec.ts` |
| Switching to the Display tab opens/focuses the dock (`dock.open(tabId)` when closed or `newCount > 0`) | `command-center-page.component.ts:456-461` (`wireDisplayDock`) | `DisplayDockState.open` -> `DisplayWindowSync` request | remove-proposed (Electron only) | Electron: removed, the window opens only from a card or "Open Display window" so the card index can be browsed first. Non-Electron: keep (it opens the inline panel). Needs user approval (design spec Open questions 1) | *new* page spec: Electron Display-tab switch does not call `dock.open`; non-Electron still does |
| Detached Display window source follows the Live target tab | `command-center-page.component.ts:426-430` (`bindSource({ tabId: liveTarget().tabId })`) | `DisplayWindowSync.bindSource` | keep | Bound to `windowDockTabId` (last tab binding), so selecting a worker never unbinds the window | *new* page spec: worker selection keeps the window bound to the root tab |
| Display card meta and order | not shown (pointer text only) | `DisplaySurface.title/updatedSeq/createdSeq`, `ArtifactRecord.title/createdAt/revision`, `DisplayFileItem.title/kind` | new | Title fallback `'Display'`; meta = kind, plus relative time for artifacts only; no source segment; order surfaces (updatedSeq desc), artifacts (createdAt desc), files (reverse insertion) | *new* rail-display spec: meta strings and order |
| Display window error | `command-rail-display.component.ts:72` | `DisplayWindowSync.error()` | keep | Inline error row at top of the Display scroll region | rail-display spec |
| Inline display panel (non-Electron): surfaces, artifacts, files, selection, view states, fullscreen, open external | `command-rail-display.component.ts:91-110,143-187,217-243` | `DisplayPanelComponent` (`@ptah-extension/chat-ui/display-panel`); `ArtifactStore.panelArtifacts`; `DisplayDockState`; RPC `artifacts:openLink` | keep | Non-Electron hosts keep the inline panel; card list above it on Electron only | rail-display spec |
| Content source of displays | surfaces: ptah-ui display blocks the Live embed's chat view publishes into the page's `DisplayDockState` (`command-center-page.component.ts:200-208`); artifacts: `ArtifactStore`; files: dock `files` | same | keep | Cards read the same three lists | *new* rail-display spec: card count = surfaces + artifacts + files |
| Empty "Nothing displayed yet." | `command-rail-display.component.ts:84-90` | `hasContent()` | keep | Empty state with one sentence of direction | rail-display spec `rail-display-empty` |
| Detached "Display is in a separate window." | `command-rail-display.component.ts:82-83` | `DisplayWindowSync.detached()` | keep | Status row above the card list (cards stay visible) | rail-display spec |
| Link error, auto-clears after 5 s | `command-rail-display.component.ts:76-78,245-252` | RPC `artifacts:openLink` | keep | same | rail-display spec |
| Artifact store error | `command-rail-display.component.ts:79-81` | `ArtifactStore.lastError()` | keep | same row as window error | rail-display spec |
| Lazy panel load placeholder / error + Retry | `command-rail-display.component.ts:111-126` | `@defer` | keep | same | rail-display spec |

## 8. Selection behaviour

| Capability | Where today (file:line) | Backing RPC / API / store | Decision | New location | Test that proves it |
|---|---|---|---|---|---|
| Select from canvas sphere, overlay, work row, transcript card | `command-center-page.component.html:101,175`; `openLane` `command-center-page.component.ts:304-312` | `CommandCenterStore.select(id)` | keep | same single entry point | page spec |
| Stage caption "Selected: label · state" | `command-center-page.component.ts:287-301` | store caption | keep | unchanged (stage) | page spec |
| Selecting keeps the current tab | `activeTab` signal unaffected by selection | none | keep | same; header and tab contents rebind in place | *new* page spec: select worker while on Stats stays on Stats |
