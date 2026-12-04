# Batch B4 report - startup snapshot and per-turn recall (agent-sdk)

## Changes

- MODIFIED `libs/backend/agent-sdk/src/lib/helpers/memory-prompt-injector.ts`
  - Optional constructor inject `MEMORY_CONTRACT_TOKENS.BOT_MEMORY_ACCESS` (last parameter,
    `isOptional: true`, default `null`), so existing positional construction is unchanged.
  - New `buildBotBlock(query, access)`: `assertAdmitted` and the port check (`MEMORY_UNAVAILABLE`)
    run before the query-length guard and before any I/O. Searches through
    `IBotMemoryAccess.search(access, query, 5)`, formats with the shared `formatRecallBlock`, and
    records usage with `IBotMemoryAccess.recordUse(access, ids)` (same access object).
    `IMemoryUsageRecorder` is not touched.
  - New `buildBotSessionStartBlock(access, observationCount?, corpusCount?, corpora?)`: same
    admission first, then `getRevision(access)` (liveness-checked by the port) on every call before
    `sessionStartCache.run`. Key: `[['bot', principalBotId], partitionScope, observationCount,
    corpusCount, corpora, revision]`. Lists through `listSnapshot(access, limit)`.
  - `buildSessionStartBlockUncached` now takes a `listPage(limit)` callback instead of the root,
    so both entries share one formatter. The ordinary key became
    `[['ordinary'], ['unowned', root], ...]` (first element can never equal a bot key).
  - The three fallback catches (`buildBlock`, ordinary revision read, listing) and the bot
    entries' catches rethrow `MemoryOwnershipError` before the warn-and-return-'' path.
  - Recall-block formatting extracted to `formatRecallBlock` (identical text).
- MODIFIED `libs/backend/agent-sdk/src/lib/helpers/memory-prompt-injector.spec.ts` - new describe
  blocks at the end; imports widened.

## Acceptance mapping

| Acceptance point | Spec case |
| --- | --- |
| `buildBotBlock` refuses undefined / unbranded access before I/O | `buildBotBlock - admission` (it.each + short-query case) |
| Absent port -> `MEMORY_UNAVAILABLE` (both entries) | `refuses with MEMORY_UNAVAILABLE ...` in both bot describes |
| A@W1 returns only A@W1 hits; recordUse via access port with same access; ordinary recorder/reader unused | `returns only A@W1 hits and records use with the same access` |
| A -> B -> A alternation, no cross-owner hit (recall and snapshot) | `A@W1 -> B@W1 -> A@W1 alternation ...` (both describes) |
| Fallback catches rethrow `MemoryOwnershipError` | `ordinary fallbacks rethrow ownership refusals` (3 cases) + bot rethrow cases (search, recordUse, listing) |
| Warm block for tombstoned bot not served (spec (c)) | `does not serve a warm block once the bot is tombstoned (spec (c))` |
| Session-start key carries `['bot', principalBotId]`; C, D at W1 and ordinary W1 never share | `C@W1, D@W1 and the ordinary W1 block never share a cached block` |
| Snapshot refusal before I/O | `refuses undefined access before the revision read or listing` |
| Ordinary output byte-identical, '' without root | `ordinary output is unchanged` (exact strings) + all pre-existing cases unchanged and passing |

## Checks (from the worktree root)

- `npx jest --config libs/backend/agent-sdk/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/agent-sdk/src/lib/helpers/memory-prompt-injector.spec.ts` -> 1 suite, 74 tests passed (`.ptah/tmp/b4-jest.log`).
- `npx tsc --noEmit --project libs/backend/agent-sdk/tsconfig.lib.json` -> exit 0, 0 errors.
- `npx tsc --noEmit --project libs/backend/agent-sdk/tsconfig.spec.json` -> exit 0, 0 errors.
- `npx eslint <the two files>` -> exit 0, no output.
- Not run (per brief): nx, `npm run verify`, di-lint.

## Deviations and decisions

- `partitionCacheScope` lives in memory-curator (B3a), which agent-sdk must not import. A private
  `partitionScope(partition)` in the injector produces the scope tuple from `MemoryPartition`
  (memory-contracts). Reversible: swap for a contracts export if one is added later.
- Spec (c) is covered at the port boundary: a fake `IBotMemoryAccess.getRevision` throws
  `OWNER_NOT_LIVE` after the tombstone. The real second-connection test of the liveness check
  belongs to B3a/B3b (`memory-owner-liveness.spec.ts`, isolation spec); agent-sdk has no SQLite.
- Bot snapshot reuses the ordinary heading text ("Workspace Memory Snapshot"); the plan does not
  specify different wording.
- A non-ownership `recordUse` failure in `buildBotBlock` is logged and the block is still served
  (same as the ordinary path); an ownership refusal there propagates and the block is dropped.
- Ordinary session-start cache key shape changed (internal only, no output change) to the plan's
  `[principal, scope, ...]` form.
