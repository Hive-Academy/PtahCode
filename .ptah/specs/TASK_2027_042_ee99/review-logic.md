# Code Logic Review: TASK_2027_042_ee99

Diff `origin/main...HEAD` at 5930d9db9b.

## Summary

| Metric | Value |
| --- | --- |
| Overall score | 7/10 |
| Assessment | APPROVED |
| Blocking | 0 |
| Serious | 0 |
| Moderate | 2 |
| Minor | 2 |
| Failure modes | 3 (M1, M2, m1) |

The three fixes do what the task asks. Not higher than 7 because two edge paths keep or create
a wrong state and some changed branches have no test. Not lower because no likely path loses
data or reports a false success.

## Findings

### M1 (Moderate): a busy Codex session that another view still shows is now closed

- Location: `libs/backend/agent-sdk/src/lib/codex-app-server/codex-chat-session-controls.ts:185`,
  `libs/backend/rpc-handlers/src/lib/chat/session/chat-session.service.ts:5618`,
  `libs/backend/rpc-handlers/src/lib/chat/follow-up/chat-follow-up-queue.service.ts:345`.
- Scenario: a tab with a running Codex turn is closed while another view shows the same
  session. The abort listener sends `chat:abort` with `source: 'tab-close'` and
  `stillDisplayed: true`. `abortSession` diverts to `noteTabClosed` only when
  `providerStreamTab` is defined, which needs the runtime `provider-session`. Codex reaches
  `interruptSession(…, 'tab-close')`. Before, the turn stopped and the session stayed. Now the
  session closes and the end event runs: a child gets the 30 s grace and then ends as
  "its tab was closed", and the session-end subscriber drops the recovery level and the user
  lane pin although the session is still shown. The same applies to a remote page, whose
  `stillDisplayed` counts only its own tabs.
- Claude sessions already take this path, so this is parity. The next send resumes the thread.
  `context.md` describes only the idle still-displayed case.
- Fix: record it as a decision in `context.md`, or send `stillDisplayed: true` for Codex to
  `noteTabClosed` after an interrupt of the turn only.

### M2 (Moderate, older than this diff): a reverted handoff can leave a failed successor as stored parent

- Location: `libs/backend/cli-agent-runtime/src/lib/session-children/session-spawner.service.ts:3914`,
  `libs/backend/cli-agent-runtime/src/lib/session-children/session-handoff.service.ts:1398`.
- Scenario: the successor SDK id resolves, then a child gets its own SDK id while the adoption
  is provisional. `recordOrganization` uses `sdkIdOf(successorTab)`, so it stores the successor
  as parent. The start then fails. `settleAdoption('reverted')` restores only the registry. The
  sidebar groups the child under a session that never started. The open point in `context.md`
  says the parent "can stay empty", which is the milder half.
- Fix: on revert, call `recordAdoptedParent` with the restored parent SDK id for each child
  that has a confirmed SDK id. At least correct the open point.

### m1 (Minor): a Codex child stopped and then closed stays live and now has no tab

- Location: `codex-chat-session-controls.ts:194` (`if (!session) return;`),
  `session-spawner.service.ts:3368`.
- Scenario: Stop button, then close. No end event is sent, so the record stays non-terminal. It
  holds a child slot and counts as remaining work of the parent until the parent closes it or
  the app restarts. This is older behaviour and is listed under the open points.
- Fix (follow-up): send the end event for `user-stop` too, or let the spawner settle a child
  whose tab was closed with no live session.

### m2 (Minor): changed branches and wiring with no test

- `codex-chat-session-controls.ts:206-226`: no test for a refused interrupt, a turn that ended
  first (`!accepted && !busy`), a thrown interrupt, or `tab-close` before a turn id exists.
  `context.md` names the "turn ended first" case as changed.
- `libs/backend/agent-sdk/src/lib/di/register.ts:1508`: no test shows that the adapter gets the
  session-end registry. If it does not, the feature does nothing and no check fails.
