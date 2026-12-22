# Code Logic Review — `TASK_2026_2578_bb3c`

## Note on review conditions

The prior file at this path reviewed an earlier state of the diff, where
`commandCenterEndpointMs` was itself the user-facing slider. `context.md` records that the
design was rewritten after that review to the current two-independent-settings
architecture (`commandCenterEndpointMs` internal, `commandCenterSendWaitMs` user-facing,
`CommandVoiceLoop.setContinueWindowMs` deriving the live continue window). This review
re-reads the full current `git diff` (10 files, no commits yet on this branch) against that
current design and supersedes the old content per the output contract. `open-clause.ts` was
read for sanity (it is unchanged since the two prior approvals) but not re-audited line by
line, per the task's own guidance.

## Summary

| Metric              | Value                                |
| -------------------- | ------------------------------------ |
| Overall score         | 8/10                                  |
| Assessment            | APPROVED                              |
| Blocking issues        | 0                                     |
| Serious issues         | 0                                     |
| Moderate issues        | 2                                     |
| Failure modes found    | 2                                     |

## Five logic questions

### 1. How does this fail silently?

- `voice-config.component.ts:313-325` (`onHandsFreeWaitChange`/`writeSendWaitMs`): when
  `localStorage.setItem` throws, `setCommandCenterSendWaitMs` (`app-state.service.ts:1386-1399`)
  returns `false`, the component re-applies `fallback` locally, and `saveGeneric` shows a
  failure toast. This path is handled, not silent — but the second `setCommandCenterSendWaitMs(fallback)`
  call (the rollback) is itself not checked; if storage is still broken the in-memory signal
  is still correctly reset to `fallback`, so no silent wrong-value persists. No defect.
- `app-state.service.ts:927-936` (`readCommandCenterSendWaitMs`) degrades a corrupt or
  out-of-range stored value to the clamped default with no signal distinguishing "never set"
  from "set to garbage". Pre-existing pattern, mirrored exactly from the endpoint reader
  (`app-state.service.ts:915-924`); acceptable for a cosmetic timing preference.

### 2. What user action produces unexpected behaviour?

- None beyond the explicitly intended "every hands-free send now waits ~4 s by default
  instead of ~1.9 s." Verified below (Data flow) that this new default is correctly wired
  end to end, not just documented.

### 3. What input data produces a wrong answer?

- `command-center-page.component.ts:694-701`: `Math.max(0, sendWaitMs - endpointMs)`. With
  the shipped ranges (`endpointMs` fixed at the 1300 ms default — see Failure modes below —
  and `sendWaitMs` 2000-8000 ms), the subtraction is always positive in practice, so the
  clamp to 0 is currently unreachable. See "Settings derivation has no enforced floor"
  below for why this is still worth a guard.
- `open-clause.ts` arithmetic not re-audited in depth per task instruction; spot-checked the
  tatweel/closer/separator ordering and it matches the documented intent (full-stop check
  runs after the word check, so a transcriber-appended period on a dangling joiner still
  holds).

### 4. What happens when a dependency fails?

- `localStorage` failure on read: both `readCommandCenterSendWaitMs` and
  `readCommandCenterEndpointMs` catch and return the default; confirmed by
  `app-state.service.spec.ts`'s new "falls back for an invalid stored value" and "clamps a
  stored value outside the allowed range" cases, which exercise `'abc'`, `''`, `'NaN'`, `'500'`
  and `'99999'` through the real clamp function, not a mock.
- `localStorage` failure on write: covered by the new "reports a storage write failure and
  keeps the value for this instance" spec — confirms the in-memory signal still updates even
  though persistence failed, matching `commandCenterEndpointMs`'s existing contract.

### 5. What is missing that the requirements never mentioned?

- No test drives the full cross-component path (AppStateManager signal change ->
  `command-center-page.component.ts` effect -> `CommandVoiceLoop.setContinueWindowMs` ->
  `scheduleAutoFinish` actually using the new delay) in one integration test; it is proven in
  two separate halves (a component spec asserting the effect calls `setContinueWindowMs` with
  the right number, and a voice-loop spec asserting `setContinueWindowMs` changes the real
  timing). That is sufficient evidence, but nothing guards the seam if either side's contract
  (argument order, units) silently changes.
