# Batch B3a, part 3a: report

MC = `libs/backend/memory-curator/src/lib`. Write set: `MC/observation-queue.store.ts`, `MC/observation-queue.store.spec.ts`.

## Status

- `MC/observation-queue.store.ts`: production changes written (first lane) and now verified. One
  lint fix in this pass: `let changes = 0` in `backfillSessionId` became `let changes: number`
  (eslint `no-useless-assignment`). No behaviour change.
- `MC/observation-queue.store.spec.ts`: new describe block
  `ObservationQueueStore — bot memory ownership (bots phase 2a, B3a)` (19 tests) over
  `createMemoryOwnershipFixture`. The schema of the existing "batching, budget and statement cache"
  block now adds the two 0088 queue columns after 0016 (see Fixes).
- OPEN: `MC/observation-queue.store.rekey.spec.ts` (outside this write set) fails 4 of its tests
  for the same schema reason. See "Blocker for the coordinator".

## New signatures (all trailing, default ordinary; existing calls compile unchanged, S2)

```ts
constructor(logger, connection,
  @inject(MEMORY_CONTRACT_TOKENS.MEMORY_OWNER_LIVENESS, { isOptional: true }) liveness: IMemoryOwnerLiveness | null = null,
  @inject(MEMORY_CONTRACT_TOKENS.BOT_SESSION_ASSOCIATION, { isOptional: true }) association: IBotSessionAssociation | null = null)
enqueue(row, scope: QueueScope = ORDINARY_QUEUE_SCOPE): void
drainForSession(sessionId, limit = 500, byteBudget = OBSERVATION_DRAIN_BYTE_BUDGET, scope = ORDINARY_QUEUE_SCOPE)
peekForSession(sessionId, limit = 50, scope = ORDINARY_QUEUE_SCOPE)
countUnprocessed(sessionId, scope = ORDINARY_QUEUE_SCOPE)
markProcessed(ids, scope = ORDINARY_QUEUE_SCOPE)
backfillSessionId(fromId, toId): number   // unchanged; may now throw MemoryOwnershipError
```

## Behaviour

- The scope predicate is AND-ed before ORDER/LIMIT in drain, peek, count and mark, and into the scoped backfill.
- `flushBatch` checks liveness once per distinct actor inside the transaction. It drops a denied
  entry without re-queuing it and warns once per batch. Captures are emitted only for written rows.
  When no liveness is bound, the check fails closed.
- Bot-scope `markProcessed` checks liveness inside its single transaction. It throws
  `OWNER_NOT_LIVE`, or `MEMORY_UNAVAILABLE` when no liveness is bound, and marks nothing.
- The backfill re-keys the association and moves the scoped queue rows in one transaction
  (`BEGIN IMMEDIATE`). An active bot `from` that has stray unprocessed rows throws
  `PROVENANCE_UNRESOLVED`, and both tables roll back.

## Tests -> acceptance mapping

| Requirement | Test(s) in the ownership block |
| --- | --- |
| Mixed-owner, mixed-root drain/peek/count, LIMIT after the predicate | `scoped reads ... › drain, peek and count return only the {ordinary,aW1,cW1,aW2} rows` (limit 2 on the interleaved corpus); `defaults to the ordinary scope` |
| markProcessed is scoped | `marks only the ids inside the given scope` (aW1 call, then ordinary call, over all 8 ids) |
| Bot markProcessed rechecks liveness in its transaction | `... OWNER_NOT_LIVE marks nothing` (tombstone on the second connection); `refuses a bot scope with MEMORY_UNAVAILABLE when no liveness is bound` (ordinary still works) |
| flushBatch drops a tombstoned actor while a co-batched ordinary row commits; tombstone from the 2nd connection; case (e) after keep | `drops a bot tombstoned on a second connection while a co-batched ordinary row commits` (one row written, pendingCount 0, one capture, exactly one drop warn `{dropped:1, actors:1, livenessBound:true}`, second flush writes nothing) |
| Live bot row columns | `writes a live bot row under the admitted root with its owner and actor` |
| Incomplete bot scope refused | `refuses a bot scope without an actor or root at enqueue` |
| Two-arg construction still works | `keeps the two-argument construction working and drops bot rows fail-closed` (`livenessBound:false`); the whole existing suite also constructs with two args |
| Backfill without association | `moves every row when no association is bound (as before)` |
| Backfill, association, no provenance | `moves only the ordinary rows of a session without provenance` (one `rekeyCalls` entry) |
| Backfill of an active bot session | `moves a bot session's private rows and re-keys the association once`; `moves the owner-NULL rows of a workspace-memory bot (C@W1)` |
| Mixed session -> rollback of both tables | `throws PROVENANCE_UNRESOLVED for a mixed session and rolls back both tables` (queue unchanged, `from` still active, no `to` provenance) |
| Conflicting re-key target | `throws on a re-key target registered to another bot and leaves the queue unchanged` |
| Refused session | `moves every row of a refused session (unscoped)` |

