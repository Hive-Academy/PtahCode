# Code Logic Review — `TASK_2026_2488_404a` (Fix-Round AC Re-Review & Batch B)

## Part 1 — Scoped Re-Review of Fix Round AC (`F1`–`F6`)

Reviewed `.ptah/specs/TASK_2026_2488_404a/code-logic-review-ac.md`, `.ptah/specs/TASK_2026_2488_404a/fix-round-ac.md`, full diffs (`git diff -- <file>`), and full source files for all 9 files in the fix round.

| Finding | File(s) | Status | Verification Evidence |
| --- | --- | --- | --- |
| **F1** | `libs/frontend/chat/src/lib/services/session-git-stats/session-git-stats.store.ts:200-209`, `libs/frontend/git-ui/src/lib/services/git-branches.service.ts:262-269,423-430` | **RESOLVED** | `SessionGitStatsStore` constructor `effect()` no longer calls `clear()` or `release()`; it only calls `this.request(entry, false)` which exits immediately at line 341 when `unavailableRoots.isPaused(entry.root)` is true. `GitBranchesService.switchWorkspace` (`:262-269`) and `reactivateRoot` (`:423-430`) no longer clear/release shared pauses; `requestRefresh` (`:325`) short-circuits when paused. Explicit removal remains in `removeWorkspaceState` (`:273`). Covered by `session-git-stats.store.spec.ts:172-216` and `git-branches.service.spec.ts:145-184`. |
| **F2** | `libs/frontend/chat/src/lib/services/session-git-stats/session-git-stats.store.ts:301-304` | **RESOLVED** | `handleMessage` now guards `if (!isGitInfo(payload) || !payload.isGitRepo || payload.statusUnavailable) return;` before `this.unavailableRoots.clear(entry.root)`, matching `ChangeSetStore` and `GitBranchesService:240`. Covered by `session-git-stats.store.spec.ts:218-235`. |
| **F3** | `libs/frontend/chat/src/lib/services/session-git-stats/session-git-stats.store.ts:405-420` | **RESOLVED** | In `read()`, a late success while paused returns at `:406` without clearing the pause, while the failure branch (`:413-420`) checks `this.unavailableRoots.isPaused(entry.root) || this.unavailableRoots.pauseIfUnavailable(entry.root, result)` and still calls `this.markFailed(entry, 'unavailable')` (clearing `entry.latest` and flagging state `unavailable: true`) and updates `entry.readAt`, without emitting a duplicate warning. Covered by `session-git-stats.store.spec.ts:237-258`. |
| **F4** | `libs/frontend/git-ui/src/lib/services/git-branches.service.ts:197-201` | **RESOLVED** | `unavailableRoots.resumed$` subscription now guards `if (!this._isListening || !isSameWorkingRoot(this.workspaceKey(), path)) return;` before calling `reactivateRoot` and `refreshForCauses(['initial'])`. Covered by `git-branches.service.spec.ts:288-310`. |
| **F5** | `libs/frontend/core/src/lib/services/unavailable-git-roots.store.ts:58-70`, `libs/frontend/git-ui/src/lib/services/git-branches.service.ts:729` | **RESOLVED** | `isPaused(path)` (`:59`) and `pauseIfUnavailable(path, result)` (`:67`) both reject `!path.trim()` before normalization, preventing blank strings from aliasing `normalizeWorkspaceRoot('/') === ''`. `GitBranchesService.readRpc` (`:729`) guards `if (root && this.unavailableRoots.pauseIfUnavailable(root, response))`. Covered by `unavailable-git-roots.store.spec.ts:21-35` and `git-branches.service.spec.ts:311-324`. |
| **F6** | `libs/frontend/core/src/lib/services/rpc-call.util.spec.ts:311-328`, `libs/frontend/core/src/lib/services/renderer-frame-monitor.service.spec.ts:83-91`, `libs/frontend/chat/src/lib/services/artifact.store.spec.ts:156-169` | **RESOLVED** | All three regression assertions added: top-level `data.errorCode` alongside string `data.error` (`rpc-call.util.spec.ts:311-328`), `document.removeEventListener('visibilitychange', listener)` on destroy (`renderer-frame-monitor.service.spec.ts:83-91`), and extra-key rejection on public MCP artifact replies (`artifact.store.spec.ts:156-169`). |

**Part 1 Verdict:** **ALL RESOLVED (6/6)**. No new defects were introduced by the fix round.

---

## Part 2 — Full Code-Logic Review of Batch B (Items 2 & 3)

