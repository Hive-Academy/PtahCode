# Revise round 2 - TASK_2026_2589_2d61

Review: `task-description-rereview-1.md` (7 findings). "R" is a criterion in `task-description.md`, "Q" an open question, "P" a proposed removal in `parity-inventory.md`.

| # | Result | Criterion changed | Evidence |
| --- | --- | --- | --- |
| 1 | Accepted | R3.19 (confirm after each connect, both screens, worker checks the grant on every call, direct tests), R7.5, R9.1, R9.5, R10.4, run B | - |
| 2 | Accepted | R9 table, R9.3 (state, refusal and the exact old text), R9.6 (order), R8 state table, run D, Q2 | See below |
| 3 | Accepted | P4 to P7 and their rows, R10.4, runs A1 and A2, Q2, Q3, Q5 | Saved level drives remote turns today (`worker-host/docs/worker.md:63`) |
| 4 | Accepted | R3.14 (only workers that support ceilings; 2.1.4 pairing unchanged), new R3.21 (check the issued ceiling; operator alias and code tests) | A wrong workspace list is already rejected and revoked (`machine-enrollment.ts:314-321`, `:384-386`) |
| 5 | Accepted | R3.13, R3.16, new R3.20 (pairing ID, old pairing after re-pair, two-desktop test), Q1 | The app already receives its token ID (`methods.ts:147-153`) and the operator list has it (`admin-handlers.ts:98-105`) |
| 6 | Accepted | R8.3 (lost connection or timeout), new R8.7 (delayed success on a live connection) | `worker-client.ts:460-466` |
| 7 | Accepted | Context (tab close), R2.6, Q4 | `closed-tab-session-ender.service.ts:53-68`, `ask-user-question.service.ts:196-226` |

No finding was refused.

## What 2.1.4 shows (finding 2), read at tag `electron-v2.1.4`

- Refused at hello: no remote version is stored, so the label "Version mismatch" comes with "This Ptah build on <machine> has no worker mode. Update the Ptah desktop app there."
- Refused after hello: "This app speaks protocol 1 (Ptah 2.1.4). <machine> runs Ptah <version>, protocol 1. Not connected. Update <machine>, then reconnect."
- Both point at the wrong computer. The state has no automatic retry and comes before any session is attached again.

## For the coordinator

- R3.19 has one exception: the old Machines tab screens with a worker confirmed on this connection as 2.1.4. That worker has no ceiling to confirm, and run A must cover driving before the removal. Q3 states it.
- New criteria were added at the end of their lists (3.20, 3.21, 8.7). No number moved and none was dropped. Questions 1 to 4 keep their numbers; 5 is new.
- Not verified: no 2.1.4 app and no real pair was run. The texts come from the source.
