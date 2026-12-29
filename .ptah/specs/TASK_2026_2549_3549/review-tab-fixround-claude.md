# Review: tab routing and history fix round (claude)

Verdict: APPROVED. No critical or major finding. One moderate and four minor points. Static review plus code tracing; I ran no check.

## Critical
None.

## Major
None.

## Moderate

1. Approvals raised while the process is re-acquired still go to the old tab.
   - File: libs/backend/agent-sdk/src/lib/provider-session/provider-session-chat-adapter.ts:406 (acquire request carries `session.tabId`), provider-session-chat-host-ports.ts:156 (`tabs.set(sessionId, request.tabId)`), provider-session-turn-stream.ts:215 (`bindTab` runs only after the prompt receipt).
   - Case: the chat was closed, the pool closed the idle process, the user reopens in tab B and sends. `live()` acquires with the stale tab A. The host resets its routing map to A. The host comment at :164 says the agent may ask for approval while it starts. That card, and any notice from a failed open, is sent to the closed tab A. The turn stream itself goes to B (publish target), so the answer is right; only the approval and notice routing lag until `bindTab`.
   - Evidence: `bindTab` is the only place `tabs` moves to B; `acquire` runs earlier in the same turn (`deps.live` at turn-stream.ts:~189 before `live.prompt`).
   - Smallest fix: let `live()` take `input.tabId ?? session.tabId` as the acquire tab, but still commit `session.tabId` only at admission. Alternatively skip the `tabs.set` in `acquire` when the session already has a bound tab.

## Minor

2. `tabId` from the RPC is not checked against the session for a plain (non-queued) send. chat-session.service.ts:2797 forwards `tabId`; `assertTabOwnsSession` (chat-follow-up-queue.service.ts:275) guards only queued follow-ups. A renderer that pairs session X with the tab of session Y would route X's stream and later notices into Y's tab. Same trust as `chat:start`; first-party renderer only. Fix: reuse the tab/session binding check before binding, or leave as is.
3. Not verified: a queued item whose tab B closes before the drain. The item keeps `tabId` B (provider-session-chat-adapter.ts:579) and the stream would go to a dead tab. Before the change it went to the old tab, which was no better. I did not read the tab-close withdraw path of the queue service.
4. Pi history on non-Linux: `withPrivateDirectory` (pi-history.ts:832) pins the parent by `/proc/self/fd` only on Linux. On macOS and Windows it falls back to the path, so the parent swap race Codex raised stays open there. The mode test `& 0o077` is the same one the writer already uses. Acceptable if documented; I did not check Windows behavior.
5. Pi history read parses and hashes up to 16 MiB and 16384 records synchronously on the main process (pi-history.ts:786-826). The replay output is capped (5000 events, 2 MB), the parse is not. Bounded, so minor.

## Part A: tab routing

What I traced:
- Refused send: `bindTab` is called only after the prompt receipt (turn-stream.ts:214). A refusal leaves `session.tabId` and the host map unchanged. The broadcaster stream was started for B, so the error and idle state reach the sender B, which is the right tab. Closed.
- Running turn: `activateSessionTab` is a no-op while `busy` (adapter:277-281). A queued send from B stays held with its `tabId` and moves the session only when its own turn is accepted. Two open tabs of one session stay consistent: the running turn keeps A, the next turn goes to its sender.
- Stop: uses the session id (report claim; chat-stream-broadcaster.service.ts:215 marks the run by session id and by tab). I found no path where the tab move makes Stop miss.
- Approval during a move: a move happens only while idle (busy blocks it), and a turn cannot end with a pending card. No stranded card found, except the acquire window in finding 1.
- Close during a move: `bindTab` checks `closing` and `this.sessions.get(id) === session` (adapter:272). A closed session is never rebound.
- Peer messages: `tabId` is dropped for an inbound peer (adapter:579). Held peers keep no tab. No move.
- `tabId` to the provider: `streamProviderSessionTurn` reads `input.tabId` only for `bindTab`. The prompt is built by `providerTurnInput(session, input, ...)`; I saw no `tabId` field in the provider prompt path. Claude's `sendMessageToSession` copies a fixed field list (sdk-agent-adapter.ts:2299-2305). Codex reads only `clientMessageId`, `origin`, `files`, `images`, `admission` (codex-chat-adapter.ts:1291-1329). Neither forwards `tabId`.
- Other providers: `RoutingAgentAdapter.activateSessionTab` acts only when `providerSessions.owns(id)` (routing-agent-adapter.ts:183). Claude and Codex are untouched. `ProviderSessionChatPorts` has one host implementation (provider-session-chat-host-ports.ts), and `setTabId` is optional, so a host without it keeps the old behavior. `AIMessageOptions.tabId` and `activateSessionTab?` are optional in libs/shared, no other host breaks.
- Another session's tab: only through finding 2.