### Summary

| Metric | Value |
| --- | --- |
| Overall score | **8/10** |
| Verdict | **APPROVED** |
| Blocking issues | 0 |
| Serious issues | 0 |
| Moderate issues | 3 |
| Minor issues | 1 |
| Failure modes found | 3 |

**Score justification (8/10 — "sound"):** Batch B cleanly satisfies Goals 2 and 3 in `context.md` with zero Blocking or Serious defects, separating it clearly from the 5–6 ("real gaps") band:
- `SessionFolderUnavailableStore` + `MessageSenderService` + `ChatInputComponent` gate normal sends, queued follow-ups, and budget advisories before any RPC once `SESSION_FOLDER_UNAVAILABLE` is observed for a tab, retain the draft, isolate blocks per tab/session/workspace/worktree key, clear on tab close / worktree or workspace change / explicit "Enable retry" / successful send, render an accessible `role="alert"` notice outside the compact fold with an always-reachable escape hatch, keep `errorAlreadyShown` strictly scoped so no other error is masked, and log one `console.warn` per episode.
- `VitalsLoadCache` + `UsageVitalsCache` implement exact 30 s doubling backoff capped at 300 s (`30s -> 60s -> 120s -> 240s -> 300s -> 300s`), preserve the retry floor across `usage:ledgerChanged` invalidations, log one `warn` per failure episode and one `info` on recovery, reset silently on `WORKSPACE_NOT_OPEN`, and leave other `VitalsLoadCache` consumers (`HostInventoryCache`, `RecentWorkspacesStore`) unchanged at their fixed 5 s retry floor.

It stays below the 9–10 ("exemplary") band due to three Moderate edge-case gaps: missing `backgroundTabsRevision()` tracking in `SessionFolderUnavailableStore.key()`, `SessionLoaderService` resume-time `SESSION_FOLDER_UNAVAILABLE` not seeding `SessionFolderUnavailableStore`, and two queued-item edge cases in `FollowUpQueueService` when a folder disappears mid-turn.

---

### Findings Table

| ID | Severity | File:Line | Defect | Fix |
| --- | --- | --- | --- | --- |
| **M1** | **Moderate** | `libs/frontend/chat/src/lib/services/message-sender.service.ts:102-118` | `SessionFolderUnavailableStore.key(tabId)` calls `this.tabs.findTabByIdAcrossWorkspaces(tabId)`, which reads active `_tabs()` and `_activeWorkspacePath()` (`libs/frontend/chat-state/src/lib/tab-workspace-partition.service.ts:330-354`) but does not read `this.tabs.backgroundTabsRevision()`. If a blocked tab is parked in a background workspace and either that workspace is removed (`removeWorkspace`, which fires no `onTabClosed` event) or the parked tab's session/worktree mutates, neither `forTab(tabId)` nor the cleanup `effect()` re-runs until an unrelated active-workspace tab or active workspace path changes. | Read `this.tabs.backgroundTabsRevision?.()` inside `SessionFolderUnavailableStore.key(tabId)` so background partition mutations and workspace removals invalidate stale keys immediately. |
| **M2** | **Moderate** | `libs/frontend/chat/src/lib/services/message-sender.service.ts:96,126` (and `libs/frontend/chat/src/lib/services/chat-store/session-loader.service.ts:1144-1157`) | `SessionLoaderService.switchSession` already receives `SESSION_FOLDER_UNAVAILABLE` from `session:resume` and records the session in its private `unavailableSessions` signal, but does not seed `SessionFolderUnavailableStore`. When a user opens a tab whose resume already failed for a missing folder, the inline notice does not appear until the user submits a first prompt, causing one avoidable `session:validate` + `chat:continue` round trip before gating subsequent sends. | Bridge `SessionLoaderService.switchSession` to call `SessionFolderUnavailableStore.mark(resolvedTabId, ...)` on `SESSION_FOLDER_UNAVAILABLE` (and `clear(resolvedTabId)` on successful resume), keeping the existing `Enable retry` escape hatch intact. |
| **M3** | **Moderate** | `libs/frontend/chat/src/lib/services/message-sender.service.ts:764-772,1072-1080` (consumer: `libs/frontend/chat/src/lib/services/chat-store/follow-up-queue.service.ts:147-156,1676-1705`) | When a folder becomes unavailable while a turn is streaming and queued items drain: (1) `FollowUpQueueService.FAILURE_REASON` has no entry for `SESSION_FOLDER_UNAVAILABLE`, so blocked queued follow-ups show `"A queued message was not sent (the request could not be completed). It is back in the composer."` instead of naming the missing folder; (2) a held slash command flushed via `FollowUpQueueService.sendCommand` calls `sender.send(...)` and assumes on failure that the sender kept a user bubble (`follow-up-queue.service.ts:1703`), so because `MessageSenderService` withdraws the prompt on `SESSION_FOLDER_UNAVAILABLE`, the held slash command is neither in the transcript nor restored to the composer. | Add `SESSION_FOLDER_UNAVAILABLE: "the session's folder is not available"` to `FAILURE_REASON` in `FollowUpQueueService`, and restore `entry.content` to the composer in `sendCommand` when `outcome?.errorCode === SESSION_FOLDER_UNAVAILABLE_CODE`. |
| **m1** | **Minor** | `libs/frontend/chat/src/lib/services/message-sender.service.spec.ts:2222-2321`, `libs/frontend/chat/src/lib/services/vitals/usage-vitals.cache.spec.ts:277-375` | Unit tests verify the primary send/queue/retry/worktree/workspace/backoff/recovery flows with real assertions, but leave minor edge-case coverage gaps: (1) tab-to-tab isolation and `onTabClosed` cleanup, (2) `sendBudgetAdvisory` deferral and late obsolete-key `errorAlreadyShown: false` behavior, and (3) `usage:ledgerChanged` (`invalidate()`) preserving the backoff floor during an active failure episode. | Add focused unit tests covering tab isolation + `onTabClosed` cleanup, `sendBudgetAdvisory` deferral + obsolete-key `folderFailure`, and `UsageVitalsCache` invalidation during an active backoff window. |

