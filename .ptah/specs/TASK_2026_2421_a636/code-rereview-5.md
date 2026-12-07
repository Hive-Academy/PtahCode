# Code re-review 5 - commit d0e1764246

Scope: `auth-status-probes.ts`, `auth-status-cache.ts`, `probe-timeout.ts`, `provider-session-auth-status.ts`, `provider-readiness.store.ts`. Read in full around the changes. No tests run.

## Previous findings
- Moderate 1 (unbounded repeated probes): fixed for overlapping and late callers while the first probe runs. Two new gaps below.
- Moderate 2 (Re-check without follow-up): fixed (`provider-readiness.store.ts:217`).
- Minor 1 (silent poll cuts the mount follow-up): fixed (`:204`, `:231`).

## Findings

### Moderate 1 - a superseded mount keeps `sessionReads` raised until its follow-up timer fires
- `provider-readiness.store.ts:218-219`, `:244-251`, `:226`.
- Scenario: cold start. The mount read has no rows and waits in `sessionDelay()` (5 s). At t=1 s the user clicks Re-check (seq 2). It gets rows at t=1.5 s and writes `settled=true`. The zombie mount still holds `sessionReads` at 1 until its timer fires at t=5 s, and then returns on the `seq` mismatch. Until then the cards derive "reading", so they show Checking for up to about 4 s after the verdict is known. Every silent poll in that window also returns at `:231` and writes nothing. The effect is bounded but sits on the likely cold-start path, and the new `sessionReads() > 0` gate makes it affect polls too.
- Fix: when a non-silent read starts, cancel all `sessionTimers` (`for (const t of [...this.sessionTimers]) t.cancel()`). `cancel` resolves false, so the old loop breaks, runs `finally` and returns on the `seq` check.

### Moderate 2 - the shared first probe never retries if it hangs
- `auth-status-probes.ts:153-166`; `provider-session-auth-status.ts:61,69,99-103` (no per-profile timeout).
- Scenario: one `lane.detect()` or `ensureTokensFresh()` never settles. Before this commit every caller started a fresh probe, which could succeed. Now `firstProviderSessions` stays set (the `finally` never runs) and `lastProviderSessions` stays `undefined`. Every caller joins the hung probe, so rows are unknown for the whole session. Each Re-check ends at "Could not check" after 3 reads (about 10 s) and nothing recovers.
- Fix: give the shared first probe an age limit (for example, after 30 s without settling, drop `firstProviderSessions` so the next caller starts a new probe), or give each profile row its own timeout inside `probeOne`.

## Minor
- Stale first probe after an invalidation: `auth-rpc.handlers.ts:322` calls `invalidate()`, but `probeProviderSessions` does not know about it. A caller after an install or login joins the first probe that started before it, receives pre-change rows, and (generation matches, rows known) caches them for 15 s. The window is only the duration of the first probe. Fix: record the `cacheGeneration` at probe start, and do not join when it differs.
- Rejected first probe: sound. `first` is raced in `withProbeTimeout` (`probe-timeout.ts:50`), so there is no unhandled rejection. The `finally` clears the slot, and the next caller starts a new probe. `probe()` rarely rejects, because `probeOne` catches everything. The `lastProviderSessions` assignment runs before the `finally`, so there is no gap where neither is set.
- 2 s TTL with invalidate and generation: sound. A stale generation is not written. `invalidate()` clears the map, so the 2 s entry is dropped. The 2 s TTL does not hide a late-arriving row for longer than 2 s. The remaining rows-unknown bursts cost at most one compute per 2 s, and the shared probe means one CLI detection run.
- Overlapping silent polls share a seq, so an older silent poll that finishes last can overwrite `sessionReadFailed` of a newer one (`:204`, `:235`). Polls come every 5 s and `refreshAuthStatus` is coalesced, so this is rare. A per-silent counter would close it.
- A host that really admits no profiles (`{}`) leaves a Re-check spinning for about 10 s (`:217`, `activeRechecks` raised for the whole follow-up). Carried over from re-review 4 (Minor 3); now it also affects Re-check, not only mount.
- Cards stuck on Checking: not found. Every non-silent read ends with a write unless superseded, and the superseding read writes. A silent poll writes whenever `sessionReads() === 0` and the seq is unchanged.

## Verdict: REVISE
Moderate 1 and Moderate 2 should be addressed.
