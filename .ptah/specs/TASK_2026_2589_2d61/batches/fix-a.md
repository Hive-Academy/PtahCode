# Worker runtime review A

All six requested fixes passed focused verification. Only worker-runtime and this report were edited. No profile, engine or host wiring was activated.

## Regression evidence

B1 ran first against unchanged production code. The combined pre-fix run then produced nine failures and 45 passes in four suites.

| Finding | Change | Test and result |
| --- | --- | --- |
| B1 | LegacyProjection checks payload identity for Record2 only. V1 rows still undergo schema and projection checks. Log headers still have to match. | session-event-log.spec.ts reproduced TranscriptUnavailableError in validateIdentity on a fresh tab's chat:complete. Append and reopen now preserve the payload. Moved the conflicting-ID rejection check to canonical append and reopen in legacy-projection.spec.ts. Both pass. |
| S1 | A terminal work record refuses an unsubmitted acceptance with CLOSING, preserves unknown and reports ended for confirmed submission. Intent recovery persists its in-memory unknown receipt before recording the end so another replay retains it. | work-journal.spec.ts failed for accepted, explicit unknown and restarted intent. All three now pass live and after reopen. The submitted control still ends. |
| S2 | recordEngineCard passes an explicit null winner for a lost claim. The journal distinguishes omission from null and refuses the losing command with ALREADY_ANSWERED in the settlement itself. | work-registry.spec.ts claims Allow and then delivers a rule denial. Live and replayed receipts previously reported applied. Both now report refused. |
| S3 | SessionLogWriter batches v1 stream syncs. LegacyProjection imports a complete suffix with one final datasync. Canonical decisions still wait for durable writes. | legacy-projection.spec.ts measured six syncs instead of two through two early chunks and five instead of three for three imported rows including both startup syncs. Both tests pass, including the one-second threshold, file ordering, intervening decision and turn end. Existing fault and publication tests pass. |
| M3 | The journal loops over UTF-8 bytes at explicit offsets for headers and records, rejects zero progress and advances file size only after sync. | work-journal.spec.ts limits a reservation write to seven bytes, appends intent and reopens. The receipt was missing before the fix and now correctly reads unknown. |
| Decision 61 | Applying a confirmed Work receipt restores its wait by exact work reference. Card results are excluded. | work-journal.spec.ts replays two changes. Reopen previously returned 300000 ms and now returns the last confirmed 120000 ms. |

## Sync choice

R1 line 601 explicitly replaces the one-second delay. The requested v1 cadence takes precedence for ordinary stream events. The first event, turn boundaries and the first event at least one second after the previous v1 fence sync immediately. Between fences, v1 frames can reach subscribers and in-memory replay before durability. A crash can lose unsynced deltas. The writer holds their canonical lines in memory until the v1 file syncs, preventing a canonical disk prefix from getting ahead of v1. Reopen imports surviving v1 rows. Close flushes pending rows on a healthy log.

Record2 decisions still sync before advancing heads or publishing. They first flush pending v1 rows. Visible decisions sync v1 first and canonical second. Hidden decisions with no pending rows sync only canonical. Direct appends default to immediate sync, including startup interruption.

## Verification

- Focused Jest with runInBand, coverage disabled and runTestsByPath passed 81 tests in seven suites covering session-event-log, legacy-projection, session-log-writer, work-journal, work-registry, pending-permissions and admission. Node emitted a module-loading warning for jest.config.ts.
- Library tsc --noEmit passed. ESLint on nine changed TypeScript files passed with one max-lines warning in the already oversized work-journal.ts. Prettier check passed on all nine.
- Tests used temporary files and injected faults. Physical power loss and Windows disk behavior were not tested.

## Follow-ups left unchanged

- M1 — Bound idle engine routes and release handles on replacement and shutdown.
- M2 — Define compaction, terminal work retention and per-controller limits on lookup fences.
- M4 — Bound or coalesce watch notices, address repeated authorization scans and socket backpressure, and handle a claimed answer when the engine throws.
