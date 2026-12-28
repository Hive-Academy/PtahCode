APPROVED

# Last plan edits review, TASK_2026_2589_2d61

Scope: `git diff 4e3602f15f 52fcae46d5 -- implementation-plan.md`, every changed line. "Line N" is a line of `implementation-plan.md`.
Open: 0 Blocking, 0 Serious, 3 Moderate, 1 Minor. Document reading and source searches only; no test, lint or build ran.

## Checks

| Check | Result |
| --- | --- |
| 1. S1, S2, M1, M2, M3 applied | All applied in the right place. S1: M1 write set, appended S7 sentence, Verify, 276 (lines 507, 657-666). S2: line 50, P1 types and export, R3 row, P2 test list, M1. M1: R1 recovery text. M2: R1 row. M3: S2 row. |
| 2. HistoryError and FitLegacy | Frame fields agree and all come from HistoryHead. P1 freezes, P2 handles, R3 and H2 emit, M1 does not retry. See D1 to D3. The two FitLegacy texts are identical, so types do not conflict (D4). |
| 3. regressions spec | Only M1 writes it, in wave 3 and in the whole plan, and M1 Verify runs it. `machine-connection.spec.ts`, also run, asserts neither `maxPayload` nor compression. |
| 4. New contradictions, owners, overlap | No contradiction or same-wave overlap found. Owner gap in D3. 276 is 275 plus the one new path; the full path expansion was not rerun. |

## Moderate

### D1. The sender contract cannot stop the replay or live subscription

- **Location:** line 643 (`SendHistory`), lines 649 (R3) and 736 (H2).
- **Evidence:** line 50 requires "sends no later evt on that subscription". The subscription lives in H2's file: `worker-host/src/lib/commands/remote-sessions.ts` `subscribe` holds `writer.fanOut.subscribe`, replays, then calls `finishReplay()`, which releases buffered frames. `SendHistory` returns `Promise<void>` and no text says that it rejects after HistoryError, or who unsubscribes. An implementation that resolves would let later events follow the error.
- **Replacement:** in line 649, after "HistoryError for a baseline." add "After either failure the sender rejects, so that its caller can stop the subscription." In line 736, after "with subscription request and watermark." add "When the sender rejects for a replayed or live baseline, unsubscribe before any further send, do not flush buffered frames, and keep the peer open."
- **Batches:** R3, H2.

### D2. The snapshot attach error has no code

- **Location:** line 50 and line 649; `Failure` union at lines 155-160.
- **Evidence:** "the attach request returns an error", but `Failure.code` has no value for an oversized or failed history. P1 freezes errors, so R3 and M1 cannot add one later.
- **Replacement:** in line 159 replace `| 'STOP_FAILED' | 'STORAGE',` with `| 'STOP_FAILED' | 'STORAGE' | 'HISTORY_TOO_LARGE' | 'HISTORY_FAILED',`. In line 50, after "the attach request returns an error" add "with code HISTORY_TOO_LARGE or HISTORY_FAILED, which M1 does not retry automatically".
- **Batches:** P1, R3, M1.

### D3. No batch row owns the two oversized-baseline tests

- **Location:** line 50, last added sentence; rows R3 and H2.
- **Evidence:** "Test an oversized replayed baseline and an oversized live baseline." names no batch. R3 tests "with injected snapshots" only, and H2, which owns the replay path, lists neither case.
- **Replacement:** in line 649 replace "Test with injected snapshots." with "Test with injected snapshots and with an injected oversized baseline." In line 736, after the D1 sentence add "In remote-sessions.spec test an oversized replayed baseline and an oversized live baseline: one history-error and no later evt."
- **Batches:** R3, H2.

## Minor

### D4. H2 still shows a declaration of FitLegacy

- **Location:** line 733.
- **Evidence:** line 596 declares it in `R/fan-out` and says that H2 imports it; the H2 excerpt invites a second local copy. `worker-runtime/src/index.ts:14` already exports `./lib/fan-out`.
- **Replacement:** replace line 733 with `import type { FitLegacy } from '@ptah-extension/worker-runtime' // declared by R1`.
- **Batches:** H2.

## Verdict

APPROVED. I1 can start: no finding affects it. P1 can start; put the D2 line in the plan or the P1 brief before P1 freezes the error union. D1, D3 and D4 are due before waves 3 and 5.
