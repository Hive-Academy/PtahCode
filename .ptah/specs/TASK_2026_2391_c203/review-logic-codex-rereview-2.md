# Bots phase 2a logic re-review

Reviewed the committed range `2f42b4b269..a0aeb2fbc0` in `bots-phase-2a`, along with D11 and the three fix notes. Static review only. All source paths below are relative to that worktree.

## Findings

### Blocker — PreCompact bypasses an active re-key hold

`libs/backend/memory-curator/src/lib/memory-curator.service.ts:280`

After a bot re-key fails at `BEGIN IMMEDIATE` with `SQLITE_BUSY`, the trigger holds the final ID. If an auto or manual PreCompact arrives under that ID during retry backoff, its separate listener resolves the still-unregistered ID as ordinary, reads the private transcript, and calls `curate` without bot access at line 315. `curate` uses the supplied partition and does not consult the hold. This can write ordinary memory after the hold has already been installed, even if a retry subsequently succeeds.

Share the hold with the curator. Defer PreCompact before reading the transcript and revalidate ownership before dispatch. Exercise an actual PreCompact event while the retry is pending.

### Blocker — A pass awaiting its transcript can resume with stale ordinary ownership after a hold is installed

`libs/backend/memory-curator/src/lib/triggers/memory-trigger.service.ts:1688` and `libs/backend/memory-curator/src/lib/triggers/memory-trigger.service.ts:1406`

For example, the boot scan resolves a final ID as ordinary, passes its hold check, and awaits the transcript read. While that read is pending, the re-key callback fails and installs a hold. When the read completes, the boot callback still submits ordinary curation at line 1713. The trigger pass has the same split between owner resolution and transcript read, followed by drain and curation without revalidation. This is a post-hold write. A check of the hold alone after the read would still miss a retry that committed and released it during the await.

Revalidate the capture owner and hold after the read, before draining or submitting. On deferral, refund the undispatched slot and release the claim. Cover the ordering by suspending the transcript read until after a failed re-key, including the case where a retry commits before the read completes.

### Major — A typed error writing the refusal marker can skip the hold entirely

`libs/backend/memory-curator/src/lib/triggers/memory-trigger.service.ts:510`, `libs/backend/memory-curator/src/lib/observation-queue.store.ts:895`, and `libs/backend/memory-curator/src/lib/sqlite-bot-session-provenance.ts:342`

On a partially registered host with an existing bot provenance row, re-key rolls back after `assertAvailable()` throws `MEMORY_UNAVAILABLE`. The store then attempts to write the final-ID refusal. That insert hits the same gate and throws another `MEMORY_UNAVAILABLE`. The trigger handles it as a completed typed refusal, drops the provisional capture, and returns without installing a hold or scheduling retries. The final ID still has no row. A subsequent hook can take the ordinary path if the surviving resolver sees no destination provenance. The gate correctly prevents the write, but the caller mistakes that failure for a durable refusal.

Distinguish a refused re-key with a durably protected destination from a failure to establish that protection. Keep the gate intact and hold a known bot's unprotected destination in memory, including when the marker operation returns a typed error.

### Minor — Held trigger passes spend shared curation slots without dispatch

`libs/backend/memory-curator/src/lib/triggers/memory-trigger.service.ts:807` and `libs/backend/memory-curator/src/lib/triggers/memory-trigger.service.ts:1397`

A task-end call for a held ID can acquire an hourly slot and then defer in `runCuratePass`. That branch releases the in-flight claim but leaves the slot spent. Repeated held calls can exhaust the shared budget and gate unrelated ordinary sessions. The boot callback already checks the hold before acquiring a slot.

Check the hold before admission on trigger paths that spend a slot, and refund if a later ownership check defers before any dispatch.

## Closure and verdict

The atomic insert closes the marker-overwrite race. The liveness and provenance gate checks close the surviving-port finding itself. An ordinary re-key with an absent source row still bypasses the bot gate. Retry timers are unref'd and cancelled by stop, with holds retained. The inspected queue transaction rolls back before it attempts the out-of-transaction refusal marker.

D11's pre-assigned ID and pre-launch provenance contract closes the two deferred windows if registration commits successfully before the SDK starts, failed registration prevents launch, and the SDK uses that ID in every capture hook. Make those acceptance conditions explicit in the runner phase, including for delegates. The deferred pre-callback and crash windows are outside the verdict.

**Request changes.** The commit's in-process hardening still permits ordinary capture after an operational failure or after refusal protection fails. Phase 2a has no production bot root registration caller, as stated in D11. The findings concern the behaviour of the capture and re-key implementation once bot provenance exists.

