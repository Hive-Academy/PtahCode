# Visual Review v2 - TASK_2026_2403_92eb (Command dock v2, rail header v2, rail panels after DQ-01..09)

**Verdict: ISSUES.** One finding blocks the approved look (VR-01: the typing zone can never collapse). Three more are serious (VR-02 to VR-04). Contrast, target sizes and the header contract pass. The console is clean in real use. The renderer errors the user saw come from the seeded test data, not from the branch (see "Console errors").

## Environment

- Electron only. Built from this worktree at HEAD 8f0b37f285: `build-dev` + `copy-renderer-dev` for `ptah-electron`, run under `node scripts/verify.mjs --exec --task electron-visual` (log `.ptah/tmp/electron-visual-build2.log`, 2 of 2 tasks passed, exit 0). The v1 `dist/` predated HEAD, so it was rebuilt.
- Launched `dist/apps/ptah-electron/main.mjs` with `--remote-debugging-port=9333` and a scratch workspace, driven over CDP with Playwright `connectOverCDP`. Window 1365x983 (rail 360 px wide, dock 855 px wide). Narrow widths use `Emulation.setDeviceMetricsOverride` (1000 and 520).
- Themes: dark `ptah-glass`, light `anubis-light` (CDP `data-theme` + `data-theme-mode`). The popover check used the app's own picker with `ptah-glass-light`.
- **State seeding (the v1 gap).** The page controller is reachable through `ng.getComponent(ptah-command-center-page)`. Store setters (`setMicState`, `setVoiceOutputState`, `setCaption`, `setSendError`, `setVoiceError`, `setProvider`, `setSession`, `select`, `setPendingInput`) drove the dock. The rail used `AgentMonitorStore._agents` / `_subagents` and an in-memory child tab pushed into `TabManagerService._tabs`. This produced: root + 1 child session + 2 running lanes + done lane + failed lane + 1 running SDK subagent (4/6 agents). Nothing was sent to a provider.
- Screenshots: `.ptah/specs/TASK_2026_2403_92eb/visual/v2-*.png` (138 files). Names:
  - `v2-dock-<state>-<theme>.png`, `v2-dock-narrow<1000|520>-*`, `v2-dock-stopconfirm*`, `v2-dock-typing-{open,collapsed}-*`, `v2-tip-*`
  - `v2-header-<idle|root|child|sdk|codex|done|failed|needs>-<theme>.png`
  - `v2-rail-<node>-<tab>-<theme>.png`, `v2-focus-*`, `v2-page-*`, `v2-popover-*`
- Measured: header 120 px in every state and theme. Tabs 40 px. No horizontal overflow at 1000 or 520 px (`scrollWidth == innerWidth`).

## Findings

