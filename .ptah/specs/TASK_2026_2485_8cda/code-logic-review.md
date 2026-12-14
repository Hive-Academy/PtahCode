# Code Logic Review — Phase A (`TASK_2026_2485_8cda`)

Reviewed commit: `3f13d3b049` (`git diff main...HEAD`, 30 files changed: 20 code/spec files, 10 task-spec files).

## Verdict

**REVISE**

Score: **5/10** (real gaps). The stage predicate (`reachesAutoHandoffStage`), settings default (`tightenWindowTokens: 200_000`), and advisory wording are clean and well-wired, separating this from a 3–4 (foundational defects). However, three **Serious** behavioral defects in the new `next-turn` automatic advisory lifecycle prevent a 7–8 (sound):

1. Delivered automatic advisories never append a user message bubble or prompt boundary to the live transcript.
2. Pressing **Stop** (`chat:abort`) while an automatic advisory is queued withdraws it, releases the claim, and causes the coordinator to immediately start a brand-new turn on the stopped session.
3. A `withdrawn` push arriving during an in-flight `chat:queued-withdraw` RPC that fails or returns `withdrawn: false` settles `'withdrawn'` (releasing the claim) while returning `false` to `cancelAutoHandoff()`, causing an immediate re-fire after the user clicked Cancel.

## Findings

### 1. [Serious] Delivered automatic advisory never appends a user bubble or prompt boundary to the live transcript

- **Location**:
  - `libs/frontend/chat/src/lib/services/chat-store/follow-up-queue.service.ts:418-423` (`submitAutomaticBudgetAdvisory`)
  - `libs/frontend/chat/src/lib/services/chat-store/follow-up-queue.service.ts:465-468` (`checkBudgetAdvisoryReceipt`)
  - `libs/frontend/chat/src/lib/services/chat-store/follow-up-queue.service.ts:602-605` (`handleStateEvent`)
  - `libs/frontend/chat/src/lib/services/chat-store/follow-up-queue.service.ts:659-663` (`handleConsumedPrompt`)
  - `libs/frontend/chat/src/lib/services/chat-store/follow-up-queue.service.ts:527-538` (`settleBudgetAdvisory`)
- **Failure scenario**:
  - Previously, automatic advisories were sent through `MessageSenderService.sendBudgetAdvisory` → `runContinueConversation` (`libs/frontend/chat/src/lib/services/message-sender.service.ts:1043-1055,1193-1205`), which appended the `role: 'user'` `ExecutionChatMessage` and called `streamingHandler.recordUserPromptBoundary(activeTabId, userMessage)`.
  - `MessageSenderService.submitQueuedFollowUp` explicitly writes nothing to the tab (`message-sender.service.ts:956-958`: *"Writes nothing to the tab: no bubble, no status, no abort controller. The caller (`FollowUpQueueService`) shows the item in the composer queue and appends the bubble on delivery."*).
  - For regular composer follow-ups, `FollowUpQueueService.deliver()` (`follow-up-queue.service.ts:1151-1159`) calls `appendDeliveredBubble(entry, consumedAt)` (`:1176-1192`), which appends the user bubble (deduplicated by `clientMessageId`) and calls `recordUserPromptBoundary`.
  - For automatic budget advisories, all four delivery paths call only `settleBudgetAdvisory(entry, 'delivered')`, which deletes the entry and invokes `entry.onSettled('delivered')` without appending a bubble or recording a prompt boundary.
  - Because `placeFinalizedTrees` (`libs/frontend/chat-streaming/src/lib/message-finalization.service.ts:38-43,74-81`) skips SDK user echo roots that do not match an existing `role: 'user'` message `id`, and `StreamingHandlerService.acknowledgeUserEcho` (`libs/frontend/chat-streaming/src/lib/streaming-handler.service.ts:166-188`) only updates an existing bubble, **no user bubble appears in the live chat transcript when an automatic handoff advisory is delivered**. The agent abruptly starts executing `/session-handoff` with no visible prompt or turn-boundary anchor until the session is reloaded from disk.
