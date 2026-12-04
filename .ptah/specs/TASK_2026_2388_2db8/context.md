# Context — GitHub #1577: renderer silent on tab close when session shown elsewhere

## Root cause

**Renderer** (`libs/frontend/chat/src/lib/services/closed-tab-session-ender.service.ts`,
`endSessionIfOrphaned`, line 55): when `isStillDisplayed(sessionId, closed.tabId)` is true
(another tab, canvas tile, or non-tab surface still shows the session), the method returns
with **no RPC at all**. The only RPC this service ever sends is `chat:abort` for the fully
orphaned case.

**Host** keeps two per-tab records that nothing ever clears for a tab that closes while its
session survives elsewhere:
- `ChatFollowUpQueueService.tabSessions` (`libs/backend/rpc-handlers/src/lib/chat/follow-up/chat-follow-up-queue.service.ts:84`,
  `tabId → sessionId`, set by `noteTabSession`, read by `isTabBoundToSession`). No unbind method
  exists except full-session `retireSession` or LRU eviction past 256 entries.
- `ChatStreamBroadcaster.streamEnds` (`chat-stream-broadcaster.service.ts:126`, keyed by
  sessionId, carries `{ tabId, stopped, tabRebound }`). `noteUserStop(id)` already matches by
  either sessionId or `end.tabId`, so it is tab-scoped already — just never called for this case.

**Why it matters** (offline parent delivery, PR #1575): `ChatSessionService.activateOfflineParent`
(`chat-session.service.ts:3067-3134`) declines a resume only when `end.tabRebound` or
`!isTabBoundToSession(sessionId, end.tabId)`. Neither is true for "tab closed, session shown
elsewhere, tab never rebound" — so a later lane completion can resume `S1` straight into the
now-closed tab `T1`, exactly the issue's scenario.

## Fix (minimal, targeted)

Do not reuse `chat:abort` (it ends the whole session — wrong when another tab still shows it).
Add a new, narrow, fire-and-forget RPC: `chat:tab-closed { tabId, sessionId }`.

- **Renderer**: in `endSessionIfOrphaned`, when `isStillDisplayed` is true, send
  `chat:tab-closed` (fire-and-forget, same try/catch/.catch pattern as the existing abort call)
  instead of silently returning. The orphaned branch (`chat:abort`) is unchanged.
- **Host**: new `ChatFollowUpQueueService.clearTabBinding(tabId, sessionId)` — deletes
  `tabSessions.get(tabId)` only if it still equals `sessionId` (avoids a race with the tabId
  being reused for a new session before this notification lands).
- **Host**: new `ChatSessionService.noteTabClosed(params)` — calls
  `followUpQueue?.clearTabBinding(...)` then `streamBroadcaster.noteUserStop(tabId)` (already
  tab-scoped, no change needed there). Returns `{ success }`.
- Register `chat:tab-closed` in `ChatRpcHandlers` (METHODS tuple + `wire(...)`), and the shared
  `ChatTabClosedParams`/`Result` types + schema + `RpcMethodRegistry`/`RPC_METHOD_ENTRIES` entries.

Out of scope (pre-existing, separate): `streamAbortDispatched: true` case already sends a full
`chat:abort` via a different path; `forceClose`/`reset` never end a session by design; decision
#8 note (b) resume/activation race noted by research is a separate deferred item.

## Round-2 fix (Codex review finding)

Codex review (`review-codex.md`, VERDICT: CHANGES_REQUESTED) found a Serious issue: the
original `noteTabClosed` called `streamBroadcaster.noteUserStop(tabId)`, which matches a
record by tabId alone (`end.tabId === id`), regardless of which session currently owns it. A
late-arriving (fire-and-forget) `chat:tab-closed` naming a stale `(tabId, sessionId)` pair
could therefore mark a *different*, unrelated session's active run or stream-end record as
stopped if that tabId was later reused by another session.

Fix: added `ChatStreamBroadcaster.noteTabClosed(tabId, sessionId)` — looks up the run/end by
the relevant key and only mutates it when the OTHER half of the pair also matches (mirrors the
race guard already in `clearTabBinding`). `ChatSessionService.noteTabClosed` now calls this
instead of `noteUserStop`. Added 3 regression tests in
`chat-stream-broadcaster.service.spec.ts` proving cross-session isolation for both the
active-run and stream-end-record paths.

## Files touched
- `libs/frontend/chat/src/lib/services/closed-tab-session-ender.service.ts` (+ spec)
- `libs/backend/rpc-handlers/src/lib/chat/follow-up/chat-follow-up-queue.service.ts` (+ spec)
- `libs/backend/rpc-handlers/src/lib/chat/session/chat-session.service.ts` (+ spec)
- `libs/backend/rpc-handlers/src/lib/chat/streaming/chat-stream-broadcaster.service.ts` (+ spec)
- `libs/backend/rpc-handlers/src/lib/handlers/chat-rpc.handlers.ts` (+ spec)
- `libs/backend/rpc-handlers/src/lib/handlers/chat-rpc.schema.ts` (+ spec)
- `libs/shared/src/lib/types/rpc/rpc-chat.types.ts`
- `libs/shared/src/lib/types/rpc.types.ts`
