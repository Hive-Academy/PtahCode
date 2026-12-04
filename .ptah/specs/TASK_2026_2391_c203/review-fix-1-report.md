# Review fix 1: a refused bot re-key must never expose the final id as ordinary

## Confirmation

The finding is reachable. Before the fix, `MemoryTriggerService.rekeySession` moved the
curate suppression, the curator in-flight key, the episode buffer and the idle timer onto
`to`. Only after that did it call `observationQueue.backfillSessionId`. When the bot was
tombstoned, `rekeyInTransaction` threw `OWNER_NOT_LIVE` (`sqlite-bot-session-provenance.ts:378`).
The store then rolled back, which left `to` with no provenance row. The trigger only
logged the refusal. After that:

- `MemoryOwnerResolver.resolveForSession(to)` found no row (`memory-owner-resolver.ts:86`)
  and returned `{ kind: 'none' }`, which means ordinary.
- So a late hook under `to` enqueued an observation with a NULL owner.
- The relocated idle timer, or a boot scan after a restart, curated `to`, including the
  private episode text buffered under the provisional id, as ordinary memory.

## Design

1. **Trigger (`rekeySession`)**: the durable re-key (`backfillSessionId`) now runs first.
   In-memory state moves only after it returns. The in-memory move itself is unchanged.
   - When the re-key raises `MemoryOwnershipError`, the trigger logs a warn (same message
     as before) and calls the new `dropRefusedCapture(from)`. That method detaches and
     discards the provisional episode buffer and clears and deletes the idle-timer state.
     Nothing moves to `to`, and `curator.rekeySession` is not called. Curate-suppression
     state stays under `from`, so a pass already running there keeps its claim.
   - Only a bot session can be refused here, because `rekeyInTransaction` returns early
     when `from` has no row.
   - Any other error propagates with nothing moved. `SessionIdResolvedCallbackRegistry`
     catches and logs each callback's error.
2. **Store (`ObservationQueueStore.backfillSessionId`)**:
   - On a `MemoryOwnershipError`, after the rollback, the new `refuseUnknownDestination`
     runs before the error is rethrown. When `from` has provenance and `to` has no row, it
     calls the existing `association.markUnresolved({ sessionId: to, role: from.role, reason: 'rekey-refused:<code>' })`.
     That stores a durable refused row, so the resolver throws `PROVENANCE_UNRESOLVED` for
     `to`. Late hooks, idle passes and the boot scan therefore defer, because
     `resolveCaptureOwner` returns null on a refusal.
   - A `to` that already has a row (for example one of another bot) is left alone and
     resolves through its own row.
   - An operational (non-ownership) failure is still logged at warn and is now **rethrown**.
     Before, it returned `0` and was swallowed, so the trigger could not know that the
     re-key had failed.
3. **Unchanged**:
   - Ordinary (no provenance) re-keys and successful bot re-keys work as before. The only
     difference is the order: durable first, then in-memory.
   - `sqlite-bot-session-provenance.ts` and `memory-owner-resolver.ts` are not modified. The
     existing `markUnresolved` and refused-row resolution give the durable marker.

## Files

- MODIFIED `libs/backend/memory-curator/src/lib/triggers/memory-trigger.service.ts`: re-key order, `dropRefusedCapture`.
- MODIFIED `libs/backend/memory-curator/src/lib/observation-queue.store.ts`: `refuseUnknownDestination`, rethrows operational failures, doc comment.
- MODIFIED `libs/backend/memory-curator/src/lib/triggers/memory-trigger.service.spec.ts`:
  - Tombstone refusal: the provisional state is dropped, `curator.rekeySession` is not called, a late Stop and a late activity under the final id enqueue nothing, and no idle pass curates.
  - Transient failure: the error propagates, nothing moves, and the state stays under the tab id.
  - Ordinary re-key: `backfillSessionId` runs before `curator.rekeySession`.
- MODIFIED `libs/backend/memory-curator/src/lib/sqlite-bot-session-provenance.spec.ts`: three tests that use the real provenance with the real queue store and the real resolver:
  - A tombstoned bot gives a refused `s2`, and the resolver refuses `s2` with `PROVENANCE_UNRESOLVED`. This also covers the boot scan, which resolves through the same resolver.
  - An existing target is left unchanged.
  - An ordinary re-key records no row.
- MODIFIED `libs/backend/memory-curator/src/lib/observation-queue.store.spec.ts`: the mixed-session refusal test now expects `s-to` to be refused instead of null.

## Verification (from the worktree root)

- `npx jest --config libs/backend/memory-curator/jest.config.ts --runInBand --coverage=false --runTestsByPath` on the provenance, observation-queue store, store rekey and trigger specs:
  - First run: 3 suites, 188 tests passed. The provenance suite failed with a TS2345 error on a type cast in the spec.
  - After the cast was fixed, the provenance suite re-ran alone: 24/24 passed.
  - Total: 4 suites, 212 tests. Logs: `.ptah/tmp/fix1-jest.log`, `.ptah/tmp/fix1-jest2.log`.
- `npx tsc --noEmit --project libs/backend/memory-curator/tsconfig.lib.json`: exit 0.
- `npx tsc --noEmit --project libs/backend/memory-curator/tsconfig.spec.json`: exit 0.
- `npx eslint` on the 5 touched files: 0 errors and 2 warnings that were already there:
  - `max-lines` on the trigger service, which was already over 700 lines.
  - `no-useless-assignment` at `observation-queue.store.spec.ts:113`.

## Deviations

- The durable marker lives in `ObservationQueueStore` after the rollback. It does not live
  in `SqliteBotSessionProvenance`. The provenance re-key runs inside the store's
  transaction, so a refused row written there would roll back. The store is the only
  production caller of `rekeyInTransaction`, and `association.rekey` has no production
  callers.
- `memory-owner-resolver.spec.ts` was not changed because the resolver's behaviour did not
  change. The resolver and boot-scan assertion is in the provenance spec.
- Not covered: two hosts racing between `association.get(to)` and `markUnresolved` on a
  shared database. This is low risk: a concurrent insert of `to` makes `markUnresolved`
  throw on the primary key, and that error propagates and is not swallowed.
