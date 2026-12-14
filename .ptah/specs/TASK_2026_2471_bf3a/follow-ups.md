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
- **Fence ranges rescanned per candidate marker** (PtahCode review, `markdown-fence.ts:43`):
  `scanSpokenDirectives` now computes `fenceSpans(text)` exactly once per call and reuses it for
  every opener found in that text, instead of re-walking the whole text per candidate. Each of
  `stripSpokenBlock` and `firstSpokenComment` calls it once per reply, so a long reply with many
  repeated syntax examples no longer re-does the full fence scan per example.
- **"End voice" erased the unsent typed draft** (PtahCode review,
  `command-dock.component.ts:157`): `CommandCenterPageController.endVoice()` now snapshots the
  composer draft before calling `service.endVoice()` and restores it afterward when non-empty.
- **Stale send error and undo toast survived End voice** (CodeRabbit review,
  `command-center-page.controller.ts:158`, related to the draft fix above):
  `CommandVoiceLoop.exit()` now clears `store.sendError` and a pending `'undo'`-action toast as
  part of ending the session, so neither a dead "Retry send" state nor a non-functional "Undo"
  button survives. A toast with any other action, or a later shutdown-error toast set after
  `exit()` settles, is left untouched.

## F2: fences cannot be recognized inside a list item (CodeRabbit review, deferred)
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
