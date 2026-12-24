# Code Logic Review, renderer, round 2 (FR1) — `TASK_2026_2596_5000`

Reviewed-Run: ddc335ec-d9d0-4bb8-a230-002e3a1f843e

Path prefixes: `CORE/` = `libs/frontend/core/src/lib/`, `SET/` = `libs/frontend/chat/src/lib/settings/`, `ONB/` = `libs/frontend/onboarding/src/lib/`.
Short names: action = `SET/providers/cli-setup/cli-setup-action.component.ts`, strip = `SET/ptah-ai/lanes-add-more-strip.component.ts`,
matrix = `SET/ptah-ai/cli-orchestration-matrix.component.ts`, page = `ONB/ready/ready-connection-step.page.ts`,
panel = `ONB/ready/provider-panel.component.ts`, store = `ONB/ready/provider-readiness.store.ts`, service = `CORE/services/cli-setup.service.ts`.

Specs run by me, all pass: chat 77 (action, guide, strip, matrix), onboarding 62 (page, panel, setup strip, choice), core 19 (service).
The findings below come from tracing the code. No spec reproduces them, and I added none (read-only review).

## Round 1 findings

"Test" says if the test follows the round 1 sequence and would fail without the fix (judged by reading, not by reverting the fix).

| ID | State | Evidence | Test |
| --- | --- | --- | --- |
| S1 | Fixed | page `:164-172` | Yes. Antigravity is the chosen connection |
| S2 | Fixed | page `:129-139, 300-313`; panel `:426-440`; action `:349-357, 600-629`; matrix `:763-774` | Yes, sequences A and B |
| S3 | **Partly fixed** | Queues at page `:266-298` and matrix `:699-703, 789-795` work for the round 1 overlap. See R1 and R2 | Yes for the overlap. The Check again test only looks for the button and never presses it in Lanes |
| S4 | Fixed | strip `:363-378`; matrix `:739-749` | Yes, sequences A and B, plus the positive case |
| S5 | Fixed | page `:118-122, 177-179` | Yes |
| S6 | Fixed | service `:268-283`; action `:241, 596-598` | Yes. Retry, limit, disconnect and destroy are covered |
| S7 | **Partly fixed** | action `:555-593`; panel `:573-592`; page `:315-333`. See R3 | No. The mock goes from `missing` to `ready` without the real `checking` state |
| M1 | Fixed | action `:662` | Yes |
| M2 | Fixed | action `:52-84, 443, 647`; strip `:183-187, 331-350`. The proxy is gone. R5 is a side effect | Yes, with remounts and both hosts |
| N1 | Fixed | strip `:358-362`; matrix `:707-709, 775` | Yes |
| N2 | Fixed | action `:541-549, 651-654` | Partly. It covers a snapshot that arrives before the failed reply. A snapshot after the reply (effect `:541`) has no test |
| N3 | Fixed | `ONB/ready/connection-choice.component.ts:203` | Yes |
| N4 | Fixed for the reported case | service `:241-254, 285-296`. R7 is a narrow gap | Yes |

M3 and N5 are deferred on purpose and are not counted.

## Serious

### R1 (S3, still open). Check again in a lane card does nothing after a successful run