- **Suggested fix**:
  - Generalize `appendDeliveredBubble` to accept `{ tabId, sessionId, clientMessageId, content, options? }` and call it whenever an automatic advisory settles as `'delivered'` (passing `timestamp` from `handleConsumedPrompt` at `:657-661`, and `undefined` from the other three paths). `appendDeliveredBubble` already deduplicates on `message.id === entry.clientMessageId` (`:1179`) and checks `tab.claudeSessionId === entry.sessionId` (`:1178`).

### 2. [Serious] Pressing Stop while an automatic advisory is queued immediately starts a new turn on the stopped session

- **Location**:
  - `libs/frontend/chat/src/lib/services/chat-store/follow-up-queue.service.ts:606-612` (`handleStateEvent` `'withdrawn'`)
  - `libs/frontend/chat/src/lib/services/chat-store/follow-up-queue.service.ts:824-834` (`restoreAfterStop`)
  - `libs/frontend/chat/src/lib/services/session-auto-handoff-coordinator.service.ts:157-225` (`candidates`)
  - `libs/frontend/chat/src/lib/services/session-auto-handoff-coordinator.service.ts:358-373` (`onSettled`)
- **Failure scenario**:
  1. A streaming session reaches `handoff` or `limit`. The coordinator claims it and `FollowUpQueueService` submits the automatic advisory with `queueIntent: 'next-turn'`; it sits in `phase = 'queued'` in the backend queue.
  2. The user presses **Stop** (`ConversationService.abortCurrentMessageFor`, `conversation.service.ts:178-223`).
  3. The backend (`chat-session.service.ts:3110-3112`) calls `withdrawAllForStop(sessionId)` (removing the advisory, broadcasting `chat:queued-message-state` `{ state: 'withdrawn' }`, and returning it in `result.data.withdrawn`), then interrupts the running turn so the session becomes idle.
  4. `FollowUpQueueService` settles the advisory as `'withdrawn'` (via `handleStateEvent` or `restoreAfterStop`) without restoring it to the composer.
  5. `settleBudgetAdvisory` calls `entry.onSettled('withdrawn')`, which runs `this.autoHandoff.release(sessionId)` (`session-auto-handoff-coordinator.service.ts:371`), deleting the session's claim.
  6. Once `endStop(sessionId)` clears `stopWithdrawals`, `SessionAutoHandoffCoordinatorService`'s reactive `effect()` re-runs (triggered by the `_entries` signal deletion and the tab idling). `candidates()` sees `reachesAutoHandoffStage(budget.stage) === true`, `autoHandoff === true`, `hasTurnActivity(sessionId) === true`, and `entry === null`, so it immediately calls `fire()` → `enqueueBudgetAdvisory()` → `submitAutomaticBudgetAdvisory()`.
  7. Because the stopped session is now idle with a fresh `stopGeneration`, `submitQueuedFollowUp` immediately admits the advisory and **launches a new handoff turn right after the user clicked Stop**, directly contradicting Stop's invariant (`follow-up-queue.service.ts:790`, `chat-session.service.ts:3107-3109`: no queued item may start a turn after an interrupt).
- **Suggested fix**:
  - Distinguish Stop-driven withdrawals (including `data?.cancelled === true` at `follow-up-queue.service.ts:424-425`, Stop pushes at `:607-611`, and Stop reply withdrawals at `:827-833`) from stage-drop withdrawals, e.g. by reporting a distinct outcome (`'stopped'` vs `'withdrawn'`). When an automatic advisory is withdrawn by Stop, do not immediately re-fire into the stopped session — either cancel the automatic handoff for the session (user keeps the manual "Wrap up & hand off" button) or suppress re-arming until a new user turn runs.

### 3. [Serious] `withdrawnDuringRequest` race in `withdrawQueuedBudgetAdvisory` releases the claim instead of cancelling, causing immediate re-fire after Cancel

