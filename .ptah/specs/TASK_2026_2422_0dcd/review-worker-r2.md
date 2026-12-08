# Worker re-review (round 2) - TASK_2026_2422_0dcd

Range `c8fa39d77e..9b57b83536` plus `dc11e6528e`. Read-only; no specs were run.

## Scope read

I read these in full:
- `usage-reconciliation.service.ts`: the pass loop, `scan`, `scanFile`, the discovery key, `completeCycle`, `noteFileResult`, `notePresent`.
- The `drainAndStop` part of `usage-import-worker-runtime.ts`.
- `session-store-database.ts`.
- The commit and rollback path of `usage-cursor-repository.ts`.
- `opencode-db.collector.ts` (diff plus `readChunk` and `classifyRow`).
- `jsonl-chunk-reader.ts`.
- `kimi-wire.collector.ts`, `antigravity-transcript.collector.ts`, `grok-updates.collector.ts`.
- The Electron DI diffs and the `usage-import-worker-client.ts` module.

I did not read:
- The spec files.
- The persistence-sqlite query modules.
- `usage-summary.service.ts` and `usage-source-gating.ts` beyond the first review.
- The protocol and client internals beyond the exit-wait constant.
- `shutdown.ts` beyond the grep for the worker exit budget.

## Fix verification

| Prior finding | Verdict |
| --- | --- |
| M1 shutdown drain | Fixed correctly; one small gap, see F6 |
| M2 `missing` stays `missing` | Fixed |
| M3 `incomplete` persisted in the discovery key | Fixed |
| m1, m2 OpenCode progress and incomplete | Fixed |
| m4 busy transient | Fixed, but it created F1 |
| m6 `rollbackTransaction` | Fixed |
| Style S1 in-process path | Fixed for Electron resolution |

### M1 shutdown drain

- `whenIdle` is correct. The `.finally` that clears `currentPass` is registered before any waiter's continuation, so the loop sees `null`.
- The runtime state moves to `stopping` before `drainAndStop`, so a second `shutdown` is ignored.
- `SHUTDOWN_DRAIN_MS` of 1.5 s is below the client's 2 s `exitWaitMs`. The margin is small, but it holds.
- `SessionStoreDatabase.close()` being final is safe. I grepped `apps` and `libs`. The only production callers of `close()` are the worker composition (`usage-import-worker-composition.ts:92,111`). The main process never closes the store, so a workspace-switch close/reopen cannot occur. Only specs call `close()`. They close in `afterEach` or `finally` and do not reopen the same instance (`ledger-workspace-key.spec.ts:136,431`; `review-lane-spend.spec.ts:95`).
- The `closed` check after migration in `open()` is correct. It closes the connection it just opened.
- The `scanFile` catch has `if (!this.started) break;`, so the "store is closed" rejection after a drain timeout is silent. A commit is synchronous from `BEGIN IMMEDIATE` to `COMMIT`, so `close()` cannot land mid-transaction.

### `incomplete` in the discovery key

- The new field is optional, so old keys without it still parse.
- A new key read by an old build fails the `.strict()` parse and starts a fresh cycle. That is harmless.
- The `incomplete` set only grows within a cycle, which is conservative.
- It is saved together with the position, so a position and its flags cannot diverge. This holds on the budget exit (`service:340`) and on the pending exits.
- Remaining gap: `unresolvedCollectors` ignores a collector's `roots` error. That is deliberate and fine.

### `rollbackTransaction`

- `BEGIN IMMEDIATE` sits outside the `try` (`usage-cursor-repository.ts:217`). A busy `BEGIN` therefore never reaches `rollbackTransaction`, so there is no spurious error log.
- `SessionStatsRepository` has `logger?: Pick<Logger,'error'>` and both composition roots pass it.

### `Object.create(store)` in `instrumentCursorStore`

- It is safe for `SqliteUsageCursorRepository`, which assigns no `this.*` state after construction (grep found none).

### OpenCode

- `Math.max(1, ...)` guarantees at least one new row per chunk. The "no progress means complete" misread is gone.
- A held scan returns `incomplete`. `scanFile` breaks after the commit. `noteFileResult` adds the collector to `cycleIncomplete`.
- The hold is bounded because open messages settle within `SETTLE_AGE_MS`.
- Minor: a locked OpenCode database raises `SourceUnreadableError` with code `source-unreadable`. `isDatabaseBusy` does not match it, so it is still recorded as an `error` status. Unchanged behaviour. It is a transient flip to `error`.

