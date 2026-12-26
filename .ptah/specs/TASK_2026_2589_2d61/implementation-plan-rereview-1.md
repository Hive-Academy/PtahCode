REVISE

Reviewed-Run: 4f47102a-9bde-456b-a919-00a968e6daaa

# Re-review 1 of implementation-plan.md (TASK_2026_2589_2d61)

Most fixes hold. The write sets have no same-wave overlap. One Blocking and three Serious points are open.
Open: 1 Blocking, 3 Serious, 1 Moderate, 0 Minor.

"Line N" means a line of `implementation-plan.md`.

## Findings of the first review

| ID | Result | Evidence |
|---|---|---|
| B1 registry owner | FIXED | T1 (line 698) and Q0 (line 802) own the `L/` registry, its spec, the `K/` spec and the secrets fixture. Both new methods are `HOST_ONLY`. `settings:set` is already `HOST_ONLY` (registry:211). |
| B2 quit on window close | PARTLY | Lines 301 and 963-972 prevent the last close and add the files and tests. The draft mirror and the quit messages have no channel, see N2. |
| S1 preference keys | FIXED | Lines 404-436 name four keys. Q0 owns `file-settings-keys`. Q1 needs Q0. |
| S2 engine port | FIXED | Lines 334-361 define answer, wait, session ID, turn end, background and wake. S1 is in wave 6, S2 in wave 7. |
| S3 wake on a full machine | FIXED | Lines 282, 575 and 853: the wake runs, is counted once per cycle, and has a test. |
| S4 lost send | FIXED | Lines 280, 575 and 605: the lookup writes a tombstone. Both orders are tested across restart. |
| S5 2.1.4 evidence | FIXED | P1 (lines 510-517) commits the bundle. `git check-ignore` does not match the folder. Tag `electron-v2.1.4` is annotated: tag object `640c96bb0f`, commit `d9fb6240df`. |
| S6 card wiring | FIXED | A4 needs A3 and A5 (line 946). A5 does not mount `tool-call-item` (line 896). |
| S7 barrels and screens | FIXED | All eight rows of that table are in the write sets of D1, Q0/S1/S2, M1, M2, H1, Q1 and A6. |
| S8 state screens | FIXED | A9 (lines 989-1000). I3 is in the 2.10 proof row. |
| S9 mode before session ID | FIXED | Lines 170 and 202. |
| S10 remote bell items | FIXED | A7 (lines 918-925) owns both files and adds `RemoteAttention`. |
| S11 isolation leaks | FIXED | A1 audits every caller, A1b fixes the root effects (lines 825, 861-867). |
| M1 controllerId | FIXED | `StripController` (line 251). T1 refuses a supplied value. |
| M2 peer IDs | FIXED | Lines 123 and 204. |
| M3 secret scan | FIXED | V1 (line 853). |
| M4 fixed limits | FIXED | Tests: A4 200,001; H2 and A5 100; R3 64/64; S2 hook times; V1 2.1.4 times. |
| M5 update notes | FIXED | LAST owns "Remote chat upgrade notes" (line 1234). |
| M6 probe gating | FIXED | P1, R2, S1 and S2 name their own probes. |
| M7 visual scenarios | FIXED | A8 owns the `EE/` spec (lines 1008-1015). |
| M8 parallel checks | FIXED | Line 450: worktrees, edit freeze, serial checks. |
| Minor 1 voice anchor | FIXED | Line 1041. |
| Minor 2 optional target | FIXED | Lines 716-720. |
| Minor 3 PR split | FIXED | Four PRs (lines 1047-1052). |
| Minor 4 line 798 | FIXED | S1 names it (line 735). Its "keep local path unchanged" is a new defect, N3. |

## Write-set expansion

Script: `.ptah/tmp/2589-review/expand.py`. It parsed 36 batches and 251 distinct paths. LAST has no `**Write**` line, so the author's figure of 268 with LAST is not confirmed.

- No file is written by two batches in one wave.
- No batch needs a batch of the same or a later wave.
- Before the barrier, only C0 writes outside the five libraries: new contract files in `libs/shared` and `chat-types`, plus the existing `chat-types/src/index.ts`. The three incoming local or remote branches do not change that barrel, so this is not a defect.

## New and open defects

### N1. Blocking: Stop has no buildable rule on a machine without a process container; row 39 is not in the plan

