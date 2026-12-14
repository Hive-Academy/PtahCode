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
- **End voice could discard unsent text while finish waited for transcription, restore a draft
  whose send was already accepted, or drop a draft whose pending send later failed** (PtahCode
  review and CodeRabbit, `command-center-page.controller.ts:162`/`168`/`170`, four Major/Minor
  findings across three CI rounds on the same root cause): three successive attempts each fixed
  one symptom by reintroducing another, because each one decided restore-vs-clear from
  `store.micState() === 'sending'`. That mic state is set well before `runFinish` ever calls
  `submitDraft`, so it cannot tell "never submitted" from "submitted and still pending" from
  "submitted and already settled". Gating the snapshot on it either discarded a draft that a
  finish never actually sent, or (once gated on whether a send was merely in flight) left a
  failed send with nothing to restore, because exiting during that failure cleared the draft
  before the failure was known locally. The fix decides from the real outcome of `submitDraft`
  instead: `CommandVoiceLoop.sendSettled()` returns the existing `SubmitWindow`'s `settled()`
  promise, which resolves once any `submitDraft` call that is actually running has settled —
  immediately if none is running. `CommandCenterPageController.endVoice()` now awaits
  `voice.sendSettled()` before reading the draft at all, so by the time it snapshots, a send that
  succeeded has already cleared the draft (nothing to restore, no duplicate offer) and a send
  that failed has already kept it (restored normally, same as a draft that was never submitted).
  Regression: `command-voice-loop.spec.ts` ("sendSettled only resolves once submitDraft is
  actually called and settles, not from mic state alone") and
  `command-center-page.controller.spec.ts` ("restores a typed draft even when the mic already
  shows \"sending\"", "never restores a draft whose send is already in flight and later
  succeeds, even though the mic state alone cannot tell", "restores a typed draft after ending
  voice when the pending send ends up failing").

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

## F6: End voice can restore a stale snapshot over a composer the user deliberately emptied during teardown (CodeRabbit review, Minor, deferred)
- Problem: `endVoice()`'s post-restore guard only checks whether the composer is currently empty,
  not whether that emptiness is `exit()`'s own reset or a later, deliberate user edit. If the user
  types something new and then clears it again while `service.endVoice()` is still pending (device
  shutdown can outlast the draft reset), the composer is empty for a reason that has nothing to do
  with the snapshot, and the restore still fires.
- Impact: low and narrow — needs the user to type and then clear text again inside the same
  teardown window that the "never overwrites text typed while voice is tearing down" fix already
  covers for the non-empty case; the result is an unwanted resurrection of stale text, not data
  loss.
- Not fixed here: a correct fix needs to check the draft's revision/session identity, not only its
  current text, so a later user-authored empty state is distinguished from `exit()`'s own reset —
  a bigger change to what the draft snapshot carries than this round's fix. Recorded rather than
  risked here.

## F7: an unclosed quoted fence stays "open" past its own blockquote, misclassifying a later directive (CodeRabbit review, Minor, deferred)
- Problem: `fenceSpans` does not track a blockquote's own lifetime separately from the fence it
  opened. An unclosed fence inside a blockquote (`> ~~~` with no matching `> ~~~` closer) should
  end at the blockquote's own boundary per CommonMark, but the scanner instead searches for a
  closer (or reaches the end of the text) without regard to whether the blockquote itself already
  ended on an earlier, unquoted blank line.
- Verified: for `'~~~\n<!-- spoken: Example. -->\n~~~\n\n> ~~~\n> no directive\n\n<!-- spoken:
  Actual. -->'`, the scanner classifies `Actual.` as fenced (its opener falls inside the
  unclosed quoted fence's over-wide span), so speech returns `Example.` instead.
- Impact: low — needs an unclosed fence specifically inside a blockquote, followed by a real
  spoken directive after the blockquote ends; most replies either close a fence they open or
  do not nest one inside a blockquote at all.
- Not fixed here: the correct fix tracks each open fence's containing blockquote and ends its
  span at that blockquote's own boundary rather than only at a real closer or end of text — a
  change to the state `fenceSpans` carries while scanning, in the same family as F3 and F4's
  deferred container-tracking work. Recorded rather than risked here.

## F8: End voice keeps the hands-free microphone capturing while it waits for a pending send to settle (PtahCode review, Major x2, deferred)
- Problem: `CommandCenterPageController.endVoice()` now awaits `voice.sendSettled()` before
  calling `service.endVoice()`, so that it can read the draft's real post-send state (PR #1826).
  Previously, `service.endVoice()` ran immediately and `CommandVoiceLoop.exit()` released the
  capture device unconditionally, regardless of mic mode or any pending send. Delaying that call
  until the send settles means hands-free capture — which already keeps listening while a send is
  in flight, parking clips for the next draft — now also keeps listening for that entire wait
  after the user clicks "End voice", instead of stopping immediately.
- Verified: traced `exit()` (`command-voice-loop.ts:1041-1062`) — `releaseDevice()` (line 1059)
  only runs once `exit()` itself runs, and `endVoice()` (`command-center-page.controller.ts:172`)
  now holds off calling `service.endVoice()` (and therefore `exit()`) until
  `submitWindow.settled()` resolves. In `tap`/PTT modes the device is already released by
  `runFinish` itself before the send starts (`releaseDevice()` at `command-voice-loop.ts:872`
  runs for `mode !== 'hands-free'`), so this only affects hands-free sessions.
- Impact: moderate but narrow — needs a hands-free session with a slow or stalled send in flight
  at the moment "End voice" is clicked; the practical effect is a few extra seconds (at most
  one backend round trip) of ambient audio capture that the user believed had already stopped,
  not an unbounded or permanent leak.
- Not fixed here: per this PR's rule (only a new verified Critical, or a Major where a typed
  draft is lost or text is sent twice, is fixed; anything else is deferred), this is neither — no
  draft is lost and nothing is sent twice. A correct fix needs device release to happen
  immediately in `endVoice()`, independent of and before waiting on `sendSettled()`, which the
  reviewers' own suggested design already sketches (stop capture first, decide draft
  restore-vs-clear from the settled outcome after). Recorded rather than risked in this round.

## F9: F8's impact description omits that a clip parked before "End voice" can still reach transcription (PtahCode review, Minor, deferred)
- Problem: F8's "Impact" paragraph above describes only the extra wait as extended hands-free
  microphone capture. It does not say that a clip already parked by `onClip()`
  (`command-voice-loop.ts:689`) before the user clicked "End voice" is still forwarded to the
  `voice:transcribe` RPC (`command-voice-loop.ts:694,709`; `voice-rpc.handlers.ts:881`) once the
  pending send settles and the parked clips are flushed (`command-voice-loop.ts:840`), before
  `submitWindow`'s release (`submit-window.ts:40`) and the shutdown continuation run.
- Impact: documentation accuracy only, on an already-deferred finding. The behavior itself is
  F8's own deferred behavior (extended capture window), not a new or different defect; this
  finding only asks for a fuller description of what happens inside that window.
- Not fixed here: per this PR's rule (fix only a new verified Critical, or a Major where a typed
  draft is lost or text is sent twice), this is a Minor wording gap in a deferred follow-up entry,
  not a code defect. Recorded rather than editing F8's wording under review pressure; a future fix
  for F8 should also confirm whether post-"End voice" clips should reach transcription at all.
