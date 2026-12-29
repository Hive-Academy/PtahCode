# Context

## Problem
Hands-free voice in the Command Center sends the user's message before they finish
thinking. Reported with a real cutoff: "أنا شايف إن الـ" ("I think that the") was sent
with a dangling Arabic definite article. The user speaks Egyptian Arabic mixed with
English technical terms, with frequent restarts and fillers ("بيـ- recommend الـ،",
"اللي هو...").

## Confirmed cause
`libs/frontend/command-center/src/lib/voice/open-clause.ts` (`endsInOpenClause`) only
recognized English joiners/fillers and Latin punctuation (`,:;–—-…`). It had no Arabic
joiners, no dangling-article detection, no tatweel (cut-off word) detection, and no
Arabic punctuation (`، ؛ ؟`). A draft ending in an Arabic open word or a dangling
article was therefore never recognized as incomplete, so it got no extra hold and was
sent right after the normal hands-free pause (~1.9 s: VAD endpoint 1300 ms default +
600 ms continue window, the old values).

`vad.ts` is a language-agnostic energy (RMS) detector; it does not single out Arabic or
quiet speech specifically, so it was ruled out as a language-specific cause.

## User's final, binding decision (overrides earlier framing in this file's history)
1. The default total hands-free "wait before sending" is about 4 s. The unfinished-
   phrase hold on top of it must be clearly longer.
2. A "wait before sending" control is a required part of this pull request, not a
   follow-up. It lives in the existing `ptah-voice-config` component, in plain
   language, in seconds, with a range of about 2 s to 8 s and a default of about 4 s.
3. The number the control shows must be the literal, real total silence before a send
   — not a number derived from unrelated internal parts.
4. A change applies to the next pause without a restart, including while voice mode is
   already active, persists after a restart, and a Command Center opened from another
   view uses the same saved value.
5. The control uses the existing `SettingsSaveFeedbackService.saveGeneric` pattern,
   mirroring `onMaxResultsChange` in `web-search-config.component.ts`.
6. The setting's state lives in `AppStateManager` (`@ptah-extension/core`), because the
   `chat` library cannot depend on `command-center`.
7. Manual send stays immediate, unaffected by any of this.

## Fix

### Two independent, persisted hands-free settings (`app-state.service.ts`, core)
- `commandCenterEndpointMs` — the VAD endpoint. Internal only, no UI.
  `DEFAULT_COMMAND_ENDPOINT_MS = 1300`, `MIN_COMMAND_ENDPOINT_MS = 1000`,
  `MAX_COMMAND_ENDPOINT_MS = 2500` (its original range, restored; it is no longer
  user-facing).
- `commandCenterSendWaitMs` — the directly user-facing, directly-persisted total
  hands-free wait shown by the new control. `DEFAULT_COMMAND_SEND_WAIT_MS = 4000`,
  `MIN_COMMAND_SEND_WAIT_MS = 2000`, `MAX_COMMAND_SEND_WAIT_MS = 8000`. Getter, setter
  and localStorage reader mirror the endpoint's own, so persistence, clamping and
  per-profile storage behave the same way for both settings.

### Timing engine (`command-voice-loop.ts`)
- No longer imports anything from `@ptah-extension/core` except `ClaudeRpcService`, so
  the library-boundary rule (`chat` cannot depend on `command-center`, and the reverse
  direction must not grow a new core-settings coupling either) stays respected.
- `DEFAULT_CONTINUE_WINDOW_MS = 2700` is now only a local fallback constant, used until
  a live value arrives from the saved setting.
- New method `setContinueWindowMs(ms)` sets a live override. `scheduleAutoFinish`'s
  delay is `continueWindowMsOverride ?? options.continueWindowMs ?? DEFAULT_CONTINUE_WINDOW_MS`
  — the live saved value always wins once it arrives.
- `OPEN_CLAUSE_HOLD_MAX_MS` stays at 2500 ms, added only after the continue window has
  already elapsed (`autoFinishCheck` only starts counting the hold once the draft is
  first found to end in an open clause, which happens after the continue-window timer
  already fired). So an unfinished phrase's forced-send bound sits clearly after the
  normal send wait, never inside it, matching requirement 1.