- **Location**:
  - `libs/frontend/chat/src/lib/services/chat-store/follow-up-queue.service.ts:261-280` (`withdrawQueuedBudgetAdvisory`)
  - `libs/frontend/chat/src/lib/services/chat-store/follow-up-queue.service.ts:606-612` (`handleStateEvent`)
  - `libs/frontend/chat/src/lib/services/session-budget-actions.service.ts:244-253` (`cancelAutoHandoff`)
- **Failure scenario**:
  1. An automatic advisory is in `phase = 'queued'`. The user clicks **Cancel** → `cancelAutoHandoff()` calls `withdrawBudgetAdvisory(queued)` → `withdrawQueuedBudgetAdvisory(entry)` sends `chat:queued-withdraw`.
  2. The backend withdraws the item and broadcasts `chat:queued-message-state` `{ state: 'withdrawn' }`.
  3. `handleStateEvent` (`:607-609`) sees `advisory.withdrawal && !this.stopWithdrawals.has(event.sessionId)`, sets `advisory.withdrawnDuringRequest = true`, and returns without settling.
  4. If the `chat:queued-withdraw` RPC then times out, rejects, or resolves with `{ success: false }` / `{ data: { withdrawn: false } }` (e.g. IPC timeout after backend removal, or a concurrent withdrawal winning first), `.then` (`:267`) or `.catch` (`:274`) resolves `entry.withdrawal` to **`false`**.
  5. `.finally` (`:275-278`) still executes `if (entry.withdrawnDuringRequest) this.settleBudgetAdvisory(entry, 'withdrawn')`, which invokes `onSettled('withdrawn')` → `this.autoHandoff.release(sessionId)` (deleting the claim).
  6. Meanwhile `cancelAutoHandoff()` (`session-budget-actions.service.ts:250`) receives `false` from `await withdrawal` and returns early **without** calling `this.autoHandoff.cancel(sessionId)`.
  7. Because the session is still at `handoff`/`limit` and its claim was released rather than cancelled, `SessionAutoHandoffCoordinatorService` immediately re-fires and queues a new automatic handoff right after the user cancelled it.
- **Suggested fix**:
  - Check `entry.withdrawnDuringRequest` inside both `.then` and `.catch` before returning `false`: if `entry.withdrawnDuringRequest` is true (a non-Stop backend `withdrawn` push already confirmed removal of this `clientMessageId`), settle as `'withdrawn'` and resolve `entry.withdrawal` to `true` so `cancelAutoHandoff()` transitions the session to `'cancelled'`.

### 4. [Moderate] Cancel or stage-drop withdrawal while `phase === 'sending'` is silently ignored and leaves the advisory queued in the backend

- **Location**:
  - `libs/frontend/chat/src/lib/services/chat-store/follow-up-queue.service.ts:251-259` (`withdrawBudgetAdvisory`)
  - `libs/frontend/chat/src/lib/services/chat-store/follow-up-queue.service.ts:404-418` (`submitAutomaticBudgetAdvisory`)
  - `libs/frontend/chat/src/lib/services/session-auto-handoff-coordinator.service.ts:264-271` (`withdrawStale`)
- **Failure scenario**:
  - Before this change, `phase === 'sending'` only occurred on an idle, quiet session when starting the turn immediately (`sendBudgetAdvisory`). Now `submitAutomaticBudgetAdvisory` enters `phase = 'sending'` immediately on a `setTimeout(..., 0)` tick while the session is busy streaming, just to enqueue the item in the backend's `next-turn` queue, while the banner already displays **"Automatic handoff queued · Cancel"**.
  - **Cancel during `sending`**: If the user clicks Cancel while `submitQueuedFollowUp` is in flight, `withdrawBudgetAdvisory` (`:253`) returns `false` synchronously, and `cancelAutoHandoff()` returns without cancelling. Moments later `submitQueuedFollowUp` resolves with `queueState: 'queued'` (`:416-417`), leaving the uncancelled advisory queued in the backend to fire at the turn boundary.
  - **Stage drop during `sending`**: If the budget stage drops below `handoff` (or `autoHandoff` is turned off) while `submitQueuedFollowUp` is in flight, `withdrawStale` (`session-auto-handoff-coordinator.service.ts:264`) receives `false`, logs *"a turn already took it"*, and exits. When `submitQueuedFollowUp` resolves with `queueState: 'queued'`, `submitAutomaticBudgetAdvisory` (`:416-417`) does **not** re-check `this.budgetAdvisoryStillApplies(entry)`, so the stale advisory remains queued until the next polling timer tick (up to 30s). If the running turn ends before that tick, the stale advisory is erroneously delivered.
