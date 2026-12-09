VERDICT: REVISE

Scope: git diff 0d34f742fb..HEAD for libs/backend, libs/shared and apps/ptah-electron/src/di. Read in full: usage-reconciliation.service.ts, jsonl-chunk-reader.ts, the OpenCode, Kimi, Grok and Antigravity collectors (Grok and Antigravity lines 30 onward), the S0012 migration, the workspace-key rewrite, the cursor repository diff and the dedupe, coverage and worktree-total code in session-stats-repository.ts. usage-summary.service.ts was read only in part (constructor, source gating, status mapping). Not read in full: antigravity-workspace-map.ts, the first ~60 lines of grok-updates.collector.ts and kimi-wire.collector.ts, the sources/*.source.ts changes, and all specs. No jest was run, so the findings below are static analysis only.

## Findings

1. **Blocking** - apps/ptah-electron/src/di/container.ts:44-57, libs/backend/cli-engine/src/lib/container.ts (around :949), usage-reconciliation.service.ts:228-236 and usage-summary.service.ts:56-60.
   - Problem: I found no production call to `UsageReconciliationService.start()` in Electron or in cli-engine.
   - Evidence: both containers start only `RepositoryIdentityBackfillService`. `usage-reconciliation-composition.spec.ts` asserts the host never calls `usageReconciliationService.start(` or `setAfterPass`, per the TASK_2026_2254_b94b hang fix.
   - `requestRefresh()` returns immediately while `!this.started`. The `REFRESH` alias bound in Electron and cli-engine therefore does nothing, and no collector ever runs.
   - Meanwhile the summary service, when `statsRepository` exists, builds its live sources as `[codex, ollama-cloud]` only. The Grok, Kimi, OpenCode and Antigravity live readers are off.
   - Result: those four providers show only rows that live cli-lane or provider-session writes put in the ledger. Their status stays `importing` ("totals may be incomplete") permanently, because `observeImports` never runs either. This is a user-visible regression for anyone who used these CLIs outside Ptah lanes.
   - The plan (D-6 and the task description) assumed that reconciliation timers already run in production. They do not.
   - Fix: start the service after the DI phases in both hosts, in a way that keeps the 2254 guarantee. The first pass is deferred, the import is bounded, and any SQLite work is chunked or moved off the main thread. Then update the composition guard spec. If starting it is out of scope, do not turn the live readers off: keep them as the fallback until the first import cycle has caught up.

2. **Serious** - usage-summary.service.ts:56-60, importedProviderStatus.
   - Problem: the live readers are gated on `statsRepository`, not on import state. Even once the importer runs, a user with a large history sees empty or low totals for these providers until the first cycle completes. The first cycle can take many passes: the pass budget is 16 files and 4 MiB, with a 2 s continuation delay or longer idle gaps.
   - The `importing` status warns about this, but the numbers are silently low and the 90-day window does not apply until `caught-up`.
   - Fix: keep the live fallback readers for a provider whose status is not `caught-up`, or at least flag the totals in the UI.

3. **Serious** - session-stats-repository.ts:65-86 (`overlappingLiveUsageSql`), :498-520.
   - Problem: `billableAnalyticsUsageSql` is applied to every row in the summary, repository and worktree queries. For each replay row it runs a correlated EXISTS over all live rows, with `canonicalProviderSql` (a CASE over provider_id) on both sides and an OR of four branches. That prevents index use.
   - Importing Grok, Kimi, OpenCode and Antigravity (OpenCode alone is thousands of rows) multiplies the replay rows. better-sqlite3 runs these queries synchronously on the Electron main thread: `getRepositoryWorktreeTotals`, `getRepositoryUsageTotals`, `getWorkspaceUsageGroups` and the top-session queries.
   - The abort checks only run between statements, so a single statement cannot be cancelled.
   - Fix: rely on the persisted `billable` flag, which write-time demotion already maintains. Or add a stored `dedupe_owner` column, or at least an index on `native_thread_id` combined with a canonical-provider column. Measure this with a 100k-row ledger.

4. **Serious** - antigravity-transcript.collector.ts:75-78 and kimi-wire.collector.ts:75-93.
   - Problem: usage is dropped permanently when its workspace cannot be resolved yet. Antigravity: `workspaceOf` returns null, the step is counted as `skipped`, and the cursor advances past it. Kimi: `session` is null (index entry not yet written or readable), the facts are skipped, and the cursor advances.
   - A later map or index update never re-imports those lines. Both are lost rows.
   - Fix: when resolution fails, do not advance the cursor past those lines. Return `more:false` with the previous offset, bounded by an age (for example give up after 1 h and then count it as skipped).

5. **Serious** - usage-reconciliation.service.ts:287 (`scan`).
   - Problem: `this.keySchema.parse(JSON.parse(saved))` is not guarded, and `discoveryLoaded` stays false on throw. A corrupt discovery key, or one whose `source` is >= the collector count, throws on every pass. That happens after a downgrade, or when a build with fewer collectors loads a key saved by one with more. `runPass` only logs the error, so reconciliation is wedged forever.
   - Fix: catch parse errors, clear the saved key, and start a new cycle.

6. **Moderate** - kimi-wire.collector.ts:59-90, `wholeTurnsEnd` and `toContribution`.
   - Problem: when one turn is larger than the chunk budget (an open turn at index 0 with `more`), the whole chunk is taken and the turn is split across chunks.
   - The next chunk parses only the later part of the turn, with `appended=true`. It emits the same event key with a higher revision (the next offset), which upserts over the first chunk's tokens. The first part is overwritten, not summed, so tokens are undercounted.
   - Fix: carry the open turn over to the next chunk, so the cursor stays at the turn start and the turn is parsed whole. If its size exceeds the cap, count it as skipped.

7. **Moderate** - opencode-db.collector.ts:107-114.
   - Problem: an open or recent assistant message blocks the settled prefix. `more` is false once `prefixOpen` is false, and the page limit is 500 rows. If more than 500 rows follow an unfinished or aborted message, rows beyond the page are not imported until that message is more than 1 h old.
   - The late-completion update of an age-settled message below the high-water mark is also never re-read.
   - Fix: page past an open message using a second cursor, or re-read only while the open message is recent.

8. **Moderate** - opencode-db.collector.ts:150-155.
   - Problem: the fingerprint is the first message id, so deleting the oldest session resets the cursor to 0 and re-reads the whole database. The 512-byte-per-row budget makes this re-read take many passes. The re-read inflates `malformed` and `skipped`, which are absolute counts accumulated in `flushRecordCounts`.
   - Edge: rowid reuse after deleting the highest rows can hide new rows below the cursor, because the `max < cursor` check is not hit when new rows reuse the ids.
   - Fix: store `MAX(rowid)` plus the rowid-sequence or id of the row at the cursor, and compare that.

9. **Moderate** - usage-reconciliation.service.ts:357-361 and :369-388.
   - Problem: a transient failure sets the provider's status to `error`. For example, a locked OpenCode database or a read failure. The next successful pass does not clear it: `completeCycle` keeps `error` for the whole cycle and clears it only at the end of a later complete cycle.
   - That can be up to an hour or more at the quiet idle delay.
   - A stored error with `cycleStartedAtMs === null` (a cycle resumed after restart) also stays until the next cycle completes.
   - Fix: reset `state` to `importing` or `caught-up` when a file read for that collector succeeds after the error, and track errors per file.

10. **Moderate** - usage-reconciliation.service.ts:390-406 (`flushRecordCounts`).
    - Problem: `malformed` and `skipped` are counted per chunk and added to the stored value on each pass. A cursor reset or file rewrite, or a re-read of the same lines (the Kimi open turn, the OpenCode re-read of rows past an open message), counts the same records again. A crash between `commit` and flush loses the counts.
    - `malformed-records` makes a provider "partial, actionable" forever.
    - Fix: derive the counts per file in the cursor row, or reset them at the start of each cycle.

11. **Moderate** - session-stats-repository.ts:731-760 and :52-57 (dedupe by native session id).
    - Problem: ownership is per session, bounded only by the live row's coverage window. If a live cli-lane row has null coverage, all replay rows of that native session are demoted. That includes turns made outside Ptah after the lane (for example a `--resume` in a terminal).
    - Demotion is persisted (`billable = 0`) and never undone if the live row is later replaced by one with no tokens. Both write orders use the same ownership rule, so double counting is avoided. The cost is a possible undercount.
    - Fix: set a lane-run `coverage_end` and restore the replay `billable` flag when the owner changes.

12. **Moderate** - jsonl-chunk-reader.ts:42-48 and :84-130.
    - Problem: the fingerprint covers only the first line. An in-place rewrite that keeps the first line and a size at or above the cursor (for example compaction) is not detected. Lines before the cursor can then change without being re-imported.
    - Fix: also include `size >= cursor.offset` plus a hash of a window ending at the cursor.

13. **Minor** - antigravity-transcript.collector.ts:140-142.
    - Problem: a missing `input_tokens` or `output_tokens` becomes 0, which is a known zero, not an unknown. This affects the unknown-token flag.
    - Fix: record null.

14. **Minor** - session-stats-repository.ts:1043 and :1076 (`hasWorkspaceKimiTurn`, `findWorkspaceGrokTurn`), and the `WorkspaceGrokTurnMatch` types in usage-summary.service.ts.
    - Problem: both repository methods have no callers outside specs.
    - Fix: delete them, or note that `priceLedgerGrokTurns` supersedes them.

15. **Minor** - jsonl-chunk-reader.ts:106-108 and usage-reconciliation.service.ts:423.
    - Problem: `bytes += Math.max(0, delta)` charges 0 after a reset to 0, so a rewritten file is re-read without budget cost. A reset case can therefore exceed the pass budget.
    - Fix: charge `chunk.nextOffset - chunk.startOffset`.

## Checks with no finding

- **SQL injection and parameter use:** all user-derived values are bound. The interpolated fragments (`worktreePathKeySql`, `canonicalProviderSql`, the NATIVE_ID_* literal lists) come from fixed constants or fixed aliases. The `LIMIT ${REPOSITORY_WORKTREE_LIMIT}` is a constant.
- **S0012 on an existing database:** the DDL, the `UPDATE ... FROM` backfill and the `rewriteLedgerWorkspaceKeys` interaction look correct. A NULL live bound never erases a non-NULL one, the CHECK constraint matches the TS enum, and rows with invalid `detail_json` are guarded by `json_valid`. Live-only coverage on upgrade is derived from the live billable rows.
- **Dedupe order:** the replay-first and live-first paths both use the same native-id ownership predicate (the `nativeOwner` clause mirrors `nativeIdOwnsReplaySql`), so write order does not change the result.
- **Abort and deadline handling:** abort checks are placed between statements. Individual SQLite statements are not interruptible (see finding 3).
- **OpenCode lock and WAL handling:** the connection is opened read-only with `timeout: 0` and is closed in `finally`. A failure surfaces as `SourceUnreadableError` and the cursor does not move. Each pass blocks the main thread for at most one 500-row page.
- **Antigravity chunk-copy exclusion:** I did not locate explicit exclusion logic in `antigravity-transcript.collector.ts`. The only guards are `source === 'MODEL'` and the content-derived event key, which dedupes repeated step indexes. I did not read antigravity-workspace-map.ts, so this is unverified.
