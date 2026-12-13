# Code Logic Re-Review — TASK_2026_2452_d902 (fix round 2)

Reviewer: code-logic-reviewer (Claude family). Scope: the places of findings 1-8 in
`code-logic-review.md`, and new defects that the fixes can cause. I read `context.md`,
`decisions.md`, `code-logic-review.md`, "Fix round 2" in `lane-a-report.md`, the full
`git diff HEAD` of `chat-session.service.ts`, the slash router and the rewind handler
diffs, `command-center-tools.ts`, `NoActivityWatchdog.readLiveWork`, the handoff blocker
rules in `session-handoff-rpc.handlers.ts`, and `SessionLifecycleManager.executeSlashCommandQuery`.
I ran no tests. The lane report records 432 passed tests in nine suites, `tsc` and `eslint`.

## Verdict

**REVISE** — score 7/10. Fixes 1, 3, 4, 5 (start, continue and activating-resume
paths), 6, 7 and 8 are correct. Fix 2 is correct for the start, resume, restart and
tab-close paths. One path is not covered: a role-free (Hands-on) slash command leaves the
recovery role in place. A later automatic resume then restricts a Hands-on session again.
The coordinator listed that case as a requirement. The fix is about three lines, so a
short fix round is enough. Findings 2-4 are Minor and optional.

## Findings