- Manual send immediacy is explicitly tested now (`command-voice-loop.spec.ts`, "sends a
  manual finish immediately, without waiting for the continue window") — closes a gap the
  task flagged as a specific thing to verify.

## Failure modes

### Settings write failure is invisible to the user

- Trigger: `localStorage.setItem` throws (quota, disabled storage, private mode) while the
  user drags the "Wait before sending" slider.
- Symptom: the value applies for the session; `saveGeneric` shows a failure toast (this part
  is NOT silent — `settings-save-feedback.service.ts:194-199` surfaces
  `'Could not save the wait before sending.'`), but after a restart the value reverts with no
  toast at that later point explaining why the number looks different again.
- Evidence: `voice-config.component.ts:321-331`, `app-state.service.ts:1386-1399`.
- Current handling: toast fires at save time; nothing re-explains the reversion at next load.
- Recommendation: none needed for this task — this is the same contract
  `web-search-config.component.ts`'s `writeMaxResults` already uses, and this control
  explicitly mirrors it per the task's own instruction.

### Settings derivation has no enforced floor (latent, not currently reachable)

- Trigger: `Math.max(0, sendWaitMs - endpointMs)` in
  `command-center-page.component.ts:694-701` collapses to 0 whenever `endpointMs >= sendWaitMs`.
  With the ranges this diff ships (`endpointMs` fixed at `DEFAULT_COMMAND_ENDPOINT_MS = 1300`
  — confirmed by grep that `setCommandCenterEndpointMs` has no caller anywhere except
  `app-state.service.ts` and its own spec, i.e. no UI or RPC can currently move it off its
  default) and `sendWaitMs` clamped to `[2000, 8000]`, `sendWaitMs - endpointMs` is always
  `>= 700`, so this cannot fire today.
- Symptom (if it ever could fire): the "Wait before sending" slider would show a value (e.g.
  2 s) that is less than the real wait the VAD endpoint alone imposes, directly violating the
  task's own requirement 3 ("the number the control shows must be the literal, real total
  silence before a send"), and would also silently remove the open-clause hold's margin over
  a complete sentence (requirement 1).
- Evidence: `command-center-page.component.ts:699` (no lower bound other than 0);
  `app-state.service.ts:153,166-180` (`commandCenterEndpointMs`'s own range, 1000-2500, is
  wider than `sendWaitMs`'s floor of 2000 only at the top end, 2500 > 2000 is possible if a
  future caller ever sets endpoint above 2000).
- Current handling: none; the invariant "endpoint has no UI and never changes" is implicit
  and unenforced in code.
- Recommendation: not a defect to block this PR on — it is unreachable with the surface this
  diff ships. Worth a one-line guard (e.g. floor the derived continue window at a small
  positive minimum, or clamp `sendWaitMs` lookups to be at least `endpointMs` before
  subtracting) so a future change that reintroduces an endpoint control, or a test harness
  that calls the private setter path, cannot silently reopen this gap.

## Blocking issues

None found.

## Serious issues

None found.

## Moderate and minor issues

- Moderate: "Settings derivation has no enforced floor" above — latent, not reachable today,
  but undefended.
- Moderate: no spec exercises `writeSendWaitMs`'s failure/undo branch in
  `voice-config.component.spec.ts` (only the success-save path is tested); the equivalent
  failure path IS tested at the `AppStateManager` level
  (`app-state.service.spec.ts`, "reports a storage write failure"), so behaviour is proven,
  just not the component's toast-and-rollback wiring together.
- Minor: `onHandsFreeWaitChange` writes `value = slider.valueAsNumber * 1000` and compares it
  to `previous` (raw ms from the signal) with strict `!==`. Harmless today because the only
  writer of the persisted value is this same handler (always an exact multiple of 1000), but
  if a value were ever persisted off that grid (e.g. direct `localStorage` edit, or a future
  caller), the slider could trigger a save even when the displayed seconds value looks
  unchanged. Cosmetic.

## Data flow

1. App start -> `AppStateManager` constructor -> `initializeState()` (`app-state.service.ts:654-655,871`)
   runs synchronously, including `this._commandCenterSendWaitMs.set(this.readCommandCenterSendWaitMs())`
   (`app-state.service.ts:908-911`) and the equivalent for `commandCenterEndpointMs`. OK —
   both signals hold their restored values before any consumer can read them, because Angular
   DI finishes running a service's own constructor before `inject()` returns it to a
   dependent; there is no window where a consumer sees the pre-restore default. (Answers the
   task's question (a): no race.)
2. `CommandCenterPageComponent` constructor (`command-center-page.component.ts:677-701`)
   registers two `effect()`s: the pre-existing one feeding `commandCenterEndpointMs()` into
   `voice.setEndpointMs`, and the new one reading both `commandCenterSendWaitMs()` and
   `commandCenterEndpointMs()` together and calling
   `voice.setContinueWindowMs(Math.max(0, sendWaitMs - endpointMs))` inside `untracked(...)`.
   OK — reading both signals in the same effect body means either one changing re-runs the
   whole derivation, so a saved send-wait change and a (currently impossible, but
   theoretically live) endpoint change both re-derive correctly; `untracked` correctly stops
   the write-back from re-triggering the effect it sits inside. Confirmed by the new
   component spec, which asserts `setContinueWindowMs(3500)` for `sendWaitMs=5000,
   endpointMs=1500`.
3. `CommandVoiceLoop.setContinueWindowMs` (`command-voice-loop.ts:470-473`) stores the value
   in `continueWindowMsOverride`, a plain field with no validation/clamping of its own. OK —
   it only ever receives an already-clamped derived value from step 2, so no invalid value can
   reach it through the shipped call path, though the method itself trusts its caller
   completely (acceptable: it is an internal, not externally reachable, API).
4. `scheduleAutoFinish`'s default parameter
   (`continueWindowMsOverride ?? options.continueWindowMs ?? DEFAULT_CONTINUE_WINDOW_MS`,
   `command-voice-loop.ts:1271-1274`) is evaluated per call, so it always reflects the latest
   override. OK — confirmed this default parameter is bypassed only by the two recheck call
   sites that pass an explicit `delayMs` (`ONSET_RECHECK_MS`, the open-clause recheck), which
   is correct: those are internal polling intervals, not the user-facing wait.
5. `autoFinishCheck` (`command-voice-loop.ts:1288-1345`) runs only after the continue-window
   timer from step 4 already fired, and only then starts `holdStartedAt` for the open-clause
   hold. OK — confirmed the up-to-2500 ms open-clause hold is strictly additive on top of the
   (now ~4 s) default wait, never nested inside it, matching requirement 1.
6. `finishDraft` -> `startFinish(false)` (manual send) never calls `scheduleAutoFinish` or
   reads `continueWindowMsOverride`. OK — unchanged, and now has a direct regression test.

## Requirements fulfilment

| Requirement                                                             | Status   | Gap                                                              |
| ------------------------------------------------------------------------ | -------- | ----------------------------------------------------------------- |
| Default total hands-free wait ~4 s, open-clause hold clearly longer       | COMPLETE | None; verified by arithmetic test and by the hold-timing spec.    |
| "Wait before sending" control in `ptah-voice-config`, seconds, 2-8 s, default 4 s | COMPLETE | None.                                                              |
| Displayed number is the literal real total wait, not a derived sum        | COMPLETE | Latent gap only if `endpointMs` ever becomes user-settable again (see Moderate). |
| Live apply without restart, persists after restart, shared across Command Center instances | COMPLETE | Proven for the settings-signal path; no end-to-end test spans both files in one spec (see Q5). |
| `saveGeneric` mirrors `onMaxResultsChange`/`writeMaxResults`              | COMPLETE | Matches label/write/undo shape; failure/undo branch untested at the component layer. |
| Setting lives in `AppStateManager` (core), not command-center/chat coupling | COMPLETE | Confirmed `command-voice-loop.ts` imports only `ClaudeRpcService` from `@ptah-extension/core` (per its own diff, no new import added). |
| Manual send stays immediate                                               | COMPLETE | New direct test added.                                            |

Implicit requirements not addressed: none found beyond what `context.md` already lists as a
deliberately deferred follow-up (a visible "about to send" indicator during the open-clause
hold).

## Edge cases

| Case                                                        | Handled | How                                             | Concern                              |
| -------------------------------------------------------------- | ------- | -------------------------------------------------- | ----------------------------------------- |
| Corrupt/out-of-range stored `commandCenterSendWaitMs`           | YES     | `clampCommandSendWaitMs`, tested with `'abc'`, `'500'`, `'99999'` | None                                      |
| `localStorage` unavailable on read/write                        | YES     | try/catch to default / `false` return              | Pre-existing convention, cosmetic only    |
| `sendWaitMs - endpointMs <= 0`                                   | PARTIAL | `Math.max(0, ...)` avoids a negative delay          | Unreachable today; no guard against future reachability |
| Setting changed mid-utterance (live override)                   | YES     | Spec "applies a live continue window..." sends a clip after `setContinueWindowMs` runs | None; a change mid-flight before a clip ends uses the endpoint-driven VAD threshold for the current clip and the new continue window once scheduling happens next, consistent with `commandCenterEndpointMs`'s already-accepted behaviour |
| Manual send during an open-clause hold                          | YES     | `finishDraft` bypasses `autoFinishCheck` entirely   | None                                      |
| Arabic dangling article + resumed speech joins one draft         | YES     | New spec "holds the real cutoff phrase..."          | None                                      |
| Dangling clause that never resumes                              | YES     | New spec "sends a dangling Arabic clause after the hold limit" | None                                      |

## Verdict

- Recommendation: APPROVE
- Confidence: HIGH
- Top risk: the derivation `Math.max(0, sendWaitMs - endpointMs)` has no floor other than 0,
  so if `commandCenterEndpointMs` is ever exposed to a user or another caller again without
  revisiting this subtraction, the displayed "wait before sending" value could stop being the
  real total wait — violating the task's own core requirement. It cannot happen with the code
  this diff ships.
- What a robust implementation would add: a defensive floor on the derived continue window
  (or a documented/asserted invariant that `MIN_COMMAND_SEND_WAIT_MS` must stay above
  `MAX_COMMAND_ENDPOINT_MS`) so the two independently-evolving settings can never silently
  violate requirement 3; a component-level spec for `writeSendWaitMs`'s failure/rollback
  branch to match the coverage `AppStateManager` already has; and, longer term, one
  integration-style test that spans the settings signal, the page effect and the voice loop
  in a single spec rather than two halves proven separately.
