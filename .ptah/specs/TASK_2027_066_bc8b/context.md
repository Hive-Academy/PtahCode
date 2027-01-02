# Add a tool to unlink sessions from tasks

## Goal

Provide a tool to remove a session link from a task, because agents can only link their own session today.

## Source

Goal register session, 2 Jan 2027 (registered in PR #2292). The front desk raised an open question about stopping automatic session links on program tasks.

## Acceptance

- A linked session can be removed from a task through a tool.
- Program tasks no longer receive automatic session links, once the user decides this; until then it is out of scope.
- Focused tests cover both behaviours; pull request CI passes.

## Next step

Find where session links are created and stored, then design the unlink operation.

## Design (first half: the unlink tool)

- New MCP tool `ptah_session_unlink_task { taskId, sessionId?, all? }`, beside `ptah_session_link_task`.
  It reuses the same store primitive as the UI's `session:unlinkTask` RPC (`store.unlinkTask` with
  `suppress: true`), so an unlinked pair is not linked again by the automatic rules. No new RPC is
  added, so no desktop-grant RPC policy entry is needed for it (the existing `session:unlinkTask`
  entries are unchanged).
- Who may call: the host resolves the caller from the request context, never from arguments. A
  caller may unlink itself, or any session that descends from it in the lineage (`parentSessionId`
  chain, so a front desk unlinks the sessions it started). It may not unlink an unrelated session,
  an ancestor, or a session of another workspace partition: those are refused (`not-permitted`
  for a named session; listed as `refused` for `all`). The scope is always one named task.
- Stale links of sessions with no lineage to the caller (started by the user) stay a UI action.
- Implementation: `ISessionOrganizationRecorder.unlinkTaskForAgent` (optional, returns a result),
  implemented by `SessionOrganizationService`; the namespace `sessionOrganization.unlinkTask`
  validates the arguments and delegates.
- Out of scope, as decided: suppressing automatic session links on program tasks (acceptance
  bullet 2) waits for the user's decision.
