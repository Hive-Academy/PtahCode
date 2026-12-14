# Follow-ups

## F1: unterminated `<!-- spoken` comment swallows a later unrelated `-->` (pre-existing, not fences)
- Problem: `SPOKEN_COMMENT`/`spokenBlock` match lazily from `<!--` to the nearest `-->`. If a
  `<!-- spoken` comment is never closed before a later, unrelated `-->` appears anywhere in the
  text (another comment's close, or any other `-->`), the match spans across everything in
  between and captures the wrong, merged text.
- Verified: reproduces on `main` (commit `a02f9f6d8c`) with zero fence characters involved —
  `SPOKEN_COMMENT.exec('<!-- spoken: decoy\nKeep this paragraph.\n<!-- spoken: real -->')[1]`
  already returns `"decoy\nKeep this paragraph.\n<!-- spoken: real "` today. The independent
  codex review (`.ptah/specs/TASK_2026_2471_bf3a/codex-review.md`, finding 2) reproduced the same
  symptom through an unterminated fenced example, but the root cause is the comment-matching
  regex, not fence detection — this task's fence fix does not change this behavior either way.
- Impact: low to moderate. Requires an author to leave a `<!-- spoken` comment unclosed, which is
  already malformed input; the existing suite documents the simpler case (an unclosed comment
  with no later `-->` at all) as intentionally yielding nothing.
- Not fixed here: out of scope for "spoken marker inside a fence"; fixing it needs a real
  comment-boundary scan (track `-->` ownership, not a single lazy regex), a larger change than
  this task's fence-awareness fix.
- Update (second PtahCode review round): the automated review raised this again as two separate
  findings (`strip-spoken-block.ts:14`/`:28`, `markdown-fence.ts:29`): a merged match whose start
  sits inside a fence but whose end reaches past the fence's close was previously classified as
  "fenced" by its start offset alone, which (a) let a decoy's merge win over a real directive in
  `toSpokenText`, and (b) — the part that was genuinely new and now fixed — let
  `stripSpokenBlock` leave that merged span untouched when another unfenced match existed
  elsewhere, leaking the real metadata segment at its tail into display and, through
  `stream-coalescer.ts`/`outbound-delivery.service.ts`, into outbound external-chat messages.
  `isInsideFence` now takes the match's full `[start, end)` range and only calls it fenced when
  the whole range is contained in one fence, so a boundary-crossing merge is always treated as
  unfenced (stripped / usable), matching `main`'s safe-but-blunt pre-fence behavior for this
  malformed-input case instead of leaking. The underlying garbled-text selection for case (a)
  remains this same pre-existing, out-of-scope defect — fixing the regex to stop merging two
  logically separate comments is still future work.

## F2: fence spans are rescanned per candidate instead of once per text (Moderate, performance)
- Problem: `isInsideFence` re-walks the whole text line by line on every call, and both
  `stripSpokenBlock` and `firstSpokenComment` call it once or twice per `<!-- spoken` match. A
  reply with many repeated syntax examples re-does the full scan for each one.
- Impact: low in practice (reply length and match count are both bounded by normal chat
  messages); flagged by the automated PtahCode review as a potential synchronous-processing
  delay on pathological input, not a correctness or data defect.
- Not fixed here: would need `fenceSpans(text)` computed once per `stripSpokenBlock`/
  `firstSpokenComment` call and passed down, a larger refactor than this task's correctness
  fixes; no measured slowdown on realistic input, so recorded rather than fixed now.
