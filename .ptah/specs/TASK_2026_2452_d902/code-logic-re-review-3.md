# Code logic re-review 3 — TASK_2026_2452_d902

## Verdict: APPROVED

Scope: the "Fix round 4" correction for finding 1 (Moderate) and finding 2 (Minor) of
`code-logic-re-review-2.md`. Files: `chat-session.service.ts`,
`chat-slash-command-router.service.ts` and the changed specs (`git diff HEAD`). I did not run
checks. The lane report gives 250 passed tests in nine suites, a clean `tsc` and a clean `eslint`
(one max-lines warning). I read the code and the specs only.

## Findings

No Blocking, Serious, Moderate or Minor findings.

## Checked and OK

- **Marker set on the query launch only.** `startedQuery: true` occurs at one point:
  `chat-slash-command-router.service.ts:526`, the success return after
  `executeSlashCommand` and `streamEventsToWebview` (`:521-527`). I examined each other return
  from `:230` to `:546`. `/clear` (`:287`), the unrecognized native command (`:293`), the
  account refusal (`:250`), the settled returns (`:318`, `:399`, `:460`, `:535`), the provider
  compact refusal (`:377`), the Codex skill (`:439`), the Codex unsupported option (`:442`) and
  the provider or refusal failures (`:541`, `:546`) do not start a new SDK query, and none of
  them set the marker. No branch that starts a query lacks the marker.
- **Role recording is gated on the marker.** `chat-session.service.ts:2380-2387` calls
  `recordQueryRole` only when `success && startedQuery === true`. Role request on Claude:
  records the role. Role request on a native runtime: records `'unsupported'`. Role-free
  request: records `undefined`, which clears the role that the end subscriber copied. This is
  the same as before for a new query.
- **Paths with no query keep the roles.** `/clear` ends the query and the end subscriber copies
  the role into `recoveryRoles`. The service does not call `recordQueryRole`, so that recovery
  role stays. A later `activateForParentDelivery` resumes with `sessionRole`. An unrecognized
  native command or a Codex skill on a live role query keeps `appliedRoles`, so a later
  Hands-on continue still detects the role change and restarts.
- **Enforcement evidence.** The wrapper (`chat-session.service.ts:2123-2127`) catches every
  slash result, because the service always adds the `startedQuery` key (`:2388`). It removes
  `startedQuery` from the RPC result. It returns `sessionRoleEnforced` only when a query
  started and the router gave the value. A slash with no query returns no
  `sessionRoleEnforced`, so a false `false` cannot occur. The slash path also cannot fall
  through to `roleEvidence`. Absent evidence is correct for a command that applied no role.
- **The marker does not leak.** `routeFollowUpSlashCommand` has one caller
  (`chat-session.service.ts:2356`), and the wrapper removes the key before the RPC return.
- **`noteTabClosed` (`chat-session.service.ts:3094-3102`).** It deletes the provisional tab key
  and the recovery entries of the closed tab. It skips an entry whose session
  `sdkAdapter.isSessionActive` reports as live. Entries of other tabs are not touched. A live
  session shown in a second tab keeps its applied role, so a Hands-on continue from that tab
  still restarts. Native sessions write no recovery entries, because `'unsupported'` maps to
  `undefined` (`:472`). Thus the scope of `isSessionActive` (the Claude lifecycle) is
  sufficient.
- **Specs.** `keeps recovery restricted after /clear ends the query without replacing it` runs
  the end subscriber inside the router mock and asserts the role on the delivery resume and no
  `sessionRoleEnforced`. `keeps the live role when a slash command starts no query` asserts
  that there is no interrupt and `sessionRoleEnforced: true` on the next continue.
  `updates recovery only when the slash starts a query` covers the role-free launch and the
  settled case. `remembers unsupported enforcement after a native slash query` covers the
  native launch. `retains a live session role when its original tab closes` covers finding 2.

## Remaining uncertainty

The specs mock the router, so they do not prove the router's own marker placement. I checked
that by reading every return statement. I did not run the tests myself.