### Electron removal

- Nothing in Electron resolves `UsageReconciliationService`, `CLAUDE_COLLECTOR`, `CODEX_COLLECTOR` or `CURSOR_STORE`.
- I grepped `apps/ptah-electron/src` and the libs. The only `@inject` sites of the collector tokens are on the service itself.
- Other consumers use `PLATFORM_TOKENS.USAGE_RECONCILIATION_TRIGGER` (optional) and `USAGE_RECONCILIATION_TOKENS.REFRESH` / `IMPORT_HEALTH`. All three are bound to the worker client (`phase-2-libraries.ts:336-338`).
- `registerUsageAnalytics` still does `registerSingleton(UsageReconciliationService)`. It is dead in Electron but harmless.
- di-lint is registration-global, and `cli-engine/container.ts:738-744` registers the tokens, so it still passes.
- The quit path now stops only the identity backfill. The worker is disposed through `refs.usageImportWorker` (`shutdown.ts:382`).

## Findings

### F1 - Moderate - A permanently busy ledger is invisible

- File: `usage-reconciliation.service.ts:~624` (`isDatabaseBusy` branch of the `scanFile` catch).
- Scenario:
  - Another process (the CLI, or a stuck writer) holds the write lock past `busy_timeout`, repeatedly or forever.
  - Every chunk commit fails with `SQLITE_BUSY`. The only effect is a `debug` log. `failure` stays null, so no `error` status and no `lastError` are written.
  - The provider is added to `cycleIncomplete` (via `!complete`), so it stays `importing` with no explanation. The same chunk is retried only on the next cycle (15 to 60 min).
  - Each file pays the 5 s busy timeout. A pass visits up to 16 files, so a pass can stall about 80 s.
- Impact: the user sees "importing" indefinitely with no diagnostic. For Claude and Codex (`index < 2`) `noteFileResult` returns early, so there is no trace at all.
- Fix:
  - Count consecutive busy results per collector.
  - After N (for example 3 passes), log at `warn` and record `error` with `lastError` set to the `SQLITE_BUSY` code.
  - Clear the count on any successful commit.

### F2 - Moderate - Kimi and Antigravity hold the cursor but report the file complete

- Files:
  - `kimi-wire.collector.ts:80-90`
  - `antigravity-transcript.collector.ts:87-88, 115-131`
- Scenario:
  - A session or conversation has no workspace in the index or map yet, and the log was written less than 1 h ago.
  - The collector returns `next = start cursor` with `more:false` and no `incomplete`. `scanFile` sees an unchanged offset and sets `complete = true`.
  - The provider can then be marked `caught-up`. `lastPassAtMs` is the cycle start, but nothing was imported.
  - If the file's mtime is older than `lastPassAtMs - 10 min`, the tail does not read it live either. Those turns are in neither the ledger nor the tail for up to 1 h.
  - After the hold, they are counted as skipped.
- Impact: temporary undercount, and the status says `caught-up`. This is the case the new `CollectResult.incomplete` flag was created for. OpenCode uses it and these two do not.
- Fix: return `incomplete: true` from the hold branches.

### F3 - Moderate - Kimi oversized turn: the tail of an unfinished turn is imported as a fragment

- File: `kimi-wire.collector.ts:122-130` (`oversized`) and `:94`.
- Scenario:
  1. A turn is larger than 4 MiB and still being written (not quiet).
  2. `oversized` consumes the first 4 MiB and the cursor moves past it. Those lines are not parsed.
  3. Later chunks start mid-turn, without `turn.prompt`. `parseKimiWireUsage(..., appended)` may emit facts from the remaining `prompt.completed` or usage lines. They use a prompt or turn key and a larger `revision`.
  4. The result is a partial-turn row, or an upsert over a row of another run with the same key.
- Impact: it contradicts the doc comment "skipped rather than imported in parts". The count is wrong rather than an error.
- Fix:
  - Skip past the turn only when its `prompt.completed` is in the read or the file is quiet.
  - Otherwise hold the cursor and return `incomplete: true`.
  - Alternatively, remember "inside a skipped turn" in `lastEventKey`, and drop lines until the next `turn.prompt`.

