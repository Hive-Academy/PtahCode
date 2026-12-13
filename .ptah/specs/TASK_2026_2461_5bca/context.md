# TASK_2026_2461_5bca — Fix Command Center session list filter; add close and attachments

Worktree: this worktree. Branch `fix/command-center-session-list-close-attach` (base `main`, at
`a472db3e74`). Type FEATURE, depth Partial. Child session of parent Command Center session
`e0c2bb1f-45c0-47a5-a452-6afba10b3617`; report progress with `ptah_agent_report`.

Relates to TASK_2026_2455_1a76 (PR #1780, "Flag Command Center sessions and filter the Command
Center list" — merged). That task's `decisions.md` D4-D26 cover the stamp/backfill/filter design
this task builds on.

## User requirements (verbatim intent)

1. Command Center sessions keep their flag and ALSO show normally in the main chat session
   lists. Verify; fix if not.
2. BUG: the "Start Command Center" page's "Recent sessions" list shows non-root sessions (one
   confirmed: a child started with `ptah_session_start` from a Command Center session). "Current
   session" column is empty. Find the root cause, fix it, write a regression test.
3. Add a control to CLOSE a Command Center session from the Command Center page: stop the voice
   loop, detach as current Command Center session, return to start page. Keep history and running
   children. Confirmation only if a turn is running.
4. Replace the voice dock's "+ New session" button with an attachments button (files and images),
   reusing the chat attachment pipeline. Chips, removable, sent with the next turn. "New session"
   stays on the start page.

## Investigation (item 2) — corrected twice, parent-reviewed

The user's confirmed screenshot came from an older running build, about 130 commits behind
`origin/main`, which did not yet include PR #1780. That build listed every session with no
origin filter at all, so the screenshot (5 non-Command-Center sessions, some of them normal chat
sessions) is **not evidence of any rekey race** — a rekey of one root row cannot produce several
unrelated chat sessions in the list. The parent's review flagged this exact overreach in my first
corrected report; the claim below is the exact one, not the first draft.

On this branch (current `main`, with #1780 merged), the bug does not reproduce. Verified by
reading and testing the real code paths, not by hypothesis:

- Write guard: `SessionOrganizationStore.upsertOrganization`/`applyPatch` throws
  `SessionOriginRequiresRootError` and writes nothing when a `command-center` stamp targets a row
  that already has `parentSessionId` or `startedBy: 'agent'` — already covered by
  `session-organization.store.spec.ts`'s `'rejects a stamp on an ineligible row (%o) without
  writing'` (parametrized over both lineage shapes) and the end-to-end
  `'handles stamp then CLI recordLineage and returns the cleared summary'` test, which stamps a
  session, then calls the real `recordLineage` path `ptah_session_start` children use, then
  asserts a further stamp attempt `rejects.toThrow(SessionOrganizationInputError)`.
- Self-correction: `'keeps a stamp on a fork and clears it on agent-only capture'` and `'clears a
  stamp when a patch records only a parent'` already cover a stamp being cleared back to `'chat'`
  the moment lineage (parent or agent-started) is recorded for that id.
- Read-time filter: `isRoot()` (`session-list-query.ts:206-208`) excludes a row from the
  `command-center`-filtered `session:list` result whenever it has a parent or `startedBy: 'agent'`
  — **regardless of its stored `origin`**. `session-rpc.handlers.spec.ts`'s `'filters Command
  Center roots before paging and isolates concurrent unfiltered lists'` test proves this directly:
  a row seeded as `{ origin: 'command-center', startedBy: 'agent' }` and another seeded as
  `{ origin: 'command-center', parentSessionId: PINNED }` are both excluded from the filtered
  list; only the true root (`pinned: true`, no lineage) comes back. So even stale `origin` data
  can never leak into the list.
- Every other consumer of the raw `origin` field applies the same parent/agent-started guard
  before trusting it: the chat "Command Center" chip
  (`session-organization-chips.component.ts:116`) and the canvas rail card's CC badge
  (`canvas-rail-card.component.ts:653`) both check `parentSessionId`/`startedBy` first and return
  early; neither has a path that shows a child row.
- Ruled out (unchanged from the first pass): the CC backfill's candidate set (marked tabs,
  last-session record, run-manifest root ids) cannot reach a child id under the current frontend
  code — `writeRunManifest` has zero production callers, `buildAgentSessionTab` never copies
  `commandCenterOrigin` onto an adopted child's own tab, and the one live site that calls
  `stamp`/`writeLastSession` (`TabManagerService.attachSession`,
  `tab-manager.service.ts:2304-2324`) only fires when
  `validCommandCenterOrigin(tab.commandCenterOrigin)` is already true for that tab — never true
  for a `ptah_session_start` child tab.
- `SessionOrganizationStore.rekeySession`'s no-conflict path (`moveOrganization`) moving `origin`
  onto a new session id with no re-validation remains intentional, documented, and tested
  (`'preserves origin during a rekey without a conflict'`); the conflict branch already
  re-validates root eligibility and is tested too. Not touched.