---

### Five Logic Questions

#### 1. How does this fail silently?
- **Held slash command lost during mid-turn folder deletion (`follow-up-queue.service.ts:1676-1705`, `message-sender.service.ts:1430`):** If a slash command was queued while a turn ran and `chat:continue` returns `SESSION_FOLDER_UNAVAILABLE`, `MessageSenderService` withdraws the optimistic bubble (correctly, to avoid transcript litter) while `FollowUpQueueService.sendCommand` does not restore the text to the composer because it assumes `sender.send` kept the bubble (Finding **M3**).
- **No silent error masking on normal sends:** `errorAlreadyShown` is set to `this.folderUnavailable.mark(tabId, key, message)` (`message-sender.service.ts:291`), which returns `true` only when the inline alert is actually stored for the active tab key, and `MessageSenderService.send` (`:770`) sets it only when `forTab(sendingTabId)` is already active. All other error codes omit `errorAlreadyShown`, so `MessageDispatchService:210` never suppresses unrelated errors.

#### 2. What user action produces unexpected behaviour?
- **Opening an unavailable session and sending once (`session-loader.service.ts:1144` vs `message-sender.service.ts:96`):** Opening a tab whose `session:resume` already failed with `SESSION_FOLDER_UNAVAILABLE` shows an enabled Send button until the first send hits `chat:continue` and triggers the inline notice (Finding **M2**). Draft text and attachments are still preserved and the prompt is withdrawn cleanly.
- **No stranding behind the Send/Enter gate:** Whenever `sessionFolderUnavailable()` is non-null (`chat-input.component.ts:706-709`), the inline `role="alert"` notice is rendered outside `.ptah-composer-stage` (`chat-input.component.ts:174-190`, so it is never hidden or made `inert` by compact folding) with an `"Enable retry"` button (`chat-input.component.ts:181-188`) that clears the same `tabId` (`:712-716`). Changing session, worktree, workspace, or closing the tab also clears the block automatically.

#### 3. What input data makes this produce a wrong answer rather than an error?
- **Stale `key` collision check:** `SessionFolderUnavailableStore.key(tabId)` (`message-sender.service.ts:113-118`) encodes `[claudeSessionId ?? null, normalizeWorkspaceRoot(workspacePath || config.workspaceRoot), normalizeWorkspaceRoot(agentOrigin?.worktreePath ?? undefined)]` via `JSON.stringify`, avoiding delimiter ambiguity across paths and preventing case/slash spelling differences from falsely resetting the block.
- **Usage summary schema validation:** `UsageVitalsCache.fetch` (`usage-vitals.cache.ts:104-110`) validates every successful RPC payload with `UsageSummarySchema.safeParse(result.data)` and rejects malformed payloads as `VITALS_ERROR` with one `warn` per episode.
- **Vitals backoff arithmetic:** `VitalsLoadCache.isDue` (`vitals-load.ts:105-108`) computes `Math.min(this.maxRetryMs, this.errorRetryMs * 2 ** (this.consecutiveFailures - 1))`. Because `lastFailureAt !== null` is only set alongside `consecutiveFailures++` (`:136-138`) and cleared with `consecutiveFailures = 0` (`:141-142`), `consecutiveFailures >= 1` always holds; even at very large failure counts (`> 1024`), `errorRetryMs * Infinity === Infinity` and `Math.min(maxRetryMs, Infinity) === maxRetryMs` (for any positive `errorRetryMs`).