## Fixes

- Spec (existing "batching" block): its hand-built schema applied only migration 0016, but every
  queue statement now names `owner_bot_id`/`acting_bot_id` (the INSERT, and the ordinary predicate
  `owner_bot_id IS NULL AND acting_bot_id IS NULL`). The block now runs the two
  `ALTER TABLE observation_queue ADD COLUMN ...` statements of 0088 after 0016. The rest of 0088
  needs tables (`memories`, `bots`) this schema does not have.
- Store: `let changes: number` (lint only).

## Blocker for the coordinator (outside this write set)

`MC/observation-queue.store.rekey.spec.ts` builds its table from migration 0016 only (line 47,
applied at line 127), so 4 tests fail with `Observation queue persistence failed` (the flush INSERT
hits the missing columns). This is a test-schema gap, not a store defect: the ordinary scope must
filter on the 0088 columns. The fix is the same as in the main spec, at its line 47:

```ts
const sql0016 = `${MIGRATIONS.find((m) => m.version === 16)?.sql ?? ''};
  ALTER TABLE observation_queue ADD COLUMN owner_bot_id TEXT NULL;
  ALTER TABLE observation_queue ADD COLUMN acting_bot_id TEXT NULL;`;
```

## Deviations / decisions (carried from the first lane)

- drain keeps `byteBudget` 3rd; `scope` is 4th (the plan says 3rd; S2 wins).
- A bot enqueue stores under `scope.root`, not the caller's `workspaceRoot`.
- The re-key of an active bot matches owner = actor OR NULL (provenance has no memory scope). A
  refused provenance moves everything (unscoped).
- `backfillSessionId` now throws `MemoryOwnershipError`; the trigger caller at
  `memory-trigger.service.ts:516` (B5) must catch and log it.
- `MEMORY_OWNER_LIVENESS` / `BOT_SESSION_ASSOCIATION` are not registered yet; until they are, bot
  rows are dropped at flush and the re-key stays unscoped.

## Checks (focused, from the worktree root)

- `npx jest --config libs/backend/memory-curator/jest.config.ts --runInBand --coverage=false --runTestsByPath MC/observation-queue.store.spec.ts`:
  47 passed, 47 total (19 of them the ownership block, confirmed with `-t "bot memory ownership"`: 19 passed). Log `.ptah/tmp/b3a3a-jest2.log`.
- Same command with `MC/observation-queue.store.rekey.spec.ts` added: 1 suite failed, 49 passed,
  4 failed, all 4 in the rekey spec (blocker above). Log `.ptah/tmp/b3a3a-jest.log`.
- `npx tsc --noEmit --project libs/backend/memory-curator/tsconfig.lib.json`: exit 0, 0 errors.
- `npx tsc --noEmit --project libs/backend/memory-curator/tsconfig.spec.json`: exit 0, 0 errors.
- `npx eslint` on the two files: 0 errors. One pre-existing warning remains in the spec
  (`no-useless-assignment` at the `nativeAvailable` probe, line 113, not touched by this batch).
