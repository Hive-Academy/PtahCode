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
