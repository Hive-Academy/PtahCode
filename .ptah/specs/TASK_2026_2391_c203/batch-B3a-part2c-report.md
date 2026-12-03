# Batch B3a part 2c report: MemoryStore ownership spec

## Files

- CREATED `libs/backend/memory-curator/src/lib/memory.store.ownership.spec.ts` (27 tests).
- `memory.store.ts`: not changed. No test showed a defect.
- `memory.store.spec.ts`: not touched (a sibling developer owns it).

## Setup

The spec runs on `createMemoryOwnershipFixture` (real migrated DB) with `seedOwnershipCorpus()`.
The store is `new MemoryStore(logger, fixture.connection, embedder stub, vecStatus {available:
false}, null, fixture.liveness)`. The second store, used for the unbound case, omits the 6th
parameter. Tombstones use `fixture.tombstoneOnSecondConnection(A, 'keep')`, so the rows stay
and a "changes nothing" assertion has rows to check.

## Acceptance mapping

| # | Plan B3a acceptance | Tests (describe) |
| --- | --- | --- |
| 1 | Reads return only the partition; no partition = unowned only; workspace(W) exact root | `reads`: list, listAll, getChunks, stats, getById/getActiveById, listQuarantined; workspace(W1) excludes NULL-root, `''`-root and owned rows |
| 2 | Foreign ids: setPinned/forget/restoreQuarantined return or change 0; recordUse foreign and ordinary-on-owned change nothing | `foreign ids` (A@W1 on cW1 and aW2, C on aW1, ordinary on aW1; the owner positive control passes) |
| 3 | After a second-connection tombstone, setPinned, forget, restoreQuarantined, recordUse and upsertInPartitionTx throw OWNER_NOT_LIVE and change nothing; unbound = MEMORY_UNAVAILABLE | `liveness` (row count, pinned, hits, quarantine and owned revision unchanged; the ordinary caller is unaffected) |
| 4 | Restore by reason or all touches only the caller's partition; ordinary restore-all leaves owned rows quarantined | `restore scope` (adds an aW2 quarantined row; also ROOT_RULE_VIOLATION for a root other than the partition's) |
| 5 | Both bulk purges skip owned rows | `bulk purges` (deleteBySubjectPrefix; purgeBySubjectPattern with a root (substring) and without one (like)) |
| 6 | upsert: insert, unchanged, replace, within the partition | `upsertInPartitionTx` (same-subject unowned W1 and A@W2 rows survive; chunk `owned = 1`; 'unchanged' does not bump the revision; ROOT_RULE_VIOLATION on a foreign insert root) |
| 7 | rebuildIndex splits FTS by ownership | `rebuildIndex` (empties both FTS tables first, then MATCHes a distinctive word in each table) |
| 8 | Revisions: workspace(W1) equals unowned W1; owned write bumps only owned; unowned write does not bump A@W1 | `partition revisions` (also: a foreign-id mutation bumps nothing) |

## Verification (worktree root, focused only)

| Command | Result |
| --- | --- |
| `npx jest --config libs/backend/memory-curator/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/memory-curator/src/lib/memory.store.ownership.spec.ts` | 27 passed, 27 total (`.ptah/tmp/b3a2c-jest.log`) |
| `npx tsc --noEmit --project libs/backend/memory-curator/tsconfig.spec.json` | exit 0, 0 errors (`.ptah/tmp/b3a2c-tsc.log`) |
| `npx eslint libs/backend/memory-curator/src/lib/memory.store.ownership.spec.ts` | exit 0, no output |

`prettier --write` was applied to the spec. No nx run and no `npm run verify`.

## Store fixes

None.

## Notes

- The spec uses vec off. The vec pre-filter paths are not covered here.
- Liveness is tested only for owner A (owned partition). The tombstone of a workspace bot (C) is
  not exercised; the code path is the same `assertPrincipalLive`.