| ID | Severity | Where | Problem | Screenshot | Component | Suggested fix |
|---|---|---|---|---|---|---|
| VR-01 | **Serious (blocks the approved look)** | Dock, both themes, all states | The typing zone never collapses. The composer has `[hidden]="!open()"` but also the class `flex`, and `display:flex` beats the `hidden` attribute (computed `display: flex`, `hidden: true`, height 52 px). The dock is 221.19 px with the field "open" and 221.19 px "collapsed". The ⌨ toggle does nothing visible. Tab focus lands in the invisible-by-intent textarea after the orb (focus stop 8: TEXTAREA). The voice-first layout (D36: field collapsed behind a keyboard icon, idle dock about 190 px) is not delivered: the field is the widest element of every state. The draft row (collapsed plus draft) can never show because it only renders when `!open()` and a draft exists. | `v2-dock-typing-open-dark.png` vs `v2-dock-typing-collapsed-dark.png` (identical), `v2-dock-idle-dark.png` | `libs/frontend/command-center/src/lib/components/command-draft-composer.component.ts:85` | Remove `flex` from the static class and bind `[class.flex]="open()"` (or `[class.hidden]="!open()"`), or wrap in `@if (open())`. Add a spec that the zone has zero height while collapsed. |
| VR-02 | Serious | Rail tabs, 360 px rail, both themes | With a count badge the label "Work" is cut to "W..." (equal-width `flex-1` tabs plus `truncate` on the label). The badge shows "6" but the tab name is unreadable. Fits only when the badge is absent. The spec rail width is 344-450 px, so 360 px is in range. | `v2-rail-root-work-dark.png`, `v2-rail-child-live-dark.png` | `command-rail-tabs.component.ts:90` and `:107` | Do not truncate the label (let tabs size to content with a small gap). Or drop the icons at under 400 px. Or make the count a superscript on the icon. |
| VR-03 | Serious | Stats tab (This node), all themes, intermittent | The node stats rows sometimes show the placeholder "Not set" for a value that exists (for example "Ran: Not set" while the header says 3m 20s). It reproduced in 3 of 8 node switches, and the placeholder sticks for at least 300 ms. Cause: `ptahDescriptionItem` decides between the placeholder and the projected content with a post-render slot probe (`afterEveryRender`). The rows use `track $index`, so rows are reused between nodes and the probe races. | `v2-rail-failed-stats-dark.png` (wrong), `v2-rail-failed-stats-light.png` (right) | `command-node-stats.component.ts:75-84`; `libs/frontend/ui/src/lib/patterns/description-list/description-list.component.ts:222-234` | In the node-stats template pass the text as `[value]="display(row)"` (a bound value never uses the slot probe) and use `track row.label`. Keep the sr-only "estimated" span in the slot. |
| VR-04 | Moderate | Live tab, CLI lane node (failed, done and running with no output) | The panel is blank: no output, no reason and no empty state. Re-checked after fixing my seed (so it is not a thrown template error). A lane that failed at spawn would look broken. | `v2-rail-failed-live-fixedseed-dark.png`, `...-light.png`, `v2-rail-lane-live-fixedseed-dark.png` | `command-live-panel.component.ts:158-170` (the lane case renders only `ptah-agent-card`, which hides everything when stdout, stderr, segments and streamEvents are empty) | When the lane has no output show `ptah-state-panel` empty: "No output yet" while running and "No output was captured" with the state when it ended. |
| VR-05 | Moderate | Dock caption column | With a node selected and no speech the caption slot shows "Selected: Copilot · failed" next to an orb that says "Working 4 agents". It reads as something Ptah said. It is also a second `role=status` live region in the dock (spec §4: the status line is the only live region). The text itself is correct for the selected node. The behavior exists on main (stage hint), but D40 moved it into the dock column. | `v2-dock-working-agents-dark.png`, `v2-page-working-light.png` | `command-center-page.component.ts:406-420` (`stageCaption`), `command-caption-strip.component.ts` | Keep the node hint out of the dock caption (speech and heard words only), or render it as a muted hint without `role=status`. |
| VR-06 | Moderate | Dock, speaking, 855 px | Pause / Skip / Mute wrap to two rows (Pause Skip / Mute) in the right column, so the row is not one clean line. At 1000 px and below they are one icon row (spec behavior). | `v2-dock-speaking-dark.png`, `v2-dock-speaking-light.png` | `command-voice-output-controls.component.ts:24` (`flex-wrap`) | `flex-nowrap` and give the right column its min content width, or switch to icon-only earlier. |
| VR-07 | Moderate (low confidence on the exact overlap) | Dock, Stop work confirm | The confirm card ("Stop all work? ... Keep working") starts at about the height of the mic-mode icon group (icons end at y 45 of the dock, the card background begins near y 29 and its text at y 44). The two touch or overlap at about 855 px. Keyboard behaviour is correct: after 300 ms focus is on Keep working, Esc closes it and focus returns to Stop work, so D9 holds. | `v2-dock-stopconfirm-dark.png`, `v2-dock-stopconfirm-light.png` | `command-dock.component.ts` (work column, around the corner button group) | Give the work column top padding equal to the icon group height, or anchor the card under the orb row. |
| VR-08 | Moderate | Dock alert row | The action ("Open Voice settings", "Go to the request") renders as plain bold text with no button look or underline. | `v2-dock-needs-dark.png`, `v2-dock-error-dark.png`, `v2-dock-novoice-dark.png` | `command-dock.component.ts` alert row (`dockAlertOf`) | Use `ptahButton` variant `ghost`/`link` size `xs`. |
| VR-09 | Minor | Header, done and failed | The hero detail "Ran 9m 0s" repeats the badge "9m 0s / Ran". | `v2-header-done-dark.png` | `command-rail-header.component.ts` (hero detail) | Use "Completed" or a relative time such as "1m ago" in the hero, as the failed state does. |
| VR-10 | Minor | Dock | Stop work and Keep working are 24 px tall (the AA minimum, 24x24, is met), while the sibling icon buttons are 32 px (spec: 36 px corner buttons, ⌨ is 40 px). | `v2-dock-stopconfirm-dark.png` | `command-dock.component.ts` | `size="sm"` (32 px) for the confirm buttons. |
| VR-11 | Minor | Stats vs header for a CLI lane | The header shows Cost $0.42 for a lane that reports cost and no tokens, but the lane Stats card has Elapsed only. Lane rows have no Cost row. | `v2-rail-codex-stats-dark.png` | `command-rail-stats-rows.ts:122-146` | Add a Cost row when `usageTotals.costUsd` is usable. |
| VR-12 | Minor | Child Live, 360 px | "Started by "Command..." is cut by the "Open parent" action. | `v2-rail-child-live-dark.png` | `command-live-panel.component.ts` (provenance strip) | Allow two lines or shorten to "Started by Command Center". |
| VR-13 | Minor | Dock textarea focus | The focus indicator is `outline: none` plus a 1 px inset shadow (all other controls have a 2 px outline). A 1 px ring is thin. | `v2-focus-dark-6.png` | `command-draft-composer.component.ts` | Use the same 2 px `focus-visible` outline as the other controls. |

