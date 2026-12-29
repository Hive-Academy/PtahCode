Verdict: REVISE

# Logic review r1: f2be70e386, 2a37cb1d37, ce650503d9

Line numbers refer to 38a2a1333e. The review is by reading the committed code. I ran no tests, so each
failure sequence below is derived from the code and not reproduced.

| Severity | Count |
| --- | --- |
| Blocking | 0 |
| Serious | 5 |
| Moderate | 4 |
| Minor | 1 |

Short paths used below:

- `host/` = `libs/backend/rpc-handlers/src/lib/chat/provider-session-host/`
- `chat/` = `libs/backend/rpc-handlers/src/lib/chat/`
- `store/` = `libs/backend/persistence-sqlite/src/lib/session-store/`
- `usage/` = `libs/backend/usage-analytics/src/lib/`

## Serious

### S1. A long turn loses its newest output on reload, also after the turn ends

- Location: `host/provider-session-pool.ts:353-361`, `host/provider-live-history.ts:108-109, 122-156`
- Sequence:
  1. One turn passes 5,000 flat rows or 2,000,000 characters. Each text or reasoning chunk is one row,
     and the journal does not merge chunks. One tool result can hold 64 KB, so about 30 large results
     are enough. Turns of 14,436 s are a measured case in `context.md`.
  2. `append` marks the turn truncated and drops every later row except the terminal. The oldest part
     stays. The final answer is lost from the journal.
  3. The turn ends. The user reloads the chat. `acquireForHistory` returns the journal whenever
     `missingPrefix` is false, although the entry is idle and a native `session/load` could return the
     conversation.
  4. The next prompt evicts the whole long turn (`turns.shift()`), so the next reload shows only the gap
     marker and the new turn. Each read also calls `touch`, which delays the idle close.
- Regression: for an entry opened with `resume`, `main` reopened an idle entry with `load`. The journal also applies
  to every ACP provider with `load` (`provider-session-pool.ts:641-649`), so Copilot, Grok, Kimi and
  OpenCode chats change too. The native store keeps the data. Only Ptah's view is wrong.
- Evidence: the spec at `provider-session-pool.spec.ts:1043` asserts the truncated result after the terminal.
- Smallest fix: expose `incomplete` on the journal (gap set, or any turn truncated). In
  `acquireForHistory`, use the snapshot of an incomplete journal only while a turn runs. When idle, close
  and `load`, as for `missingPrefix`. For the running case, drop the oldest rows of the current turn
  and keep the newest, as `acp-replay-collector.ts` does.

### S2. The tab that runs the turn can be refused as "not bound to the session"

- Location: `chat/follow-up/chat-follow-up-queue.service.ts:331-360`
- Sequence:
  1. The adapter record of session S is live and idle. The pool closed its process after 10 minutes.
  2. A tab opens S. That is a new tab, or a tab that showed another session in between. `chat:resume`
     fails, so `noteTabSession` (`chat-session.service.ts:3728`) does not run.
  3. The user sends anyway. The live record takes the `sendMessageToSession` path. Prompt admission sets
     `session.tabId` to this tab (`provider-session-chat-adapter.ts:313-322`). The binding map is not
     updated. Only a new record fires the session-id callback (line 523).
  4. While the turn runs, the user queues a follow-up. `providerTab === tabId`, but the first branch needs
     `providerTab === undefined` and the second needs a binding. The reply is `SESSION_NOT_FOUND`.
- On `main`, this tab was accepted because no owner was known. The rule applies to all provider-session
  profiles, not only Antigravity.
- This breaks the requirement to continue a chat after a failed history load.
- Smallest fix: when `providerTab === tabId`, call `noteTabSession` and accept. The host set that tab at
  prompt admission, so it has a right to the session.
- Not verified: how the renderer sets the tab after a failed load. The backend sequence stands without it.

### S3. Closing a tab can act on the wrong tab, or leave the turn running with no viewer

- Location: `chat/session/chat-session.service.ts:3901-3910`, `hasOtherBoundTab` in
  `chat-follow-up-queue.service.ts:301-306`
- `chat:abort` carries no tab id. The new code assumes that the closing tab is `providerStreamTab`, and it
  trusts bindings that can be stale.
