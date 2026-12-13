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

## Investigation (item 2)

Reported to parent already (see its `ptah_agent_report` message). Summary:

- Both the origin-write guard (`SessionOrganizationStore.applyPatch`,
  `libs/backend/session-organization/src/lib/session-organization.store.ts:1133-1146`) and the
  read-time filter (`isRoot()`,
  `libs/backend/rpc-handlers/src/lib/handlers/session-list-query.ts:206-208`) decide "is this a
  root" from `parentSessionId`/`startedBy` alone. Both are correct once
  `SessionSpawnerService.recordOrganization` (`session-spawner.service.ts:2333-2374`, fired from
  its own `onSessionIdResolved` handler) has written `startedBy: 'agent'` for a
  `ptah_session_start` child. The self-correction that resets `origin` back to `'chat'`
  (`applyPatch` lines 1144-1146) fires only on a LATER write of `parentSessionId`/`startedBy` for
  that same session id.
- Ruled out: the CC backfill's own candidate set (marked tabs, last-session record, run-manifest
  root ids, `session-coordinator.ts:96-121`) cannot reach a child id under the current frontend
  code — `writeRunManifest` (`command-center-records.ts:143`) has zero production callers
  (unwired scaffolding for a future Tribunal-in-CC feature), and `buildAgentSessionTab`
  (`tab-manager.service.ts:1396-1435`) deliberately never copies `commandCenterOrigin` onto an
  adopted child's own tab. "Current session empty" is a separate, expected symptom (no open tab
  matches the recorded active-tab id), not evidence the unfiltered-list fallback fired.
- `SessionOrganizationStore.rekeySession`'s no-conflict path (`moveOrganization`,
  `session-organization.store.ts:396-398`) moves a row (including `origin`) onto a new session id
  with no re-validation — but this is INTENTIONAL, documented, and tested
  (`session-organization.store.spec.ts:301-307`, "preserves origin during a rekey without a
  conflict"): it is what lets a Command Center root keep its flag across a normal resume that
  reassigns its SDK session id. Deliberately NOT changing this — it would break an approved
  contract. The conflict branch (`preserveCommandCenterOrigin`) already re-validates root
  eligibility on the destination row before copying origin across, and is already tested for the
  child-destination case (store.spec.ts lines 309-320).
- Could not get a 100%-certain live repro of which exact event pairs a stray id into a stamp
  call — that would need the live SDK session-id-resolution event stream, out of static-analysis
  reach. Proceeding with a defense-in-depth fix rather than block on it (see Decisions).

## Decisions

| # | Decision | Evidence |
|---|---|---|
| D1 | Type FEATURE, depth Partial (known requirements, crosses backend+frontend, one cross-side review before implementation) | orchestration depth table |
| D2 | Item 2 fix is defense-in-depth, not a single-line patch: (a) the CC coordinator never stamps an id that is bound, in this renderer, to a tab it does not itself own as a Command Center tab; (b) a migration clears `origin='command-center'` from any row that already shows a parent or `startedBy='agent'`, for existing bad data where that signal survived | investigation above; user's own candidate 4 |
| D3 | Do not touch `rekeySession`'s no-conflict preserve-across-resume behavior — it is intentional and tested | `session-organization.store.spec.ts:301-307` |
| D4 | Item 4: reuse `ComposerAttachMenuComponent` (+ `AttachmentTrayComponent` chips-only, `ComposerAttachmentsService`) verbatim from `libs/frontend/chat`, already built for exactly this "lift into another composer" case | `composer-attach-menu.component.ts` docstring |
| D5 | Thread attachments into `CommandCenterSessionCoordinator.send()` via a provider callback, mirroring the existing `statusContextProvider` pattern (`session-coordinator.ts:64-74`), since `ComposerAttachmentsService` is component-scoped but `send()` lives on a root singleton reached by both the typed and voice paths | `session-coordinator.ts` `setStatusContextProvider` |
| D6 | Item 3: add a "Close session" control near `CommandSessionControlsComponent`, same inline-confirm pattern as Stop work, calling `coordinator.openStart()` only when confirmed (or directly when idle) | `command-session-controls.component.ts` |

## Plan

Backend (`libs/backend/session-organization`, `libs/backend/rpc-handlers`):
- Migration `0096_...`: `UPDATE session_organization SET origin='chat' WHERE origin='command-center' AND (parent_session_id IS NOT NULL OR started_by='agent')`.
- Test for the migration.

Frontend item 2 defense-in-depth (`command-center` lib):
- In `CommandCenterSessionCoordinator.backfill`/`openStart`, before stamping an id, skip it unless
  it is the CC tab's own session (no other open tab in any workspace already claims that session id
  under a different, non-CC tab).
- Regression test.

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