## Dock states reached (both themes, CDP-seeded)

| State | Result | Screenshot |
|---|---|---|
| Idle | OK. Orb 76 px, one status line "Ready ...", ⌨ top left, three mode icons and the two session icons top right. | `v2-dock-idle-*` |
| Listening | OK. Gold ink (you), caption left (heard words). Mode icons disabled. | `v2-dock-listening-*` |
| Transcribing | OK. Spinner arc, no tap target (aria-busy). | `v2-dock-transcribing-*` |
| Speaking | Caption left of the orb, Pause/Skip/Mute right. See VR-06. At 1000 px and below: one column, icon-only controls, caption centered below the status. | `v2-dock-speaking-*`, `v2-dock-narrow1000-speaking-*`, `v2-dock-narrow520-speaking-dark.png` |
| Working | Satellites orbit the orb (4 dots for 4 running agents), "Stop work" shown, field says "Add a follow-up...". | `v2-dock-working-agents-*` |
| Stop work confirm | Opens after about 250 ms with focus on Keep working. Esc keeps working and returns focus to Stop work. See VR-07. | `v2-dock-stopconfirm-*` |
| Needs you | OK. Orange orb, alert row "Answer the pending question on the page". VR-08. | `v2-dock-needs-*`, `v2-dock-needs-pending-*` |
| Error | OK. Red orb with dashed ring, "Microphone blocked". | `v2-dock-error-*` |
| No voice | OK. "Voice not set up", orange. | `v2-dock-novoice-*` |
| Typing open / collapsed | Identical. See VR-01. | `v2-dock-typing-*` |
| Icon group tooltips | All six show on hover with the right text and shortcut. The long hands-free tooltip is fully visible inside the window. | `v2-tip-*-dark.png`, `v2-tip-handsfree-fullpage-dark.png` |
| Narrow (<= 560 px dock) | The container query works at 1000 px (dock 550 px) and 520 px (dock 382 px): one column, orb first, then status, caption (2-line clamp), icon-only controls. No overflow. | `v2-dock-narrow*`, `v2-page-520-*` |

