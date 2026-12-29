# Code review: batch F (F1 to F4)

Reviewed-Run: subagent:ac013d1bc255a4599

APPROVED

Scope: `git diff -- libs/backend` (13 files), brief `fix-batch-f.md`, author report `fix-batch-f-report.md` (checked against the code, not taken as proof). Decisions D30 to D43 were not reported again.

## Answers

1. **F1: yes.** Every user message reaches the record through `applyToRecord`. `noteUserMessage` goes to `apply` and then to `applyToRecord` (delegate-first.service.ts:155-156, 261-263). `captureUserMessage` calls `applyToRecord` directly, or `noteUserMessage` if the record is gone (:159-167). No other code applies a `user-message` event: `reduceGate` is also called at :175, :187 and :227, but only for lane-ended, lane-changes and spawn-failed. The new branch (:269-274) calls `persistIfChanged` only when `lastWriteFailed` is true and the record has a `sessionId`. `lastWriteFailed` changes only in `noteWriteResult`, for the newest write (:626-627). With no failed write, a user message writes nothing, as before. The retry skips the "unchanged" early return because `!this.lastWriteFailed` is checked there (:584-592). It writes the full payload, so one retry repairs every session.

2. **F2: yes.**
   - File tools: `fileToolWrite` only reads fields (delegate-first-edit-request.ts:97-132). `toolWritesOf` then drops any target longer than `MAX_PATH_LENGTH` before anything resolves it (:56-62).
   - Shell and script literals: the classifier already stopped expansion at the limit (shell-write-classifier.ts:129). Before the filter, script literals only pass through `normalizeGitBashPath`, an anchored regex (write-target.ts:26-32), and `path.isAbsolute` (interpreter-write-scan.ts:121-122). Neither takes time that grows with the length.
   - Every `resolveWriteTarget` call on a tool target goes through `resolveToolWrites`, which receives only `toolWrites.writes` (delegate-first-hooks.ts:300-307). The call at hooks.ts:347 resolves the session root only.
   - A dropped target sets `uncounted`. `isDirectEdit` returns true for it (hooks.ts:331), so it counts as a direct edit. It adds no lines, and if nothing else is counted the hook returns `{}` (:138-139). It is never refused.
   - Normal targets (4096 characters or fewer) behave as before. When the shell call is null or has no long targets, the result is identical to the old code.

3. **F3: no defect found in the changed code.** I traced each path. A follow-up call records with `deferToQueue=true` on both the send path and the native path (chat-session.service.ts:2750, 2558).
   - **Overlap.** The second call with the same key joins the shared entry (user-lane-submission-recorder.ts:93-97). The first call creates it with one owner (:158-164). `owners` counts the calls that have not undone; it does not drop when a call succeeds.
   - **Failed send.** `unbind` without `claimed` no longer settles (chat-follow-up-queue.service.ts:452-454; caller chat-session.service.ts:2775). The outer `finally` undoes only that call's share (chat-session.service.ts:2903; recorder `joinFollowUp` :285-296). The reset and the pin are dropped only when the last owner undoes (:293, then :138-155).
   - **Calls that did not fail.** `settleAccepted` (queue :472) and `rejectAdmission` (queue :400-412; callers chat-session.service.ts:2909 and :4412) no longer touch the entry. When a resolved send already has state `delivered` or `steered`, `onStateChange` has already settled it.
   - **Reset applied twice: no.** `accept` and `undo` share the guard `open` (recorder :126-141), and `settleFollowUp` deletes the key (:173-176). A late `undo` after `delivered` does nothing.
   - **Native resume.** `beforeNativeDispatch` records, then `acceptResumed` settles with `true` (:4386, :4410; queue :384-396). The second `acceptResumed` at chat-session.service.ts:2662 finds no entry and does nothing. A failed native call goes to `rejectAdmission` (no settle) plus `pin.undo()` (`sent` is still false). With one owner, that drops the entry.
   - **Withdraw, Stop and a steer without a mode.** These call `unbind(..., false)` (queue :499, :520, :543): the entry is dropped and nothing is applied. A steer with a mode and a session end go through `onStateChange` (:569-574): `steered` applies the reset, `failed` drops it.
   - **Applied for a withdrawn or rejected message: no.** After withdraw the key is gone. If the call is still in flight, `settleAccepted` sees state `withdrawn` and throws, and `sent=true` means no undo. If every call is rejected, every call undoes, so the last undo drops the entry.
   - **Entry left without an owner.** The only case is the one the author lists as open point 2: a send that resolves while the adapter reports neither a held item nor a delivered item, so `settleAccepted` throws. The entry stays until a later state change or the 256-entry cap (recorder :160-163). A late `delivered` then resets the gate, which leans toward allowing edits.
   - **Before vs. after.** The old code lost the first call's reset when an overlapping second call failed or was rejected. The new code fixes that. The chat-session spec covers the three orders.

4. **F4: yes.**
   - `open` holds lanes that have no entry, plus lanes that `laneBlock` and `laneHealthBlock` do not block (lane-availability-snapshot.ts:117-122).
   - The status is `available` if any open lane is not `failed` or `timeout` (:124). That includes lanes with no entry and `no-owner` lanes, so the old meaning for untracked lanes stays.
   - It is `unknown` only when every open lane is a missed lookup (:125). If no lane is open, it stays `none`.
   - A `failed` or `timeout` row has no snapshot. Its state is the engine's `unknown` (agent-namespace.builder.ts:640-652; lane-limit-lookup.service.ts:13-17, 365). So no room evidence is ignored, and local evidence can only block.
   - An aborted signal still stores nothing (:110).

5. **Gate off or a user-named pin: no harmful change.**
   - F1 writes only after a write that already failed.
   - F2 and F4 only take effect when the gate is active. The hook checks `isActive` before it returns a decision (hooks.ts:142-155). The snapshot store is built only as the delegate-first availability source (http-mcp-server.service.ts:270).
   - Paths that do not defer the pin are unchanged (recorder :156).
   - For deferred follow-ups, the pin undo now runs only when the last owner undoes. Before, an overlapping second call got no submission, and the first call's failure undid the pin even if the second call queued the message. Now the pin stays in that case, which is correct.
   - When every call fails, the pin is still undone, as before. Withdraw, steer and session end still leave the pin in place, as before.
   - The deferred submission no longer exposes `accept`. Before it was a no-op, and callers use `accept?.()` only when there is no follow-up (chat-session.service.ts:2561, 2765).

## Findings

None. No Serious or Minor defect with a concrete scenario was found in the change.

Not reported as defects, because the change did not introduce them and they do not cause a false refusal:
- The open points in the author report (shared tab binding and commit mark on a failed second call; the entry left after `settleAccepted` throws; reuse of a `failed` lookup for up to 5 minutes).
- If storage keeps failing, F1 retries the write and logs one warning on every user message. This is bounded and intended.

## Checks run

- rpc-handlers: `node scripts/verify.mjs --exec --task review-f -- npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath` on the recorder, chat-session.delegate-first and follow-up-queue specs: 3 suites, 68 tests passed.
- agent-sdk: the same wrapper on the delegate-first-hooks, delegate-first.service and shell-write-classifier specs: 3 suites, 189 tests passed.
- vscode-lm-tools: the same wrapper on lane-availability-snapshot.spec.ts: 1 suite, 28 tests passed.
- Not run: tsc and eslint. The author reports exit 0 and one existing `max-lines` warning; I did not re-run them, to save quota.
