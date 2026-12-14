# Follow-ups

## F1: make the spoken-block grammar fence-aware (Moderate, from review round 1)
- Problem: `stripSpokenBlock` (libs/shared/src/lib/utils/strip-spoken-block.ts) and `SPOKEN_COMMENT`
  (libs/frontend/command-center/src/lib/voice/spoken-text.ts) also match a `<!-- spoken ... -->` that sits
  inside a fenced code block of a written reply. It is removed from copy, recap, memory, gateway mirrors,
  remote transcript and summaries, and it can be the block that voice speaks when no earlier block exists.
- Impact: low. Display copies only; stored nodes and the SDK event payload are unchanged.
- Proposed fix: match `<!-- spoken` only outside fenced code in both grammars, with tests for both.
- Not in PR #1777 on purpose (review round 1 decision 5).
