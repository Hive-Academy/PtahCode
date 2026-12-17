# Context

Two Command Center voice follow-ups for the next release, delivered as one PR against `main`.

## F1: spoken block inside a code fence (bug)
Evidence (empirical, `node -e` probe against current code):
- `SPOKEN_COMMENT` in `libs/frontend/command-center/src/lib/voice/spoken-text.ts` picks the
  FIRST `<!-- spoken ... -->` match anywhere in the raw reply text. When the reply shows a
  fenced code sample that itself contains `<!-- spoken: ... -->` (for example, documentation
  about the directive syntax) BEFORE the real directive, the decoy inside the fence is spoken
  instead of the real text after it.
- `stripSpokenBlock` in `libs/shared/src/lib/utils/strip-spoken-block.ts` strips every match it
  finds, including a decoy inside a fenced code sample, which corrupts the displayed code block
  (leaves an empty fence) in chat display, copy, recap, memory, gateway mirrors, remote
  transcript and summaries.
- Relation: `.ptah/specs/TASK_2026_2453_5d2b/followups.md` F1 proposed matching `<!-- spoken`
  only OUTSIDE fenced code in both grammars (ignore any fenced occurrence). The task brief for
  this follow-up instead requires: a marker that is only found inside a fence must still be
  found and spoken as natural text; code must never be spoken. This supersedes the original
  proposed fix for the case where the only candidate is fenced.

Decided fix (evidence-based, in `decisions.md`): add a shared fence-span helper
(`libs/shared/src/lib/utils/`) and apply the same rule in both places: prefer a match outside
any fenced code block; a fenced match is used only as a fallback when no match exists outside
any fence. `removeNonProse`/`sanitize` already strip embedded code/backticks/diffs/secrets from
the captured spoken text, so code is never spoken even when the fallback applies.

## F2: "End voice" dock control (feature)
Evidence: `CommandCenterVoiceService.endVoice()` (`command-center-voice.service.ts:505`) already
stops listening (`releaseDevice`, `settleMic('idle')`), stops playback and revokes in-flight TTS
clips (`CommandVoiceLoop.exit` -> `this.playback.clear()` -> `TtsPlaybackQueue` revokes blob
URLs), unmutes and clears captions, and sets `store.voiceActive(false)`. The only missing piece
is a dock control that calls it: today only `ptah-command-close-session-control` ends voice, and
only as a side effect of closing the whole Command Center session.

Decided fix: add an "End voice" icon button to `CommandDockComponent`'s `dock-corner-end` group
(the "Session and microphone" group), visible only while `store.voiceActive()` is true, wired to
`page.voice.endVoice()`. No confirmation (symmetric to Pause/Skip/Mute, which are also
non-destructive and unconfirmed); `CommandCenterPageComponent` already returns focus to the orb
after state-changing dock actions (`focusOrb()` pattern used by `stopped`).

## Batches (file-disjoint)
- A (fence fix): `libs/shared/src/lib/utils/strip-spoken-block.ts(+spec)`, a new
  `libs/shared/src/lib/utils/markdown-fence.ts(+spec)`, `libs/shared/src/lib/utils/index.ts`,
  `libs/frontend/command-center/src/lib/voice/spoken-text.ts(+spec)`.
- B (End voice control): `libs/frontend/command-center/src/lib/components/command-dock.component.ts(+spec)`,
  `command-center-page.component.html`, `command-center-page.component.ts(+spec)` if needed,
  `command-dock.component.spec.ts`, `accessibility-list.spec.ts` if it enumerates dock controls.

Review: a different-vendor CLI lane reviews the combined diff once, before the first push.
Visual check: Electron only, voice dock before/after, both themes, under the verify lock.
