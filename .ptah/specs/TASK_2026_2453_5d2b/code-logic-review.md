# Code logic review

Review family: grok

Verdict: REVISE

No Blocking findings. Three Serious findings. The closed-comment path, the tab and session guards, aborted and failed turns, and the empty-audio failure path behave as intended.

## Findings

1. Serious — `libs/frontend/command-center/src/lib/voice/spoken-text.ts:168` and `libs/frontend/command-center/src/lib/voice/spoken-text.spec.ts:79`

An unclosed multiline `<!-- spoken` is hidden by `stripSpokenBlock` (`libs/shared/src/lib/utils/strip-spoken-block.ts:1` consumes through `-->` or end of string) and spoken by `toSpokenText`. `removeNonProse` tries `<!--[\s\S]*?-->`, then `<!--\s*spoken\b[^\n]*`, then `<!--[\s\S]*$`. On `<!-- spoken: unfinished\n\nWritten src/app.ts`, the second alternative matches only the first line, so the rest stays. `SPOKEN_COMMENT` (`spoken-text.ts:3`) requires `-->`, the match fails, and the fallback speaks `Written src/app.ts`. Copy, recap, memory, and the streaming tail hide that same tail. The spec locks this in: the row at `spoken-text.spec.ts:79` expects `'Written.'`.

Fix: drop the `[^\n]*` alternative and strip an unclosed `<!--` through end of string, the same span as `stripSpokenBlock`. Expect `''` for that spec row. A probe of the two patterns on that input returned `'|\nSecond line has src/app.ts and more.'` from `removeNonProse` and `'|'` from `stripSpokenBlock`.

2. Serious — `libs/frontend/command-center/src/lib/voice/spoken-text.ts:181`

`LOCATION` treats any slash token as a path. The replacement keeps trailing punctuation and deletes the rest. Probed results: `and/or` becomes empty, `Read/write` becomes empty, and `نعم/لا` keeps `نعم` and drops `/لا`. `sanitize` runs on the authored spoken block (`spoken-text.ts:236`), so a normal manager sentence loses those words before it is queued. URLs and quoted paths are already covered by the `://`, `www.`, and `QUOTED_PATH` alternatives.

Fix: require a path shape before a slash matches — a scheme, a second slash, a `..` segment, or a drive prefix. Do not match one slash between words.

3. Serious — `libs/frontend/command-center/src/lib/components/command-center-page.controller.ts:570`

When synthesis is off, the stage caption and its live region call `replyExcerpt` on `pulse.lastAssistantMessage` only. That field is the stop-hook recap: `stripSpokenBlock` has already removed the spoken block, then `slice(0, 280)` (`TURN_RECAP_MAX_CHARS` in `libs/shared/src/lib/types/execution/stream-background.ts:337`, applied in `libs/backend/agent-sdk/src/lib/helpers/stop-hook-handler.ts:100`). The pulse's `finalAssistantMessageId` is ignored. Speech for the same success pulse uses `commandCenterSpokenSource` (`command-center-page.controller.ts:322`) and reads the authored block. A written sentence longer than 280 characters has no sentence end left in the recap, so `replyExcerpt` (`spoken-text.ts:263`) cuts it again at 159 characters and adds an ellipsis.

Fix: caption `replyExcerpt(commandCenterSpokenSource(pulse, tab))`, looking the tab up the same way the speech effect does. The 280-character recap stays the fallback only when that resolve fails.

4. Moderate — `libs/frontend/command-center/src/lib/voice/spoken-text.ts:199`

`\b[\da-f]{7,40}\b` is case-insensitive and does not require a digit. Probed deletions from ordinary prose: `defaced`, `acceded`, `effaced`, `1000000`, and `20261212`. The spoken-block tests only pass tokens that already look like hashes (`spoken-text.spec.ts:130`).

Fix: require at least one digit, `(?=[\da-f]*\d)[\da-f]{7,40}`, so letter-only words survive. `d34db33` and the 32-hex sample in the spec still match. Keep a separate, longer bound if all-letter hashes such as `deadbeef` must still drop.

5. Moderate — `libs/shared/src/lib/utils/strip-spoken-block.ts:1`

The stripper is not fence-aware. A fenced `<!-- spoken: example -->` in the written reply is removed from copy (`libs/frontend/chat-ui/src/lib/atoms/message-text.ts:17`), the stop recap (`stop-hook-handler.ts:100`), memory (`libs/backend/memory-curator/src/lib/triggers/memory-trigger.service.ts:724`), the gateway body (`libs/backend/messaging-gateway/src/lib/stream-coalescer.ts:192`), the remote transcript (`libs/frontend/machines-ui/src/lib/utils/remote-transcript.ts:97`), and the summary title (`libs/frontend/chat/src/lib/utils/message-summary.utils.ts:88`). Stored node content and the SDK `emitTurnEnded` payload are not rewritten. `SPOKEN_COMMENT` has the same blind spot: the first such comment in a fence is what gets spoken when the reply has no earlier block.

Fix: match `<!-- spoken` only outside fenced code, in both grammars. User messages are already left alone (`message-text.ts:16`, and the remote transcript checks `role === 'assistant'`).

## Checked, not findings

- `finalizeCurrentMessage` returns `null` on every early exit, on an empty tree, and on abort or interrupt (`message-finalization.service.ts:183`, `:209`, `:264`, `:294`, `:346`, `:368`). A completed turn returns the last new assistant root that has a direct text block (`:370`). `TurnStateApplier` passes that id only when the turn is not aborted (`turn-state-applier.service.ts:157`). Failed, aborted, and interrupted pulses call `abandonTurn` and do not speak the reply (`command-center-page.controller.ts:323`).
- `commandCenterSpokenSource` requires the same tab and `claudeSessionId`, assistant role, and direct `text` children (`command-center-spoken-source.ts:13`). Other production `applyTurnState` callers go through the applier. Callers of `finalizeCurrentMessage` outside this diff ignore the new return value; abort callers already pass `isAborted`.
- Empty synthesis audio throws before a `Blob` or object URL is created (`command-voice-loop.ts:163`). The queue's existing failure path drops that sentence and plays the next one. `atob` failure uses the same path.
- A closed spoken comment is the same span in both grammars. An unclosed comment in the streaming tail is stripped (`execution-node.component.ts:740`). Remote deltas are merged per block before the strip (`transcript-events.ts:74`).

## Skills

`ui-ux-designer` and `angular-frontend-patterns` are installed. This pass is a logic review of voice text and turn identity, so those skills were not applied. No matching skill is missing.