- **Suggested fix**:
  - Track a pending withdrawal request (`pendingWithdraw`) on `entry` while `phase === 'sending'` so `withdrawBudgetAdvisory` awaits completion of `submitQueuedFollowUp` and immediately calls `withdrawQueuedBudgetAdvisory(entry)` if the item landed in `'queued'` or `'confirming'` (returning `false` only if it was already admitted).
  - Also re-check `if (!this.budgetAdvisoryStillApplies(entry))` immediately upon transitioning to `entry.phase = 'queued'` in `submitAutomaticBudgetAdvisory` and trigger `withdrawQueuedBudgetAdvisory(entry)` right away instead of waiting for the next polling interval.

### 5. [Moderate] Tab close/rebind or session adoption in another tab breaks automatic advisory tracking

- **Location**:
  - `libs/frontend/chat/src/lib/services/chat-store/follow-up-queue.service.ts:452-478` (`checkBudgetAdvisoryReceipt`)
  - `libs/frontend/chat/src/lib/services/chat-store/follow-up-queue.service.ts:521-525` (`budgetAdvisoryStillApplies`)
  - `libs/frontend/chat/src/lib/services/chat-store/follow-up-queue.service.ts:595-616` (`handleStateEvent`)
  - `libs/frontend/chat/src/lib/services/chat-store/follow-up-queue.service.ts:1194-1216` (`onTabClosed`, `forgetRemovedTabs`)
- **Failure scenario**:
  - **Closed or rebound tab**: `onTabClosed` and `forgetRemovedTabs` never clean up `this.budgetAdvisories`. When a tab is closed or rebound to another session while an automatic advisory is `phase = 'queued'`, `checkBudgetAdvisoryReceipt` (`:452-453`) evaluates `!this.budgetAdvisoryStillApplies(entry)` as `true` (because `findTab(entry.tabId)?.claudeSessionId !== entry.sessionId`) and calls `chat:queued-withdraw` with the old `tabId`. On the backend, `ChatFollowUpQueueService.withdraw` (`chat-follow-up-queue.service.ts:475`) calls `assertTabOwnsSession(sessionId, tabId)` and throws `SESSION_NOT_FOUND`. `withdrawQueuedBudgetAdvisory` catches it and returns `false`, then `checkBudgetAdvisoryReceipt` falls through to `lookupReceipt` (`:457`), which skips `assertTabOwnsSession` (`chat-rpc.handlers.ts:582-586`) and returns `state: 'queued'`, resetting `receiptMisses = 0`. Every 30 seconds until the session delivers or ends, the service fires a failing `chat:queued-withdraw` RPC and logs a warning.
  - **Session adopted by another tab (`adoptTab`)**: When a second tab `tab-2` resumes the live session, backend `adoptTab` (`chat-follow-up-queue.service.ts:610-628`) transfers `bindings` and `receiptOwners` from `tab-1` to `tab-2`, so subsequent `chat:queued-message-state` pushes carry `event.tabId = 'tab-2'`. `handleStateEvent` (`follow-up-queue.service.ts:596`) checks `advisory.tabId === event.tabId` and drops the push. `checkBudgetAdvisoryReceipt` then calls `lookupReceipt` with the old `tab-1`; backend `receipt()` (`chat-follow-up-queue.service.ts:412`) checks `owner !== tabId` and returns `undefined`. After 3 misses (`COMMITTED_MISS_LIMIT`), the advisory is settled as `'failed'`, displaying **"Handoff failed"** in `tab-2` even if the handoff was actually delivered.