## Part B: second fix round, point by point

Claude review (T/review-resume-claude.md):
- Moderate 1, false interruption during a live turn: closed. `read()` takes the host's writer map (`history` passed from pi-composition.ts:727, `host?.writers`, pi-history.ts:1284). With a live writer no synthetic end is added (`(lock || (rows && !writer))`, :1305) and no damaged notice (:1317). The read is synchronous, so a writer cannot change between the read and the checksum compare (:957). A mismatch returns busy. After the writer closes, the synthetic end applies once. Caveat: `history` is undefined until the first Pi open in this process, which is correct because no writer can exist then.
- Moderate 2, unbounded replay: closed. `replay` caps at 5000 events and 2,000,000 characters, drops whole messages from the head, and adds a fixed omission notice (pi-history.ts:459-535, 578-585). Tool output 64 KiB and tool input are cut. The loop cannot stall: the splice always removes at least one event.
- Moderate 3, `missing` maps to one generic message: partly closed. A chat saved before its first turn has a journal with the open record (create writes it, :1043), so an empty chat returns an empty stream. A truly missing file still gives the combined message (chat-history-read.service.ts:+, "missing, damaged, or belongs to another chat or workspace"). Acceptable.
- Minor 1, case-sensitive `isPiPolicyRoot`: open, fails closed (pi-composition.ts:750). No widening.
- Minor 2: out of scope (e2e).

Codex review (T/review-resume-codex.md):
- Major 1, live turn reported as interrupted: closed, same evidence as above.
- Major 2, FIFO blocks main and parent not pinned: closed on Linux. The open uses `O_NONBLOCK | O_NOFOLLOW` (pi-history.ts:828), then `fstat` rejects a non-regular or non-private file before any read (:~972). Both directories are opened and pinned by descriptor (:832-855) and the index and journal are looked up under the pinned path. Partly closed elsewhere (finding 4).
- Moderate 3, damaged tail hidden: closed. `corruptTail` is set for a bad final line and for an unterminated suffix when `rows` is set (:796-799, 807-814). `replay` appends a fixed notice, and composition returns the stream that holds it. Suppressed only while a live writer exists, which avoids a false alarm for an append in progress.
- Moderate 4 and 5: e2e, out of scope.
- Moderate 6, compaction summary shown as an answer: closed. `project()` returns the fixed text `Conversation compacted.` for compaction and branch summaries (:423-424). The summary text never reaches the stream.

New faults from the fix round:
- None above minor found in the Pi read path. Checked: workspace identity (`hash(root)` equals the create-time `workspaceId` at pi-composition.ts:557), key normalization in the history port against `execution.workspaceId`, session and provider checks (provider-session-history-port.ts:+59-95), the history directory not inside the workspace (:718), and the busy mapping through `error.cause` (session-history-router.ts:163 sets the cause). `HISTORY_UNAVAILABLE` is a valid shared code.
- A custom message with `display` set replays its stored text as an assistant row (pi-history.ts:425-431). It passed `screen` and redaction at write time; I did not check who can create such entries.
- `provider-session-failure.ts` passes `operation` through only when it is in a fixed set and the provider is `ptah-pi`. Other providers keep the generic text.

## Not checked
No Jest, tsc or eslint run. Not read: spec bodies (reports claim 303 and 56 plus 22 tests pass), the renderer approval transfer, the queue's tab-close handling, `closingWriter`, `piSettings`, e2e files, Windows and macOS file behavior, who may enable Pi, and the credential or `~/.pi` files.
