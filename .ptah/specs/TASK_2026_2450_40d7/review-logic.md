# Logic review — `ptah_session_clear_finished` `closeTabs`

Verdict: **Not accepted** — 1 Blocking, 1 Serious, 1 Moderate, 0 Minor.

Reviewed the uncommitted diff and the new files (spawner, coordinator, RPC, Electron DI, renderer close path) against the handoff predecessor closer. Electron registers `ChildTabCloseCoordinator` and `CLI_AGENT_RUNTIME_TOKENS.CHILD_TAB_CLOSER` in `apps/ptah-electron/src/di/phase-4-handlers.ts` the same way as `SessionHandoffCloser`. `session:childTabsCloseResult` is on `SessionRpcHandlers.METHODS`, the RPC allow-list, and the method-enumeration spec. CLI does not register the closer; `getActiveWebviews()` there is empty, and a missing or throwing closer becomes `not-open` without throwing.

## Blocking

### Unsent composer text, files, and images are closed and then deleted

- **Where**: `libs/frontend/chat-state/src/lib/child-tab-close.service.ts:89`; `libs/frontend/chat/src/lib/services/child-tabs-close-request.service.ts:59-64`; draft store `libs/frontend/chat/src/lib/services/composer-draft.store.ts:27-30` and `:37-42`; writer `libs/frontend/chat/src/lib/components/molecules/chat-input/chat-input.component.ts:1054-1069` and `:1105-1126`.
- **Defect**: The close guard treats `tab.isDirty` as unsent input. Production never sets `isDirty` to true (tab creation and reset only write `false`). The chat composer stores the unsent message in `ComposerDraftStore`, keyed by tab id, and the effect in `ChatInputComponent` saves text, files, and images on every change, including when the user switches tabs. `closeIfSafe` does not read that store. The request service's `extraBlocker` only checks a pending permission. A loaded, non-dirty child tab with a typed draft, attached files, or pasted images is closed. `ComposerDraftStore` subscribes to `onTabClosed` and deletes that tab's draft, so the close destroys the unsent input. The same hole exists on a background-workspace tab: the store is global by tab id, and `blockerOf` still only sees `isDirty`.
- **Spec gap**: `child-tab-close.service.spec.ts` and `child-tabs-close-request.service.spec.ts` set `isDirty: true` and never put an entry in `ComposerDraftStore`, so they pass while the real draft is closed.
- **Fix**: In `ChildTabsCloseRequestService`, before calling `closeIfSafe`, treat a stored draft as `unsent-input` when `text` is non-empty or `files` or `images` has any entry (do not trim; the store keeps whitespace). Keep that check in the chat library so `chat-state` does not depend on the composer. Add a request-service test that a store entry blocks `closeTab` and that an empty store still closes.

## Serious

### A missing session id skips the mismatch guard and can close another conversation

- **Where**: `libs/frontend/chat-state/src/lib/child-tab-close.service.ts:35-40`, then `:47-50`. Handoff comparison: `libs/frontend/chat/src/lib/services/auto-handoff-source-closer.service.ts:78-105`.
- **Defect**: The guard returns `session-mismatch` only when both ids are non-empty and differ. Two cases fall through and close:
  1. The request names an SDK id and the tab's `claudeSessionId` is null or `''`. `detachSessionAndMarkLoaded` (`tab-manager.service.ts:2641-2646`) does this on purpose: status becomes `loaded`, the session id is cleared, and the messages stay. Those messages are not an unsent draft, a live turn, or a queued follow-up, so `blockerOf` allows the close. `closeTab(tab.id, true)` then drops the tab. Detach runs because the session file is already gone, so the open tab can be the only copy of that transcript.
  2. The request's `sessionId` is null (the spawner sends `sdkSessionId ?? null` from the pre-remove snapshot in `session-spawner.service.ts:2111-2117`) and the tab is bound to some session. The `expectedSessionId !== null` clause skips the check entirely, so a tab bound to another id is closed. The shared contract says a tab bound to another id is kept (`agent-session.ts:122`).
- The second check does not save this. The active path calls `closeTab(tab.id, true)` with no expected id. The background path calls `closeTabAcrossWorkspaces(tab.id, tab.claudeSessionId)`, so that method's equality check compares the tab to itself. Handoff requires `predecessorSdkId === null ? tab.claudeSessionId == null : tab.claudeSessionId === predecessorSdkId` and refuses the close otherwise.
- **Spec gap**: "closes an unbound tab" only covers expected `null` with a null `claudeSessionId`. "keeps a tab bound to another session" uses two non-empty ids. Neither covers null-versus-set.
- **Fix**: Use the handoff predicate, and pass that same expected id into the close call so a re-read cannot close a rebound tab. `expected === null` and `claudeSessionId === null` still closes, which is what the unbound-tab test covers.

## Moderate

### One webview's `skipped` settles the batch and drops a later `closed`

- **Where**: `libs/backend/rpc-handlers/src/lib/handlers/child-tab-close-coordinator.ts:65-72`.
- **Defect**: Merge priority is closed, then skipped, then not-open. `finish` also runs when every tab is already not `not-open`, before `replies >= expected`. A first reply of `skipped` for every tab completes the promise and `complete` rejects the rest. Broadcast is not cancelled, so another webview can still close the tab and its `closed` reply is ignored. The tool can say the tab was kept open after another view closed it. The reverse (a later `skipped` after `closed`) is fine, because `closed` is not replaced. Electron's adapter returns at most one webview id (`webview-manager-adapter.ts:90-92`), so this does not change today's Electron result. The coordinator is written and tested for N webviews (`child-tab-close-coordinator.spec.ts` uses 3), and the VS Code manager really does broadcast to every panel. The early-finish test never sends `closed` after a reply that already filled every tab, so the suite locks in the wrong priority.
- **Fix**: Finish early only when every tab is `closed`, or when `replies >= expected`, or on the timeout. Leave a `skipped` tab in place so a later `closed` still wins. Do not overwrite a settled `closed` from the broadcast `catch` (that path already no-ops if `finish` has run; keep it that way).

## Minor

None.

## Hunt items with no defect

- `closeTabs` false or absent calls `clearFinished` and does not add `tabs`. `joinBlocks` drops empty lines, so the tool text stays the cleared and skipped lines only.
- Close targets are `result.cleared` only, with SDK ids copied from `childrenOf` before `removeEnded`. Live, held-completion, unknown, and not-a-child ids are not in that list, so they get no close message.
- Permission prompts are checked in the request service via `hasPendingPermissionForTab`. Live (`streaming`, `resuming`, `switching`), background (`awaiting-background`, `sleeping`, `pendingBackgroundTasks`), queued follow-ups (`QueuedFollowUpStore.forTab`), and command-center tabs are skipped before `closeTab`. `closeTab(..., true)` is only reached after those checks, and it does not prompt. A background tab with no session id returns `close-rejected` and stays open.
- The closer's absence or throw is caught in `closeClearedTabs` and reported as `not-open`. `clearFinishedAndCloseTabs` does not throw on that path.
- RPC zod is strict: UUID `requestId`, at most 50 results, no extra keys, `closed`/`not-open` cannot carry `reason`, and an unknown skip reason is `INVALID_PARAMS`. The renderer caps the same 50. Unknown `requestId` returns `accepted: false`. A late reply after `finish` finds no pending entry. The timeout clears its timer.
- Session-id fallback that closes a different tab id when the requested id is absent and the SDK id matches is intentional: `child-tab-close.service.spec.ts` "finds the tab by the expected session id", same idea as handoff's locate-by-session fallback. It is not a separate defect. The null-id hole above is the mismatch bug.
