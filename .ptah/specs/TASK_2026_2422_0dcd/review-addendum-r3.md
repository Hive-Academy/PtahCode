VERDICT: APPROVED

Round 3: a check of "Revision 2 log" (plan line 1191 onward) against the code. Read-only.

## N1: resolved
- The rule is correct. `lastPassAtMs` becomes the start of the last completed cycle, so "every file was visited at least once after this time".
  - A turn appended before its file's visit is imported at the visit.
  - A turn appended after the visit, but before the cycle completes, is at or after the cycle start. The tail covers it, and the ledger covers it once the next cycle completes.
  - The per-pass heartbeat and `TAIL_SKIP_MS` are gone.
  - The Batch 20 spec pins the multi-pass case.
- Persistence is described only as "persisted with the cursor state". The code holds the cycle start in memory only (`usage-reconciliation.service.ts:411-413`). The discovery key is a strict-schema JSON string (`:285-287`, `keySchema`, `saveDiscoveryKey`).
  - Implementation notes (Minor, not a gate):
    - Put `cycleStartedAtMs` in that key, and extend `discoveryKeySchema`.
    - An old key without the field fails the parse. The L5 recovery then clears it and starts a fresh cycle, which is safe.
    - If the value is ever missing on a resume, do not write `lastPassAtMs`. Never fall back to `now`.

## N2: the reasoning is correct
- `UsageSummaryParamsSchema.range` is `7 | 30 | 90` and strict (`rpc-analytics.types.ts:12-15`).
- `since = today - (range - 1) * DAY_MS` (`usage-summary.service.ts:69`), so `since > now - 90 d`.
- `windowStartMs = firstPassStartedAtMs - 90 d`, and `firstPassStartedAtMs <= now` (`usage-reconciliation.service.ts:475`). So `since >= windowStartMs` always.
- The Batch 22b spec on day 0 and day 120 pins it. The note is also needed if the range enum ever grows.

## N3, N4 and the rest: accepted
- The N3 cadence is acceptable: 60 s quiet, and at most once every 5 min.
- The N4 A4 fixture test is in place, and the one-turn race is accepted as it self-heals on the next call.
- WAL size is accepted.
- Batch 18b is an opt-in run by the orchestrator, with the p95 recorded in `batches.md`. That is acceptable.

## New issues
No new Blocking or Serious issue.

- Moderate (a note for the executors): with `TAIL_SKIP_MS` removed, every summary call reads a live tail of one cycle plus 10 min, for each of Grok, Kimi and OpenCode, on main. The reads are async and bounded by the existing deadline and `since` window. Keep the tail spec asserting that a freshly completed cycle gives a tail of about 10 min, so the cost stays small when the worker is healthy.
