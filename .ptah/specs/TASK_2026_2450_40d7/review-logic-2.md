# Logic re-review — `closeTabs` fix pass

Verdict: **APPROVED**

Re-read only the close service, the request service, the coordinator, and their specs. `ComposerDraftStore` and `closeTab` / `closeTabAcrossWorkspaces` were checked as the contracts those fixes call. No new findings.

## Earlier findings

### Blocking — unsent composer draft is closed

Fixed. `ChildTabsCloseRequestService.blockerOf` (`child-tabs-close-request.service.ts:79-86`) reads `ComposerDraftStore.get(tabId)` and returns `unsent-input` when `text` is non-empty or `files` or `images` has an entry. Whitespace is not trimmed (`'  '` stays truthy). An empty draft does not block.

The key is the resolved tab id. `closeIfSafe` passes the found `TabState` into `extraBlocker` (`child-tab-close.service.ts:39-40`, `child-tabs-close-request.service.ts:64-66`). The store is one map keyed by tab id (`composer-draft.store.ts:33-41`). The composer saves under `draftTabId`, which is the tile `SESSION_CONTEXT` tab id or `activeTabId`, including a tab later parked in another workspace (`chat-input.component.ts:1052-1122`). A background tab is not stored under a second key, and the draft check runs before the workspace branch, so that tab is kept.

Specs: text, whitespace, files-only, images-only stay open; an empty store entry still closes (`child-tabs-close-request.service.spec.ts:109-127`).

### Serious — null session id skips the mismatch guard

Fixed. The guard is `(tab.claudeSessionId || null) !== expectedSessionId` (`child-tab-close.service.ts:35-38`). An empty id counts as unbound.

- Expected SDK id, tab `null` or `''`: mismatch, tab stays. Covers a detached transcript.
- Expected `null`, tab bound: mismatch, tab stays. Covers the spawner snapshot `sessionId: null` while the tab is bound.
- Expected `null`, tab `null`: closes on the active workspace. A background tab with no session id still returns `close-rejected` (`child-tab-close.service.ts:47-51`).

The background close passes the id captured after that check into `closeTabAcrossWorkspaces`, which re-reads and refuses a rebound tab (`tab-manager.service.ts:1624-1628`). The active path calls `closeTab(tab.id, true)`. That method has no expected-id parameter. With confirmation skipped it removes the tab before its first await, so nothing can rebind the tab between the guard and the removal. Same shape as `closeHandoffPredecessor`.

Specs: bound tab with expected `null`; detached `null` and `''` when a session is expected; unbound active close (`child-tab-close.service.spec.ts:122-184`).

### Moderate — one `skipped` reply settles the batch

Fixed. A reply no longer finishes the batch just because every tab has left `not-open`. Finish runs when `replies >= expected`, every tab is `closed`, the timeout fires, or the broadcast fails (`child-tab-close-coordinator.ts:55-81`).

Merge: `closed` is never replaced; `not-open` does not replace a prior result; `closed` replaces `skipped`; `skipped` replaces only `not-open` (`child-tab-close-coordinator.ts:63-68`). A later `closed` still wins after an earlier all-`skipped` reply. The broadcast `catch` returns when `pending` is already gone, so it does not overwrite a settled `closed`.

`finish` deletes the pending entry before `clearTimeout` and `resolve`. A second `finish` (timeout, catch, or a late `complete`) sees the delete fail and returns. `complete` of an unknown or finished id returns false and does not call the handler. Zero webviews return `not-open` with no timer and no map entry. No timer or pending-map leak on the success, timeout, or broadcast-failure paths.

Specs: later `closed` after a full `skipped` reply; early finish only once every tab is `closed`; timeout clears the pending id; broadcast failure keeps an already recorded `closed` (`child-tab-close-coordinator.spec.ts:40-102`).

## Regression hunt

No defect.

- Draft lookup uses the found tab id, the same key `ComposerDraftStore.save` / `get` use for the active tab, a tile, and a tab that remains after a workspace switch.
- Expected `null` against a bound tab is `session-mismatch`, not a close.
- Coordinator early-finish and merge do not drop a later `closed`, and `finish` always clears the timer it armed.