- **Suggested fix**:
  - In `handleStateEvent`, match automatic advisories by `(event.sessionId, event.clientMessageId)` without rejecting on `tabId` mismatch (matching `handleConsumedPrompt` at `:660`), and update `entry.tabId` or resolve the current tab for `sessionId` when another tab owns the session.
  - Do not retry `chat:queued-withdraw` indefinitely on every 30s tick after a closed/rebound tab receives a tab-ownership refusal; either settle/detach the local tracker when no mounted tab holds `sessionId`, or separate "stage/setting no longer applies" from "tab moved on".

### 6. [Minor] Multi-microtask unclaimed gap between `settleBudgetAdvisory('withdrawn')` and `autoHandoff.cancel()` on async Cancel

- **Location**:
  - `libs/frontend/chat/src/lib/services/chat-store/follow-up-queue.service.ts:266-278` (`withdrawQueuedBudgetAdvisory`)
  - `libs/frontend/chat/src/lib/services/session-budget-actions.service.ts:249-252` (`cancelAutoHandoff`)
- **Failure scenario**:
  - On a successful `chat:queued-withdraw`, `.then()` (`:268`) calls `this.settleBudgetAdvisory(entry, 'withdrawn')` → `entry.onSettled('withdrawn')` → `this.autoHandoff.release(sessionId)`, mutating `SessionAutoHandoffService._entries` to delete the claim.
  - Because `.catch()` and `.finally()` are chained after `.then()`, `cancelAutoHandoff()` does not resume after `await withdrawal` to call `this.autoHandoff.cancel(sessionId)` (`:251`) until subsequent microtasks.
  - If Angular's microtask-scheduled effect runs in that gap, `SessionAutoHandoffCoordinatorService` observes `entry(sessionId) === null` at `handoff`/`limit` and launches a redundant `fire()` (`skill.probe()`). Although `claim()` later stops it once `cancel()` runs, a transient probe failure during that redundant attempt calls `deferAttempt()` on a cancelled session.
- **Suggested fix**:
  - Pass an option or callback (e.g. `withdrawBudgetAdvisory(ref, { silent: true })` or `cancelBudgetAdvisory`) so user-initiated Cancel marks `autoHandoff.cancel(sessionId)` before/instead of triggering the `release()` callback, eliminating the unclaimed window altogether.

### 7. [Minor] Reloading the renderer (or opening a second window) while an automatic advisory is queued on the backend leaks it into the composer queue

- **Location**:
  - `libs/frontend/chat/src/lib/services/chat-store/follow-up-queue.service.ts:669-688` (`reconcile`)
- **Failure scenario**:
  - `reconcile` excludes automatic advisories from `QueuedFollowUpStore` using only the in-memory `this.budgetAdvisories` map (`:682-685`).
  - Because the backend `QueuedFollowUpSnapshot` carries no marker distinguishing an automatic budget advisory from a user composer follow-up, if the renderer reloads (or a second window opens the session) while an automatic advisory is still held in the backend queue, `chat:queued-list` returns it and `this.store.reconcile(...)` inserts it into the user's composer queue (`QueuedFollowUpStore`). From there, pressing Stop or Withdraw restores the automatic advisory text into the composer input.
- **Suggested fix**:
  - Either tag automatic budget advisories on the backend (so `chat:queued-list` / `chat:abort` can omit them from composer reconciliation/restoration across reloads) or record the active automatic `clientMessageId` in `sessionStorage` alongside the manual wrap-up key so `reconcile` recognizes it after reload.

## Callers Checked

Searched with `ptah_lsp_references` and `ptah_inspect` (`grep`) across the entire worktree (including `*.html` templates and files outside the diff).

### `cancelAutoHandoff` (now `async cancelAutoHandoff(): Promise<void>`)

