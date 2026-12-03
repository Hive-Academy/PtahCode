# Bot-private memory ownership re-review

TASK_2026_2391_c203. Reviewed the committed `c8d59f984c..2f42b4b269` diff in the `bots-phase-2a` worktree and followed its capture, persistence, and host composition calls. Evidence is from static inspection.

## Findings

### Blocker — An operational re-key failure still leaves the final ID eligible for ordinary capture

**Location** `libs/backend/memory-curator/src/lib/observation-queue.store.ts:881`, `:889`; `libs/backend/memory-curator/src/lib/triggers/memory-trigger.service.ts:486`, `:1203`; `libs/backend/agent-sdk/src/lib/helpers/callback-registry.base.ts:36`; `libs/backend/memory-curator/src/lib/memory-owner-resolver.ts:87`.

**Scenario.** A private session has provenance under its tab ID. The SDK binds a new final ID while another host holds the SQLite write lock long enough for `BEGIN IMMEDIATE` to fail with `SQLITE_BUSY`. The transaction never starts, and the final ID has no row. The callback registry catches and logs the throw after the SDK has already bound the final ID. No retry or capture hold is installed. After the lock clears, a Stop or tool hook under the final ID can enqueue an ordinary row with NULL owner and actor. A restart can also replay the final transcript as ordinary. The new ordering protects the provisional buffers, and the typed-refusal marker protects the tested tombstone case when the marker commits.

**Suggested fix.** Make provenance establishment part of the final-ID publication contract. Capture under the destination must stay deferred until its association or refusal is durable, with retry when storage is unavailable. A process-local hold alone leaves boot scan exposed following a crash. Run the operational-failure regression through the SDK callback registry and verify a late hook and restart replay.

### Blocker — The SDK can publish the final ID before the curator's re-key callback runs

**Location** `libs/backend/agent-sdk/src/lib/sdk-agent-adapter.ts:1892`, `:1914`, `:1940`; `libs/backend/memory-curator/src/lib/triggers/memory-trigger.service.ts:330`, `:850`.

**Scenario.** With private provenance on the tab ID, the SDK binds the final ID and then awaits metadata creation before notifying the curator. The init callback is unawaited. A tool hook carrying the new SDK ID during that interval can resolve it as ordinary and buffer private tool output in the ordinary queue. An eventual successful re-key only checks and moves rows from the tab ID, so it leaves the ordinary destination row in place. The gap exists even when the database re-key itself succeeds.

**Suggested fix.** Establish the destination association before making the new ID available to capture producers, or keep capture events buffered under the provisional ownership context until that association commits. Exercise a hook carrying the final ID while metadata creation is paused.

### Major — The refusal marker can overwrite a concurrently established association

**Location** `libs/backend/memory-curator/src/lib/observation-queue.store.ts:915`; `libs/backend/memory-curator/src/lib/sqlite-bot-session-provenance.ts:292`, `:307`.

**Scenario.** Host A rolls back a refused re-key and sees an empty destination. Host B then commits a valid association for that destination before A enters `markUnresolved`. The method reads the new active row and deliberately refuses its terminal association. If the newly associated ID is an alias, the legitimate terminal session and its other aliases lose capture as well. The fix report's primary-key-error case does not cover this ordering because the marker's internal read sees the row before attempting any insert.

**Suggested fix.** Add an insert-if-absent refusal operation with a single atomic conflict check. Keep the explicit operation that revokes an existing association for callers that intend to revoke it.

### Major — A partial B8 registrar leaves operational liveness and association ports reachable

**Location** `libs/backend/memory-curator/src/lib/di/register-memory-ownership.ts:50`, `:132`; `libs/backend/memory-curator/src/lib/memory-owner-liveness.ts:54`; `libs/backend/memory-curator/src/lib/sqlite-bot-session-provenance.ts:136`, `:328`.

**Scenario.** Force the registrar to throw on the retention participant binding after liveness and association have registered. On either host, the four accepted fallback overrides refuse as intended through their public tokens. Once the shared DB is open, resolving the surviving liveness port and calling `isLive` returns true for a live bot despite the incomplete gate. Resolving the surviving association port and calling `registerRoot` writes active provenance, and queue re-key can operate on it through the same ungated liveness check. That contradicts the condition for leaving those two bindings in place. I found no ordinary-content leak through the replacement resolver in this path.

**Suggested fix.** Keep the four-token fallback and enforce availability in the surviving liveness and association entry points, including `registerRoot` and `markUnresolved`, which can write without a liveness lookup. Test the surviving bindings in the late-registration failure case.

## Prior findings and host checks

- **Vector rebuild after purge — closed.** `libs/backend/memory-curator/src/lib/memory.store.ts:1504` checks ID, rowid, text, and ownership flag in the publishing transaction. A purge that commits first removes the candidate, and a purge that follows publication removes the vector via the delete trigger. A concurrent write that prevents a SQLite read transaction from upgrading aborts publication.
- **Private pending metrics — closed.** `libs/backend/memory-curator/src/lib/retention/observation-retention.store.ts:74` applies the ordinary-only predicate to the pending count, oldest capture, pending byte count, and stuck count.
- **Host order.** In the normal CLI and Electron registration sequences, persistence precedes curator registration, and bot composition follows the fallback check. The completion flag is set after all owner bindings and the final registrar log. I found no normal registration sequence that sets it before an owner binding is registered. The Electron non-fatal catch and four-token fallback are accepted decisions.

## Verdict

**Request changes.** Final-ID capture needs to remain fail-closed across both SDK publication and a failed durable re-key. The refusal marker and surviving fallback bindings also need the guards above. No project tests or builds were run.
