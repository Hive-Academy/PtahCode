# Code Logic Review — TASK_2026_2503_4792

**Verdict:** REVISE

## Findings

### 1. Unguarded `sdkMessage.message.content` outside `runGuardedCallback` (Moderate)
- **Location:** `libs/backend/agent-sdk/src/lib/helpers/stream-transformer.ts:831-840`
- **Failure scenario:** `isAssistantMessage(sdkMessage)` only checks `sdkMessage.type === 'assistant'` (`claude-sdk.types.ts:388`). Evaluating `Array.isArray(sdkMessage.message.content)` on line 831 sits outside `runGuardedCallback`; a malformed external CLI `assistant` frame with missing/null `message` throws `TypeError` and aborts the entire stream instead of failing open (unlike `livePublisher.observe` immediately above, which parses inside `try/catch`). Inside the `flatMap` on line 837, a null/non-object entry in `content` also throws on `block.type`, dropping valid `tool_use` IDs in the same frame.
- **Fix:** Check `Array.isArray(sdkMessage.message?.content)` (or move the read inside `runGuardedCallback`) and guard each block with `block && typeof block === 'object' && block.type === 'tool_use'`.

### 2. Rebound cold-resumed sessions silently drop `onBudgetToolUses` (Moderate)
- **Location:** `libs/backend/agent-sdk/src/lib/sdk-agent-adapter.ts:1986,2880-2899`
- **Failure scenario:** On cold resume with a `tabId` and `forkSession: true`, `executeQuery` registers the record under `byTabId[tabId]` and `bySessionId[oldSessionId]`, while line 1986 binds `budgetStreamCallbacks(oldSessionId, sessionToken)`. When `system:init` reports the forked `newSessionId`, `resumeCallback` (`sdk-agent-adapter.ts:1917-1925`) rebinds the record, deleting `oldSessionId` from `bySessionId` (`session-registry.service.ts:484`), and rebinds `statsOwner` to `newSessionId`. Thereafter `onBudgetToolUses(newSessionId, ids)` calls `current()` -> `sessionLifecycle.find(oldSessionId)`, which returns `undefined`, silently disabling the 60-call advisory (and `onBudgetStreamEnd` cleanup) for the entire forked session.
- **Fix:** Pass `(config?.tabId ?? sessionId) as SessionId` as `ownerId` to `budgetStreamCallbacks` at line 1986, or have `current(id?: SessionId)` fall back to `id ? this.sessionLifecycle.find(id as string) : undefined` while keeping the `record.token === token` identity check.

### 3. Mid-turn budget disable leaves queued `TURN_TOOL_NOTICE` and count active (Minor)
- **Location:** `libs/backend/agent-sdk/src/lib/helpers/session-budget/session-budget.service.ts:225-231,342-353`
- **Failure scenario:** If `sessionBudget.enabled` is toggled off mid-turn after tool call 60 (before the next main-thread `PostToolUse` hook drains the queue), `observeToolUses` returns early and `resetBudget` withdraws only the handoff notice (`entry.handoff.settle()`), leaving `TURN_TOOL_NOTICE` in `MainThreadNoticeQueue` to be injected into the model while budgeting is disabled. Disabling at call 59 and re-enabling later in the same turn also preserves the pre-disable `turnToolIds` set. Additionally, `this.configSource.getConfig()` in `observeToolUses` is outside `try/catch`, so a failing config provider triggers repeated `StreamTransformer` WARN logs instead of `warnOnce`.
- **Fix:** Extract a `clearToolUses(entry)` helper that withdraws `TURN_TOOL_NOTICE` when `entry.turnToolIds?.size === TURN_TOOL_THRESHOLD` and clears `entry.turnToolIds`; call it from `onBudgetStreamEnd`, `resetBudget`, and `observeToolUses` when `!config.enabled` (wrapping `getConfig()` in `try/catch` with `warnOnce`).
