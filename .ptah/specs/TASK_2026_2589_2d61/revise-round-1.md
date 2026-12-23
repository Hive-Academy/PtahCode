# Revise round 1 - TASK_2026_2589_2d61

Review: `task-description-review.md` (Codex, 13 findings). "R" is a criterion in `task-description.md`.

| # | Result | What changed | Evidence or reason |
| --- | --- | --- | --- |
| 1 | Accepted | R3 rewritten. Level order and definitions; explicit mode checked per pairing (3.4); ceiling set only with operator access and durable (3.12); missing, invalid or unconfirmed ceiling refuses driving (3.13, 3.19); SSH pairing, code pairing and re-pair (3.14); machines already paired (3.15); inspect (3.16); actual and requested values (3.17); lowering (3.18). D7 replaced | SSH pairing already runs the worker's operator command (`machine-enrollment.ts:231-235`), so the ceiling can be set in that step |
| 2 | Accepted | R9 table, 9.1, 9.2, 9.4 and 10.4; validation run A; D6 replaced. The "continue after a warning" path is gone | Requests on an old worker are read-only in chat; the Machines tab can still answer them until its screens are removed |
| 3 | Accepted | 3.8 to 3.11 and 3.18: mode per turn, two pairings, resume, failed apply, edits. D9 added | Each message carries its mode, so a change during a running turn moves to stage 2 |
| 4 | Accepted | New R11 (model) with 6 criteria. Effort moved to stage 2 (D2) | The model list has no supported efforts (`rpc-config.types.ts:106-119`); a failed effort change is only logged (`live-turn-settings.ts:40-53`); turn events report model but not effort (`stream.ts:228-244`) |
| 5 | Accepted | 4.2 test widened; rows for open and restore, status check, older messages, artifacts, subagent details, second close path; lookup by machine and session (2.8) | |
| 6 | Accepted | 1.10 and 1.11: clearing old choices, late replies, attachments and hidden context | |
| 7 | Accepted, simpler option | 9.3: a 2.1.4 app gets the version mismatch state from an updated worker, before any session method. Run D changed. 9.6 gives the update order | 2.1.4 already has this state (`machine-connection.ts:467-472`, `machine-banners.ts:70-81`). It is a break for old apps, so it is Open question 2 |
| 8 | Accepted, manual option | 1.6 limited to definite refusal; 8.3 keeps "unknown", offers the session list and a warned "Start again" | Matching the attempt automatically is not required: the review allows either, and this one needs no new protocol part |
| 9 | Accepted | 5.2, 5.7, 5.8, 5.9: outcome only from the worker's record | |
| 10 | Accepted | 5.3 to 5.6 and 5.9: stated deadline, recovery, answers and source. Closed tabs raise no signal and say so (2.6, 5.3) | |
| 11 | Accepted | Parity: 5 keep rows and 3 move rows added; attention row now needs the count and access to every request (5.3) | |
| 12 | Accepted | 7.5: one list of conditions for Send, with tests; 7.4 covers answers when the lock cannot be checked | Effort is left out because it moved to stage 2 |
| 13 | Accepted | Context (tab close), exceptions list in R3, test with an exception in 3.5, ceiling is not read-only access (Out of scope) | |

## Remarks in the trace section

| Remark | Result | Reason |
| --- | --- | --- |
| Links must stay inert on explicit activation | Accepted | See 2.12 |
| "Each deferred feature needs a new worker method" is not needed | Accepted | Stage 2 reason rewritten |

No finding was refused.

## Moved between stages

- Stage 1 to 2: effort; mode change during a running turn.
- Dropped: driving a 2.1.4 worker from chat; a 2.1.4 app with an updated worker.

## Not verified

- No installed 2.1.4 app or real pair was run. The version state exists in the source at tag `electron-v2.1.4` (same two files); run D and 9.3 test it.
