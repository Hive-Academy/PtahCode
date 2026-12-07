# rr-fix-1: code-review findings RR-01..RR-06 and the Live empty state

Scope: `libs/frontend/command-center` only. Source: `rail-code-review.md`. I checked every
finding against the current source, found by symbol, before I changed any code. All six are
real, and all six are fixed.

## Per finding

### RR-01: stale "New" chips after leaving a Display visit by node selection. Fixed

- Confirmed. The page effect returned early when `railDockTabId()` was null, so
  `track(prev, …, false)` never ran for the tab being left. A switch from root to child also
  never ended the root visit.
- Fix: `RailSeenDisplays` now records the tab being viewed (`viewingTabId`). The new public
  `sync(tabId | null, keys, viewing)` ends the previous visit (shown := seen) whenever the
  viewing tab changes or viewing stops, then tracks the bound tab. `track` is now private.
  `forget` also clears the viewing tab when that tab closes.
- The page effect calls `sync` on every run, including when `railDockTabId()` is null.
- Files: `rail-seen-displays.ts`, `command-center-page.component.ts`.
- Tests:
  - `rail-seen-displays.spec.ts`: Display(root) → worker → root, and Display(root) → child → root.
  - Page spec (Electron dock): the same two flows while the Display tab stays open. The worker
    flow also checks that a key published while away stays "New" on the next visit.

### RR-02: `windowDockTabId` pinned to a closed tab. Fixed

- Confirmed.
- Fix: the `linkedSignal` source is now `{ dockTabId, openTabIds, rootTabId }`. The pure
  helper `resolveWindowDockTabId` in `command-rail-binding.ts` returns:
  - the bound tab;
  - else the previous tab, if it is still open;
  - else the root tab, if it is open;
  - else null.
- The page now computes the open-tab set once, as `openTabIds`, and `railBinding` uses the same
  set.
- Files: `command-rail-binding.ts`, `command-center-page.component.ts`.
- Tests:
  - Page spec: select the child, which binds the window to `child-tab`. Close `child-tab`: the
    window moves to `root-tab`. Close all tabs: null.
  - Helper cases in `command-rail-binding.spec.ts`.

### RR-03: Display tabpanel tab stop in front of the worker "Show orchestrator". Fixed

- Confirmed.
- Fix: the panel tab-stop rule moved to `railPanelTabindex(binding, hasWork, hasDisplays)` in
  `command-rail-binding.ts`. Display gets `null` when it has cards or when
  `isDisplayWorkerBinding(binding)` is true. That covers subagent, lane and none/not-started,
  the same rule as `CommandRailDisplayComponent.isWorker`.
- none/ended keeps `tabindex="0"`, because the Display tab shows the plain empty state there,
  which has no action.
- Files: `command-rail-binding.ts`, `command-center-page.component.ts`.
- Tests:
  - Page spec: root with no displays gives `0`. A not-started worker gives no attribute. An
    ended child gives `0`.
  - Helper cases in `command-rail-binding.spec.ts`.

### RR-04: `goToRequest` bypassed `revealPendingCard`, and the Live scroll was not reset. Fixed

- Confirmed. `.rail-scroll.live` is `overflow-y: auto` (css line 18).
- Fix: `goToRequest()` now calls `revealPendingCard('start')`, then focuses the first
  control. `revealPendingCard` always sets `.rail-scroll` `scrollTop = 0`, so the
  `!liveScroll()` guard is gone.
- File: `command-center-page.component.ts`.
- Test: page spec on Live with a bound tab (`liveScroll() === true`). It sets `scrollTop` to
  240, calls `goToRequest()`, and expects `scrollTop` 0 and `scrollIntoView({ block: 'start' })`.

### RR-05: closed child embed kept mounted on none/ended. Fixed

- Confirmed.
- Fix: the retained state is now `{ nodeId, tabId }`. A none/ended binding for the same
  `nodeId` as the retained tab clears it, and a none/no-session binding still clears it.
  `retainedTabId` is a `computed` of the tab id, so a change of node on the same tab does not
  remount the embed.
- File: `command-live-panel.component.ts`.
- Tests (live panel spec):
  - child tab → the same child ended: the embed is released.
  - root tab → an already-ended child: the root embed stays mounted, hidden, and is the same
    instance when the root is selected again.

### RR-06: no direct specs for the pure helpers. Fixed

- `rail-seen-displays.spec.ts` (new, 8 tests):
  - first-sighting seed;
  - unseen count;
  - pre-visit set during a visit;
  - both RR-01 flows;
  - a key published while away;
  - per-tab counts;
  - `forget`.
- `command-rail-binding.spec.ts` (new):
  - null node is no-session;
  - root, open and closed;
  - open and unopened child;
  - an agent with no `agentId` is not-started;
  - an SDK match by session and agent id;
  - the `parentToolUseId` fallback;
  - a record from another session is rejected;
  - a CLI lane is matched or is not-started;
  - `isDisplayWorkerBinding`, `railPanelTabindex` and `resolveWindowDockTabId`.