- **Location:** lines 361, 647, 735, 1241 and 1242. `decisions.md` row 39.
- **Evidence:**
  - Line 735 requires a "named OS process container" and returns `unknown` otherwise. No mechanism is named for any OS.
  - Line 361 says "PID alone never establishes ownership". Row 39 proposes that a proved-ended recorded tree counts as ended. These are two different rules.
  - Line 647 says "Block new admissions until every predecessor is proved gone". On a machine without a container, one worker crash then stops all new work for good, because `recover` can only return `unknown`. Every normal Stop also keeps its slot.
  - The only Windows container in the code is an unnamed job object (`windows_job.c`, `CreateJobObjectW(NULL, NULL)`, `KILL_ON_JOB_CLOSE`). "Recovery by name" cannot be built there with the S1 write set, and is not needed.
  - Line 1242 says no new product decision is required. Row 39 and line 1241 say that one is.
- **Change:**
  1. Line 361, replace "Before launching a process, persist ... PID alone never establishes ownership." with: "Before launch, persist the container name derived from work ID and generation. Process ownership has two forms. (a) Container: on Linux with a user systemd manager, a `systemd-run --user --scope` unit of that name; on Windows, the existing kill-on-close job object of the spawner (unnamed, so the death of the worker ends it). Stop and recovery prove the container empty. (b) No container (macOS, Linux without a user manager, or a failed job assignment): record PID and start time of the CLI and every descendant before any signal and at each tool result, and persist the records through the journal. Stop ends each recorded process and returns `ended` when all are proved ended. It returns `unknown` only when a recorded process did not end or cannot be checked, or when no record exists after a crash. A PID without a matching start time never establishes ownership. A program that detached itself before it was recorded can survive form (b). Form (b) applies only after the user accepts it at Gate 2; until then it returns `unknown`."
  2. Line 335-343, add to `EngineItem`: `| { kind: 'processes', records: readonly { pid: number, startedAt: number }[] }`.
  3. Line 647, replace "Block new admissions until every predecessor is proved gone." with: "Run recovery before the first admission. A predecessor that stays `unknown` keeps its own slot and stays listed for operator Stop. It does not block other admissions while capacity is free. Refuse a new turn on that same session."
  4. Add `admin.work.stop` behavior to line 675: "If the end of an `unknown` work cannot be proved, the operator can release its slot with an explicit `--force`; record it as `interrupted`, never as `ended`." Add `force?: boolean` to `'admin.work.stop'` (line 184).
  5. S1 write set (line 728): add `S/helpers/session-lifecycle/{+process-ownership,+process-ownership.spec}`. In line 735 replace "Start inside the named OS process container before any executable can escape. ... Implement recovery by name." with "Implement the two ownership forms of the Engine and administration contract in process-ownership. Interrupt, record the tree, then abort."
  6. V1 (line 853): add "run the Stop and crash cases once with the container and once with it disabled."
  7. Line 1242, add: "USER at Gate 2: the Stop rule for machines without a process container."

### N2. Serious: the quit and draft messages have no transport and no write owner

- **Location:** lines 436 and 963-970 (Q2).
- **Evidence:** The plan defines `QuitRequest` and `QuitReply` and requires a draft mirror "through trusted IPC". It names no channel. `apps/ptah-electron/src/preload.ts` exposes only fixed bridges, push types live in `libs/shared/src/lib/types/messages/message-constants.ts`, and the renderer needs a handler registration in `app.config.ts`. Q2 writes none of these files and no RPC method is registered for them.
- **Change:**
  - Add to line 436: "Main to renderer: `to-renderer` messages of type `remoteExit:request` (`QuitRequest`). Renderer to main: preload bridge `ptahRemoteExit.reply(QuitReply)` and `ptahRemoteExit.mirrorDraft(DraftRef & { text: string })`, which resolves after main has saved the draft. `ipc-bridge` applies the sender policy to both. No RPC method is added."
  - Q2 write set: add `T/types/messages/message-constants`, `E/{preload,preload.spec}`, `apps/ptah-extension-webview/src/app/app.config`.
  - `A8` and `Z` do not write these files, so the waves stay disjoint. Rerun the overlap check after the edit.

### N3. Serious: S1 is told to keep the local permission defect that row 40 says to fix

