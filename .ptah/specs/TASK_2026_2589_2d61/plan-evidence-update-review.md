REVISE

Reviewed-Run: 3a3246ce-8f6a-4e1b-8e62-a00ff5d7957d

# Evidence update review, TASK_2026_2589_2d61

Scope: `git diff 653c6368da HEAD -- implementation-plan.md` only. "Line N" is a line of `implementation-plan.md`.
Open: 0 Blocking, 2 Serious, 3 Moderate, 0 Minor. Source and document reading only; no test, lint or build ran.

## Results of the checks

| Check | Result |
| --- | --- |
| 1. D1 to D4 | Applied: barrel and 275 paths (D1), Windows job proof (D2), unsynced record and S1 sentence (D3, with the post-crash child in line 388 and Gate 2), chosen Gate 2 outcome (D4). |
| 2. R1 durable projection | v1-then-canonical order holds. Cut before the v1 sync: nothing was published. Cut between the files: the synced v1 record is imported, not duplicated. Torn tails are trimmed. 2.1.4 writes are imported on upgrade and numbers continue from the v1 head. One gap on a surviving canonical tail (M1). The released one-second window under 2.1.4 is stated as outside the guarantee. |
| 3. History pages | Order, completeness, buffering, detach, reconnect and limits agree across P1, P2, R3, H2 and M1. A refused paged baseline has no wire signal (S2). The 16 MiB bound makes a larger session fail visibly in profile 2; this is a stated limit. |
| 4. 8 MiB limit | Feasible with ws 8.23.0: the ceiling is set at construction and a wrapper on the SSH Duplex can bound pre-auth bytes. Compression off and fail closed bound a hostile peer at 8 MiB per message after auth. An existing test contradicts it (S1). |
| 5. v1 baseline with notice | Valid: the released schema accepts the three events and does not compare `historyMark.count` with the event count. The reducer replaces the transcript. Epoch, seq and cursor are unchanged. |
| 6. onFailure and cursor race | M1 owns the race and I2 tests it. The version gate is implementable in the S2 builder; see M3. |
| 7. Owners, rows, waves | One missing write owner (S1). No new same-wave overlap or later-wave dependency found in the changed rows. Waves 1 to 5 stay in the allowed libs and contract files. The full 275-path expansion was not rerun. |

## Serious

### S1. M1 changes a value that an existing spec asserts, and no batch owns the spec

- **Location:** lines 655 (M1 write set), 662 and M1 Verify.
- **Evidence:** `libs/backend/remote-machines/src/lib/machine-connection.regressions.spec.ts:408` has `expect(options.maxPayload).toBe(WORKER_LIMITS.maxPayloadBytes)` on the injected-transport path of `machine-connection.ts:201-207`. Line 662 sets an 8 MiB construction ceiling there. No write set contains this spec, and M1 Verify runs only the two new specs, so the failure appears first in CI.
- **Replacement:**
  - Line 655: replace `M/{machine-connection,+chat-connection,` with `M/{machine-connection,machine-connection.regressions.spec,+chat-connection,`.
  - Line 662, append: "Update the S7 case in machine-connection.regressions.spec: expect the 8 MiB ceiling on the paired data path, and prove that the pre-auth guard rejects more than 1 MiB and that compression is off."
  - M1 Verify: add `M/machine-connection.regressions.spec.ts` and `M/machine-connection.spec.ts` to the focused Jest files.
  - Change "275 distinct" to "276 distinct" after the overlap check is run again.

### S2. A refused or failed paged baseline cannot be reported to the client

- **Location:** line 50 (P1 history contract) and line 647 (R3).
- **Evidence:** "For a replayed or live baseline, pages replace that one evt on the wire." In log mode the attach response has already succeeded (`worker-host/src/lib/commands/remote-sessions.ts:364-393` replays in `afterReply`), and a live baseline has no request at all. R3 says "Refuse oversize before any partial delivery", and the client timer starts only "at first page". So the client receives nothing, gets no error, holds later events and can request replay again and again. Decision 44 requires a visible size failure. P1 freezes the wire, so no later batch may add the frame.
- **Replacement:** in line 50, replace "A single event too large for a frame fails visibly without clipping or cursor advancement." with: "A single event too large for a frame fails visibly without clipping or cursor advancement. When a snapshot cannot be sent, the attach request returns an error. When a replayed or live baseline cannot be sent, the worker sends one profile 2 frame `{ v: 1, kind: 'history-error', requestId: Id, sessionId: Id, watermark: Cursor, code: 'TOO_LARGE' | 'FAILED' }` in place of that evt and sends no later evt on that subscription. P1 freezes and exports the frame, R3 emits it, P2 ends the assembly and reports it, and M1 does not retry it automatically. Test an oversized replayed baseline and an oversized live baseline."

## Moderate

### M1. A surviving unsynced canonical tail is published without a sync

- **Location:** line 288 and the two sentences after it (R1 recovery).
- **Evidence:** the plan syncs only a surviving legacy tail, and syncs canonical only as part of an import. A process death between the append and the sync of a hidden record leaves a complete canonical line in the page cache. Recovery replays it, and a later power loss reuses its canonical number with other content (probe 4, defect 2).
- **Replacement:** replace "A fully written unsynced legacy tail that survived is synced before import." with "After validation, datasync both files, so that a surviving legacy or canonical tail is durable before any import, replay or publication, also when nothing is imported."

### M2. R1 does not say that the fitting callback is per subscriber

- **Location:** line 599 (R1).
- **Evidence:** "Apply the H2-provided v1 history fitting callback at fan-out as well as replay." `R/fan-out.ts` serves all subscribers of a session through one `publish`, and the only type shown for the callback is in the H2 section (wave 5). A writer-level callback would also trim profile 2 baselines, which then lose history with no error.
- **Replacement:** replace "Apply the H2-provided v1 history fitting callback at fan-out as well as replay. Keep it optional until composition." with "SessionFanOut.subscribe accepts an optional per-subscriber fitting callback with the FitLegacy signature, declared in R/fan-out. Apply it only to that subscriber's buffered and live baselines, never to stored records or profile 2 subscribers. H2 passes it for v1 sockets and applies it to log.replay output. Test one v1 and one profile 2 subscriber on the same publish."

### M3. The exact-version gate drops protection silently at the next CLI update

- **Location:** line 825 (S2).
- **Evidence:** "only for verified support (2.1.329 and 2.1.355 tested, no inferred minimum)". The bundled version is `claudeCodeVersion` 2.1.329 in the SDK package. After an SDK upgrade the block option is omitted and every listed test still passes, so a throwing hook allows the tool again.
- **Replacement:** after "Omit for unknown or unsupported versions to avoid startup failure." add "A test reads claudeCodeVersion from the installed SDK package and fails when that bundled version is not in the verified list. Resolve the bundled version when no external executable is selected. Log one warning when the option is omitted."
