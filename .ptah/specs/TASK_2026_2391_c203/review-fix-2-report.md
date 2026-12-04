# Review fix 2: rebuild/purge race (Major) and private diagnostics metrics (Minor)

Source: `.ptah/tmp/review-logic-codex-b1-b7.md` in the bots-phase-1-v2-sync worktree, second and third findings.

## Major: a vector rebuild can recreate an embedding after a bot purge

**Confirmed and reachable.** `MemoryStore.rebuildIndex()` took a `(rowid, text)` snapshot of
`memory_chunks`, awaited `embedder.embed` outside any transaction, and then inserted
`memory_chunks_vec` rows by the old rowid. A purge (`MemoryBotRetentionParticipant`) that
committed during the await deleted the chunk and its vec row. The rebuild then wrote the
vector back. `memory_chunks_vec` has no foreign key, and the chunk rowid can be reused.
Both failure modes were reproduced: the new specs fail when revalidation is disabled
(2 failed) and pass with it.

**Fix** (`libs/backend/memory-curator/src/lib/memory.store.ts`):
- The snapshot now carries `rowid, id, text, owned` (`RebuildChunkSnapshot`).
- After each embedded batch, the new `publishRebuiltVectors()` method publishes it in one
  write transaction. For each vector it re-reads the live chunk by its stable `id`. It skips
  the vector when the chunk is gone, or when its rowid, text or `owned` flag has changed.
  It also skips a rowid that already has a vector, because a concurrent write embedded that
  row. The old code would have thrown on the duplicate insert.
- A fatal write error goes to `connection.handleFatalWriteError` and is rethrown, as other
  write paths do.
- Ordinary rebuilds are unchanged: the vectors of unchanged chunks are still recreated (the
  spec asserts the ordinary chunk's vector).

**Spec** (`retention/memory-bot-retention.participant.spec.ts`, real SQLite + real sqlite-vec,
new describe `a vector rebuild racing the purge`):
1. Pause the embedder with a deferred promise, purge BOT_A, then resume. The vec table holds
   only the ordinary chunk's rowid; the purged chunk's rowid has none.
2. Rowid reuse: after the purge, insert a new unowned chunk with no vector. It takes the purged
   chunk's rowid, and after the resume that rowid still has no vector.

Vec loads in jest here (the participant spec already runs the real vec0 table), so the
fake-writer fallback was not needed.

## Minor: ordinary diagnostics disclose private pending observation metrics

**Confirmed.** `PENDING_SUMMARY_SQL`, `PENDING_BYTES_SQL` and `STUCK_ELIGIBLE_COUNT_SQL` had no
owner filter. They feed `readLiveStorage()`, which `memory-storage-health.ts` uses to build the
`memory:diagnostics` `storage.observations` payload, and retention's `stuckKept`.

**Fix** (`retention/observation-retention.store.ts`): all three queries now add
`owner_bot_id IS NULL`. No internal caller needs a global probe. The only other caller is
retention's stuck count (`memory-retention.service.ts:416`, `:711`). That count is recorded in the
run state, and diagnostics show it, so it should also cover ordinary rows only. Retention never
deletes owned rows anyway (`DELETE_IDS_SQL`). As a result the summary and stuck probes no longer
use a covering index. The seek on `idx_obs_queue_drain` is unchanged and still a SEARCH. This
follows the same precedent and comment as `PROCESSED_IDS_FOR_SESSION_SQL`.

**Spec** (`retention/observation-retention.store.spec.ts`):
- New test: an older, larger, stuck-eligible private pending row is excluded from
  `pendingRows`, `pendingBytes`, `oldestPendingAt` and `stuckEligibleRows`.
- The query-plan expectations for the stuck and summary queries changed from
  `USING COVERING INDEX` to `USING INDEX idx_obs_queue_drain`. The plan test that rejects any
  SCAN still passes.

The rpc-handlers diagnostics spec (`memory-rpc.handlers.spec.ts`) asserts a mocked
pass-through payload with no SQL behind it. A private queue row cannot be expressed there, so
that spec was not changed. The SQL-level test above covers the behaviour.

## Files

- MODIFIED `libs/backend/memory-curator/src/lib/memory.store.ts`
- MODIFIED `libs/backend/memory-curator/src/lib/retention/observation-retention.store.ts`
- MODIFIED `libs/backend/memory-curator/src/lib/retention/observation-retention.store.spec.ts`
- MODIFIED `libs/backend/memory-curator/src/lib/retention/memory-bot-retention.participant.spec.ts`

## Checks (focused, from the worktree root)

- `npx jest --config libs/backend/memory-curator/jest.config.ts --runInBand --coverage=false --runTestsByPath`
  - participant, observation-retention.store, memory-retention.integration and
    memory-retention.service specs: 4 suites, 150 tests passed (`.ptah/tmp/fix2-jest.log`).
  - memory.store, memory.store.ownership, participant and observation-retention.store specs:
    4 suites, 178 tests passed (`.ptah/tmp/fix2-jest2.log`).
  - Negative control: with revalidation disabled, the 2 race specs fail
    (`.ptah/tmp/fix2-jest-neg.log`). Revalidation was then restored.
- `npx tsc --noEmit --project libs/backend/memory-curator/tsconfig.lib.json`: exit 0.
- `npx tsc --noEmit --project libs/backend/memory-curator/tsconfig.spec.json`: exit 0.
- `npx eslint <4 touched files>`: 0 errors. 2 warnings already existed in
  `observation-retention.store.spec.ts`: `max-lines` and an unused `name` at line 133.
