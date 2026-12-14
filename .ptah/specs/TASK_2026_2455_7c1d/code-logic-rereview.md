# Code logic re-review (fix round, defects 1, 2, 4, 5)

Scope: diff of command-center.store.ts, command-voice-loop.ts, command-center-voice.service.ts, command-center-page.component.ts and their specs. Defect 3 is deferred. I did not run tests.

## Fix check

1. **Defect 1 (micOpen) — correct.** The store signal `captureOpen` is set true only after a successful open (`command-voice-loop.ts:512`). `releaseDevice` clears it first, before the null check (`:575`). `releaseDevice` also runs in `exit`. The discard path (epoch change, `:506-508`) returns before the set, so it never sets true. The service reads it inside an effect (`command-center-voice.service.ts:321`, `:203`). The `sending` state no longer hides a live device. Spec at service.spec `:174-181` holds transcription pending and would fail on the old state-based rule.
2. **Defect 2 (pending PTT at destroy) — correct.** The destroy callback (`command-center-page.component.ts:661-664`) cancels a held draft and otherwise calls `releasePtt`. `releasePtt` bumps `captureEpoch` only when `pttPressedAt` is set and `starting`, so tap, hands-free and idle states are untouched. A normal held PTT goes to `cancelDraft` as before. Spec at service.spec `:185` and page spec `:661`.
3. **Defect 4 (toast) — correct.** `pageEntered` clears the toast only when voice is inactive. Spec at service.spec `:199-207` covers both cases.
4. **Defect 5 (mute) — correct and idempotent.** `exit` toggles mute off only if muted (`command-voice-loop.ts:1012`), after `playback.clear()`. A second `exit` finds `outputMuted` false. The toggle only cuts the caption when muting, so there is no race with `exit`. Spec at service.spec `:212` and loop spec.

## Defects

1. **Minor** — `command-center-voice.service.ts:333-336`. `pageEntered` clears an inactive-voice toast even when its cause still exists. Example: no workspace is open, so "Open a workspace" disappears on entry. The page still shows its own blocked state, so the user is not misled. No change is needed now. Re-set the toast from the workspace binding if the page does not show the state.
2. **Minor** — `command-center-page.component.ts:663`. `releasePtt` after `cancelDraft` is not needed in the held case, and the pending case relies on `starting` being true. Both are correct today. A comment on that coupling would help.

No Blocking or Serious defects. The capture-open signal is cleared on every path that nulls the capture (`releaseDevice` is the only place that does it). Presence cannot show `micOpen` false while a device is live: `exit` clears `active` and the device in one synchronous step, so presence is null, not false.

VERDICT: APPROVED