- File: strip `:354-357`, with action `:369, 614` and matrix `:699-703`.
- Cause: the strip marks a succeeded run in `checkedRuns` before the matrix accepts or completes the check. The new Check again button uses the same `recheck()` method, so it returns at `:355`.
- Sequence A: install Codex in Lanes. The run succeeds and the automatic detection fails. The toast says "Detection failed. Try again." The card shows "Codex is installed." and Check again. Press it: the run state is read again, but no detection starts and no message appears. Each later press does the same.
- Sequence B: while Codex installs, open its Guide and press Check again. The install succeeds during that detection. Matrix `:700` drops the event because the row is the active one, although that detection can have read the old state. The run is already marked, so Check again on the card is dead here too.
- Impact: the button that S3 added as the way out has no effect. Only Check again in the Guide or the strip's re-detect button helps.
- Fix: deduplicate only the automatic path (the constructor effect and the action's automatic emit), and let a user press always emit. For example, add a separate output for the press. In the matrix, also queue an `afterInstall` event for the active row; the strip's one-time automatic mark still prevents a loop.
- Test: succeeded run, first `redetectClis` returns false, press Check again, expect a second call.

## Moderate

### R2 (S3, still open). A queued check on Connect can wait without end

- File: page `:266-268`. The queue is emptied only by `recheck()` `:253-258` and by the loop `:287-293`.
- Cause: `store.rechecking()` is also true for `recheckCodex()` (page `:216`; store `:151-154, 230-231`). That call uses neither of the two paths, so nothing empties the queue when it ends.
- Sequence: start the Claude Code install and sign in to Codex in the app. The Codex sign-in succeeds and `recheckCodex()` runs. The Claude install ends during that read, so its only event goes into the queue. The Codex read ends and no check of Claude follows.
- Impact: the row says "Claude Code is installed." with the chip "Not installed", and Continue is missing. A manual Check again on the row repairs it, so this is not Serious.
- Fix: empty the queue in an effect when `!store.rechecking()` and no loop is active, as the matrix does at `:335-343`.

### R3 (S7, still open). For Claude Code and Codex, focus goes to the radio and not to the next action

- File: panel `:458-467, 573-592`; page `:315-333`; action `:555-593`.
- Cause: a non-silent re-check sets both providers to `checking` (`CORE/services/codex-readiness.service.ts:47`, `CORE/services/claude-ambient-status.service.ts:78`; `provider-readiness.derive.ts:86-88, 121`). `phase()` becomes null, the action is destroyed, and the panel takes this as the settled state.
- Sequence A: Claude Code is the main connection. Press Install by keyboard and wait. The run succeeds and the re-check starts. Focus moves to the radio at once, because Continue does not exist yet. When the result is "Ready" or "Needs sign-in", focus is not on `body`, so it stays on the radio.
- Sequence B: press Cancel by keyboard. Install gets focus, then the automatic re-check after `cancelled` removes it, and focus ends on the radio.
- Impact: design-spec.md:386 and :390 require Sign in, Retry, Continue, or the restored action. The radio is only the last choice. Focus is no longer lost, so this is lower than in round 1. The other three providers keep their state during a check and work.
- Fix: do not settle while `checking()` is true. Keep `actionOwnedFocus` and `prevPhase` until the check ends. Then, if the active element is `body`, focus the action's button when `phase()` is not null, else emit `settledFocus`.
- Test: let the mock pass through `checking` before `ready`, before `signed-out`, and after a cancel.

## Minor

- **R4. Check all can start twice.** Page `:232-243`. The new `refreshState` calls run before `rechecking()` becomes true. With a running or `kill-failed` run and a slow host (limit 15 s), a second press starts a second full check, and a card check can run beside it. `runProviderRecheck` can then run twice, and the first one to end clears `recheckLoopActive`. Fix: set a local busy flag before the first `await` and test it in both entry points.
- **R5. A `no-installer` refusal on Connect drops focus.** Action `:363-364, 561-566`. Press Install by keyboard for a provider that the host refuses. The button leaves the DOM, `rowControl()` is null while the phase stays `missing`, and neither focus path acts, so focus stays on `body`. Lanes handles this through `(refused)`; the panel does not bind that output (panel `:132-143`). Fix: bind it and use the settled-focus path, which ends on the radio.
- **R6. A check that the user starts for an old run drops focus in Lanes.** Strip `:363-378`. A `kill-failed` run is finished at mount. Press Check again and the tool is found. The card is removed, but `finishedBeforeMount` blocks the move to Test, so focus stays on `body`. Fix: apply that block only to the automatic check. The R1 split of the two paths gives this.
- **R7. A pending probe retry can skip the read of other runs.** Service `:240, 272-273`. After a reconnect the first probe fails. During the wait, `refreshState` for another provider succeeds and clears the timer, so `refreshRunningProviders` never runs, and old `running` snapshots stay. Fix: after the first proof of capability, call `refreshRunningProviders` from `refreshState`.

## Special checks without a finding

- **Probe timer.** There is one timer. It is cleared on success, disconnect and destroy (`:142, 147, 240, 278`). The generation test after each `await` drops a late reply of an old connection (`:233-234, 271`). A remote client or another host never probes, because `localConnection` is false (`:115-122, 269`).
- **Endless loop.** The automatic re-check is limited to one per run ID (action `:535-538`, strip `:355-356`). A remounted action only reads the state again.
- **Two checks at once in the matrix.** The `finally` block sets `guidePending` again synchronously before the effect can run, so only one of the two starts a check.
- **Retry after a failed kill.** The host refuses with `already-running` while the old process is in `unkilled` (`cli-install-runner.ts:176-181`). The renderer shows that refusal and keeps Retry. A `running` snapshot with an unconfirmed stop shows Check again and never Retry.
- **Focus theft.** Each new focus move tests for `body` or for its own action just before it acts. With two views, only the view that had focus has `ownsFocus`.
- **Shared refusal.** It affects only the `missing` phase. Sign in does not read it, and a tool that is installed later leaves that phase.

## Not checked

No build, no Electron run and no keyboard test in a real browser. The rendered result of R3 is derived from the state changes in the code.

## Verdict

S3 and S7 need another pass. R1 is the main risk: the recovery button in Lanes has no effect after a failed detection. The other eleven findings are fixed.

**REVISE — Blocking 0, Serious 1, Moderate 2, Minor 4** (open old: R1 and R2 for S3, R3 for S7; new: R4 to R7)

## Round 3 (FR2)

Reviewed-Run: ea23acec-678f-4c8d-8ed2-21f4d52f7fe6

Specs run by me, all pass: chat 79 (action, guide, strip, matrix), onboarding 44 (page, panel), core 20 (service). "Test" is judged by reading; I did not revert a fix.

| ID | State | Evidence | Test follows the sequence and would fail without the fix |
| --- | --- | --- | --- |
| R1 | Fixed | action `:615`; strip `:190-191, 359-389`; matrix `:698-703` | Yes, sequences A and B. The split of the two paths brought T2 |
| R2 | Fixed | page `:212-221, 287-300` | Yes |
| R3 | Fixed | panel `:582-622` | Yes: ready, signed-out and cancel, each through `checking` |
| R4 | Fixed | page `:70, 205, 243-244, 268, 280, 306` | Yes, for both entry points |
| R5 | Fixed | panel `:144, 576-580`; action `:648-651` | Yes |
| R6 | Fixed | strip `:378-389` | Yes |
| R7 | Fixed | service `:239-241, 256, 284-298` | Yes |

### New defects from FR2

**T1 (Moderate). The "no focus move" result is read as "move focus".** Matrix `:704-707`, strip `:325-329, 367-374`.
- Cause: the strip deletes the mode when focus must not move, so `consumeRecheckMode` returns `null`. The matrix reads `null ?? 'focus'`, which gives `'focus'`. That default was meant only for a missing strip. FR1 returned `false` here, and `false ?? true` stayed `false`.
- Sequence: a Codex install finished before Lanes opened, and the lane snapshot is old. Focus is on `body`. The automatic check finds Codex, its row opens, and focus jumps to Test. The same happens when the user was in another control as the run ended and that control lost focus before the detection ended.
- Impact: it breaks the S4 ruling (no move for a run that was finished at mount). The `body` test at matrix `:740` still protects a focused control, so no typing is lost.
- Test gap: the S4 spec keeps focus on a heading or a toggle, so only the `body` test is exercised.
- Fix: let the strip return an explicit `'none'`, or use the default only when `addMoreStrip()` is undefined. Add the finished-at-mount case with focus on `body`.

**T2 (Moderate). The check after "already installed" is dropped following a cancel.** Strip `:361-363`, action `:652`.
- Cause: `already-installed` uses the automatic output. `autoRecheck` now also removes repeats for a `cancelled` run, and that run ID is already in `checkedRuns` from the check after the cancel. FR1 removed repeats only for `succeeded`.
- Sequence: in Lanes, install Codex and press Cancel. Install it with the command from the Guide. Press Install on the card. The host answers `already-installed`, and no detection starts.
- Impact: the card says "Codex is already installed." under "Not installed", with a Retry that repeats the same result. Check again in the Guide or the strip's re-detect button still helps.
- Fix: for `already-installed`, emit `manualRecheck` when not in legacy mode, and keep `recheck` for the guide. Add this sequence as a spec.

### Loops, parallel checks, lost checks, focus theft

- **Loops:** none found. Each automatic check runs once per run ID, and a manual press adds at most one queued entry per row.
- **Two checks at once:** Connect sets `recheckBusy` before the first `await`, and the effect and the direct drain both test it. A Codex sign-in read can still run beside a card check, as before; the store handles that overlap.
- **Lost check:** only T2. The queues on Connect and in the matrix are both emptied by an effect.
- **Focus theft from another control:** none found. Each new move tests for `body` just before it acts. T1 is a move from `body` that must not happen.

Noticed outside FR2, not counted: Cancel of the Codex in-app sign-in by keyboard leaves focus on `body`, because `phase()` stays `signed-out` and no check runs (panel `:121-131, 590-597`).

**REVISE — open: Blocking 0, Serious 0, Moderate 2 (T1, T2), Minor 0.** R1 to R7 are closed. Both open items are small changes.

## Round 4 (coordinator correction)

- **T1: closed.** Strip `:326-330` returns `'none'`, so the default at matrix `:705` applies only without a strip. Each event sets its mode just before it emits, so a queued check still gets its own mode. The spec (matrix spec `:1299`) uses a run that finished before mount, with focus on `body`.
- **T2: closed.** Action `:653-656` emits `manualRecheck`, and strip `:379` never removes repeats. The spec (matrix spec `:1332`) follows cancel, then Install, then `already-installed`.
- **Other hosts: no change in behavior.** The Connect panel binds both outputs to one `recheck` (`:142-143`), and only one of them is emitted, so one check runs. The full guide uses legacy mode and still gets `recheck`, the only output that it binds.
- **New defects: none found.** A `none` check still detects and still announces its result; only the focus move is left out.
- Specs run by me, all pass: chat 81, onboarding 44 (page and panel). I did not repeat the coordinator's revert test.

**APPROVED — open: Blocking 0, Serious 0, Moderate 0, Minor 0.** M3 and N5 stay deferred. The Codex sign-in Cancel focus note of round 3 stays open and is not counted.