## Rail header (7.5rem = 120 px)

| Case | Result |
|---|---|
| Height | 120 px in all 8 states x 2 themes (idle, working root, child, subagent, running lane, done lane, failed lane, needs-you lane). |
| Idle | Hero "Idle / No work yet" with a "0 Agents" badge. |
| Working root | Hero "Working / 4 agents", badges `4/6 Agents` and `48.2k Tokens`. |
| Child | Hero + `21.3k Tokens`. No Agents badge (root only), the hero takes the width. |
| Subagent / running lane | `Elapsed` + `Tokens` / `Cost`. |
| Done | Green hero "Done / Ran 9m 0s" + `Ran` badge (VR-09). |
| Failed | Red hero "Failed / 1m ago" + `Ran` badge. |
| Needs you | A lane in `paused` shows "Needs you / Waiting for input". |
| Missing values | Badges are removed and the hero takes the width. No dashes anywhere. |
| Tab icons and counts | Live, Work (6), Stats, Display icons present. Count badge on Work OK. VR-02 for the label. |

## Rail panels after DQ-01..09

- **Work** (root and child): flat rows via `ptahListRow`, 2 lines, state icon on the right, selected row has the gold edge and tint, section header "Delegated work" + count badge. OK in both themes. Screenshots `v2-rail-root-work-*`, `v2-rail-child-work-*`.
- **Stats**: "This session" disclosure and "This node" description list. OK, except VR-03 and VR-11.
- **Display**: compact empty state ("Nothing displayed yet...") for root. For a lane it shows "This agent has not shown anything..." with the `Show orchestrator` button. OK.
- **Live**: root with a seeded child shows the shared skeleton (the fake tab has no messages). Child: "Started by... / Open parent" strip (VR-12). Subagent: "Starting agent". Lane: empty (VR-04).

## Quality

- **Contrast** (pixel sampling of the screenshots, text against its background; 4.5:1 required for normal text):
  - Dock status word: 7.8-12.2:1 dark, 5.1-6.0:1 light across idle, listening, speaking, needs, error and working. Status detail: 11.6-11.8:1 dark, 5.1-5.4:1 light.
  - Caption: 12.0-14.4:1 dark, 5.8-15.2:1 light. Hero: 8.7-9.6:1 dark, 10.5-10.7:1 light. Stat badges: 9.9-11.9:1 dark, 12.7:1 light.
  - Lowest measure is the dock alert in the light needs state, 4.29:1. The sample box included the alert border, so it is inconclusive. Visual read is dark text on a pale fill. Please re-measure the text only.
  - No text below 4.5:1 was confirmed.
- **Focus rings**: all dock controls, the orb and the rail tabs show a 2 px solid outline (oklch near-white dark, near-black light) plus a 5 px halo for the orb and tabs. Focus order: ⌨, status, new, three mode buttons, orb, textarea (VR-01, VR-13), rail tabs. The Stop work buttons are in order when shown.
- **Targets**: no visible control under 24x24. Orb 76, ⌨ 40, icon group 32, Send 32 high, rail tabs 81x40. Stop work and Keep working 24 high (VR-10).
- **Overlap/clipping**: none found beyond VR-02, VR-07 and VR-12.
- **Primitives**: `ptahListRow`, `ptah-state-panel`, `ptah-description-list`, `ptahBadge`, `ptah-alert` are used. The hero and metric tiles are header-local (accepted in D39). The alert action is not a button (VR-08).

## Console errors

Method: Runtime.consoleAPICalled, Runtime.exceptionThrown and Log.entryAdded over CDP, with stack frames, across a page reload, new session, all four rail tabs, dock typing toggle and hovers, theme switch, then the seeded states. Main-process log: `.ptah/tmp/electron-visual-app.log`. `git diff main...HEAD --stat` (90 files) was used to decide which are branch-introduced.

**Clean run (no seeding): 0 renderer errors.** The only renderer entries were "RendererFrame: long frame" warnings.