- "Current session" empty is expected, not a bug: it is set only when the recorded active-tab id
  matches one of this page's own Command-Center-marked tabs
  (`session-coordinator.ts` `openStart`, `current = markedTabs.find(...)`). A `ptah_session_start`
  child tab is never marked, so it correctly produces no match.

**Conclusion: item 2 is already fixed by #1780 on `main`.** No code change needed to fix a real
defect; every scenario the user's example named (a `ptah_session_start` child session with
`parentSessionId` or `startedBy: 'agent'`, stamping, and list visibility) is already covered by
the existing tests cited above, at both the write and the read side and in every display
consumer. Reverted the speculative frontend guard (`isSafeToStamp` in
`CommandCenterSessionCoordinator.backfill`) written during the first investigation pass, since it
targets an attack surface that cannot be reached.

### Rekey-race reachability — checked, not assumed

The parent asked for proof the race is reachable before calling it a root cause: find a real
emitter that pairs a Command Center root's old id with a CHILD session's id through
`SessionIdResolvedCallbackRegistry`/`rekeySession`, including whether a child start can reuse the
parent's provisional id. Traced end to end:

- `SessionOrganizationCaptureService.onSessionIdResolved` (the only production caller of
  `SessionOrganizationStore`'s `rekeySession`) calls
  `this.service.rekeySession(payload.previousSessionId, payload.realSessionId)`.
- `payload.previousSessionId` comes from `SdkAgentAdapter.readReboundSource(tabId, realSessionId)`
  (`sdk-agent-adapter.ts:2110-2123`), which reads `this.sessionLifecycle.find(tabId)?.realSessionId`
  — strictly the **same `tabId`'s own prior** bound session id. `previousSessionId` and
  `realSessionId` can only ever be two ids in the history of one logical tab; the pairing
  mechanism has no path to cross two different tabs.
- A `ptah_session_start` child always gets its own `tabId`:
  `SessionSpawnerService.provisionAndStart`
  (`session-spawner.service.ts:727`): `childTabId = reuse?.childSessionId ?? SessionId.create()`.
  `reuse` only recovers the SAME child reconnecting after a disconnect; it is never the parent
  Command Center session's id. A fresh `SessionId.create()` cannot collide with an existing tab's
  id in practice.
- Conclusion: **no live production path pairs a Command Center root's id with an unrelated
  child's id.** The rekey race is not a reachable bug on this branch.
- Separately checked whether `rekeySession`'s raw SQL (`moveOrganization`, `rewriteParent`,
  `rewriteForkOf`) could itself manufacture the invariant violation even without a cross-tab
  pairing: it cannot today (the no-conflict move carries a row's own lineage fields unchanged;
  the conflict merge's `preserveCommandCenterOrigin` already re-checks the destination's lineage
  before touching origin; `rewriteParent`/`rewriteForkOf` only rewrite *other* rows' parent/fork
  pointers, not the moved row's own origin).

### Hardening added (latent defensive, not a bug fix)

Per the parent's guidance, since no reachable path was found, added a small, explicit backstop
rather than describing this as a fix for an observed bug:

- `SessionOrganizationStore`: a new `enforceOriginInvariant` SQL statement runs at the end of
  `rekeyInWorkspace` (both the conflict and no-conflict branches) and clears `origin` back to
  `'chat'` on the destination row if it ever ends up `'command-center'` while it has a parent or
  `startedBy: 'agent'` — independent of whatever future change might touch the SQL above it.
  `applyPatch`'s own write guard was re-checked for the same gap (a single patch that sets
  `origin` and `parentSessionId`/`startedBy` together) and found already correct: it resolves the
  *effective* lineage (patch value, falling back to the existing row) before deciding whether to
  reject the write, so a simultaneous patch is already rejected today. No change was needed there.
