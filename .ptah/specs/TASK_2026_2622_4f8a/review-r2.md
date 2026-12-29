Verdict: APPROVED (0 Blocking, 0 Serious, 0 open Moderate, 3 Minor, after the delta in section 3). Score 8/10.

# Logic review r2: uncommitted fix round 1

Read by code only. No tests, builds or diagnostics ran, because a test run was in progress.
`host/` = `libs/backend/rpc-handlers/src/lib/chat/provider-session-host/`, `chat/` = `.../lib/chat/`,
`store/` = `libs/backend/persistence-sqlite/src/lib/session-store/`,
`usage/` = `libs/backend/usage-analytics/src/lib/`.

## 1. Are the r1 findings resolved?

| Finding | Status | Evidence |
| --- | --- | --- |
| S1 long turn loses newest output | resolved | A running turn drops its oldest rows and keeps the newest (`host/provider-live-history.ts:151-201`). An idle incomplete entry closes and reloads (`host/provider-session-pool.ts:353-371`). |
| S2 running tab refused | resolved | `owner === tabId` is accepted and bound (`chat/follow-up/chat-follow-up-queue.service.ts:347-351`). Other tabs still need a binding (`:357-360`). |
| S3 close acts on wrong tab | resolved | The host uses the renderer's `tabId` and `stillDisplayed` (`chat/session/chat-session.service.ts:3900-3916`). Reset releases the binding (`closed-tab-session-ender.service.ts:61-72`). |
| S4 load exit hang | resolved | The exit wait has the close timeout on both paths and rejects as `unavailable` (`host/provider-session-pool.ts:701-721`). The ledger row stays. |
| S5 sync full-range read | resolved | Slices on a read-only WAL connection, else bounded retries (`store/session-stats-repository.ts:228-292`). |
| M1 partial data cached | resolved | Partial valuation and unavailable pricing are not cached, and entries expire after 60 s (`usage/usage-summary.service.ts:162-168, 756-790`). |
| M2 hole in second hidden tab | resolved | Siblings are flagged at overflow and resynced on reveal (`chat/streaming/chat-stream-delivery-coordinator.service.ts:404-405, 415-421`). |
| M3 aborted result reused | resolved | The in-flight entry is deleted before `abort()` (`usage/usage-summary.service.ts:201-204`). |
| M4 temporary dip marker | resolved (see N2) | The drop is recomputed against the first baseline (`antigravity-compaction.ts:47-52`). |
| Minor truncation log | resolved | One fixed warning per journal (`host/provider-live-history.ts:82-87`). |

`chat:abort` from carry-over (`{sessionId, source:'carry-over'}`, no `tabId`): the new block needs
`cause === 'tab-close'` or `tab-reset`, and also `params.tabId` (`chat-session.service.ts:3899-3903`).
It goes straight to the end path, as on main.

## 2. New defects

### N1. Moderate: a large tool input marks the whole journal as truncated
- Location: `host/provider-live-history.ts:128-129`, `host/provider-session-pool.ts:357`.
- Cause: `boundedToolEvent` empties any tool input over 4,096 characters. The fix now calls
  `markTruncated` for this, which sets `gapTimestamp` and so `incomplete`.
- Sequence:
  1. An Antigravity turn writes or edits a file with more than 4 KB of input. No row is evicted.
  2. A mid-turn reload shows "… [Provider history truncated]" before the turns (`:96-99`), although
     every message is present. Only that tool card lost its input.
  3. After the turn, the next history read closes the idle process and runs `load`, with a new spawn.
     If `load` fails (`onFailure: 'error'`), the user gets a history error, and the live process
     and journal are already gone.
- This is likely on coding turns. The reload itself restores the input, so no data is lost.
- Smallest fix: keep two facts. Set `incomplete` for a compacted input, so that the idle read reloads
  it, but set `gapTimestamp` (the visible notice) only when rows are dropped or clipped.

### N2. Moderate: a real compaction can lose its marker when the fill grows again
- Location: `libs/backend/agent-sdk/src/lib/provider-session/antigravity-compaction.ts:47-52`.
- Sequence: the samples in one turn are 60,000, then 15,000 (compaction), then 42,000 (the agent reads
  files). The reduction from the baseline is 18,000, which is below one third (20,000). `drop` becomes
  `undefined`, and `finish` emits no `compaction_complete`. The committed code kept the marker.
- The samples alone cannot prove which case happened. Smallest fix: clear `drop` only when the fill
  returns to near the baseline (for example, reduction below 8,192), not below the detection threshold.