### Live wiring (`command-center-page.component.ts`)
A constructor effect reads `commandCenterSendWaitMs()` and `commandCenterEndpointMs()`
together and calls `voice.setContinueWindowMs(Math.max(0, sendWaitMs - endpointMs))`
inside `untracked(...)`, next to the existing effect that follows the saved endpoint.
This derives the continue window from the two independent settings every time either
one changes, so:
- a saved send-wait value applies to the very next pause, with no restart, including
  while voice mode is already active (requirement 4);
- a Command Center opened from another view reads the same saved
  `AppStateManager` state and applies it the same way;
- the number the user sees and the number that actually governs the send are the same
  value (requirement 3) — the control no longer displays a derived sum of unrelated
  parts.

### Settings control (`voice-config.component.ts`)
The existing hands-free slider now binds directly to
`appState.commandCenterSendWaitMs()` / `setCommandCenterSendWaitMs()`. Label "Wait
before sending", hint "Ptah sends your message after this much silence.", range 2-8 s.
Saving goes through `feedback.saveGeneric({ label: 'wait before sending', write, undo })`
via a new `writeSendWaitMs(next, fallback)` helper, mirroring `writeMaxResults` in
`web-search-config.component.ts` exactly (requirement 5). A CSS fix
(`.hands-free-wait { width: 16rem; max-width: 100%; }`) addresses a badge-wrapping
defect found on the slider markup by an earlier visual review; the new control keeps
the same DOM structure, so the fix still applies.

### Arabic-aware open-clause detection (`open-clause.ts`)
Unchanged since the last independent review approved it. Added Arabic
joiners/conjunctions (both the hamza and hamza-less spellings of "that/if": "أن", "إن",
"ان"), the relative pronoun "اللي", the filler "يعني", the bare/dangling definite
article "ال", and detection of a word ending in one or more Arabic tatweel characters
(`\u0640`) as a cut-off/stretched word. Added Arabic comma `،` and semicolon `؛` as
holding separators, and the Arabic question mark `؟` as a closing mark that does not
hold. The last-word analysis runs before trusting a trailing full stop, so a
transcriber-appended period on an unfinished phrase still holds, bounded by the same
forced-send-after-max-hold path as any other open clause.

### Manual send
`finishDraft` -> `startFinish(false)` never goes through the continue window or the
open-clause hold, before or after this change. It stays immediate.

## Investigated and deferred (reported to the user, not implemented here)
A visible "about to send" indicator during the open-clause hold would need a new
signal threaded from `CommandVoiceLoop` (`holdStartedAt`/open-clause state) up through
`CommandCenterVoiceService` and the store to `command-orb-state.ts` and its template —
not a small change. Recommended as a follow-up task.

## Independent review
Two code-logic reviews ran on earlier states of this diff and both approved
`open-clause.ts`'s logic (no further changes expected there). The reviews that covered
the settings-control math are now moot, because the settings design changed to the
two-independent-settings architecture described above. A fresh code-logic review,
scoped to the full current diff, runs after this rewrite (see Verification). A fresh
Electron visual review, covering the reworked "Wait before sending" control in both
themes, also runs after this rewrite.

## Verification
- `npm run verify -- --related -p command-center,core,chat`: passed.
- `npm run verify -- -t lint,typecheck -p command-center,core,chat`: passed.
- `npm run verify -- -t typecheck-templates -p ptah-extension-webview`: passed
  (required because `voice-config.component.ts`'s inline template changed).
- Fresh independent code-logic review on the full current diff
  (`code-logic-review.md`): APPROVED, 0 blocking, 0 serious, 2 moderate. Both moderate
  findings are accepted without a code change: (1) `Math.max(0, sendWaitMs -
  endpointMs)` has no enforced floor, but `commandCenterEndpointMs` has no caller
  anywhere except `app-state.service.ts` itself, so the gap is unreachable with the
  surface this diff ships; adding a guard for an unreachable input is deferred rather
  than built speculatively. (2) The component spec does not exercise
  `writeSendWaitMs`'s failure/undo branch directly (it is proven at the
  `AppStateManager` level instead); the sibling `web-search-config.component.spec.ts`
  that this control mirrors follows the same convention, so this is consistent with
  the existing pattern, not a gap introduced here.