| # | Severity | Location | Failing scenario | Fix |
|---|---|---|---|---|
| 1 | **Moderate** | `libs/backend/rpc-handlers/src/lib/chat/session/chat-session.service.ts:2368-2370`, with `:906-913` and `:3319` / `:3589` | The user turns Hands-on on and sends `/compact` to a live Command Center session. `executeSlashCommandQuery` ends the old query (`session-lifecycle-manager.ts:1053`). The session-end subscriber copies `command-center` into `recoveryRoles` (`:910-912`). The new slash query starts with no role, but `recordQueryRole` runs only when `sessionRoleEnforced` is true, so `recoveryRoles` keeps the role. The query later ends, then a child result arrives. `activateOfflineParent` (`:3319`) or the watchdog recovery (`:3589`) resumes the Hands-on session with the role. Also, a role slash on a native runtime records nothing (no `'unsupported'` entry). | After a successful slash that started a query (`!slashResult.settled`), always record the result: `this.recordQueryRole(sessionId, tabId, params.sessionRole ? (slashResult.sessionRoleEnforced ? params.sessionRole : 'unsupported') : undefined)`. Add a spec: a role-free slash after a role session, then `activateForParentDelivery`, then assert that `resumeSession` gets no `sessionRole`. |
| 2 | Minor | `chat-session.service.ts:3852-3895` (live restart branch) and `:4092-4094` | A Hands-on continue restarts an idle role query. `interruptSession` runs the end subscriber, which writes `command-center` into `recoveryRoles`. Then the role-free `resumeSession` throws (for example, an account or CLI failure), so `recordQueryRole(…, undefined)` does not run. Before the next user send, a parent delivery or a watchdog recovery resumes the session with the role, although the last user request was Hands-on. | In the live-restart branch, after `interruptSession` returns, set the recovery record to the requested role. Delete it when `params.sessionRole` is absent. You can also do this in the resume `catch`. |
| 3 | Minor | `chat-session.service.ts:2117-2119` (part of the first review's finding 5 that is still open) | The orchestrator has background work, so `canRestartQuery` refuses a Hands-on restart (correct). The continue has no `sessionRole`, so the wrapper returns early and gives no evidence. The message goes into the restricted query, and the header shows Hands-on "On". The orchestrator then refuses the edit that the user asked for, and the user does not know why. | When `params.sessionRole` is absent and `this.appliedRole(sessionId, tabId) === 'command-center'`, return a flag such as `sessionRolePending: true`. Show it in the header, for example "Hands-on applies after background work ends". |
| 4 | Minor | `chat-session.service.ts:3079-3083` (`noteTabClosed`), `:906-913`, `:663` | `noteTabClosed` deletes only the `recoveryRoles` entry for the current `params.sessionId`. Entries for earlier sessions of the same tab stay for the life of the process. A session that ends before ID resolution writes an entry with the tab ID as its key (`:906-912`). The `sessionIdResolved` handler stores `tabId: source` when the event has no `tabId` (`:663`), so tab close cannot match it. The map grows, but no role applies to a role-free session. | In `noteTabClosed`, delete each `recoveryRoles` entry whose `tabId` equals `params.tabId`, and the entry keyed by `params.tabId`. In the `sessionIdResolved` handler, skip the recovery record when `tabId` is absent. |

## Checked and OK

- **Fix 1, restart guard** (`:497-510`): the guard refuses a restart when `hold.readLiveWork({ includeWakeups: false })` returns a non-empty list. It also refuses when the result is `undefined` (stopped watchdog or terminal error), because `undefined !== 0`. The executor always sets `rec.activityHold` before the query runs (`session-query-executor.service.ts:1794`). So a missing hold occurs only before the query exists, and then `record.query` is absent, so the guard refuses. `readLiveWork` includes non-ambient tasks, launched tasks and background-capable tools. This covers `Agent` with `run_in_background`. The other busy checks are unchanged. A refused restart returns `justResumed: false` and makes no teardown. The spec at `chat-continue-slash-before-resume.spec.ts:915-920` asserts the call arguments and that no interrupt occurs.
- **Fix 2, recovery role map**: a role start writes the tab key (`:2070-2072`). `sessionIdResolved` moves the role to the real ID and writes `recoveryRoles` (`:651-663`). This also covers forked and rewound IDs through `previousSessionId`. A resume writes or clears the role through `recordQueryRole` (`:4092-4094`). A role-free resume clears both maps. The end subscriber removes only the live keys and keeps the recovery record (`:906-916`). `activateOfflineParent` (`:3319`) and `runWatchdogRecovery` (`:3589`) read the record. Stream-exit continuation recovery gets the role directly (`:921`, `:3518`). `noteTabClosed` clears the current session record for the matching tab. A role-free start removes the tab key (`:1903`). Child sessions call `launchSdkSession` with no role, and `recoveryRoles` has entries only for role sessions, so no child or lane gets a role. Precedence: an explicit user continue always sends its own `params.sessionRole`, and only automatic paths read the map. In `runWatchdogRecovery`, `input.sessionRole ?? recovery` uses the captured stream-exit role first, which is correct. A Hands-on toggle that is not yet followed by a send cannot reach the backend. The next send restarts the query without the role, so that case is correct.
- **Restart ordering**: `interruptSession` runs the end subscriber synchronously. The subscriber moves the old role into `recoveryRoles` before `recordQueryRole` writes the new value, so no double restart occurs and the new role is not deleted.
- **Fix 3** (`command-center-tools.ts:31-35`): the gate denies only when `run_in_background` is present and not `true`. It allows an omitted field and `true`, and it denies `false`, `'true'` and `null`.
- **Fix 4** (`:47`): the browser branch has `!input.agent_id`, the same as the lookup branch. The `disallowedTools` inheritance by subagents stays open as D13 says.
- **Fix 5**: `chat:start` and the slash router return `runtime === 'claude-sdk'` only when a role was requested. `roleEvidence` returns `true` only for a confirmed applied role. It returns `false` for `'unsupported'` or a native follow-up runtime, and otherwise no field. Queued results, failures and results that already have the field skip it. Activating resume adds evidence only when `activated`.
- **Fix 6**: a role-free launch deletes the tab key (`:1903`). A failed launch deletes it (`:2100`). The end subscriber deletes the tab key that matches the lifecycle record (`:908`).
- **Fix 7**: the budget now counts `ptah_get_dependencies`, `ptah_get_symbol_index`, `ptah_workspace_analyze` and `ptah_get_diagnostics`.
- **Fix 8 / D12**: `mcp__ptah__ptah_artifact_publish` is not in `COMMAND_CENTER_DISALLOWED_TOOLS`.
- **Rewind**: `session:rewindFiles` validates `sessionRole` with the resume schema. It passes the role to the activation only when the role is present. A role-free rewind resume clears the role through `recordQueryRole`.

## Decisions

| Decision | Options | Evidence | Reversible |
|---|---|---|---|
| Rate finding 1 as Moderate and keep the verdict REVISE | Moderate+REVISE / Minor+APPROVED | The coordinator lists "no role is resurrected for a Hands-on session" as a requirement. The path needs a slash command, a query end and an automatic resume, so it is not Serious. | yes |
| Report the unresolved half of the first finding 5 as Minor finding 3 | report / drop | Fix round 2 says "Skipped role changes … omit the field". That removes the wrong `false` result, but the user still gets no notice when Hands-on does not apply. | yes |
