# Bot-private memory ownership logic review

TASK_2026_2391_c203, batches B1–B7. Reviewed `main...HEAD` at `c8d59f984ca3f16971ee46b356f0192b950debfe` in the `bots-phase-2a` worktree. Compared the committed code with the requirements, plan, decisions, and batch reports, and consulted the Coordinator decisions in HANDOFF. B8 working-tree changes were outside the review. Evidence is from static code inspection.

## Findings

### Blocker — A refused session re-key can expose subsequent private capture as ordinary

**Location** `libs/backend/memory-curator/src/lib/triggers/memory-trigger.service.ts:476` and `:531`, `libs/backend/memory-curator/src/lib/sqlite-bot-session-provenance.ts:378`, `libs/backend/memory-curator/src/lib/memory-owner-resolver.ts:86`.

**Scenario.** A private bot is registered under a provisional session ID. The bot is deleted before the SDK resolves the final ID. The trigger moves the episode and idle timer to the final ID before attempting the durable re-key. Provenance then rejects the tombstoned bot, so the transaction leaves the final ID absent. The trigger logs the refusal and continues. A late hook under the final ID, or the relocated idle pass, now resolves as ordinary. The hook can write an observation with NULL owner and actor, and a pass can curate previously buffered private episode text into ordinary memory. The same classification gap can survive a restart when boot scan encounters a transcript under the final ID.

**Suggested fix.** Treat destination identity as unresolved until the durable association is committed, and move capture state only after that succeeds. Preserve a durable refusal for a previously unknown destination on a bot re-key that cannot complete, or prevent that ID from reaching any capture entry point until identity is durably established. Propagate operational re-key failures for retry. Cover late hooks and boot replay after both a tombstone refusal and a transient persistence failure.

### Major — A vector rebuild can recreate an embedding after a successful bot purge

**Location** `libs/backend/memory-curator/src/lib/memory.store.ts:1470`, `:1473`, and `:1482`; purge at `libs/backend/memory-curator/src/lib/retention/memory-bot-retention.participant.ts:143`.

**Scenario.** Start the normal rebuild RPC with a private chunk in its snapshot and pause the embedder. Purge the bot while the rebuild awaits. The delete commits, including the vec cleanup trigger. The rebuild resumes and inserts the embedding of the deleted private chunk using its old rowid. The vector table has no foreign key, so purge leaves recoverable derived data behind. Because the canonical chunk table uses a reusable SQLite rowid, an ordinary chunk occupying that rowid without its own embedding can also inherit the bot vector in search or graph ranking.

**Suggested fix.** Carry the stable chunk ID in the rebuild snapshot. After embedding, revalidate identity and current text inside the same write transaction that publishes each vector, and skip snapshots for deleted or replaced chunks. Add a test that pauses embedding, purges, then resumes the rebuild and checks the vec table directly.

### Minor — Ordinary diagnostics disclose private pending observation metrics

**Location** `libs/backend/memory-curator/src/lib/retention/observation-retention.store.ts:68`, `:79`, and `:86`; `libs/backend/rpc-handlers/src/lib/handlers/memory-rpc.handlers.ts:754`.

**Scenario.** With no ordinary pending observations, enqueue one private bot observation and let it flush. An ordinary `memory:diagnostics` call now exposes one pending row, its age and the combined size of its captured fields through `storage.observations`. It also contributes to the stuck count once old enough. The public storage payload uses the same unfiltered probes as retention internals.

**Suggested fix.** Apply `owner_bot_id IS NULL` to the pending summary, byte and stuck-count queries used for public diagnostics and to any public verdict derived from those probes. Keep internal global probes where needed. Extend the diagnostics compatibility test with a private pending queue row.

## Known open item F7

`libs/backend/memory-curator/src/lib/memory-search.service.ts:378` forwards the partition but drops the principal. `libs/backend/memory-curator/src/lib/search-worker-runtime.ts:338` uses the ordinary principal default. A workspace-memory bot and an ordinary W1 caller can therefore share a recall cache entry and in-flight work for the same W1 query. They are entitled to the same rows, so this is a caller-isolation contract violation without a demonstrated cross-partition content leak. Private partitions still key by owner and root. Carry the principal independently of partition through the worker port, client and protocol, then pass it to the worker's search service.

## Verdict

Request changes. Resolve the capture classification gap and prevent vector rebuild from undoing purge before accepting B1–B7. No tests, builds, or other checks that execute project code were run.