# Ended parent and child sessions return in the sidebar

Problem: a parent session handed its work to a new session and ended. The parent
and its 23 child sessions kept coming back in the session sidebar of the Electron app.

## Cause

1. A handoff moved the children to the successor only in the in-memory child
   registry. The stored parent (`session_organization.parent_session_id`) never
   changed, so the sidebar still grouped every child under the old parent.
2. Closing the tab of a Codex session did not end the session. The adapter closed
   only for `parent-stop` and `user-stop`. It also never sent a session-end event,
   so the child registry kept the child as live for the life of the app. A renderer
   reload asks for live children and opened the closed tab again. Closing the
   adapter session alone would not have fixed this.
3. Closing or clearing a finished child does not change its stored row. This is the
   documented behaviour (see D5). It is not changed here.

## Design

**A. Stored parent.** `SessionHandoffService.bindAdoptedChildren` runs only for a
kept handoff and only when the SDK id of the successor is known. It now also calls
`ISessionOrganizationRecorder.recordLineage` for each child that it moves. The
workspace hint is the workspace of the child. It writes once per child.

**B. Closed tab.** `tab-close` now closes a Codex session, like the two stop causes.
After that the adapter sends one session-end event with the cause `tab-close`, like
Claude does. Pi and Antigravity now do the same (see "Bot findings"). The spawner then ends the child after its normal 30 s grace.
`listUiDescriptors` no longer offers a child whose session is gone, except for a
child that has not finished a first turn or a paused child. This covers the grace
time, and a Codex child that the user first stopped and then closed.

**Busy case, as found.** Closing a tab is not meant to leave a turn running. The
close dialog says "Closing it ends the session", and the renderer comment says that
the backend must stop so that it does not burn tokens. Claude interrupts the turn
and ends the session. Codex interrupted the turn but kept the idle session live.
Now Codex also ends the session after the interrupt. This holds only for the last
view: while another view shows the session, a tab close does what it did before.

## Decisions

| Id | Decision | Evidence | Other options | Reversible |
| --- | --- | --- | --- | --- |
| D1 | Write the parent where a kept handoff binds the SDK id, not in `onReparent` | `onReparent` also fires for the provisional move and for a revert; the recorder takes SDK ids only | Listen to `onReparent` | Yes |
| D2 | Skip a child with no SDK id or with an inferred one | The spawner stores the child with its current parent when its own id event arrives; an inferred id can name another session | Write the inferred id | Yes |
| D3 | End a busy Codex session on `tab-close` | Close dialog text, `closeTab` comment, `ClosedTabSessionEnderService`, Claude `interruptSession` | Keep it live and only hide it | Yes |
| D4 | Send the session-end event only for `tab-close` | The child registry learns an end only from this event; Pi maps the release reason `tab-closed` to the same cause. Other causes keep today's behaviour | Send it for `user-stop` too | Yes |
| D5 | Do not archive a closed or cleared child (fact 3) | See below | Archive through the organization service | Yes |

### D5: why closed children are not archived

- The tool text of `ptah_session_clear_finished` and the docs of both tools say:
  "Transcripts stay in Previous sessions". The default list hides archived rows, so
  archiving would break that promise unless the user sets the status filter.
- `archived` is a status that the user sets. Archiving would overwrite a status such
  as `in_review` or `done`.
- No code sets an archived session back to `active`. A cleared child that the user
  resumes would work while it is hidden.
- `ptah_session_clear_finished` leaves tabs open by default. An open tab would then
  have a hidden row.
- The clear action on the canvas says only that it closes tabs.

Proposal for a follow-up, which needs a product decision: an "Archive ended child
sessions" action on a parent row in the sidebar, or a default-off setting that
archives on close. Either one needs: change only rows with the status `active`, set
the row back to `active` on resume, and update the tool text and the docs.

## Changes

- `agent-sdk`: `codex-chat-session-controls.ts` (close on `tab-close`, also when a
  soft stop is pending or the turn ended first), `codex-chat-adapter.ts` and
  `di/register.ts` (session-end registry).
- `cli-agent-runtime`: `session-handoff.service.ts` (stored parent),
  `session-spawner.service.ts` (`listUiDescriptors`).
- New specs: `codex-chat-tab-close.spec.ts`, `session-handoff-stored-parent.spec.ts`,
  `session-spawner.closed-tab.spec.ts`.
- No migration, no delete, no change of old rows.

## Checks

