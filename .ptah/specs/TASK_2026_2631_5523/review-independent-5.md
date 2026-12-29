# Independent review of bf8a9692cc

**Request changes.** Two paths can still accept an obsolete compact review. The first affects forced shell navigation. The second affects navigation within the canvas.

## High — Forced navigation can beat the surface effect

`libs/frontend/chat/src/lib/components/templates/electron-shell.component.ts:1197-1206,1386-1389,1525-1527` and `libs/frontend/chat/src/lib/services/change-set/change-set-actions.service.ts:227-235`

The shell advances the Git epoch only when its Angular effect observes a changed view or configuration key. Starting navigation only advances shellNavigationId. AppStateManager.requestSurface starts asynchronous routing and currentView reads the router's current surface (`libs/frontend/core/src/lib/services/app-state.service.ts:740-752,807-809`). Force a view switch while the import is pending and resolve the import before the route settles or before the effect runs. The viewport is still compact and the epoch still matches. The service opens Git and selects the worktree. Later cleanup can hide the sheet but cannot undo the navigation. Even after the surface signal changes, the service never compares its live value.

Use a synchronous navigation generation shared with forced surface requests and validate it before opening. Capture and compare the live surface key as well if some changes bypass that generation. Keep Git acceptance outside the invalidation path. Incrementing on every beginShellNavigation would cancel valid overlapping opens because openCompactGit itself calls it at line 1255.

Add a deferred-import shell test that starts forced navigation, holds the route pending and settles Git first. Also change the surface signal and settle Git before flushing effects. Assert zero opens and comparison calls, no Git sheet and no Git-induced inert state.

## Medium — Leaving details for another lane does not invalidate the request

`libs/frontend/chat/src/lib/components/templates/electron-shell.component.ts:1197-1204`, `libs/frontend/canvas/src/lib/canvas-rail/canvas-inspector-dock.component.ts:306-309,510-525`, `libs/frontend/chat/src/lib/components/organisms/session-inspector/inspector-git-section.component.ts:284-295`

Start Review changes, then choose another lane from details while the chunk loads. The dock selects that lane and closes details. Neither action changes the shell view/configuration key or calls closeCompactGit. Dismissing details with Escape has the same gap. The inspector's destroyed check only suppresses the success output after openScm has already opened Git and navigated. The late sheet takes focus over the user's new context.

Pass an explicit compact details cancellation token through openScm and check it before bridge.open. Invalidate it on user dismissal or lane navigation. Keep the successful handOffToCompactGit path separate so acceptance does not invalidate sibling requests. Test a deferred request followed by lane selection or dismissal, then assert the chosen lane remains usable and Git never opens.

## Other checks and evidence

- Git-sheet Back advances the counter synchronously even if already closed. Leaving compact is checked again immediately before open and inside the shell. The cleanup effect clears the sheet and opener. Normal opening, accepting the inspector handoff and overlapping same-context requests do not themselves bump the epoch.
- Once a stale request is detected, rejection precedes open and navigate. It emits no reviewRequested, leaves still-visible details alone and sets no Git inert state. A newer valid sheet remains untouched. The desktop dock branch at change-set-actions.service.ts:241-250 and the non-Electron command path are unchanged.
- The service test at change-set-actions.service.spec.ts:482-509 meaningfully checks rejection and absence of side effects with a synthetic epoch. The shell assertions at electron-shell.compact.spec.ts:1311-1323,1348-1355 verify Back increments and the refusal spy ran. Back occurs after settlement and refusal is mocked. Neither exercises a real pending invalidation. Add a compact → desktop → compact cycle with effects flushed at each transition while the import is pending to isolate epoch protection from the live breakpoint guard.
- Reviewed the requested git show and traced production callers. The permitted review5 Jest run passed both changed suites, 39/39 tests. The uncovered sequences above are based on code inspection and were not reproduced in a running UI.
