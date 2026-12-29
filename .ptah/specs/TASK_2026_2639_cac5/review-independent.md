# Independent review of 6c70c729e8

**Request changes.** B4 removes the desktop columns in medium, but the drawer misses the live session list and the real Git controls can overwrite saved desktop state.

Reviewed the single commit and its Git objects against the B4 context and report and design sections 3, 5, 7 and 8. Locations below are relative to `libs/frontend/`. Findings involving unchanged files describe integration paths exposed or left incomplete by B4.

## High — The Sessions drawer has no list and the inline rail can still save state

`canvas/src/lib/canvas-rail/canvas-rail-board.component.ts:525–531,703–714,1249–1256` and `chat/src/lib/components/templates/electron-shell.medium.spec.ts:546–548`

The shell now provides a menu in medium, but the canvas still treats every non-compact width as expanded. It never registers the session portal in medium. Even with sessions, the drawer falls back to “No sessions to display”. The inline rail remains, including the empty-state Sessions tab at line 341. At a board width of 800 px with the inspector closed, auto-collapse does not protect the saved preference. Clicking collapse reaches `setRailCollapsed`. The new shell test expects the placeholder, so it cannot catch this.

Use the Electron drawer rail below expanded, retaining the host guard. Keep compact-only split and inspector behavior separate. Test a populated board, selecting a session through the drawer, absence of inline controls, and zero canvas store writes through a resize back to desktop.

## High — Detach can persist a hidden desktop dock and leave two Git views

`chat/src/lib/components/templates/electron-shell.component.ts:598–609,1024–1033,1305–1315,1382–1391` and `chat/src/lib/services/git-window/git-window-sync.service.ts:144–156`

The medium button and bridge ignore `gitWindowSync.detached()`. Shrinking with an existing child allows another main-window review shell to open, while the desktop Focus and Attach controls disappear. Starting attached also fails. The drawer receives the main injector with a live detach callback. In a repository, Detach in `git-ui/src/lib/review-shell/review-shell.component.ts:191–204,637–645` opens the child and calls `setEditorPanelVisible(false)`, which persists layout. Nothing dismisses the drawer on detach.

Give the overlay a context without Detach. When already detached, expose focus/reattach behavior and route review requests to the owning view or explicitly reject unsupported handoffs before navigating. Keep attachment changes below expanded from rewriting desktop visibility. Test both initial states with the actual context.

## High — The Git file splitter writes the desktop preference

`chat/src/lib/components/templates/shell/medium-git-drawer.component.ts:45,63–65`, `git-ui/src/lib/review-canvas/changed-file-tree.component.ts:328–335` and `core/src/lib/services/electron-layout.service.ts:338–346`

The 560 px drawer can exceed the review shell's 520 px stacking threshold. With the Changes tree expanded in the unstacked view, dragging its separator calls `setGitRailWidth` and then `commitGitRailWidth`, which calls `persistLayout`. The shell's outer resize handle is gone, but this inner one still changes desktop geometry. The stub at `electron-shell.medium.spec.ts:65` omits it.

Force the stacked tree in the overlay or give the splitter transient overlay state. Verify the saved width and persistence spy after a real separator interaction.

## High — A pending request can cross between compact and medium

`chat/src/lib/services/change-set/change-set-actions.service.ts:226–250` and `chat/src/lib/components/templates/electron-shell.component.ts:1187–1200,1252–1274`

Start a review in medium, change the media query to compact and resolve the import before the shell effect runs. The breakpoint signal already changed, but the epoch has not. Both widths pass `isOverlayBreakpoint()`, and the bridge dispatches by the new width. The old request opens and navigates the compact sheet. The effect later clears only the outgoing drawer, leaving the new sheet open. The reverse direction has the same race. B6's compact-only recheck previously rejected a move to medium.

Capture and recheck the exact starting breakpoint alongside the epoch, or advance a transition generation synchronously at the signal source. Test both directions with a deferred import resolved before effect flushing. Keep valid same-epoch overlaps working. The test at `electron-shell.medium.spec.ts:720–735` goes to expanded and flushes effects first, so it misses this case.