The user's DevTools screenshot (48 errors, 11 warnings) was taken while the seeded state was loaded. The error classes match what I reproduced: all of the errors come from objects I injected.

| ID | Message (count in capture 1 / cumulative log) | Source | Class | On main? | Fix |
|---|---|---|---|---|---|
| CE-01 | `NG0956: tracking expression (track by identity) caused re-creation of the entire collection of size 1` (3 / 12) | `command-live-panel.component.ts:145` and `:160` (`@for (id of [binding().nodeId]; track id)`), stack `CommandLivePanelComponent_Conditional_0_Template` | **Real, dev-mode only (Angular `ngDevMode`)**, minor. It fires on every node switch because the single-item keyed list is the intended remount idiom. Line 119 (`[tabId]`) uses the same idiom and already exists on main (line 71 on main). Lines 145 and 160 are new in 84c2ab4cb0. | Partly: pattern on main, 2 of 3 sites new | Replace the remount idiom with a key input the child resets on (`[nodeId]` plus `ngOnChanges`), or accept it with a comment. The right track key is already `id`; the warning is the point of the idiom. |
| X-01 | `Cannot read properties of undefined (reading 'length')` at `AgentCardComponent_Conditional_2_Template` (17 / 90) | `libs/frontend/chat/src/lib/components/molecules/agent-card/agent-card.component.ts:123` (`agent().segments.length`, `agent().streamEvents.length`) | **Seeding artifact.** `MonitoredAgent.segments` and `streamEvents` are required fields (`agent-monitor.store.ts:590,595`), and all three constructors set them to `[]` (`:1935/1980/2062`). Real store data cannot reach the template without them. After my seed added them (plus stdout, stderr), the error disappeared (capture 2). | n/a | None. Seed fixed. |
| X-02 | Same, `AgentMonitorStore.pendingPermissions` (2 / included above) | `agent-monitor.store.ts:966` (`a.permissionQueue.length`) | **Seeding artifact.** `permissionQueue` is a required field (`:625`). Gone after the seed fix. | n/a | None |
| X-03 | `Cannot read properties of undefined (reading 'input')` and, after a partial fix, `... (reading 'toLocaleString')` (2 / 214) | `session-stats-view.ts:146-152` `tokenDetailsText`, `s.tokens.input/output` | **Seeding artifact.** `SessionStatsEntry.tokens` is required (`chat-types.ts:146`). My fake tab stats lacked `tokens`, then lacked the remaining token fields the tooltip reads. The next missing field was not identified. | n/a | None for the app. A guard is not needed for real data. |
| X-04 | `RendererFrame: long frame` 214 to 833 ms (1-2 per run) | `logging.service.ts:275` (via `console.warn`) | Low priority. Seen at startup and on the theme switch. Not tied to Command Center. The file is not in the branch diff. | Pre-existing | None for this task |
| X-05 | Main: `chat:setStreamViewport` ZodError "visibleTabIds must be a UUID v4", `session:status` "Invalid SessionId format: sess-child", `session:cli-sessions` invalid-session-id | `main.mjs` RPC validators | **Seeding artifact** (fake ids `v2-child`, `sess-child`, `sess-v2`). | n/a | None |
| X-06 | Main: `PERSISTENCE_UNAVAILABLE` "The database schema is newer than this build of Ptah" (Review queue drain x24, task-end-hook x12, Task PR reconcile x2, census reconcile) | `~/.ptah/state/*.sqlite` was written by a newer build | **Environment**, pre-existing. Needs the newer build or `~/.ptah/state` removed. | Pre-existing | n/a |
| X-07 | Main: MCP port 51820 in use (started on 51821), auth probe slow >5000 ms, `PlanUsage` OpenCode and Kimi fallbacks, Codex orphan descendant cleanup (PowerShell `Get-CimInstance`) failed | main process | **Environment** / pre-existing | Pre-existing | n/a |

Result for the branch: one real item (CE-01, dev-only) and no production error.

## Popovers (user report: all popovers have a transparent background)