#### 4. What happens when a dependency fails, times out, or returns a shape it should not?
- **`chat:continue` / `chat:start` returning `SESSION_FOLDER_UNAVAILABLE` in either `result.data.errorCode` or top-level `result.errorCode`:** Both shapes are checked (`message-sender.service.ts:963,1109,1381`), and `mapChatSendFailureText` (`:230-231`) falls back to `SESSION_FOLDER_UNAVAILABLE_TEXT` if the error string is absent.
- **`UsageVitalsCache` RPC failure, rejection, invalid schema, or `WORKSPACE_NOT_OPEN`:**
  - `WORKSPACE_NOT_OPEN` returns `VITALS_EMPTY` (`usage-vitals.cache.ts:111`), resetting `consecutiveFailures = 0` and `lastFailureAt = null` silently without warning or recovery info.
  - Failed RPC, invalid schema, and rejected promise all return `VITALS_ERROR`, log `logger.warn?.(...)` only when `failedAttempts === 0`, back off `30s -> 60s -> 120s -> 240s -> 300s -> 300s`, and keep any previously settled `ready` data visible (`vitals-load.ts:139`).
  - Optional chaining on `this.logger.warn?.` and `this.logger.info?.` prevents crashes against partial test doubles (`vitals-load.invalidate.spec.ts:50`).

#### 5. What is missing that the requirements never mentioned?
- **Background-workspace partition reactivity:** `SessionFolderUnavailableStore.key` reads `findTabByIdAcrossWorkspaces` without subscribing to `TabManagerService.backgroundTabsRevision()` (Finding **M1**).
- **Resume-to-composer handoff for `SESSION_FOLDER_UNAVAILABLE`:** `SessionLoaderService` already knows a resumed session's folder is unavailable but does not inform `SessionFolderUnavailableStore` (Finding **M2**).
- **Queued follow-up user-facing failure reason:** `FollowUpQueueService.FAILURE_REASON` does not translate `SESSION_FOLDER_UNAVAILABLE` into human-readable copy (Finding **M3**).

---

### Data Flow & Edge-Case Audit

#### Item 2 — `SESSION_FOLDER_UNAVAILABLE` Send Gate
1. **First send on affected tab:** `ChatInputComponent.handleSend` (`:968`) -> `ChatStore.sendOrQueueMessage` (`chat.store.ts:295`) -> `MessageDispatchService.sendOrQueueMessage` (`:173`) -> `MessageSenderService.send` (`:730`) -> `continueConversation` / `startNewConversation` -> captures `folderKey` (`:890`, `:1314`) -> RPC returns `SESSION_FOLDER_UNAVAILABLE` -> `withdrawRefusedPrompt` removes optimistic bubble + boundary (`:965`, `:1430`) -> `markTabIdle` (`:959`, `:1435`) -> `folderFailure` calls `folderUnavailable.mark(tabId, folderKey, message)` (`:291`, logs `console.warn` once) -> returns `{ success: false, errorCode: SESSION_FOLDER_UNAVAILABLE_CODE, error, errorAlreadyShown: true }` -> `MessageDispatchService:210` skips duplicate failure bubble -> `ChatInputComponent:1018` returns early, retaining text + file/image attachments in composer and `draftStore`. **OK.**
2. **Subsequent sends on affected tab:**
   - Composer UI: `sessionFolderUnavailable()` (`chat-input.component.ts:706`) renders `[role="alert"]` (`:175`), disables Send button (`:433`), short-circuits `handleSend` (`:974`) and Enter `submit` (`:1102`) — zero RPCs. **OK.**
   - Direct/programmatic `MessageSenderService.send`: blocked at `:764-772` before `continueConversation`/`startNewConversation` (`session:validate` / `workspace:getInfo` / `chat:continue` / `chat:start`) — zero RPCs. **OK.**
   - Queued follow-up (`submitQueuedFollowUp`): blocked at `:1072-1080` before `chat:continue` — zero RPCs. **OK** (see **M3** for downstream copy in `FollowUpQueueService`).
   - Budget advisory (`sendBudgetAdvisory`): deferred at `:1200-1202` before `workspace:getInfo`/`session:validate`/`chat:continue` — zero RPCs. **OK.**
