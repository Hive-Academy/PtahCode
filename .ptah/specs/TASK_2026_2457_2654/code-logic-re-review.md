# Code logic re-review: TASK_2026_2457_2654 (fix round 1)

Scope: `git -C W diff` checked against the 5 findings in `code-logic-review.md` and "Fix round 1" in
`lane-report.md`. Read-only review. I ran no checks. The lane report records the focused jest, eslint and
tsc results.

## Verdict: APPROVED

All 5 findings are fixed. The fixes add no Blocking, Serious or Moderate defect. One Minor follow-up remains
(below). It does not block delivery.

## Findings

| # | Severity | Location | Scenario | Fix |
|---|----------|----------|----------|-----|
| 1 | Minor | `libs/frontend/chat/src/lib/services/message-sender.service.ts:1011` with `libs/backend/rpc-handlers/src/lib/chat/session/chat-session.service.ts:2123-2127` | The hint is pending. The user then sends a slash command that **does** start a replacement query. That query applies the requested role, and the backend returns `sessionRoleEnforced` (only when `startedQuery` is true). The renderer still skips every slash result that has no `pending` flag. The notice stays until the next ordinary send, start or toggle, even though the role is already applied. This is the lane's documented decision. The result already carries the signal that the decision says is missing. | In `recordContinueRole`, keep the early return for slash prompts only when `result.data.sessionRoleEnforced === undefined`. A slash result with a defined `sessionRoleEnforced` means a query started, so clear the hint there. Add one sender spec for that case. |

## Checked and OK

- **Fix 1: native exclusion by identity.** In `chat-session.service.ts:2131-2136`, the command-center branch now also requires `this.handoffLifecycle?.find(sessionId)?.query`. Only the Claude query executor writes a lifecycle query (`session-registry.service.ts:654` through `setSessionQuery`, called only at `session-query-executor.service.ts:2042`). `codex-app-server/` and `provider-session/` never touch the lifecycle registry, so a native session has no record. A busy native session therefore never gets the flag, whatever its idle state. A native session started with a role has the applied role `'unsupported'` (`:2075`), so neither branch matches. The new `it.each` spec covers busy Codex and busy provider-session streams that started without a role.
- **Fix 1: Claude in both directions.**
  - Hands-on requested while `command-center` is applied: the branch does not depend on the lifecycle record. It holds exactly when the restart was refused, because a successful restart drops the role.
  - Orchestrator requested while no role is applied: a busy or background-work Claude session keeps its record and `query`. `canRestartQuery` only reads `turnInFlight`, `activityHold` and similar fields; it does not remove them. So the flag is set. The specs cover direct, queued and background-work results (`readLiveWork` returning `['agent']`, `['background-agent']` or `undefined`).
  - A successful restart sets the role, so `role === undefined` fails and there is no flag.
- **New-defect check: Claude record missing.** `hasLiveSessionStream` first requires `sdkAdapter.isSessionActive`, which comes from the same registry, so a live Claude stream has a record. The record lacks `query` only in the short window between pre-registration and `setSessionQuery`. In that window the session is still starting, and a start with a role has already written `appliedRoles` (`:2075`). At worst a role-free tab that toggles during that window gets no notice for one message. The role then applies on the next idle send. This is not a defect worth a change.
- **New-defect check: hint stuck on.** Every toggle clears the hint (`tab-manager.service.ts:2306`). So does a successful CC `chat:start` and every successful non-slash continue on a CC tab. Persistence excludes the field and restore clears it. The one remaining stale case is finding 1 above, and it clears on the next ordinary send.
- **Fix 2: slash results.** `recordContinueRole` returns early for slash prompts that carry no `pending` (`:1011`), so a slash command that starts no query no longer clears the hint. Failed RPC results return before the check. `content` is the raw user text on both the direct path (`:998`) and the queued path (`:1244`).
- **Fix 3: `commandCenterOrigin` gate.** Set and clear are both inside `if (...tab?.commandCenterOrigin)` (`message-sender.service.ts:1012-1014`). A non-CC tab can no longer receive the flag.
- **Fix 4: `chat:start`.** A successful CC start clears the hint (`message-sender.service.ts:831-833`), gated on `result.success && result.data?.success && activeTab?.commandCenterOrigin`. A failed start leaves the hint unchanged, which is correct.
- **Fix 5: copy.** Both directions now read "...applies to your next message after the current work finishes", which covers a busy root turn as well as background work. Each direction keeps its own second sentence (`command-center-header.component.ts:46-54`). The provider warning is still a separate `@if`.
- **Evidence unchanged.** The pending early return is placed after `!result.success` and before `roleEvidence`. In both pending cases `roleEvidence` would have returned `{}` (finding-free in round 1). `...result` keeps any `sessionRoleEnforced` that is already set. The queued path still returns `queueState: 'queued'` plus the flag.