- Fresh Electron visual check (both themes, two widths, isolated HOME/userDataDir/db):
  no new defects. The badge-wrapping fix holds at the 8 s maximum in both themes and
  both widths; label and hint text are correct; spacing/alignment matches the sibling
  "Max results" control; the save-feedback toast with Undo fires as expected.
  Screenshots under `.ptah/specs/TASK_2026_2578_bb3c/screenshots/` (git-ignored).
- Not verified: real-microphone feel. Automated tests cannot prove that real speech
  feels right. The user should try hands-free dictation with a real microphone,
  including: a natural thinking pause in Arabic, English and mixed speech; a resumed
  thought; a manual send (should still feel instant); the real cutoff phrase
  ("أنا شايف إن الـ") followed by more speech; a long pause to confirm the forced send
  still fires; and the new "Wait before sending" slider in Settings > Search & Voice >
  Voice, including a saved value applying immediately to the next pause.

## CodeRabbit review findings addressed (PR #1972, first head)

CodeRabbit found 4 Minor findings on the first pushed head; all 4 were verified against
the current code (not taken on faith) and fixed:
- The live-follow effect lived in `CommandCenterPageComponent`, which is destroyed and
  re-created on every navigation (no `RouteReuseStrategy`; confirmed in
  `apps/ptah-extension-webview/src/app/app.routes.ts`). Since `CommandCenterVoiceService`
  is root-scoped and hands-free voice can stay active while the page is not open (its
  `pageOpen`/`active` split exists for exactly that reason), a setting saved while the
  user was on another surface would not reach `CommandVoiceLoop` until the Command
  Center page was re-opened — breaking requirement 4 ("including while voice mode is
  active"). Moved the merged endpoint+send-wait effect into
  `CommandCenterVoiceService`'s constructor (it already depends on `@ptah-extension/core`
  for `ClaudeRpcService`), so it now survives navigation. Removed the two page-level
  effects entirely.
- The same move fixed a second, confirmed-reachable bug: `commandCenterEndpointMs` is
  read straight from `localStorage` with its own clamp (1000-2500 ms) independent of the
  new setting, so a value saved through the endpoint's old, pre-this-task UI (the
  original "evidence" in this task's own starting point already documented a 1000-2500
  user-facing range) persists unchanged. A user with an old saved endpoint of 2500 ms
  who then picks the new 2000 ms minimum would get a real total of 2500 ms while the
  control showed "2 s" — the exact "old saved endpoint value must not make the shown
  number wrong" case the user's own latest requirements named. Fixed by capping the
  applied endpoint at the selected send wait (`Math.min(rawEndpointMs, sendWaitMs)`)
  before deriving the continue window, so the real total can never exceed the shown
  value for any combination of the two settings' ranges.
- `open-clause.ts`: Arabic diacritics (combining marks, e.g. the fatha in "مَعَ") were
  replaced with spaces by the existing normalization, splitting a vowelled strong word
  into separate letters that no longer matched `OPEN_WORDS`. Fixed by stripping
  combining marks (`\p{Mn}`) without inserting a space, so a vowelled and unvowelled
  spelling of the same word tokenize identically.
- `open-clause.ts`: `WEAK_OPEN_WORDS` (e.g. "that") was checked before the trailing
  full-stop check, so a complete sentence like "I can do that." (4+ words) incorrectly
  held for the extra 2500 ms hold — the "complete sentence must not become annoyingly
  slow" requirement, broken. Reordered so a trailing full stop is honored before the
  weak-word check; the strong-word check (`OPEN_WORDS`/tatweel) still runs first and
  still overrides a trailing full stop, since that is the deliberate "joiner plus a
  stray full stop" behavior requirement 4 (original framing) asked for.

Added regression tests for all four: `command-center-voice.service.spec.ts` (effect
applies and caps the endpoint, survives page destruction),
`open-clause.spec.ts` (a vowelled strong word holds; a complete sentence ending in a
weak word does not).