### Minor

- N3. `store/session-stats-repository.ts:238-249`: an error from `openReadOnlyConnection` (factory or
  pragma failure) goes to the caller. The chunked fallback runs only for a `null` result, so the ledger
  shows "unavailable" although the primary connection works.
- N4. `host/provider-session-pool.ts:640-645`: new or resumed Copilot, Grok, Kimi and OpenCode entries
  now have no journal, so a mid-turn reload returns `busy` (`:363-364`). The fix brief asked for this
  limit ("lose nothing main shows"). It does narrow the mid-turn load that 2a37cb1d37 added.

## Checked, no defect found

- Journal accounting: `count` and `chars` move together for eviction, splice and clip
  (`provider-live-history.ts:154-201`). `promptRows` always returns 3 rows, so images or empty text do
  not move the index. The loop ends: each step removes a row or clips once.
- Trim cost when full: one splice in an array of at most 5,000 and about two `JSON.stringify` calls per
  event. This is acceptable.
- Idle reload: `withLock` serialises two readers, and the second reads the new complete journal. A
  running turn is never closed. A missing runtime `load` throws before the close (`:369-371`).
- Exit timeout: the `open` catch revokes the credential and `finally` releases the slot.
- Abort: a missing `tabId` skips the new block. The first turn with a tab id as session id has no
  provider stream owner, so it ends as before. Pi still stops. Tab ids are UUIDs, so the schema accepts them.
- Close during cold admission (r1 sequence B): a bound sibling stays a provider view and can queue.
- Renderer: the display check excludes the closing tab, so it works before and after removal. The
  ender service does not import the message sender, so there is no cycle. Reset now also sends
  `chat:tab-closed` for Claude tabs. That path releases tab state only and ends no session.
- WAL reader: `query_only`, rollback and close in `finally`, closed by `store.close()`, no migration.
- Contention result is marked partial and returns before both caches are written.

## Not verified

- No behaviour was reproduced, and the changed spec files were not reviewed for coverage.
- Whether the renderer tolerates a trimmed journal with a `tool_result` or subagent rows whose start
  rows were removed.
- The second connection under Bun, `node:sqlite`, or on Windows with a real concurrent writer.
- Angular template checks and type checks.

## 3. Delta after r2

Read by code only; no tests ran. N1 and N2 above are fixed, N3 is fixed, N4 is accepted.

### S3 with `sessionViewOnClose`: still resolved
`libs/frontend/chat-state/src/lib/tab-manager.service.ts:695-717`; callers
`message-sender.service.ts:677-693` and `closed-tab-session-ender.service.ts:49-70`.

| Case | Result |
| --- | --- |
| Tab outside the active workspace | The sender's `tabs()` lookup (`message-sender.service.ts:677`) misses it and passes the tab id. `sessionViewOnClose` resolves the real id across workspaces (`:702-705`). |
| First turn, no real id yet | The tab id stays, and the tab itself is excluded, as before. |
| Before removal (abort) | `closeBackgroundTab` aborts before removal (`tab-cross-partition-close.ts:57-59`). The closing tab is excluded by id. |
| After removal (ender) | The close event carries the real id, so no tab lookup is needed. |
| Other viewers, surfaces | Active, record-bound, background tabs and surfaces are all counted (`:707-715`). |
| Reset | The ender releases the binding and returns before the view check. The reset abort still excludes its own tab. |

### Fixes
- N1 resolved: a shortened input sets `inputShortened` only (`provider-live-history.ts:132`).
  `incomplete` includes it (`:79-81`), but the gap rows need `gapTimestamp` (`:97-99`). The idle
  reload stays, as intended. Spec: `provider-session-pool.spec.ts:1258`.
- N2 resolved: an existing drop clears only below 8,192 (`antigravity-compaction.ts:52-57`). The r1
  recovery case still clears. Specs: `antigravity-compaction.spec.ts`, both cases. Residual (Minor):
  after partial growth, `postTokens` stays at the last qualifying sample (15,000, not 42,000).
- N3 resolved: a rejected open gives `null`, then the primary connection is used
  (`session-stats-repository.ts:238-255`). An absent method still short-circuits, and a closed store
  still rejects at `ready()`. Spec: `session-stats-repository.spec.ts`, near line 4475. Residual
  (Minor): the failure is not logged, so support cannot see that the fallback is in use.

Not verified: that the specs pass, type checks, and the Angular build.