| Check | Result |
| --- | --- |
| Jest `cli-agent-runtime`, all `session-children` specs | 30 suites, 3117 passed |
| Jest `agent-sdk`, all `codex-chat-*` and `di` specs | 14 suites, 446 passed, 1 skipped |
| New specs with the source change removed | 9 of 17 fail (the others guard behaviour that must not change) |
| `tsc` lib and spec, both projects | No errors |
| ESLint on changed files | 0 errors; warnings for file size and old non-null assertions |
| ESLint on the two Codex files after prettier | 0 errors |
| Degradation audit and di-lint scripts | Both pass |

ESLint skipped the module-boundary rule, because no Nx project graph is cached in
this worktree. No cross-library import was added beyond a type from
`platform-core`, which the file already imports. CI checks the rule.

Not run: nx, build, e2e, a real Electron app with a real database.

## Open points

- Rows that are already wrong stay as they are. The old parent and its children stay
  in the sidebar until the user archives or deletes them.
- Only children in the child registry are adopted. A child that was cleared before
  the handoff, or that started before an app restart, keeps the old stored parent.
- The ended parent itself keeps its row with the status `active`. Only its children
  move.
- If a child gets its SDK id while the handoff is provisional and the handoff then
  reverts, its stored parent can stay empty or name the successor that did not
  start. This gap is older than this change.
- A Codex child that the user stops with the Stop button still sends no session-end
  event. Its tab does not reopen now, but it stays in the child list of the parent
  until the parent closes it or the app restarts.
- As on `main`, closing one shared view during a turn interrupts the turn for the
  other views too (Codex, Pi), or ends the session (Claude). A real fix must move the
  stream and its liveness key to a view that remains.
- Removing a workspace (`workspace-close`) or `/clear` still leaves an idle Codex
  session live.

## Reviews of 5930d9db9b

`review-logic.md` (Claude subagent) and `review-lane.md` (Claude lane). Both are
from the family that wrote the code, so this is weaker evidence.

- Fixed: the end event now goes out before the wait for the close, so it cannot
  end a session that resumed in the meantime.
- Fixed: a tab that closes while a resumed session waits for its first turn now
  ends that session. Before, the stop was lost.
- Added tests: both cases, the refused interrupt and the registration.
- First accepted, now fixed for Codex (bot finding 3): closing one of two views
  during a turn ended the session.
- Accepted: the stored parent after a reverted handoff, see the open points.

## Re-review of 8e3d5f3379

- Fixed: a first open that fails after its tab closed no longer removes a session
  that resumed the same thread (finding 4). The new spec fails without the guard.
- Added a test for a turn that ends on its own during the interrupt (finding 5).

## Bot findings on 4b81f13653

All four were valid. Each has a test that failed before the fix.

1. Codex: a closed tab stayed active until its first-turn admission settled.
   `isSessionActive` now follows the published session, not the open.
2. Pi and Antigravity: `chat:abort` with `tab-close` only interrupted a held session.
   It now releases it with the reason `tab-closed`. The Pi host announces that
   release itself; for Antigravity nothing did, so the adapter now announces it.
   `chat:tab-closed` still releases only one view and never ends a session.
3. Closing one of several views keeps the behaviour of `main` on each runtime. Only
   the close of the last view uses the new hard close. `abortSession` passes
   `stillDisplayed` to the adapters in `InterruptSessionOptions`.

   | Runtime | Shared close | Last close |
   | --- | --- | --- |
   | Claude | ends the session, one end event (as on `main`) | same |
   | Codex | interrupts the turn, keeps the session, no event | ends, one event |
   | Antigravity | releases the view, the turn goes on, no event | ends, one event |
   | Pi | interrupts the turn, keeps the session, no event | ends, one event |

   A first version (450a50e45d) let the turn go on for every runtime. That was wrong:
   the stream stays keyed to the closed tab, so the other views got no rest and no end.
4. Codex: one end event for the session held when the request began, also when a
   failed terminal closes it first; none if the thread resumed or is resuming.

5. Review: a Codex child that was stopped while its first turn still had background
   work or lanes was offered again. `canStillShowTab` now also reads
   `observedTurnResult`. A plain stop already counts as a settled turn.

Not valid: a provider turn that fails during the interrupt does not lose the end event.
`broken()` keeps the session in the map, and the first-open cleanup can only run before
the turn has an id, when the interrupt does not wait. A test covers the process exit.

Checks: Jest `agent-sdk` `codex-app-server`, `provider-session`, `di/register*` (36
suites, 1311 passed, 1 skipped); `cli-agent-runtime` `session-children` (30 suites, 3118
passed); `rpc-handlers` `chat/session` and `chat/follow-up` (1663 passed; two
cross-process driver-lock specs fail on a ts-node option error, also without the change
of that project). The tab-close specs of `main` pass; one assertion now ignores the new
third argument. `tsc` lib and spec of the four projects and ESLint have no errors.