### F4 - Minor - Kimi re-reads an open turn up to 4.25 MiB every cycle

- File: `kimi-wire.collector.ts:72-76`.
- An open first turn larger than 256 KiB, not yet quiet, costs two reads per pass. They are charged to `consumedBytes` (`readBytes +=`), so the pass byte budget bounds it.
- The cost repeats every pass for up to 1 h per such file. That is acceptable. A cached "open turn at offset X, size S" would avoid the second read when the size is unchanged.

### F5 - Minor - Kimi counts `resolved.malformed` once per chunk

- File: `kimi-wire.collector.ts:93`.
- A file read in 20 chunks adds the index's malformed count 20 times. `malformed_records` is then inflated.
- Fix: add it only when `chunk.startOffset === 0`.

### F6 - Minor - Grok fallback key depends on the byte offset

- File: `grok-updates.collector.ts:57`.
- `turnKey = promptId ?? '@<offset>'`. After a rewrite resets the cursor, lines with no `promptId` get new offsets, so the key changes and the usage is counted twice.
- This only affects records without a `promptId`. It is unlikely, but it is a real double count.
- Fix: derive the key from a hash of the line plus an occurrence index.

### F7 - Minor - Drain timeout is tight against the host exit wait

- File: `usage-import-worker-runtime.ts:42` (1.5 s) against `usage-import-worker-client.ts:110` (2 s).
- After a timeout, `finishStop` still runs `closeComposition`, which checkpoints or closes the database. That is about 0.5 s of margin. It is acceptable, but record it.

## Reader, cursor and accounting (checked, no defect found)

- **Partial lines at chunk boundaries.**
  - `readLines` emits only terminated lines, and `nextOffset` advances only to a line end.
  - An unterminated tail leaves `more = true` with no progress, and `scanFile` treats that as complete. There is no double count and no loop.
  - Multi-byte characters are decoded per whole line.
- **Oversized lines.**
  - A line of 1 MiB or more is discarded and counted. A resumed cursor that sits mid-line is detected with `followsNewline` and the rest is discarded. The fingerprint covers the 4 KiB before the offset.
- **Fingerprint.**
  - It is `<first-line hash>:<sha1 of the 4 KiB before the offset>`.
  - A cursor at offset N greater than 0 implies a terminated first line, so the head hash is stable.
  - Truncation, a rewrite of the first line and a rewrite near the cursor all reset to 0.
  - A rewrite that keeps the first line and the 4 KiB at the cursor but changes later bytes is not caught. This is a documented limit.
- **`consume` for Kimi.**
  - `nextOffset` is the offset of the first unconsumed line, and the fingerprint is taken there on the same handle.
  - A consumed count of 0 returns `startFingerprint`.
  - `more` is computed before `consume`, so a chunk that stops before an open turn at the end of the file reports `more:false`. `scanFile` then completes the file and the turn is re-read on the next cycle. This is correct.
- **`consumedBytes`.**
  - It is `read.nextOffset - startOffset`, which includes unconsumed lines and charges a reset's full re-read.
  - Kimi sums the two reads. That double-charges the first 256 KiB. It is conservative and correct.
- **Antigravity null tokens.**
  - Null `inputTokens` and `outputTokens` are accepted.
  - The `session_usage_turns` columns are nullable (`session-store-migrations.ts:132`).
  - `has_unpriced` treats NULL tokens as unpriced.
  - The `session_stats` sums use `COALESCE`.
  - A step with no token fields is counted as skipped, not zero. A schema-invalid step is counted as malformed.
- **Hold expiry.** `ANTIGRAVITY_UNRESOLVED_HOLD_MS` and `KIMI_WIRE_SETTLE_MS` are both 1 h. After that, the skipped count is explicit and the cursor advances. The undercount after expiry is by design (see F2 for the status issue).
- **Event keys.**
  - Kimi uses `kimi:<session>:<prompt>:<model>`, Antigravity `agy:<conv>:<step>:<model>`, and OpenCode `opencode:<id>`.
  - All three upsert with `revision` grows (offset, `nextOffset` or completion time). A re-read is idempotent.

## Verdict: REVISE

There are no Blocking or Serious defects. Fix F2 and F3 (both use `incomplete`, so the change is small) and F1 before merge. F4 to F7 are optional.

Not read: the specs, the query modules, the summary and gating services beyond the first review, and the protocol and client internals.
