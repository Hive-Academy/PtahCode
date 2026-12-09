# Code re-review 3 — TASK_2026_2421 (commits 3827b8486b, f87a839456)

Scope read in full: cli-install-runner.ts, provider-readiness.derive.ts, provider-readiness.store.ts,
auth-state.service.ts (refresh/populate). Specs not re-run.

## Runner: no Serious or Moderate findings

Checked and sound:
- Quit gate: `start()` checks `quitting` before the pre-checks (:155) and again after them (:170), so
  neither a late start nor one spanning `terminateAll()` spawns. `starting` is cleared in `finally`.
- Double finish/publish: every terminal path goes through `finish()`, guarded by `run.finished`.
  `terminateAll()` sets `finished` and `stopping` first, so a late `close`, `error`, timeout or
  in-flight `onClose` re-detection cannot publish.
- Kill after natural exit: `stop()` re-checks `run.closed` after `await whenSpawned` (:358) and hands
  the outcome to `onClose`. `terminateAll()` skips closed runs (:192). Timers are cleared in both.
- No timer leaks: all timers are cleared in `finish()` and `terminateAll()`, and are `unref`'d.
- No run stays `running`: after `terminateAll()` the stored state is `cancelled`.

### Minor 1 — second kill after terminateAll (cli-install-runner.ts:357-366)
Scenario: `stop()` (cancel or timeout) is waiting on `whenSpawned` when `terminateAll()` runs. It
sends SIGKILL, then `stop()` resumes. `run.finished` is true but only `run.closed` is checked, so
`killTree` runs a second time. On a fast exit the pid may have been reused.
Fix: after the await, `if (run.finished) return false;` before the kill.

### Minor 2 — unobserved rejection in terminateAll (:201-207)
`void this.killTree(...)` and `void whenSpawned.then(... killTree ...)` have no `.catch`. A
rejection from `killTree` (not via its callback) becomes an unhandled rejection during quit.
Fix: add `.catch(onError)` to both.

### Minor 3 — late `error` event after close (:288-291)
A non-spawn `error` event (for example a kill failure) while `onClose` is re-detecting finishes the
run as `failed`/`spawn-failed`, replacing the real exit outcome.
Fix: ignore `error` when `run.closed` is true.

## Readiness

### Moderate 1 — failed read shows "checking" forever when auth never loaded (provider-readiness.derive.ts:164)
`if (!input.authLoaded) return checking` runs before `readFailed` is looked at.
`AuthStateService._isLoaded` is set only in `populateFromResponse` (auth-state.service.ts:1279), so
after a failed `auth:getAuthStatus` it stays false.
Scenario: the host is slow or erroring at startup. The mount read fails and the store sets
`sessionReadFailed` and `sessionReadSettled` (store `recheckProviderSessions`). Re-check fails too.
The three cards still show "checking", with no error and no retry affordance.
Fix: `if (!input.authLoaded && !(input.readSettled && input.readFailed)) return checking;`. Let the
`!row` branch then yield `error`. Add a spec for `authLoaded:false, readFailed:true, readSettled:true`.

### Moderate 2 — silent read failure before any settled read leaves "checking" forever (derive.ts:165, store `recheckProviderSessions` silent path)
Scenario: the guide's 5 s silent poll starts before any non-silent read (or after a mount reset),
with no row yet. A silent failure sets neither `readFailed` nor `readSettled`, and `reading` is 0,
so the derive returns `checking` indefinitely and the poll never resolves true.
Fix: a silent failure with no known row should still set `sessionReadFailed` and
`sessionReadSettled`. Only suppress the flag change when a row already exists; the store cannot see
the row, so pass it in or read `this.auth.providerSessionRow`.

### Minor 4 — silent claude/codex poll clears a recorded error (store.ts `start`)
`start(..., silent=true)` still does `readFailed.set(false)` and `retrying.set(false)` before the
read. A card in `error` flips back to the derived view for the poll. If the poll then fails, the
catch is skipped (`!silent`), so the error does not return. This contradicts "silent keeps the last
verdict".
Fix: skip those resets, or skip the epoch bump, when `silent`.

### Minor 5 — out-of-order read completion (store `recheckProviderSessions`)
Last finisher wins for `sessionReadFailed`. A slow older read that fails can overwrite a newer
successful one (or the reverse), so the flags are not tied to the latest request.
Fix: a read sequence number, applying only the latest result.

### Minor 6 — stale doc comment
The `mount` doc says mount "shows the cards as checking". With a known row from app load, the cards
keep showing that row. This matches the design intent but not the comment.

Verified OK: a failed re-read keeps a known row's state (derive.ts:169). A missing row before the
first read gives `checking` (derive.ts:165-167). `recheck` raises `activeRechecks` and the reads
counter, `silent` raises neither, and the `finally` blocks balance the counters.

## Verdict: REVISE
(2 Moderate: readiness Moderate 1 and 2; Minors above are optional.)