## Medium — Inspector validity can outlive the selected session

`chat/src/lib/components/organisms/session-inspector/inspector-git-section.component.ts:284–293` and `canvas/src/lib/canvas-rail/canvas-inspector-dock.component.ts:252–268`

The medium embedded inspector binds the current ID into a reusable component. Switching from session A to B while the chunk loads can update that input without destroying the component or changing the shell view. The passed `isCurrent` checks only destruction. A's late request can therefore open Git over B and select the worktree. This is a pre-existing caller limitation that the new medium path inherits.

Capture the originating session and root, invalidate on selection changes, and check that generation in `isCurrent`. Test an in-place ID change while two requests overlap. Only the current selection should navigate.

## Medium — A closed drawer keeps the review shell alive

`chat/src/lib/components/templates/shell/medium-git-drawer.component.ts:54–66` and `git-ui/src/lib/review-shell/review-shell.component.ts:594–629`

Angular creates projected content in the declaring view. The outlet depends only on the loaded component. Closing the native dialog removes its portal but leaves the projected review shell, Git listeners, disk subscription and navigation guard alive. With desktop visibility saved on, the shell can even load and instantiate it before the first medium open. DOM absence after Escape does not prove teardown.

Gate the outlet on open state and test construction and destruction counts. Preserve any required unsaved-edit handling when dismissing the drawer.

## Medium — The session card can open an invisible dock

`chat/src/lib/components/molecules/compact-session/compact-session-card.component.ts:317,962–964` and `chat/src/lib/services/session-git-scope/session-git-dock-opener.service.ts:18–23`

The existing session activity Git cell scopes the review and calls `setEditorPanelVisible(true)`. In medium the dock it used to reveal is now gated out at `electron-shell.component.ts:849`. The click saves desktop visibility without opening the drawer. This bypass also exists in compact.

Route this entry through the overlay bridge below expanded, retaining session scope and stale checks. Test from a hidden desktop dock and assert that it stays hidden after growing back.

## Low — The specified medium action menu is missing

`chat/src/lib/components/templates/electron-shell.component.ts:573–575,618–626`

Setup and theme remain inline in the non-shrinking action group. Section 5 calls for putting them in More to reserve tab space at 640 px. The report acknowledges this deferral. Move them into a medium-only menu and verify the tab strip and actions at the lower bound. A class assertion cannot establish fit.

## Checks and limits

- The expanded branch retains the desktop sidebar, tabs, dock conditions, back slot and chat floor. The height override is medium-only and the logo returns at 1024 px. I found no direct expanded layout regression or direct medium call to the workspace or editor toggles. The persistence paths above can change what returns on desktop.
- Without folders the Git button disappears, the bridge refuses to open, and the shell clears the overlay on folder loss. Navigation can be empty when adding folders is unavailable and surfaces are hidden. Hide the opener then or provide a useful empty state.
- Both drawers use the shared CDK dialog. The new tests exercise the Git name, Escape, backdrop, focus return and trap anchors. Normal breakpoint effects close outgoing overlays and navigation. Only compact Git explicitly sets shell inert. CDK focus containment and backdrop handling do not establish that background shortcuts are inactive. Test Tab and Shift+Tab, background interaction, both overlay-to-overlay resizes, and removal of the last folder with a drawer open. The inspector always requests a details trigger, but `canvas/src/lib/canvas-rail/canvas-focus-area.component.ts:46–55` hides it outside compact. At `electron-shell.component.ts:1396–1409,1424–1432` prefer a visible opener in medium and verify focus actually moved before skipping the fallback.
- Same-epoch opens reuse the existing drawer without invalidating other valid requests. The medium service test manually changes the epoch and runs successful calls sequentially. Add a real medium overlap case covering success, dismissal and a late completion. The transition test at `electron-shell.medium.spec.ts:756–779` opens a second drawer programmatically, which does not exercise normal keyboard interaction.
- Static review only. No Jest or rendered Electron run. The results in the implementation report were not independently reproduced.