| Caller | Location | Return-type / async handling | Status |
| --- | --- | --- | --- |
| `SessionBudgetBannerComponent` template `(click)` | `libs/frontend/chat/src/lib/components/molecules/notifications/session-budget-banner.component.ts:123,201` | Emits Angular `output<void>()` (`cancelAutoHandoff.emit()`). | Works. (Note: Cancel button stays enabled while RPC is pending; double-click is deduplicated by `if (entry.withdrawal) return entry.withdrawal` at `follow-up-queue.service.ts:262`, and `cancel()`/`setWrapUpSent()` are idempotent.) |
| `ChatViewComponent` template | `libs/frontend/chat/src/lib/components/templates/chat-view.component.html:150` | `(cancelAutoHandoff)="onBudgetCancelAutoHandoff()"` | Works. |
| `ChatViewComponent.onBudgetCancelAutoHandoff` | `libs/frontend/chat/src/lib/components/templates/chat-view.component.ts:1803-1805` | `void this._budgetActions.cancelAutoHandoff();` | Works. No unhandled rejection on normal paths because `withdrawQueuedBudgetAdvisory` catches RPC errors and resolves to `false`. (Using `SessionId.safeParse` at `follow-up-queue.service.ts:265` instead of `SessionId.from` would also guard against a synchronous throw on a malformed id.) |
| `session-budget-actions.auto-handoff.spec.ts` | `libs/frontend/chat/src/lib/services/session-budget-actions.auto-handoff.spec.ts:109,122,130,141` | All 4 calls `await` the promise. | Works. |
| `session-budget-actions.service.spec.ts` | `libs/frontend/chat/src/lib/services/session-budget-actions.service.spec.ts:195,208,222` | All 3 calls `await` the promise. | Works. |

### `withdrawBudgetAdvisory` (now returns `boolean | Promise<boolean>`)

| Caller | Location | Return-type / async handling | Status |
| --- | --- | --- | --- |
| `FollowUpQueueService.withdrawManualBudgetAdvisory` | `libs/frontend/chat/src/lib/services/chat-store/follow-up-queue.service.ts:286-289` | Checks `!entry.automatic && this.withdrawBudgetAdvisory(entry) === true`. Manual advisories never enter `'queued'` or `'confirming'`, so `withdrawBudgetAdvisory` always returns `boolean` synchronously for them. | Works. |
| `SessionAutoHandoffCoordinatorService.withdrawStale` | `libs/frontend/chat/src/lib/services/session-auto-handoff-coordinator.service.ts:257-277` | Now `async` (`:257`), called with `void this.withdrawStale(item)` (`:143`), `await`s `withdrawBudgetAdvisory(queued)` (`:264`), wrapped in `try/catch/finally` clearing `this.withdrawing`. | Works with new return type (subject to Finding 4 when `phase === 'sending'`). |
| `SessionBudgetActionsService.cancelAutoHandoff` | `libs/frontend/chat/src/lib/services/session-budget-actions.service.ts:244-253` | Handles both branches: `typeof withdrawal === 'boolean' ? withdrawal : await withdrawal` (`:250`), keeping held-advisory cancel synchronous before `cancel(sessionId)`. | Works with new return type (subject to Findings 3, 4, 6). |
| `follow-up-queue.service.spec.ts` | `libs/frontend/chat/src/lib/services/chat-store/follow-up-queue.service.spec.ts:204,213,229` | Checks sync `false` after delivery, `await`s promises for queued withdrawals. | Works. |
| Spec mocks (`session-auto-handoff-coordinator.service.spec.ts:129`, `session-budget-actions.auto-handoff.spec.ts:53`, `session-budget-actions.service.spec.ts:68`) | Mocked in test harnesses. | Compatible. | Works. |

## Write-Path Trace

Traced `sessionBudget.tightenWindowTokens` end to end:

1. **Shared table** (`libs/shared/src/lib/types/session-budget.types.ts:241-249`):
   `SESSION_BUDGET_SETTINGS.tightenWindowTokens` defines `key: 'sessionBudget.tightenWindowTokens'`, `kind: 'number'`, `min: 100_000`, `max: 1_000_000`, `integer: true`, `nullable: true`, `default: 200_000`.