- Regression test: `session-organization.store.spec.ts`'s `'clears a command-center origin a
  rekey would otherwise leave on an ineligible row'` seeds the impossible combination directly
  (bypassing `upsertOrganization`'s guard, since the guard never produces it) to prove the
  backstop actually fires.
- Migration `0096_command_center_origin_repair`: a one-time data repair restored for any row a
  prior build (or a future bug) left with a stale `command-center` origin and a parent or
  `startedBy: 'agent'`.

## Decisions

| # | Decision | Evidence |
|---|---|---|
| D1 | Type FEATURE, depth Partial (known requirements, crosses backend+frontend, one cross-side review before implementation) | orchestration depth table |
| D2 (superseded twice) | ~~Item 2 fix is defense-in-depth: frontend stamp guard + backend repair migration~~ — then ~~no fix at all~~ (the parent flagged this as overreach too: still needed to prove reachability, not just cite existing filters) — final: no reachable rekey-race path found; kept a small backend hardening (store invariant + repair migration) described as latent defensive, not a bug fix; reverted only the frontend stamp guard | corrected investigation + reachability trace above |
| D3 | Do not touch `rekeySession`'s no-conflict preserve-across-resume behavior — it is intentional and tested | `session-organization.store.spec.ts:301-307` |
| D4 | Item 4: reuse `ComposerAttachMenuComponent` (+ `AttachmentTrayComponent` chips-only, `ComposerAttachmentsService`) verbatim from `libs/frontend/chat`, already built for exactly this "lift into another composer" case | `composer-attach-menu.component.ts` docstring |
| D5 | Thread attachments into `CommandCenterSessionCoordinator.send()` via a provider callback, mirroring the existing `statusContextProvider` pattern (`session-coordinator.ts:64-74`), since `ComposerAttachmentsService` is component-scoped but `send()` lives on a root singleton reached by both the typed and voice paths | `session-coordinator.ts` `setStatusContextProvider` |
| D6 | Item 3: add a "Close session" control near `CommandSessionControlsComponent`, same inline-confirm pattern as Stop work, calling `coordinator.openStart()` only when confirmed (or directly when idle) | `command-session-controls.component.ts` |
| D7 | Item 2 verdict reached by reading and running the real tests (write-guard rejection, self-correction, read-filter, chip/canvas-rail guards, `attachSession`'s gating), per the user's correction, instead of a speculative fix | this file, investigation section |
| D8 | Traced the rekey-race pairing mechanism to `tabId`-scoped lifecycle lookup and per-child fresh ids before calling it reachable or not; found no live path — reported as latent hardening, not a root cause, per the parent's explicit review | `sdk-agent-adapter.ts:2110-2123`, `session-spawner.service.ts:727` |
| D9 | Visual review (parent) found two defects in the first screenshot pass: the attach-menu trigger read as "new session" (generic "+") and the close-session control floated unlabeled mid-dock. Fixed by adding optional `triggerIcon`/`triggerLabel`/`triggerTitle` inputs to `ComposerAttachMenuComponent` (default unchanged for the main chat composer) and overriding them in the Command Center dock only (`Paperclip`, "Add attachments"); moved the close-session control into `.dock-corner-end` as the last item after a divider, and rewrote it to anchor its confirmation in a `NativePopoverComponent` (`placement="bottom-end"`) instead of swapping in-flow, with its accessible name/tooltip changed to "Close session" | `composer-attach-menu.component.ts`, `command-dock.component.ts`, `command-close-session-control.component.ts` |

## Visual-defect fix round (this round) — complete

Both defects fixed; all affected unit specs, scoped lint/typecheck for `command-center`/`chat`,
and `typecheck-templates` for `ptah-extension-webview` pass. A re-capture surfaced a third,
self-introduced defect: the close-session popover, anchored at the dock's top-right corner, laid
out its message, detail text and two buttons on one unwrapped line wider than the 1280 px
viewport, clipping both edges ("lose this..." / "...sessio[n]"). Fixed by capping the popover
panel at `w-72` so `PtahInlineConfirmComponent`'s own `flex-wrap` lays it out as a compact
card, and by capturing that screenshot from the whole page rather than the dock locator (the
panel is a CDK overlay portaled outside the dock's own DOM subtree). Re-built and re-captured all
6 screenshots (both themes); personally reviewed all 6 — paperclip icon, toolbar order and
accessible names, and the wrapped confirmation card all look correct, no overlap with the orb or
composer. Committed in two steps (`da29a2b9f4` the two UI fixes, `951d9537f2` the popover wrap +
capture fix) and pushed. Did not touch, and will not touch, the
`Abdallah-khalil/pr-assets-pr1799-cc-visual` repository or the PR comment referencing it — left
for the user/parent to resolve.

## Plan

Item 2: no implementation. Verified already fixed by #1780 (see corrected investigation above).

Frontend item 1 (verify):
- Confirm the main sidebar's `session:list` call carries no `origin` filter and the "Command
  Center" chip renders for a CC root row returned there; add a test only if a gap is found.

Frontend item 3 (close control):
- New small component or addition to `CommandSessionControlsComponent`'s sibling area; wires to
  `coordinator.openStart()`.

Frontend item 4 (attachments):
- `CommandDockComponent`: replace the `dock-new-session` button with
  `ptah-composer-attach-menu`; provide `ComposerAttachmentsService` at the page/dock level; render
  `ptah-attachment-tray [showPickButtons]="false"` for chips.
- `CommandCenterSessionCoordinator`: `setAttachmentsProvider`, used in `send()`.
- `CommandCenterPageComponent`: wires the provider, clears on successful send.

Verification: `npm run verify -- --related -p command-center,chat,chat-state,session-organization,rpc-handlers`
then `-t lint,typecheck -p <same>`. Electron visual check of the dock and close control before/after
screenshots (no new surface, so no design phase needed per the orchestration skill).