- Sequence A (turn is not stopped):
  1. Tabs A and B show S. The user runs `/clear` in B. The reset sets the session id to null
     (`tab-manager.service.ts:1775-1812`) and sends no `chat:tab-closed`, so the host binding B to S stays.
     Closing B later does not remove it, because the close event has no session id.
  2. A runs a turn. The user closes A. `hasOtherBoundTab` returns true because of B.
  3. The host clears A's binding and returns. The turn, its process and its pool slot continue with no
     viewer, possibly for hours.
- Sequence B (wrong tab):
  1. S is idle and its stream tab is still A. B sends a message. The renderer wires B's abort controller
     at once. The backend moves the stream tab only at prompt admission, after a cold start or up to
     20 s of `load`.
  2. The user closes B in that time. The host clears A's binding, not B's.
  3. The turn starts for the closed tab B. A is open but unbound. It gets no forwarded chunks
     (`isProviderView` is false) and its follow-ups are refused.
- Smallest fix: the renderer already knows whether another tab shows the session
  (`ClosedTabSessionEnderService.isStillDisplayed`). Add an optional `tabId` and a "still displayed" flag to
  `ChatAbortParams`, use these in place of the guess, and clear the binding on tab reset.

### S4. A load whose process does not exit blocks the chat and one pool slot

- Location: `host/provider-session-pool.ts:695-706`
- Sequence:
  1. Send-first `load` fails or passes 20 s. The runtime kills the process.
  2. `terminateProcessHandle` does not see an exit after SIGKILL and 3.5 s, and throws
     `ProcessTerminationError`. `runtime.open` therefore rejects.
  3. `canRetryLoad` returns true, because the error has no code. The pool then waits on `row.exited`.
     That promise settles only on a real exit, and this wait has no limit.
  4. The send hangs. The session lock stays held, so each later `chat:resume` of this chat also waits (its
     90 s timer starts only inside the lock). One of three slots stays taken.
- The only release is the caller signal, which is the chat session's own abort (closing the session) or
  pool disposal. The trigger is rare (a failed `taskkill`, a process in uninterruptible I/O), but it is
  the hang that the brief names. No spec covers it.
- Smallest fix: wait on `row.exited` with `withinBound(..., PROVIDER_SESSION_CLOSE_TIMEOUT_MS)`. If the exit
  is not confirmed, throw `unavailable` and do not resume. The PID ledger row stays for the next sweep.

### S5. The usage summary still blocks the main thread while the ledger is written

- Location: `store/session-stats-repository.ts:217-251`
- Sequence:
  1. A 90-day summary reads 30 slices with a yield between slices. Any commit from the import worker or
     from a live chat changes the change token, and the attempt is discarded.
  2. After two discarded attempts, the code reads the full range in one synchronous transaction.
- Impact: the summary itself calls `requestRefresh()`, and `usage:ledgerChanged` causes a refetch, so reads
  and imports occur together. In that state the user gets two wasted passes and then the single block that
  this commit is meant to remove. `b3-report.md` measured 665 ms for the old single transaction on
  100,000 rows. I did not measure the fallback with the new SQL, which can be faster.
- The performance spec writes between calls, but I found no case that writes between slices.
- Smallest fix: read the slices through a separate read-only connection that holds one read transaction
  across the yields (WAL keeps the snapshot). If that is too large for this batch, do not run the full-range
  fallback. Retry after a delay, or return the last summary marked as partial.

## Moderate

### M1. The summary cache can keep partial or old data for the rest of the UTC day

- Location: `usage/usage-summary.service.ts:142-161, 694-717`
- The cache key covers the ledger, the import health and the Codex warm version. It has no time limit.
- Case 1: the price catalogue is slow after start. Pricing reports a time budget, and the status becomes
  `valuation-partial` (lines 402, 509). `hasTransientDegradation` does not include that code, so the partial
  costs are cached. Before this commit, the next poll corrected them. Now only a ledger write does.
- Case 2: the summary also reads sources outside the ledger: Codex files, `live` and `tail` readers and
  `ollama-cloud` (`plannedSources`, line 724). New usage there does not change the token. With the import
  stopped or failed and no Ptah chat in use, the dashboard shows old totals as current.