2. **Platform-core defaults & routing** (`libs/backend/platform-core/src/file-settings-keys.ts:70-76,315,515`):
   `SESSION_BUDGET_SETTINGS_DEFAULTS` maps every entry of `SESSION_BUDGET_SETTINGS` to `[setting.key, setting.default]`, registers the key in `FILE_BASED_SETTINGS_KEYS` (`:315`), and spreads `'sessionBudget.tightenWindowTokens': 200_000` into `FILE_BASED_SETTINGS_DEFAULTS` (`:515`).
3. **File settings store** (`libs/backend/platform-core/src/file-settings-manager.ts`):
   - **Read missing key**: `get()` (`:189-197`) checks `this.settings[key] !== undefined` (false), then `defaultValue !== undefined` (false), then `this.defaults[key]` → returns `200_000`.
   - **Read explicit `null` in `~/.ptah/settings.json`**: `flattenObject` (`:903-931`, `isPlainObject(null)` is `false` at `:976`) keeps `this.settings['sessionBudget.tightenWindowTokens'] = null`. In `get()` (`:191`), `null !== undefined` is `true`, so `get()` returns `null` without falling back to `200_000`.
   - **Write `null`**: `set(key, null)` (`:232-238`) sets `this.settings[key] = null` and persists `{ ...this.committedSettings, [key]: null }` via `unflattenObject` (`:953`) + `JSON.stringify` (`:828`), writing `"sessionBudget": { "tightenWindowTokens": null }` to disk (does **not** delete the key).
