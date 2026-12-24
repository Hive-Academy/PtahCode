REVISE

Reviewed-Run: fea09e9c-4d8c-4972-950e-5639de83f040

# Re-review 2 of implementation-plan.md (TASK_2026_2589_2d61)

Scope: N1 to N5 and the rest of B2, against `git diff dd97812fa6 HEAD`. "Line N" is a line of `implementation-plan.md`.
Open: 0 Blocking, 1 Serious, 2 Moderate, 1 Minor. No build, test or lint check ran (document only).

## Findings of re-review 1

| ID | Result | Evidence |
|---|---|---|
| N1 Stop and recovery | FIXED | One rule at line 370. Types at 138, 184, 339-365 and 587. Owners: S1 (745, 752), R2 (592), R4 (664), H1 (692), H2 (622), V1 (870). See D2 to D4. |
| N2 and rest of B2 | PARTLY | Channels (451, 988) and the writers of message constant, preload, spec and `app.config` (980) are in place. The export that `app.config` needs has no write owner, see D1. |
| N3 local permission defect | FIXED | Lines 752 and 1061. `session-control.service` is in the S1 write set (745). |
| N4 submission order | FIXED | Lines 31, 279, 592 and 1067. |
| N5 `hookMs` bound | FIXED | Lines 28, 532, 817 (Q0 needs E0.2) and 1065. |

## One Stop and recovery rule

Yes, there is one rule (line 370). I searched the whole plan for container, unknown, orphan, predecessor, recorded and force. Lines 17, 29, 281, 297, 303, 664, 752, 811, 870, 1047, 1068, 1073, 1074, 1238, 1259 and 1260 agree with it. Without Gate 2 acceptance the form without a container returns `unknown` (370, 752, 1047, 1073, 1260). The plan works with either answer: `unknown` holds the slot, only that session is blocked, and local `--force` records `interrupted`.

## The deviation: record before interrupt, refresh before abort

Accepted. An interrupt can end parent shells and reparent their children (experiment 3g), so a walk after it can miss them. The order in line 752 meets "before any signal" in line 370, and the second walk catches processes started in between. One failure case is not stated, see D3.

## Contradictions, write owners, overlap

- S1 new files `+process-ownership` and its spec (wave 6) have one writer.
- Q2 new files `message-constants`, `preload`, `preload.spec` and `app.config` (wave 12) appear in no other `**Write**` line. A4 and I3 do not write them.
- One write owner is missing (D1). No contradiction with line 370 was found.
- I checked these new paths only. I did not rerun the full expansion behind "274 paths" (line 486).

## New defects

### D1. Serious: Q2 cannot register the handler without the chat barrel

- **Location:** lines 980 (Q2 write set), 988 and 486.
- **Evidence:** `apps/ptah-extension-webview/src/app/app.config.ts` imports its handlers from `@ptah-extension/chat`, that is `libs/frontend/chat/src/index.ts` (`A/../index`). Q2 must register a handler from `A/services/remote-exit` there. No batch writes `A/../index`.
- **Replacement:**
  - Line 980, append to the write list: ``, `A/../index` ``.
  - Line 988, replace "and register the remote-exit handler via MESSAGE_HANDLERS in app.config." with "export the remote-exit handler from A/../index, and register it via MESSAGE_HANDLERS in app.config."
  - Line 486, replace "274" with "275" after the overlap check is run again.

### D2. Moderate: the Windows job has no emptiness query

- **Location:** line 370, form (a).
- **Evidence:** `windows_job.c` and the spawner offer only `createJobForPid` and `closeJob`. "Prove the container empty" cannot be a query there, and the native module is in no write set.
- **Replacement:** replace "Stop and recovery prove the container empty." with "Stop and recovery prove the container empty. For the systemd scope, check the scope. For the Windows job there is no query: the proof is a `closeJob` without error, or for recovery a persisted `windows-job` form and the death of the old worker. A close error yields `unknown`. No native change."

### D3. Moderate: a failed sync of the record must not block the signals

- **Location:** line 752.
- **Evidence:** S1 must "record and sync the tree before interrupt". A rejected journal write (full disk, lock) would then leave Stop with no defined action, and the work could keep running.
- **Replacement:** after "then prove termination." add "If a record cannot be synced, still interrupt and abort, then return `unknown`. Test a rejected sync."

Also for Gate 2 (part of D3, not counted): after a worker crash, form (b) knows only the tree at the last tool result. A process started by a tool call still running at the crash is not recorded, although it did not detach. In line 370 replace "A program that detached itself before it was recorded can survive form (b)." with "A program that detached itself before it was recorded, or one started after the last record before a worker crash, can survive form (b)." Show the same risk in the Gate 2 question.

### D4. Minor: V1 asks for both Gate 2 outcomes

- **Location:** line 870. Gate 2 is decided before the build, and no switch for the other outcome is named.
- **Replacement:** replace "both Gate 2 outcomes" with "the outcome chosen at Gate 2".