3. **Isolation & Clearing:**
   - Keyed by `tabId` and validated against `[claudeSessionId, workspaceRoot, worktreePath]`: other tabs/sessions are unaffected. **OK.**
   - Clears on: tab close (`MessageSenderService` constructor `onTabClosed` at `:274-277`), session/worktree/workspace change (`forTab` mismatch + `effect()` at `:102-106`, see **M1** for background partitions), explicit retry (`retryUnavailableFolder` at `chat-input.component.ts:712-716`), and successful send (`:991`, `:1117`, `:1457`). **OK.**
   - Late failure for obsolete key: `mark()` checks `key !== this.key(tabId)` (`:127`) and returns `false` without marking or logging, returning `errorAlreadyShown: false`. **OK.**

#### Item 3 — `UsageVitalsCache` & `VitalsLoadCache` Backoff + Caller Audit
Callers of `VitalsLoadCache` verified via `ptah_grep` and `ptah_lsp_references`:
- `libs/frontend/chat/src/lib/services/vitals/usage-vitals.cache.ts:75`: passes `errorRetryMs = 30_000`, `maxRetryMs = 300_000`, and `(failedAttempts) => this.fetch(failedAttempts, workspace, range)`.
- `libs/frontend/chat/src/lib/services/vitals/host-inventory.cache.ts:24,37`: passes 0-arg `() => settleVitalsRpc(...)` with default `errorRetryMs = 5_000`, `maxRetryMs = 5_000` -> fixed 5 s floor, **unchanged**.
- `libs/frontend/chat/src/lib/services/vitals/recent-workspaces.store.ts:36`: passes 0-arg `() => this.fetch()` with default `errorRetryMs = 5_000`, `maxRetryMs = 5_000` -> fixed 5 s floor, **unchanged**.
- `vitals-load.spec.ts` & `vitals-load.invalidate.spec.ts`: default args -> **unchanged**.

---

### Checks Run

1. `ptah_get_diagnostics` on the 4 Batch B production files (`message-sender.service.ts`, `chat-input.component.ts`, `usage-vitals.cache.ts`, `vitals-load.ts`):
   - **Result:** 0 diagnostics in requested files (382 pre-existing sibling spec errors in unrelated files in `libs/frontend/chat`, none in reviewed files).
2. `npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/services/message-sender.service.spec.ts libs/frontend/chat/src/lib/components/molecules/chat-input/chat-input.component.spec.ts libs/frontend/chat/src/lib/services/vitals/usage-vitals.cache.spec.ts libs/frontend/chat/src/lib/services/vitals/vitals-load.spec.ts libs/frontend/chat/src/lib/services/vitals/vitals-load.invalidate.spec.ts libs/frontend/chat/src/lib/services/vitals/usage-vitals.view.spec.ts libs/frontend/chat/src/lib/services/session-git-stats/session-git-stats.store.spec.ts libs/frontend/chat/src/lib/services/artifact.store.spec.ts`
   - **Result:** 8 suites passed, 284/284 tests passed (2.6 s).
3. `npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/services/chat-store/message-dispatch.service.spec.ts libs/frontend/chat/src/lib/services/chat-store/follow-up-queue.service.spec.ts libs/frontend/chat/src/lib/services/vitals/host-inventory.cache.spec.ts libs/frontend/chat/src/lib/services/vitals/recent-workspaces.store.spec.ts`
   - **Result:** 4 suites passed, 153/153 tests passed (1.8 s).
4. `ptah_lsp_references` + `ptah_grep` for `VitalsLoadCache` across `libs/frontend`: confirmed only `UsageVitalsCache`, `HostInventoryCache`, `RecentWorkspacesStore`, and vitals specs construct or import `VitalsLoadCache`.

*Residual uncertainty:* Part 1 tests in `libs/frontend/core` and `libs/frontend/git-ui` were verified by code/diff inspection and `fix-round-ac.md` evidence rather than re-executed (command scope was scoped to `libs/frontend/chat/jest.config.ts`). Live Electron visual rendering of the `[data-testid="chat-folder-unavailable-notice"]` banner in both themes was not executed in this read-only logic review.
