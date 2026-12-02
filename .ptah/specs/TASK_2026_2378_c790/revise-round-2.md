# Revise round 2 — `review-codex-8.md`

Scope: the open finding and the additional finding in `review-codex-8.md`. Findings 1, 2 and 4 of
the previous round were confirmed closed by that review. All changes are uncommitted in the worktree
`fix-session-max-turns-settle-v2-7602b75dad8c` (branch `fix/session-max-turns-settle-v2`, head
`21925a9652`).

## Additional finding — the cause can go stale before the parent queue accepts it: CLOSED (D18)

The stream pump awaited `createUserMessage` and then pushed a message built from the old string.
The text is now resolved at the adapter's admission boundary. `AIMessageOptions.resolveContent` is
called synchronously right before the enqueue, and `SdkMessageFactory.withText` swaps the text into
the built message. The notifier passes an `admitText()` closure that rebuilds the envelope from the
latest cause, so the returned envelope matches the queued text.

Tests:
- `session-stream-pump.service.spec.ts`: `SessionStreamPump — late-bound content (TASK_2026_2378
  D18)` gates message construction, refines the cause, and inspects the actual queued message and
  `heldPeer.content`.
- `lane-completion-notifier.service.spec.ts`: `[review-codex-8.md] queues and records the cause
  current at the adapter enqueue`.
- `sdk-message-factory.spec.ts`: `SdkMessageFactory.withText`.

RED checked for both regressions (fix neutralized, focused Jest under the verify lock: 1 failed in
each spec, failing on the stale `provider-error` text). The fix was restored afterwards.

## Finding 3 — StopFailure/result correlation: PARTLY CLOSED by static evidence, rest OPEN (D17)

A static check of the bundled CLI v0.3.329 shows that a max-turns exit does not call
`executeStopFailureHooks`. It awaits a Stop-hook turn-end pass and then returns, and the
`error_max_turns` result is built after that. A capped turn therefore has no StopFailure to race
with its result.

Open: on the API-error terminal paths, `executeStopFailureHooks` is started and not awaited before
the query returns. Whether its hook request reaches stdout before the `result` line was not traced
and not observed live. Closing it needs a live trace of an API-error turn, or tracing the hook
dispatch to the stdout write. If result-first is possible, correlate at the query/turn boundary
(not by reusing the last closed id) and test both orders through the real transformer and hook
handler.

## Verification (from the worktree)

- `npm run verify -- --related -p @ptah-extension/cli-agent-runtime,@ptah-extension/agent-sdk,@ptah-extension/shared,ptah-electron -- --output-style=static`:
  pass. Test suites 7/7 (362 tests), 66/66 (2185 passed, 22 skipped), 24/24 (1516 tests); Nx ran
  `test` for 4 projects.
- `npm run verify -- -t lint,typecheck -p <same list> -- --output-style=static`: pass; warnings
  only, none in the new hunks.

## Remaining open gaps

1. StopFailure hook request versus `result` order on API-error paths (above, D17).
2. A delivery that never settles keeps its entry until the age prune in
   `session-spawner.service.ts`. Bounding stalled deliveries needs a timeout or cancellation that
   also handles late sends and chained corrections. Follow-up, not settlement correctness.
3. No live Electron or parent-tab run of a capped child turn was done in this round.