- `command-rail-stats-rows.spec.ts` (new):
  - child rows with `provisional`;
  - a missing figure is omitted;
  - subagent rows omit `totalTokens === 0` and NaN or Infinity;
  - lane rows: an exact total vs a provisional split sum, `Ran` (`completedAt`) vs `Elapsed`
    (`now`), a non-finite start, and an elapsed time clamped at 0.

## Live empty state on the shared panel (design follow-up)

`command-live-panel.component.ts`, `none` case:

- The hand-rolled sentence block and the ghost button are replaced by
  `<ptah-state-panel state="empty" density="compact">`, with the following settings:
  - Lucide icon `Radio`, the icon the dq-fix-state-panel report suggests.
  - `body`: a single sentence. The old two lines are joined into one string by the new
    `emptyBody` computed, which replaces `emptyLines`.
  - `actionLabel="Show orchestrator"`, only when `canShowOrchestrator()`.
  - `[actionIcon]` set to `CornerUpLeft`, the same icon as the Display worker state.
  - The same `py-[var(--ptah-space-6)]` wrapper as the Display tab's empty states.
- The Brief/Task card no longer has its hand-rolled frame (`rounded-xl border bg-base-200`,
  `data-glass-surface="tile"`).
  - The heading is `<ptah-section-header heading="Task" headingId="live-brief-title" [level]="3" size="group">`.
  - The text uses `text-ptah-body text-base-content`.
- Kept:
  - the 3-line clamp with Show more/Show less (`aria-expanded`);
  - `data-testid` `live-empty` (with `data-reason`) and `live-brief`;
  - `aria-labelledby="live-brief-title"`;
  - focus behaviour. "Show orchestrator" still emits `showOrchestrator`, so the page still
    focuses the Live tab. The Live panel's tab stop still follows the same rule.
- Test hook change: the old `data-testid="live-show-orchestrator"` sat on the hand-rolled
  button. The shared panel's button cannot carry a test id without a change to the ui lib,
  which is outside this write set. The panel host now has `data-testid="live-empty-state"`,
  and specs find the button inside it. Only `command-live-panel.component.spec.ts` used the
  old id, which I confirmed with a grep across `libs/frontend`.
- New spec: the compact panel with its icon renders, the action icon is present, the heading is
  a group-size `ptah-section-header` h3, and the brief has no frame classes.

## Files

- MODIFIED `libs/frontend/command-center/src/lib/components/rail-seen-displays.ts`
- MODIFIED `libs/frontend/command-center/src/lib/components/command-rail-binding.ts`: added
  `isDisplayWorkerBinding`, `railPanelTabindex` and `resolveWindowDockTabId`.
- MODIFIED `libs/frontend/command-center/src/lib/components/command-center-page.component.ts`
- MODIFIED `libs/frontend/command-center/src/lib/components/command-center-page.component.spec.ts`:
  5 new tests.
- MODIFIED `libs/frontend/command-center/src/lib/components/command-live-panel.component.ts`
- MODIFIED `libs/frontend/command-center/src/lib/components/command-live-panel.component.spec.ts`:
  3 new tests, plus the updated button lookups.
- CREATED `libs/frontend/command-center/src/lib/components/rail-seen-displays.spec.ts`
- CREATED `libs/frontend/command-center/src/lib/components/command-rail-binding.spec.ts`
- CREATED `libs/frontend/command-center/src/lib/components/command-rail-stats-rows.spec.ts`
- Not changed: `command-center-page.component.html`, `command-rail-stats-rows.ts` and
  `command-rail.testing.ts`. None of them needed a change.

## Checks (focused)

All files I changed or created use LF line endings (0 CR bytes).

- `npx tsc --noEmit --project libs/frontend/command-center/tsconfig.lib.json`: exit 0.
- `npx eslint` on the 9 changed or new files: exit 0, 0 errors.
  - 1 warning that predates this change: `command-center-page.component.ts` `activateDisplaySource`,
    explicit-member-accessibility.
  - My first draft pushed the page over `max-lines` (711 > 700). Moving the panel tab-stop
    logic into the helper cleared it.
- `npx jest --config libs/frontend/command-center/jest.config.ts --runInBand --coverage=false --runTestsByPath`
  on the 5 changed or new specs plus `src/lib/integration/*.spec.ts`: exit 0. 10 suites
  passed and 151 tests passed.
- Not run, per the brief: `npm run verify`, nx, and `typecheck-templates`. The Live panel
  template changed (new `ptah-state-panel` and `ptah-section-header` bindings), so the
  coordinator should run `npm run verify -- -t typecheck-templates -p ptah-extension-webview`.
- No Electron visual check was run.

## Out of scope, noted

- `command-rail-display.component.ts` and its spec are CRLF in the working tree (git warns).
  They are not in this write set, so I left them unchanged.
