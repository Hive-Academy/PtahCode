# Follow-ups

## F1: unterminated `<!-- spoken` comment swallows a later unrelated `-->` (pre-existing, not fences)
- Problem: `SPOKEN_COMMENT`/`spokenBlock` match lazily from `<!--` to the nearest `-->`. If a
  `<!-- spoken` comment is never closed before a later, unrelated `-->` appears anywhere in the
  text (another comment's close, or any other `-->`), the match spans across everything in
  between and captures the wrong, merged text.
- Verified: reproduces on `main` (commit `a02f9f6d8c`) with zero fence characters involved —
  `SPOKEN_COMMENT.exec('<!-- spoken: decoy\nKeep this paragraph.\n<!-- spoken: real -->')[1]`
  already returns `"decoy\nKeep this paragraph.\n<!-- spoken: real "` today. This is two sibling
  directives with no fence between them: `scanSpokenDirectives` (see below) only bounds an
  opener that starts *inside a fence*; an opener outside every fence still matches to the
  nearest `-->` it can find, exactly like the pre-existing regex, so this case is unaffected by
  this task's fence fix either way.
- Impact: low to moderate. Requires an author to leave a `<!-- spoken` comment unclosed, which is
  already malformed input; the existing suite documents the simpler case (an unclosed comment
  with no later `-->` at all) as intentionally yielding nothing.
- Not fixed here: out of scope for "spoken marker inside a fence"; fixing it needs a real
  comment-boundary scan for *every* opener, not just fenced ones (track `-->` ownership instead
  of one lazy regex per directive), a larger change than this task's fence-awareness fix.

## Resolved during review (not follow-ups, kept here for traceability)
- **Fenced opener consuming a separate directive's closing delimiter** (PtahCode review
  findings on `strip-spoken-block.ts`/`spoken-text.ts`/`markdown-fence.ts`, and the related
  CodeRabbit finding on blockquoted fences): the original point-based `isInsideFence` check, and
  later a region-splitting attempt, both either let a fenced decoy's merged match win over a
  real directive, or (the region split) broke a single authored directive that legitimately
  *contains* a nested fence as part of its own quoted content. The final fix replaces matching
  with `scanSpokenDirectives` (`libs/shared/src/lib/utils/spoken-directive-scanner.ts`): an
  opener that starts inside a fence is always bounded to that fence's own end, so it can never
  reach out and steal a closer that belongs to a separate, later directive; an opener outside
  every fence is left to match normally, including through a fence nested inside its own
  content. This fixes, together, the "literal comment opener inside fenced code consumes the
  real directive", "quoted code can override the spoken reply and reach cloud TTS", and
  "unfinished fenced comment causes unfenced voice metadata to reach external chat" findings,
  and the CodeRabbit "leading tab" and blockquote-fence findings (fixed directly in
  `markdown-fence.ts`'s `CONTAINER_PREFIX`/`FENCE_LINE`). Regression specs:
  `spoken-directive-scanner.spec.ts`, and the new cases in `strip-spoken-block.spec.ts`,
  `spoken-text.spec.ts` and `markdown-fence.spec.ts`.
  - Follow-up round: an independent codex review of this fix caught that the fence-bounded
    branch of `scanSpokenDirectives` produced a match even when the fenced opener had no real
    `-->` *anywhere* in the text, not just within its own fence. `firstSpokenComment` then used
    that literal, never-closed example as its TTS fallback whenever it was the only candidate —
    reopening the exact "quoted code reaches cloud TTS" risk this round was fixing, just via an
    incomplete example instead of a blockquote. Fixed by adding a `complete` flag to each match
    (true only when a real `-->` was found) and having `firstSpokenComment` skip incomplete
    matches entirely, fenced or not; `stripSpokenBlock` is unaffected (display stripping already
    treated a bounded fenced match as literal code to keep, which is still correct). Regression:
    `spoken-directive-scanner.spec.ts` and `spoken-text.spec.ts`.
- **Fence ranges rescanned per candidate marker** (PtahCode review, `markdown-fence.ts:43`):
  `scanSpokenDirectives` now computes `fenceSpans(text)` exactly once per call and reuses it for
  every opener found in that text, instead of re-walking the whole text line by line per
  candidate. Each of `stripSpokenBlock` and `firstSpokenComment` calls it once per reply, so a
  long reply with many repeated syntax examples no longer re-does the full line-by-line scan per
  example. This substantially reduces but does not fully eliminate the complexity: the codex
  round-2 review noted the per-opener `spans.find(...)` lookup is still a linear scan, and the
  `text.indexOf('-->', ...)` closer search can still re-scan a long suffix per opener, so a
  pathological reply with many short, back-to-back fences remains worst-case quadratic. No
  timing benchmark was run; real chat replies have a small, bounded number of fences. Left as-is
  rather than adding a forward span cursor and a cached next-closer index, which would add
  complexity for a case with no observed real-world cost.
- **"End voice" erased the unsent typed draft** (PtahCode review,
  `command-dock.component.ts:157`): `CommandCenterPageController.endVoice()` now snapshots the
  composer draft before calling `service.endVoice()` and restores it afterward when non-empty.
- **Stale send error and undo toast survived End voice** (CodeRabbit review,
  `command-center-page.controller.ts:158`, related to the draft fix above):
  `CommandVoiceLoop.exit()` now clears `store.sendError` and a pending `'undo'`-action toast as
  part of ending the session, so neither a dead "Retry send" state nor a non-functional "Undo"
  button survives. A toast with any other action, or a later shutdown-error toast set after
  `exit()` settles, is left untouched.
- **End voice overwrote newer edits made during microphone shutdown** (PtahCode review,
  `command-center-page.controller.ts:162`): the draft-restore fix above snapshotted the composer
  text before calling `service.endVoice()` and blindly restored it afterward, with no check of
  what happened to the draft during that async teardown. `CommandCenterPageController.endVoice()`
  now only restores the snapshot if the composer is still empty by the time
  `service.endVoice()` resolves, so text typed during teardown is never silently overwritten by
  the older snapshot. Regression: `command-center-page.controller.spec.ts` ("never overwrites
  text typed while voice is tearing down").
- **End voice could either discard unsent text while finish waited for transcription, or restore
  a draft whose send was already accepted** (PtahCode review, `command-center-page.controller.ts:
  162`/`168`, three Major findings across two CI rounds on the same root cause): two earlier
  attempts each fixed one symptom by reintroducing the other. Gating the snapshot on
  `store.micState() === 'sending'` stopped a restored draft from being offered for a duplicate
  send, but `CommandVoiceLoop`'s `runFinish` sets that mic state before it awaits the trailing
  clip and transcription, well before it ever calls `submitDraft`; when `exit()` moved the draft
  generation on first, the pending finish aborted without ever submitting, and the controller had
  already thrown the only copy of the typed text away for nothing. Reverting to an unconditional
  snapshot fixed that loss but reopened the duplicate-offer risk. The correct signal is not mic
  state but whether `submitDraft` has actually been called: `CommandVoiceLoop` now exposes
  `sendInFlight`, backed by the existing `SubmitWindow` that `runFinish` already opens
  immediately before calling `submitDraft` and closes once that call settles.
  `CommandCenterPageController.endVoice()` skips the snapshot only when `voice.sendInFlight` is
  true, so a finish that is merely waiting on a trailing clip is still snapshotted and restored,
  while a finish that has committed to `submitDraft` is not. Regression:
  `command-voice-loop.spec.ts` ("sendInFlight is true only once submitDraft is actually called,
  not from mic state alone") and `command-center-page.controller.spec.ts` ("restores a typed
  draft even when the mic already shows \"sending\"", "never restores a draft whose send is
  already in flight, even though the mic state alone cannot tell").

## F2: stripping a sole, incomplete fenced example can remove its own closing fence marker (codex review, Minor, deferred)
- Problem: a bounded (incomplete, no real `-->` anywhere) fenced match's `end` is the fence's own
  end offset from `fenceSpans`, which includes the closing marker's line. When this match is the
  *only* `<!-- spoken` candidate in the text, `stripSpokenBlock` strips it unconditionally
  (`hasUnfenced` is false, so every match is stripped regardless of `fenced`), removing the
  closing fence marker along with the literal comment text.
- Verified: for `'~~~\n<!-- spoken: example\n~~~\nAfter.'`, the result is `'~~~\n\nAfter.'` — the
  opening `~~~` survives but its closer does not, so "After." renders as if still inside the code
  block.
- Impact: low and narrow — needs a fenced `<!-- spoken`-looking example with *no* real closer
  anywhere and *no other* spoken directive at all in the same reply; any second directive
  (fenced or not) changes `hasUnfenced`/keeps the fenced match instead of stripping it.
- Not fixed here: a correct fix needs the scanner to report the closing fence line's own start
  separately from the span's end, so stripping can stop before it while still recognizing the
  match as fenced for classification — a change to what `scanSpokenDirectives`'s `end` field
  means, not a same-file tweak. Recorded rather than risked in this round.

## F3: fences cannot be recognized inside a list item (CodeRabbit review, deferred)
- Problem: `CONTAINER_PREFIX` tracks blockquote (`>`) container prefixes but not list-item
  container prefixes (`- `, `1. `, …). A fence inside a list item is invisible to the scanner,
  the same way a blockquoted fence was before this task's blockquote fix.
- Impact: low in practice — voice replies rarely nest a fenced code example inside a list item
  rather than a top-level fence or a blockquote — and CodeRabbit itself labeled this a "Heavy
  lift": it needs general nested-container tracking (list markers of varying width, nested
  blockquote-inside-list and list-inside-blockquote combinations), not a small regex tweak.
- Not fixed here: recorded as a named follow-up rather than fixed in this round, consistent with
  the blockquote fix already landed; a future task can extend `CONTAINER_PREFIX` to list markers
  using the same closing-prefix-must-match rule already used for blockquotes.

## F4: a closing fence with a different (but equivalent) quote-prefix spacing does not close (PtahCode review, Minor, deferred)
- Problem: `fenceSpans` compares an opener's and a closer's blockquote prefix by exact string
  equality (`prefix === open.prefix`). `CONTAINER_PREFIX`'s optional trailing space after `>` is
  part of the captured string, so `"> "` (with the optional space) and `">"` (without it) are
  CommonMark-equivalent nesting depths but compare as different strings — a closer at the same
  blockquote depth with different trailing whitespace never closes the fence its opener started.
- Impact: low — requires a blockquoted fence whose opening and closing marker lines differ only
  in that one optional space, a stylistic inconsistency an author is unlikely to introduce
  deliberately, but possible from hand-edited or copy-pasted Markdown.
- Not fixed here: the correct fix compares nesting depth (count of `>` markers) rather than the
  exact prefix string, which needs `fenceSpans` to track a depth number alongside (or instead of)
  the literal prefix — a small but real change to its matching rule, deferred alongside F3 rather
  than risked in this round.


## F5: End voice restores a settled microphone transcript as plain typed text, losing its voice provenance (PtahCode review, Minor, deferred)
- Problem: the draft-restore fix (F1 above) snapshots the composer's full visible text, which
  includes settled microphone-clip segments, not just manually-typed text, and restores it
  through `editDraft`, which re-inserts it as a single plain `'text'`-source segment.
- Impact: low — the user's words are not lost, only the metadata that some of them came from a
  voice transcription; a draft that started as spoken input looks identical to one typed by hand
  after End voice.
- Not fixed here: distinguishing segment provenance across `exit()`'s reset would need the
  snapshot/restore path to carry `NarrationDraftSnapshot`'s full segment list instead of its
  flattened `text`, a larger change than this round's fix; recorded rather than attempted here.