- `session-handoff-stored-parent.spec.ts`: no case for a late success after reconciliation, a
  chain A to B to C, `remainingWork` adoption, or a child that ended before the handoff. The
  recorder is a mock, so workspace resolution in the store is not exercised.
- No test joins the Codex end payload to the spawner. By reading, `session.id` is the thread id,
  which equals the child's `sdkSessionId`, so the lookup matches.

## Answers to the review questions

### 1. Descriptors

The only production reader is `chat:agent-sessions`
(`libs/backend/rpc-handlers/src/lib/handlers/chat-rpc.handlers.ts:566`), read by
`AgentSessionAdoptionService.adoptLiveChildren`. It only adds missing tabs. It removes and
updates nothing. An existing tab returns `exists` unchanged, and `agentOrigin` (parent link,
label, branch, worktree, model, effort) is persisted with the tab
(`libs/frontend/chat-state/src/lib/tab-persistence.ts:307`). The outcome is not part of the
descriptor. So a tab that survives a reload loses nothing. A renderer with no persisted tab (a
fresh remote page) no longer gets one for a stopped child; the sidebar row remains.

### 2. Senders of `tab-close`

| Sender | Source sent | Effect on Codex |
| --- | --- | --- |
| Tab or canvas tile close, idle, no other view | `tab-close` | Ends, intended |
| Same, idle, another view | `chat:tab-closed` | Unchanged |
| Tab close during a turn | `tab-close` | Ends, see M1 |
| Background-workspace close, handoff predecessor close | `tab-close` | Ends, intended |
| Tab reset | `tab-reset`, then `internal-abort` | Unchanged |
| Superseded send, pop-out `forceCloseTab` | none | Unchanged |
| Workspace switch, renderer reload | none | Unchanged |
| Workspace removal | `workspace-close` | Unchanged |
| Bot chat tab | released by the bot router | Unchanged |
| Remote page tab close | `tab-close` | Ends, as for Claude |

No double event was found. `held` is read before `close`, which removes the session from the map
synchronously, so a second closer sends nothing. While a session still opens, no event is sent.

The subscribers (child spawner, handoff service, chat session metadata, host routing, context
usage, memory trigger, knowledge injector, Pi hooks, bot adapters) already receive this event for
Claude. A top-level Codex session now gets resume state saved, per-session state released and the
memory trigger run on close. A Codex parent that closes now cancels its queued child starts, as a
Claude parent does. A Codex child that closes now ends after the grace and its parent is told.

### 3. Stored parent

- Reverted handoff: the handoff service writes nothing. See M2 for the spawner write.
- Chain: each kept handoff moves the registry children of that tab and rewrites their rows.
- Late successor SDK id: `onSessionIdResolved` binds and records when the start has settled; an
  earlier id is kept in `pending` and bound at settlement.
- Child that settles during the handoff: an ended record stays in the registry, so it moves. A
  child under `closeOwnership` or already cleared does not move.
- Two workspaces: the hint is the child workspace, and the store prefers the workspace in the
  session metadata. Adoption selects by owner id, not by workspace. Not tested.

### 4. Specs

They prove the main claims: idle and busy close, one event, other causes unchanged, write once
after a kept handoff, no write on failure or revert, and the four listing rules. Gaps are in m2.

Run here, under the verify lock: the two `cli-agent-runtime` specs (2 suites, 313 tests passed,
which includes the imported spawner suite) and the Codex spec (7 passed). The claim "9 of 17 fail
without the change" was not rerun.

## Five logic questions

1. Silent failure: an unwired end registry (m2); the stale stored parent (M2).
2. Unexpected user action: closing one of two views during a turn (M1); Stop then close (m1).
3. Wrong answer from input: none found.
4. Dependency failure: a failed context close still sends one event (tested); a throwing
   recorder does not break the handoff (tested).
5. Not covered by the requirements: old wrong rows and the ended parent row stay, as recorded.

## Residual uncertainty

No real app or database run, no type check or lint run here. The Codex end event carries no tab
id, so tab-keyed role state in `chat-session.service.ts` may stay until the app exits; this was
not verified.

## Verdict

APPROVED. Confidence: MEDIUM.