- **Location:** line 735, "Keep local path unchanged".
- **Evidence:** Row 40: the level is set before the SDK confirms and is not restored after a failure; "It is also a local defect. Fix it in S1". `session-control.service.ts` sets `session.permissionLevel` before `await session.query.setPermissionMode` and only rethrows.
- **Change:** Replace "Replace remote optimistic assignment at session-control.service:798 with SDK ack then resolver commit before next tool. Keep local path unchanged." with "Fix the optimistic assignment at session-control.service:798 for local and remote sessions (decision 40): commit the level only after the SDK acknowledgment, behind the edit fence, and keep the previous level on rejection. Keep all other local behavior. Add a local rejected-setter test."

### N4. Serious: R2 syncs the submission record before the input

- **Location:** line 575, "submission marker after launch and before input".
- **Evidence:** Experiment order (consequence table, R2): intent, start, then submission. Line 278 says "submitted evidence afterwards", and the draft is cleared on submission proof. With the text of line 575, a crash between the marker and the input reports `submitted`, clears the draft and loses a prompt that never reached the engine.
- **Change:** Replace with "submission record after the engine accepted the input; a crash between intent and that record yields `unknown`".

### N5. Moderate: P1 must reject hook values that probe 2 has not proved yet

- **Location:** line 517, "unproved hook values". P1 is wave 1 and needs only E0.4.
- **Change:** Replace "and unproved hook values" with "and a `hookMs` that is not a positive safe integer of at most 3570000; S2 and Q0 own the list of offered values (probe 2)". If probe 2 removes 3570000, S2 and Q0 also change the literal and default at lines 409 and 436; add that sentence to line 28.

## Experiment results 1, 3, 5

| Item | Applied |
|---|---|
| Edit fence, including Write, NotebookEdit, subagents | Yes (S1, line 735). S2 wires the hooks and repeats probe 1. |
| Pinned subagent | Yes (S2, line 779). |
| Exact effort, `max` | Yes (S1 line 735, C1 line 794). |
| Ended versus unknown | Yes for the container case. No rule without a container (N1). |
| Sync order | No for the submission record (N4). |
| Orphan recovery at boot | Yes (R4, H2, V1), but the admission block is too wide (N1). |

## Probes 2 and 4

Both have a usable branch (lines 28 and 30). Probe 2 restricts the offered values; see N5 for the early P1 check. Probe 4 persists offsets, forces a baseline, and adds `Part` only for measured items above 1 MiB.

## Stop on a machine without a process container

**The plan has no single rule.** Lines 361 and 735 say `unknown` and keep the slot. Row 39 says a proved-ended recorded tree is `ended`. Requirement 12.5 says Stop includes background work.

**Local Stop today, from the code:** `chat:abort` calls `interruptSession`, then `endSession`, which calls `query.interrupt()` and then aborts. For Claude the spawner uses `detached: false`.

- **Linux and macOS:** `kill` signals only the CLI PID (`killRoot`, `process.kill(pid)`). No group or tree signal and no proof. The CLI ends its own shell children (experiments 3d, 3e). A `setsid` program survives (3f, Linux, direct spawn). macOS was not tested.
- **Windows:** the spawner runs `taskkill /T /F` and closes a job object with `KILL_ON_JOB_CLOSE` and no breakaway limit. A detached program normally does **not** survive, when the job assignment succeeded. This is from code, not tested.

So "as in a local session" (row 39) is true on Linux and macOS only. Windows already has a container. The row's rule also needs the tree recorded before the signal: a later walk misses reparented children (3g).

**The user must decide at Gate 2:** on macOS and on Linux without a user systemd manager, may Stop report "ended" when every recorded process ended, although a program that detached itself can survive?

- A (recommended): yes, and the UI says so on such a machine. It matches local Stop there.
- B: no. Stop reports `unknown` and the slot stays held until an operator forces the release. Four such stops fill a default worker.

## Not checked

- Experiments 2 and 4 (not run, not waited for).
- The LAST write set (prose list) and the author's total of 268 paths.
- The source anchors G1-G15 again, and the local-call index (the first review checked them).
- `parity-inventory.md`, `design-spec.md` and most of the requirement proof table.
- Whether the machine remote-pc has a user systemd manager (not contacted).
- No Jest, tsc, lint, build or runtime check ran.