| Panel | `background-color` | `data-theme` / `data-theme-mode` / `data-glass` / `data-glass-mode` | Screenshot |
|---|---|---|---|
| Theme picker (outside CC), after reload, untouched app state | `rgba(0, 0, 0, 0)` (class `dropdown-content ... bg-base-200`, `[popover]:popover-open`, 256x409) | ptah-glass / dark / on / dark | `v2-popover-themepicker-dark.png` |
| Theme picker, after switching with the app's own picker | `rgba(0, 0, 0, 0)` | ptah-glass-light / light / on / light | `v2-popover-themepicker-light.png` |
| Command Center dock tooltip (`ptah-tooltip-panel`, `role=tooltip`) | `oklch(0.297 0.074 286.4)` (opaque, `bg-neutral`) | ptah-glass-light / light / on / light | `v2-popover-cc-tooltip-light.png` |

- **Was it my CDP theme switching?** No. My override set `data-theme` and `data-theme-mode` but left `data-glass-mode=dark` on the light theme (a mismatch I introduced). The popover is transparent anyway after a reload and after switching through the app's own picker, with consistent attributes. I restored the app to `ptah-glass` through the picker.
- **Cause (global, not Command Center):** `apps/ptah-extension-webview/src/styles.css:4100-4103` and `:4145` set `:root[data-glass='on'] :is(.modal-box, .dropdown-content, [data-glass-surface='overlay']):is(.bg-base-100, .bg-base-200, .bg-base-300 ...) { background-color: transparent; }` (the same family as `:3045` and `:3185-3212`). The panel is meant to draw its fill on `::after`. In the matched-rules dump the winning declaration for the theme picker is `background-color: transparent`. In the light screenshot the panel looks frosted and readable, but the computed fill is transparent. Those rules are not in this branch's diff (the branch adds only the `--ptah-state-you` tokens to `styles.css`), so this exists on main.
- **Command Center:** the only popovers in the Command Center after D37 are the tooltips (no ⋯ menu). They have an opaque background. The `cdk-overlay-popover` wrapper is transparent by design.

## Not reached, and why

- Root hero "Needs you" from a real pending question (needs `ChatStore.questionRequests`, not seedable through the store). Needs you was verified on a lane (`paused`). The dock needs state and the rail pending-input card were seeded through `setPendingInput` / `setSendError` (`v2-rail-needs-live-*`).
- Hero Starting and Stopped. Real Live transcript (rail chrome, 20 rem clamp, "Show more", pending-input slot, lane scroller). Brief card and "Show orchestrator" in the `none` binding. Display cards with items, the detached "window is open" and error rows. All need a live provider and real session data.
- The dock Working state at 520 px: seeds did not hold across the viewport change (the dock showed the previous state), so only speaking at 520 px is recorded. The stacked rail at 520 px was not re-checked in v2 (v1 passed).
- `Mute` pressed state (by D39 muting hides the speaking controls). Orb PTT hold (needs real pointer events with a mic).
- Hover/pressed styling beyond tooltips, long-text and RTL stress, loading states.
- Pixel comparison against `dock-header-prototype/index.html` was not run (Electron only). Fidelity is judged against the spec numbers. Two measured differences from the spec: icon group 32 px (spec 36 px, accepted through D37) and VR-01.

## Cleanup done

- Electron instance (PID 4176 and children) terminated. No other Electron process left.
- Scratch workspace `.ptah/tmp/ev-scratch-ws` deleted. Its recent-workspace entry removed from `%APPDATA%/Ptah Dev/global-state.json` (8 to 7 entries). The Command Center session pointer lived in the deleted scratch workspace. The seeded child tab and agents were in memory only and were lost with the process.
- The theme was returned to `ptah-glass` through the app picker before closing.
- Driver scripts remain in `.ptah/tmp/v2-*.cjs` (untracked). No source file, commit, push or stash.
- Not removable from here: log lines in `%APPDATA%/Ptah Dev/logs` and `Local Storage` that mention the scratch path.
