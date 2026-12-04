# Review fix 4 report: hold and retry an operationally failed bot re-key

Scope: memory-curator only (D11). Part B items 2 and 3 of `review-fix-4-design.md`. Part A
(agent-sdk) and `linkFinalId` (item 1) are deferred per D11 and were not implemented.

## What is closed

Codex re-review finding 1, for the life of the process. When the durable re-key
`backfillSessionId(provisional, final)` fails for an operational reason (for example
`SQLITE_BUSY` at `BEGIN IMMEDIATE`) and the provisional id has bot provenance:

- The final id goes into an in-memory hold. While held, every capture entry for it defers:
  `onStop`, `onToolFailure`, `onPostToolUse`, `onUserPromptSubmit` (no enqueue, no episode
  record), `onActivity` (no idle timer is armed), and `resolveCaptureOwner` returns `null`
  (`REKEY_HELD`). That covers enqueue, idle, Stop/turn-complete, session-end and
  `curateSessionForTaskEnd` passes. The boot-scan `run` callback returns `'failed'` for a held
  id, so it spends no slot and never curates as the ordinary owner the runner resolved.
  PreCompact does not route through the trigger. Its curate resolves the owner through the
  curator, which this fix does not change.
- Provisional buffers stay under the provisional id. Nothing moves until a re-key commits.
- The original error is still rethrown to the caller (the SDK registry logs it).
- Retries run after 1 s, 5 s and 30 s (timers are `unref`'d). Each failed retry logs a warn.
  - Commit: the same in-memory move as the normal path (`moveSessionState`), and the hold
    is released.
  - Typed refusal: the existing refusal path runs (`dropRefusedCapture`, the store marks the
    final id refused). The id stays held.
  - Last retry fails: `store.refuseDestinationOfBot(from, final, 'rekey-unavailable')`, which
    calls `association.refuseIfAbsent(final, 'rekey-unavailable', source.role)`. The
    provisional buffers are dropped and the id stays held for the life of the process. If the
    refusal write throws, the error is logged at `error` and the hold stays.
- `stop()` cancels the retry timers. The ids stay held, which fails closed.
- Ordinary provisional session: the behaviour is unchanged. The error surfaces, nothing is
  held, nothing is retried, and nothing is refused.

## What stays open (D11)

- **SDK launch interval.** The SDK binds the final id, and hooks can carry it before the
  curator's re-key callback runs (codex finding 2). No agent-sdk change was made in 2a.
- **Crash before the re-key commits,** including a crash during the retry window. The hold
  is in memory only, so after a restart the boot scan can read the final id as ordinary.
- Both close under the runner-phase launch contract (D11): a bot session is launched with a
  pre-assigned `Options.sessionId`, and its provenance is registered under that id before
  launch. 2a has no production `registerRoot` caller, so neither gap is reachable in 2a.

## Decisions

- **Unknown provenance holds.** If `hasBotProvenance(from)` throws after an operational
  failure, the final id is held (fail closed). The exhausted path checks again, and it
  releases the hold without refusing or dropping anything when `from` turns out to be
  ordinary. Reversible.
- **`stop()` keeps the holds.** `clear()` cancels the timers but does not release the ids.
  A released id without a durable row would resolve as ordinary. Reversible.
- **Boot scan returns `'failed'`.** A held id gets the same exit as a refused bot.
- **Store helpers.** I added `hasBotProvenance` and `refuseDestinationOfBot`. The
  `BEGIN IMMEDIATE` placement is unchanged. The trigger does not need to tell operational
  errors apart from other errors, because every error that is not a `MemoryOwnershipError`
  is operational.

## Files

- CREATED `libs/backend/memory-curator/src/lib/triggers/pending-rekey-hold.ts`:
  `PENDING_REKEY_RETRY_DELAYS_MS = [1000, 5000, 30000]`,
  `interface PendingRekey { from; retry(): 'committed' | 'refused'; exhausted(): boolean }`,
  `class PendingRekeyHold(logger, delaysMs?)` with `hold(finalId, rekey)`, `isHeld(id)`,
  `release(id)`, `refuse(id)` and `clear()`, plus the retry scheduler.
- CREATED `libs/backend/memory-curator/src/lib/triggers/pending-rekey-hold.spec.ts`: 6 tests.
- MODIFIED `libs/backend/memory-curator/src/lib/triggers/memory-trigger.service.ts`:
  - `rekeySession` now delegates to `applyRekey(from, to): boolean`, which runs the durable
    re-key, the typed refusal or the move. The step 1–3 move became
    `moveSessionState(from, to)`.
  - New `holdBotRekey(from, to)` and `refuseUnavailableRekey(from, to): boolean`.
  - New hold guards in the capture handlers, in `resolveCaptureOwner` and in the boot-scan
    callback, plus `rekeyHold.clear()` in `stop()`.
- MODIFIED `libs/backend/memory-curator/src/lib/observation-queue.store.ts`:
  - New `hasBotProvenance(sessionId): boolean` and
    `refuseDestinationOfBot(fromId, toId, reason): boolean`. The second returns false and
    writes nothing for an ordinary `from`.
  - `refuseUnknownDestination` now delegates to `refuseDestinationOfBot`, with the same
    behaviour as before.
- MODIFIED `libs/backend/memory-curator/src/lib/triggers/memory-trigger.service.spec.ts`:
  - The fake store gains `hasBotProvenance` and `refuseDestinationOfBot` (both default to
    false).
  - New describe `operational failure of a bot re-key (review fix 4)` with 6 tests:
    (a) hold, then a 1 s retry commits; (b) all retries fail, then `refuseDestinationOfBot`
    is called with `'rekey-unavailable'`, the id stays held and no idle curate runs; (b2) the
    refusal write fails and the hold stays; (c) a typed refusal on retry; (d) an ordinary
    session is unchanged; (e) `stop()` clears the timers.
- MODIFIED `libs/backend/memory-curator/src/lib/observation-queue.store.spec.ts`: 3
  real-DB tests for the helpers. This includes a check that an ordinary destination is never
  refused.
- Note: `prettier --write` on the four modified files also reformatted lines in these files
  that were already in the working tree from the sibling fix 3 work. The changes are
  formatting only. That is why the `observation-queue.store.spec.ts` diff is larger than the
  new tests.

## Verification (worktree root, focused only)

- `npx jest --config libs/backend/memory-curator/jest.config.ts --runInBand --coverage=false --runTestsByPath <pending-rekey-hold.spec.ts> <memory-trigger.service.spec.ts> <observation-queue.store.spec.ts>`
  → 3 suites passed, 198 tests passed, 0 skipped (`.ptah/tmp/fix4-jest.log`).
- `npx tsc --noEmit --project libs/backend/memory-curator/tsconfig.lib.json` → exit 0.
- `npx tsc --noEmit --project libs/backend/memory-curator/tsconfig.spec.json` → exit 0.
- `npx eslint` on the 6 touched files → 0 errors and 2 warnings. Both warnings were already
  there: `max-lines` on `memory-trigger.service.ts` (now 2107 lines) and
  `no-useless-assignment` at `observation-queue.store.spec.ts:113`.