4. **Electron host & RPC boundary**:
   - `ElectronWorkspaceProvider.getConfiguration` (`libs/backend/platform-electron/src/implementations/electron-workspace-provider.ts:99-100`) and `setConfiguration` (`:221-222`) route `section === 'ptah' && isFileBasedSettingKey(key)` directly to `this.fileSettings.get` / `.set`.
   - `SettingsRpcHandlers` (`libs/backend/rpc-handlers/src/lib/handlers/settings-rpc.handlers.ts:176-180,214-245`): `settings:get` returns `{ success: true, value }` (`200_000` if absent, `null` if explicitly `null`). `settings:set` allows the key via `isFileBasedSettingKey`; `findAdvancedSetting` returns `undefined` (so line 229's `checked.value ?? undefined` does **not** run), preserving `null` verbatim through `setConfiguration`.
   - `ConfigManager.get` (`libs/backend/vscode-core/src/config/config-manager.ts:106-114`) delegates file-based keys directly to `this.fileStore.get<T>(key)`.
5. **Backend config provider & budget service**:
   - `SessionBudgetConfigProvider.readNumber` (`libs/backend/agent-sdk/src/lib/helpers/session-budget/session-budget-config.provider.ts:208-218`): `raw === undefined` → `200_000`; `raw === null && setting.nullable` → `null`; in-bounds integer → `raw`; invalid → warns and returns `200_000`.
   - `SessionBudgetService.tighten` (`libs/backend/agent-sdk/src/lib/helpers/session-budget/session-budget.service.ts:457-473`): `target === null` records `{ target: 0, applied: false, reason: 'disabled' }` and sends nothing; `200_000` (or another valid integer) calls `sessionControl.applySessionAutoCompactWindow(sessionId, target)`.
6. **Renderer settings card** (`libs/frontend/chat/src/lib/settings/ptah-ai/session-budget-settings.component.ts`):
   - `reload()` (`:471-496`) reads `200_000` (absent) or `null` (explicitly disabled) via `settings:get`.
   - `numberText('tightenWindowTokens')` (`:508-513`) returns `'200000'` for `200_000` and `''` for `null`.
   - Clearing the input passes `''` to `parseNumber` (`:159-165`), which checks `setting.nullable` and returns `{ ok: true, value: null }`; `commit()` (`:557-577`) sees `null !== 200_000` and writes `{ key: 'sessionBudget.tightenWindowTokens', value: null }` via `settings:set`, updating `saved` to `null` so the input stays `''`.

**Conclusion**: Confirmed — a missing key in `~/.ptah/settings.json` yields `200_000`, an explicit `null` disables the window (advisory only), and clearing the renderer field persists `null`. (Note: `apps/ptah-docs/src/content/docs/sessions/cost-summary.md:33` still lists `sessionBudget.tightenWindowTokens` default as `not set`; non-behavioral doc drift.)

## Test Gaps

Ran the 7 changed `libs/frontend/chat` unit test suites via focused Jest (`223 passed, 0 failed`). The specs assert the basic happy paths, but several critical behaviors and edge cases are missing or mocked out:

1. **No assertion on live user bubble / prompt boundary on automatic advisory delivery** (`follow-up-queue.service.spec.ts`): tests assert `settled` was called with `'delivered'` but never inspect `tab.messages` or `streamingHandler.recordUserPromptBoundary` (which would have caught Finding 1).
2. **No coordinator + queue integration test for Stop** (`session-auto-handoff-coordinator.service.spec.ts`, `follow-up-queue.service.spec.ts`): `follow-up-queue.service.spec.ts` asserts `settled` receives `'withdrawn'` on Stop, and `coordinator.service.spec.ts` mocks `FollowUpQueueService` completely, so nothing tests what the coordinator does after Stop settles `'withdrawn'` on a still-qualifying session (which would have caught Finding 2).
3. **No test for `withdrawnDuringRequest` when `chat:queued-withdraw` fails/times out or returns `withdrawn: false`** (`follow-up-queue.service.spec.ts`): only the `{ withdrawn: true }` happy path is tested (missing Finding 3).
4. **No test for Cancel or stage-drop during `phase === 'sending'`, nor for `'confirming'` timeout/receipt-recovery/abandonment** (`follow-up-queue.service.spec.ts`): `submitAutomaticBudgetAdvisory` timeout (`SEND_TIMEOUT` / `RPC timeout:` / thrown error) → `'confirming'` → `abandonPending: true` after 5 misses is completely untested.
5. **No test for `handleConsumedPrompt`, `hasPending` ordering, tab close/rebind, or tab adoption** on automatic advisories (`follow-up-queue.service.spec.ts`).
6. **No test for `cancelAutoHandoff()` at stage `'handoff'`, async `false` resolution, double-click while pending, or tab switch while pending** (`session-budget-actions.auto-handoff.spec.ts`).
7. **No test for `withdrawStale` with an async `withdrawBudgetAdvisory` promise** or **stage advancing from `handoff` to `limit` without re-firing** (`session-auto-handoff-coordinator.service.spec.ts`).
8. **No direct unit tests for `reachesAutoHandoffStage`**, `lowerBound: true` (`at least ...`), or `measure: 'weighted-fallback'` (`session-handoff-prompts.spec.ts`).
9. **No disk round-trip test for explicit `null` in `PtahFileSettingsManager`** (`libs/backend/platform-core/src/file-settings-keys.spec.ts`): verifies default `200_000` on missing key, but does not verify persisting `null` and reloading a new manager returns `null` rather than `200_000`.

## Not Checked

- **Rendered Electron UI / visual verification**: `session-budget-settings.component.ts` changed rendered copy (3 strings); per task rules this review is read-only static/unit verification and did not run Electron visual checks in both themes.
- **Backend Jest suites** (`libs/shared`, `libs/backend/agent-sdk`, `libs/backend/platform-core`): not re-executed here (focused chat Jest ran 223 tests; `ptah_get_diagnostics` ran cleanly with 0 diagnostics on all 8 changed production files, while pre-existing `tsconfig.spec.json` errors in unrelated sibling specs remain).
- **E2E specs** (`apps/ptah-electron-e2e/src/specs/chat/live-follow-up-queue.spec.ts`): not run per lane rules.
- **VS Code workspace provider**: `class VscodeWorkspaceProvider` was not found in this repository (Electron-only host checked).
