# Plan: voice answer first (opening block, then work, then closing block)

## Findings (main @ cb37d78)
- Prompts: CHAT_SPOKEN_FORMAT (chat/.../voice-narration.service.ts) and COMMAND_CENTER_SPOKEN_FORMAT
  (chat-state/.../command-center-persona.ts) ask for ONE block, "outcome first".
- live-voice `VoiceSessionLoop.onTurnBoundary(text, token, speak)` speaks only at the turn end;
  `toSpokenText` takes only the FIRST complete unfenced directive.
- Chat arms a turn only when the reply is complete (`ChatVoiceSession.armFinishedTurn` ->
  `armTypedTurn(backend)` -> `onTurnBoundary`). So in chat there is no awaited turn while streaming.
- Command Center arms at send (user origin): an awaited turn with a token exists while streaming.
  Backend-started turns are armed retroactively at the terminal pulse (no token while streaming).
- `stripSpokenBlock` (shared) already strips EVERY directive; copy/recap/memory/gateway/history call it.
  Only `toSpokenText`/`replyExcerpt` read the first block only.
- Live stream: `tab.streamingState` (flat events). Root text per block = `text_delta` events of
  `currentMessageId` (no parentToolUseId), first root `tool_start` marks the start of the work.

## Design
1. Prompt: if the reply needs tools, write a short opening block (1-2 sentences: what was understood,
   what happens now) BEFORE the first tool call, then work, then close with a block with the result.
   No tools: one block with the answer. Same safety rules. Old instruction strings stay in a legacy
   list so `withoutNarration` still removes them.
2. `spoken-text.ts`: new `spokenBlocks(text): string[]` = every complete unfenced directive, each through
   the same removeNonProse+sanitize path (all-fenced text keeps the old "first fenced" fallback).
   `toSpokenText` unchanged for callers that want one block (first block).
3. New `state/live-opening.ts` (live-voice): pure `liveOpenings(streamingState)` returns
   `{messageId, blocks[]}` = complete UNFENCED blocks of the root text written BEFORE the first root
   tool_start of the current message. The opening is therefore spoken only when the work has started:
   a reply without tools is unchanged (spoken at the turn end); an unclosed block never counts.
   `OpeningLedger`: per tab, the block texts already spoken for the reply being streamed (reset when a
   new message id streams; cleared at consumption/abandon). Root-level in each service, so a new
   session on the same tab, a tab change or a restored transcript never repeats a block.
4. Loop API (additive):
   - `speakOpening(text, turnToken?)`: Chat passes no token (no awaited turn), CC passes the awaited token.
     Needs `active`, not muted. With a token: must equal the awaited token and the group must still be
     the live reply group (`replyGroupForTurn`), else dropped. Speaks under `{key:'reply', epoch,
     attempt: fresh}`; so a new user send (epoch bump), Stop (`silenceSpeech`), skip and mute treat it
     like any reply. Never touches `awaitingBoundary`/token/queue/mic: the turn is NOT finished.
     Returns `'spoken' | 'dropped'`.
   - `onTurnBoundary(text, token, speak, alreadySpoken = [])`: `blocks = spokenBlocks(text)`; drop the
     leading blocks equal (in order) to `alreadySpoken`; speak the rest joined. If blocks exist and
     nothing remains: speak nothing (no fallback sentence). If no block at all: present behaviour.
5. Chat registry: effect on streaming tab state -> `liveOpenings` -> unspoken blocks -> `speakOpening`
   (skip when stopped, no synthesis, backend-started? chat has no user/backend split: only for a tab
   whose voice session is active and that streams). Ledger passed to `onTurnBoundary` at `speak`
   and `speakWaitingTurn`; cleared after.
   CC service: same effect for the marked tab, token = first armed turn of that tab (user-origin arm
   only; a retroactive backend arm has no token while streaming -> no opening).
6. `speaksReplies` false / muted: the opening is dropped but recorded (never spoken late).

## Tests
spoken-text blocks; live-opening scan (unclosed, fenced decoy, subagent text, no tool); loop
speakOpening (turn not finished, closing still spoken once, no repeat, superseded epoch, stop, mute,
abandon); chat registry (stream opening, restored transcript, new session on same tab, stop, failed);
CC service (token path, backend turn none); withoutNarration legacy; prompt specs; strip-spoken-block
multi-block checks in each hiding place.

## Decisions that can be undone
- V1: one block + tools: that block is spoken as the opening (early), not repeated at the end.
- V2: the opening is spoken when it is complete AND the first tool call started after it.
- V3: with no early speech and several blocks, only the last block (the result) is spoken at the turn end.
- V4: an opening that cannot be heard (muted, no synthesis, stopped, voice began mid-turn) is dropped, never spoken late.

## Review (Claude subagent, not another vendor; the other-vendor lane was unavailable)
Findings fixed: Stop silences a playing opening in chat; complete/history text replaces streamed
deltas; openings written before a session or arm are skipped; ledger settles, is cleared on tab
close and caches its blocks (no rescans); Command Center skips work already running at arm time;
a failed opening is not retryable after its turn ended; stopped turns record dropped openings.
No renderer template, style or component changed: no Electron visual check needed.

## Follow-ups (bot round 4, not fixed in this pull request)
- Background workspace: the chat opening effect does not track `backgroundTabsRevision`, and a
  background stream mutates its state in place, so an opening is not spoken early while voice
  stays on a tab of another workspace. The closing block is still spoken at the turn end. Fix
  needs a shallow state copy in the streaming handler's background route (shared streaming core).
- A spoken marker quoted in inline code, a blockquote or prose later in a reply can win as the
  last block when no opening was heard. A fix needs one shared rule for what counts as an
  authored block in `spokenBlocks`, `liveOpenings` and `replyExcerpt`.
