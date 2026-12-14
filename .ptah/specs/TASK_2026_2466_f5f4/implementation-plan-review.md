# Gate 2 architecture recheck — revision 1

**Verdict — REVISE**

**Only original finding 1 is Blocking.** Findings 3, 5 and 6 remain Serious.
This is the final review round. Numbers below refer to the original findings.
Plan references are to `TASK_2026_2466_f5f4/implementation-plan.md`.

## Required changes

### 1. Blocking — Reject Git helper addresses before the scp shorthand check (B4, P2-D19).

`rpc-git.types.ts:911-926` exposes both URLs. `git-rpc.handlers.ts:1146-1160` delegates to
`git-info.service.ts:3602-3605,3613-3641`, which copies the fetch and push strings verbatim.
I tested the exact expression at plan lines 368-374. It accepts both `ext::cmd` and
`helper::token=shortvalue` because the second colon can start the path. The latter passes
the final checks at lines 391-398 too. The embedded token is short and is part of a string,
not an object field. This exposes opaque helper arguments and contradicts the required
`'(hidden)'` result at lines 408-409. Reject the `<transport>::<address>` form before
scp matching. Test both URL fields with a short opaque credential and retain the ordinary
`git@github.com:org/repo.git` control.

### 3. Serious — Count literal configuration writes and calls to permission writers (B2, P2-D18).

Plan lines 247-278 count `setConfiguration` only for dynamic keys. The literal-key sink list
omits that method and names the RPC field `mcpExternalCallerAccess` instead of the stored
key `mcp.externalCallerAccess`. The existing write at `agent-rpc.handlers.ts:1121-1133`
is therefore invisible. Its separate runtime update runs only when the service is registered.
A new literal write to `autopilot.enabled` via the same API also escapes the census.
A second RPC calling `saveCliLaneDefaults` would likewise change no sink count. The call is
at `agent-rpc.handlers.ts:1070-1080`, while both writes stay in
`agent-config/cli-lane-defaults-config.ts:224-237`. A reason recorded for that helper
cannot detect a new caller. Include literal permission keys at argument two of
`setConfiguration` and bind calls to reviewed permission-writing helpers to their owners.
Add negative fixtures for both cases alongside the direct writer at plan lines 279-284.
Parent `task-description.md:1129-1132` requires a missing method evaluator to fail the test.

### 5. Serious — Project the actual queue response envelope (B4/B6, P2-D21).

Plan lines 375-390 require an array and throw on any other response. The array is
`data.items`. `rpc-chat.types.ts:289-297` defines an object and
`chat-rpc.handlers.ts:573-586` returns that object even for an empty queue or a receipt
lookup. Only `chat-follow-up-queue.service.ts:461-466,585-586` returns the bare list.
As written, every successful remote list or receipt lookup becomes a generic failure.
Validate and rebuild `ChatQueuedListResult`, project attachments inside `items`, and preserve
the typed optional `receipt`, `receiptErrorCode` and `receiptCommitted` fields. Drive both
a populated list and an empty-items receipt lookup through the real redaction.

### 6. Serious — Release files on the owning message's completion (B6, P2-D24).

Plan lines 770-798 poll receipts at session turn ends. In the plan's own test at lines
816-818, B is queued when A ends. If B is delivered afterward, B's end is the first time
the poll sees delivery. It only sets `inTurnSince`, leaving B's files charged against
quota until another turn or the idle sweep. A full batch can block the next upload
(lines 722-724). `sdk-hook.schemas.ts:78-103` supplies no message ID, and
`chat-follow-up-queue.service.ts:55-56,218-225,408-416,540-553` can prune a delivered
receipt after ten minutes. Its absence does not prove withdrawal.
Also, `rpc-chat.types.ts:247-255` and `chat-session.service.ts:2554-2566` explicitly allow
`settled: true` before the reply. Waiting for a subsequent end misses that completion.
Track the owning turn at admission or delivery, handle an already-settled reply immediately,
and release once on its terminal outcome, including failure or cancellation. Failure has a
separate notification at `session-lifecycle-notifier.ts:132-134,143-159`. Test both delivery
orders around A's end, B completing without a third turn, and completion before reply.
Reserve the one-hour unused rule for unused files. Session inactivity alone cannot establish
completion of an active message (parent `task-description.md:1146-1152`).
