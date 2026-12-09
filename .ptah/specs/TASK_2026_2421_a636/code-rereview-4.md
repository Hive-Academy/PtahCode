# Code re-review 4 - commit 9d2e697fce

## Root cause: VERIFIED
- `auth-status-probes.ts` `probeProviderSessions` falls back to `lastProviderSessions`, which is `undefined` until the first probe completes. `auth-status-cache.ts` `computeAuthStatus` then omits `providerSessionStatus`.
- `auth-state.service.ts` `populateFromResponse` (line 1293) sets `_providerSessionStatus` to `{}`. Every `providerSessionRow()` is `null`, so the derive step gives "error" once the read is settled.
- The pre-fix cache stored that payload for 15 s, so mount and Re-check kept receiving it. The claim holds.

## Findings

### Moderate 1 - a probe-less payload is never cached, with no bound on repeated probes
- `auth-status-cache.ts:143-155` (`rowsUnknown`).
- Scenario: the first provider-session probe is slow or hung. A hung `lane.detect()` or `ensureTokensFresh()` is possible. `lastProviderSessions` then stays `undefined`, and every `auth:getAuthStatus` call (boot's 3 callers, each `workspace:switch`, the Re-check button, the 5 s sign-in poll) is uncached. Each call costs the full 5 s timeout, and each starts a new `probe()` through `createProviderSessionAuthStatusProbe` (`++probeRevision`, a new `detect()` spawn per profile). The earlier probes are never cancelled, so CLI processes pile up. Before the fix the same situation was absorbed by the 15 s cache.
- The coalescing is intact only for callers that overlap in time. A caller that arrives just after the in-flight promise settles starts a new compute.
- Fix: do not skip caching. Cache the payload with a short TTL (1-2 s), or cache it and keep a separate "rows unknown" flag that only forces a re-probe once the previous probe has settled. Alternatively, have `probeProviderSessions` reuse a single in-flight `probe()` promise instead of starting a new one per call.

### Moderate 2 - user Re-check during cold start gets no follow-up
- `provider-readiness.store.ts:178-186` and `:211-221` (`mode === 'mount' &&` in the follow-up condition).
- Scenario: the user clicks Re-check, or a card's Re-check, within the first ~5 s while the first probe is still running. The read has no rows and no follow-up, and `sessionReadFailed` is false. Settled becomes true and the cards show "Could not check". The mount's pending follow-up is also aborted by the `seq` mismatch at `:216` and `:218`.
- Fix: allow follow-ups for `recheck` too, but only while no row has ever been known. Alternatively, do not set `settled=true` when a read succeeded with no rows and attempts remain.

### Minor 1 - a silent poll can cancel the mount follow-ups and settle with an error
- `provider-readiness.store.ts:216-218` and `:222-228`.
- Scenario: the sign-in guide opens right after mount. A silent poll (seq 2) returns ok with no rows. The mount loop wakes up, sees `seq !== sessionReadSeq` and exits. The silent poll has set `settled=true` and `failed=false`, so the cards flip from checking to "Could not check" until the next poll (5 s) brings rows.
- Fix: a silent read that is ok but has no rows should not set settled. Alternatively, do not let a silent read supersede a pending mount.

### Minor 2 - `mountPromise` holds until the follow-up sleep ends
- `provider-readiness.store.ts:134` and `:257-266`.
- Nobody awaits `refresh('mount')` (callers use `void`), so there is no visible effect. A superseded mount still waits out its 5 s timer, and `refresh('mount')` returns the stale promise for up to 10 s. Cancel the timer on supersede.

### Minor 3 - a host with no admitted profiles shows Checking for about 10 s
- `provider-readiness.store.ts:216` (`ok && !hasSessionRow()`) cannot tell "rows unknown" from "host admits none" (`{}`).
- Scenario: a real empty `{}` response is treated as "no rows", so the cards show Checking for 10 s and then error. The server already distinguishes these cases (`providerSessionStatus` omitted vs `{}`), but `populateFromResponse` flattens both to `{}`. Expose the "rows present" fact to the store.

## Checked and found sound
- `sessionReads` balance: every early `return` inside the `try` runs `finally`, so decrements are balanced. The post-`finally` write is guarded by `destroyed` and `seq`.
- Destroy: `onDestroy` cancels the session timers. `cancel` resolves false, so the loop breaks, and then the `destroyed` guard returns. Timers are removed from the set.
- Termination: at most 3 reads (attempt 0..2).
- `derive` no-row logic: reading gives checking. A failed read gives error even without auth. A settled read with no rows gives error. The `!authLoaded` check with a row gives checking. All consistent.
- Silent flag: a failed silent poll with a known row keeps the verdict. `readFailed` is not cleared by a silent `start()` and is cleared on success.
- Runner: the early return in `stop()` when `run.finished` (terminateAll took over) is correct. `.catch(onError)` on both quit kills removes the unhandled rejections. `if (run.stopping || run.closed) return` in the error handler is correct, because `closed` is set synchronously in the close handler. Node emits error before close on a spawn failure, so a spawn failure is still reported.

## Verdict: REVISE
Moderate 1 and Moderate 2 should be addressed.
