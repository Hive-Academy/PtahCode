# Code Logic Re-Review 2 — TASK_2026_2452_d902 (fix round 3)

Reviewer: code-logic-reviewer (Claude family). Scope: findings 1, 2 and 4 of
`code-logic-re-review.md`, as fixed in "Fix round 3" of `lane-a-report.md`, and new defects
that these three changes can cause. I read `git diff HEAD` of
`libs/backend/rpc-handlers/src/lib/chat/session/chat-session.service.ts`, the touched
functions, the success return paths of `chat-slash-command-router.service.ts`, and the new
specs in `chat-continue-slash-before-resume.spec.ts:925-1047`. I ran no tests. The lane
report records 161 passed tests in five suites, `tsc` and `eslint`.

## Verdict

**REVISE** — score 7/10. The fixes for findings 2 and 4 are correct. The fix for finding 1
is correct for slash commands that start a new query. But the new condition
`success && !settled` also matches router paths that start no query (`/clear`, unrecognized
native commands, Codex skill commands). For a Command Center request these paths now write
`'unsupported'`. That deletes the recovery role and returns `sessionRoleEnforced: false`
for a Claude session. The fix is two lines. Finding 2 below is Minor.

## Findings

| # | Severity | Location | Failing scenario | Fix |
|---|---|---|---|---|
| 1 | **Moderate** | `chat-session.service.ts:2373-2379`, with `chat-slash-command-router.service.ts:287`, `:293`, `:439` and `:523-526` | Only the `new-query` return (`router:523-526`) sets `sessionRoleEnforced`. The `/clear` return (`:287`), the unrecognized native command return (`:293`) and the Codex skill return (`:439`) have no `settled` and no `sessionRoleEnforced`. (a) A Command Center tab with a Claude session sends `/clear`. The `user-stop` interrupt copies `command-center` into `recoveryRoles`. Then `recordQueryRole(…, 'unsupported')` deletes it. A child result that arrives later makes `activateOfflineParent` (`:3330`) resume the old session with no role, so the parent runs unrestricted in a Command Center tab. (b) The `continueSession` wrapper (`:2122-2124`) then reads `'unsupported'` and returns `sessionRoleEnforced: false`. The header shows that Claude did not enforce the role, which is false. (c) Hands-on and an unrecognized native command on a live role query: the role is cleared, but the live query stays restricted. The next Hands-on plain continue sees `undefined === undefined` (`:3865-3871`) and does not restart, so Hands-on does not apply. | Record only when the router reports a new query: `if (slashResult.success && !slashResult.settled && (params.sessionRole === undefined ? <query started> : slashResult.sessionRoleEnforced !== undefined))`. The simplest form: return a `queryStarted: true` flag (or `sessionRoleEnforced` also for role-free requests) from the `new-query` branch only, and gate `recordQueryRole` on it. Add a spec: role session, `/clear` with `sessionRole`, then `activateForParentDelivery`, then assert `sessionRole` in the resume config and no `sessionRoleEnforced: false`. |
| 2 | Minor | `chat-session.service.ts:3088-3093` (`noteTabClosed`) | The doc comment says a tab can close while the session stays open in another tab (#1577), and the session is not aborted. The new loop deletes `appliedRoles` for every recovery entry of the closed tab. `recordQueryRole` writes a recovery entry for a live role query too, so a live session shown in tab B loses its role evidence. A later Hands-on continue from tab B sees no applied role, does not restart, and the message goes into the restricted query. The failure is in the safe direction (more restriction), and the two-tab case is rare. | In the loop, skip `appliedRoles.delete(id)` (and the recovery delete) when `this.hasLiveSessionStream(id, …)` or `this.sdkAdapter.isSessionActive(id)` is true. Or delete only the provisional tab key and ended sessions. |

## Checked and OK

- **Finding 1, new-query path** (`:2373-2379`): a role-free slash that starts a query now
  calls `recordQueryRole(…, undefined)`. This clears `appliedRoles` and `recoveryRoles`
  after the end subscriber copied the old role. A role slash on Claude records the role.
  A role slash on a native runtime records `'unsupported'`. A settled result
  (`:318`, `:399`, `:460`, `:534`) keeps the earlier role. The order is correct:
  `executeSlashCommandQuery` ends the old query (and runs the end subscriber) before the
  router returns.
- **Finding 1 specs**: `updates recovery only when the slash starts a query` runs the end
  subscriber inside the router mock, so the test fails without the fix (the role stays in
  `recoveryRoles`). The `settled=true` case asserts that the role stays.
  `remembers unsupported enforcement after a native slash query` asserts
  `sessionRoleEnforced: false` and no restart on the next role continue.
- **Finding 2** (`:3897-3899`): `recordRecoveryRole` runs only after `interruptSession`
  resolves, and only on the live-restart branch. A failed interrupt throws before the write.
  For a Hands-on request the entry is deleted. For a role request the entry holds the role
  that the user asked for. If the later resume fails, automatic recovery uses the user's
  latest choice. This is the intended behavior, not a role for a session that has none:
  the tab shows Command Center "On". If the resume succeeds, `recordQueryRole` (`:4105`)
  writes the same value again. A native runtime cannot reach this branch with a role,
  because `role === 'unsupported'` returns early (`:3867`). The dead-record branch
  (`live === false`) does not write.
- **Finding 2 specs**: `recovers the requested role after a failed live restart` runs the
  end subscriber inside the `interruptSession` mock and rejects the first resume. Both
  directions assert the role (or its absence) on the second resume from
  `activateForParentDelivery`. Without the fix, the Hands-on case gets the old role.
- **Finding 4** (`:3088-3093`, `:657`): `noteTabClosed` deletes entries whose `tabId` is the
  closed tab and the entry keyed by the tab ID. Tab IDs and session UUIDs are different
  key spaces, so no entry of another tab is deleted. The `sessionIdResolved` handler now
  returns early without `tabId`. The role stays on the tab key, so `appliedRole` still
  finds it, and the end subscriber still writes recovery under the tab from the lifecycle
  record. The skipped `pendingLineage.delete(undefined)` was a no-op.
- **Finding 4 specs**: `clears earlier sessions and unresolved starts when their tab closes`
  covers an earlier session ID and the tab-keyed entry. `ignores ID resolution without a tab
  owner` fails without the fix, because the old handler copied the role to the real ID.
- **Early deletion**: no change deletes a recovery entry while the session can still get an
  automatic resume, except finding 1 (a) above. Tab close marks the continuation recovery
  of that tab closed (`:3095-3097`), so a deleted entry for a closed tab does not open an
  unrestricted resume into that tab.

## Decisions

| Decision | Options | Evidence | Reversible |
|---|---|---|---|
| Rate finding 1 as Moderate and keep REVISE | Moderate+REVISE / Minor+APPROVED | Case (a) resumes a Command Center parent with no role, which is the requirement that round 3 fixed for the opposite direction. It needs `/clear` and a late child result, so it is not Serious. | yes |
| Rate finding 2 as Minor | Minor / Moderate | It needs one session in two tabs, and the failure adds restriction instead of removing it. | yes |