- Smallest fix: do not cache `valuation-partial` or `priceSource: 'unavailable'`, and give every entry a
  short age limit, for example 60 s.

### M2. A second hidden tab can keep a hole in its transcript

- Location: `chat/streaming/chat-stream-delivery-coordinator.service.ts:281-297, 456-460`
- Sequence: A (stream tab) and B show S and both are hidden. The hidden tail overflows and its events are
  discarded. The user reveals A. `reveal` sends A a resync and `clearHidden` resets the flag. The renderer
  reloads A only, with `fanOut: false`. The user then reveals B. No state asks B to reload, so the
  discarded events stay missing in B until a manual reload. If B is revealed first, the new code handles it.
- Smallest fix: when an overflowed owner is revealed, mark every other bound provider view of that session
  as `resyncRequired`.

### M3. A new caller can receive the aborted result of an earlier caller

- Location: `usage/usage-summary.service.ts:165-187`
- Sequence: the last caller reaches its budget and aborts the shared computation. The entry stays in
  `inFlight` until its promise settles. A new caller in that interval joins it and receives a `time-budget`
  partial summary, although its own budget is fresh.
- The interval is short, and the RPC handler coalesces most callers, so the risk is mainly for direct
  callers and for a new call at the budget limit.
- Smallest fix: delete the `inFlight` entry in `releaseCaller` before `controller.abort()`.

### M4. A temporary fall of the context fill produces a compaction marker

- Location: `libs/backend/agent-sdk/src/lib/provider-session/antigravity-compaction.ts:43-48`
- Once `drop` is set, a later sample in the same turn does not clear it. For the samples
  50,000, 15,000, 51,000, the turn ends with an automatic compaction marker and `postTokens: 15,000`.
  `compaction_complete` also resets the renderer transcript.
- Not verified: whether agy sends such samples, for example from a subagent with its own context. The
  code comment says that automatic compaction was never observed live.
- Smallest fix: clear `drop` when a later sample returns near `before.used`. Or emit only manual markers
  until a real automatic compaction is captured.

## Minor

- `host/provider-live-history.ts:42`: the prompt wrapper records every admitted turn, but
  `acquireForHistory` returns a snapshot without saying that it is truncated. A log line at the first
  truncation would make S1 visible in support logs.

## Checked, no defect found

- Prompt wrapper: `hub.subscribe` registers in `[Symbol.asyncIterator]()`, so no event is lost between
  subscribe and prompt. Rejection, terminal and dispose release the subscription. Overlapping prompts are
  refused by the ACP runtime.
- Fallback: the prompt is outside the retry, so there is no double send. Each open has its own credential
  subject, slot and ledger row. The connection, key and disposal checks run again before `resume`.
- Usage: `usageProgress` never reaches `recordProviderUsage`. The preview starts from the committed base each
  time, so it does not add up. Usage in the reply to a cancelled prompt is still billed. Without a reply,
  the last progress is shown but not saved, which is the documented choice.
- Saved totals: limited to the two Antigravity connections, with a 2 s limit and a null result on failure.
- SQL: the two branches of `workspaceTurnsCteSql` equal the old `COALESCE` rule for a missing session row and a
  null key. Slices split on UTC days, so daily groups do not split. NULL cost sums, override joins, the
  overlap rule, worktree keys, sort order and limits match the old queries as read.
- Change token: it is read inside each slice transaction, so accepted slices come from one state.
- Replay duplicates: the filter uses the same projector ids as the live stream, and changed tool cards
  still pass.
- Visibility: vitals re-read on their 30 s tick after the window is visible again. The dashboard flushes its
  pending refetch on `visibilitychange` and on a view change.

## Not verified

- No live agy run, no Electron start and no visual check.
- Revision order in the renderer when saved totals arrive after a live estimate during a running turn. The
  history stats carry no revision.
- Behaviour of `message_delta` rows that arrive before `message_start` in the renderer.
- Callers of the changed exports were checked by search only, for the follow-up queue, the pool request and
  the stats reader.

## Priority

Fix S1 to S5 before the pull request is ready. S1, S2 and S3 affect the behaviour that this task
promises, and they reach the other provider chats. M1 is a small change and belongs in the same round.
