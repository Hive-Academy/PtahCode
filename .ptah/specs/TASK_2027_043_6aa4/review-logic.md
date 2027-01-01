# Code Logic Review — `TASK_2027_043_6aa4`

Reviewed `git diff origin/main...HEAD` at c0752c2d91 and the callers outside it.

## Summary

| Metric              | Value          |
| ------------------- | -------------- |
| Overall score       | 5/10           |
| Assessment          | NEEDS_REVISION |
| Blocking issues     | 0              |
| Serious issues      | 2              |
| Moderate issues     | 3              |
| Minor issues        | 5              |
| Failure modes found | 10             |

The plumbing is sound: deadlines, failure paths, framing and the name-free count. The main new
claim, "Last recorded activity of the earlier chat", is wrong on common paths, because the
stored time does not move with turns for most runtimes.

Checks run: 3 carry-over suites (133 tests passed), the new Codex activity spec (1 passed),
`tsc --noEmit` on `rpc-handlers/tsconfig.spec.json` (no errors), and a bundled one-off script
over `renderCarryOverPrompt` (log: `.ptah/tmp/review-proof.log`).

## Serious issues

### S1. Claude and provider-session turns never move `lastActiveAt` (read, not run)

- File: `libs/backend/agent-sdk/src/lib/sdk-agent-adapter.ts:2405`;
  `libs/backend/agent-sdk/src/lib/provider-session/provider-session-chat-adapter.ts:631`;
  consumer `libs/backend/rpc-handlers/src/lib/chat/session/chat-carry-over-host-facts.ts:86-93`.
- Evidence: the only `touch` call is in the resume callback. `sendMessageToSession` does not
  call it. A provider session saves its identity only when it attaches (start or resume).
  The other writers of `lastActiveAt` are create, child and CLI-lane writes.
- Scenario: a Claude chat is started at 09:00 and used until 15:00 without a CLI lane. The user
  switches to Codex. The prompt says "Last recorded activity ... 09:00 UTC, 6 hours ago". Every
  chat of the folder active since 09:00 is listed as having "worked after that", and the
  instruction tells the model the work may have been taken over.
- Impact: the host states false facts with more authority than the transcript. This is the
  reverse of the incident being fixed. The commit comment "as a resumed Claude chat records it"
  covers resume only, and "Limits" in `context.md` names only old Codex chats.
- Fix: record a completed turn for Claude and provider-session chats too. Alternatively, take
  the later of the stored time and the newest transcript record time. Add a test per runtime.

### S2. A failed or interrupted Codex turn leaves the old time (read, not run)

- File: `libs/backend/agent-sdk/src/lib/codex-app-server/codex-chat-turn-stream.ts:512`.
- Evidence: `completedTurn` runs only for `status === 'completed'` with no error.
- Scenario: the last turn streams for 90 minutes, then hits the provider limit or is stopped.
  The user switches provider, which is the usual reason to switch. The prompt gives the time of
  the turn before it, and counts chats that ran during the long turn as newer.
- Impact: cause 3 of `context.md` stays for the turns most likely to come before a switch.
- Fix: bump `lastActiveAt` on every terminal turn status (or at turn start as well), and keep
  the message count on completed turns only.

## Moderate issues

### M1. The user's words can be labelled as an agent message (proven)

- File: `libs/shared/src/lib/utils/lane-envelope.ts:119` (`ENVELOPE_PATTERN`), with the merges at
  `libs/backend/agent-sdk/src/lib/session-history-reader.service.ts:1074` and
  `libs/backend/agent-sdk/src/lib/codex-app-server/codex-carry-over-projector.ts:37`.
- Evidence: the body group is lazy but the match is anchored at the end, and this tag form has
  no "exactly one tag" check (the SDK and cross-session forms have one). The input
  `<agent-report>one</agent-report>`, `Yes, push it and merge.`,
  `<agent-report>two</agent-report>` rendered as `Agent message (not from the user):`.
- Scenario: two reports and a user message arrive with no assistant prose or tool line between
  them (for example, interrupted turns). Both projectors join them into one turn. The new
  instruction then says the user's "stop" or approval is not from the user.
- Fix: classify each record or item before the projectors merge them, or reject a body that
  holds the same closing tag.

### M2. Redaction can turn an agent report back into `User:` (proven)

- File: `libs/backend/rpc-handlers/src/lib/chat/session/chat-carry-over-transcript.ts:100` and
  `:125-139`.
- Evidence: the label is decided on redacted text. A report ending in a line `Password:` lost
  its closing tag to `[REDACTED]` and rendered as `User:`. So did a report that only quotes
  `-----BEGIN RSA PRIVATE KEY-----`, because the key rule removes everything to the end.
- Impact: agent text reads as the user's words (cause 2), in the prompt and the saved copy.
- Fix: decide the label from the raw text in `redactCarryOverTranscript` and keep it as a flag.

### M3. Merged or shortened agent reports read as `User:` (merge proven, cuts read)

- File: same merge sites as M1; `provider-session-carry-over-projector.ts` (`tailOf`);
  `libs/frontend/chat/src/lib/services/carry-over-visible-turns.ts:53`
  (`slice(0, maxCharsPerTurn)`).
- Evidence: envelope followed by `please stop` in one turn rendered as `User:`. The report is
  then presented as the user's words. A cut that removes the opening or closing tag does the
  same. Two envelopes alone, merged, are still accepted as one agent message.
- Fix: the per-item classification of M1 fixes the merge case. Carry the flag through the cuts.

## Minor issues

- `chat-carry-over-host-facts.ts:90`: the count includes bot sessions, which
  `session-rpc.handlers.ts:767` hides from the list. A bot conversation can be reported as a
  chat that "may have continued or taken over this work" (read).
- `chat-carry-over-host-facts.ts:108-111`: when the chat list fails or times out, the prompt
  looks the same as "no newer chats". A line such as "newer activity could not be read" would
  keep unknown apart from none (read).
- `chat-carry-over-host-facts.ts:90`: on the SQLite path the list is a synchronous query that
  parses summary and detail of every row, children included. The 2.5 s deadline cannot preempt
  it. It is the same order of cost as `session:list`, so no change is needed now (read).
- `chat-carry-over-transcript.ts:313`: when the first block is an agent message, no first block
  is retained. The first real user request can then be dropped with the old turns (read).
- `chat-carry-over-transcript.ts:141-145`: a report body that holds `\n\nUser:\n...` still looks
  like a user turn. This existed before, but the new instruction makes the labels carry
  authority. Parent-to-child messages and plain host notices have no envelope and stay `User:`
  (read).

## Five logic questions

1. Silent failure: S1 and S2 give a plausible but wrong time. A failed chat list looks like no
   newer chats.
2. Unexpected user action: switching after a long live Claude chat (S1) or after a Codex turn
   that hit a limit (S2).
3. Wrong answer from input: M1, M2, M3.
4. Dependency failure: `get` or `getForWorkspace` rejecting or hanging is handled, and the
   switch continues. Git is unchanged.
5. Not in the requirements: what "activity" means for a failed, interrupted or running turn,
   and for runtimes other than Codex.

## Areas checked with no defect found

- `lastActiveAt` consumers (sidebar sort and `since` filter, gateway session lister, store
  migrator newest-wins, importer): the Codex bump rides the existing write and `updated` event,
  so write volume does not grow. The store is not pruned by age. Codex lane rows are filtered
  from the list.
- `getForWorkspace(folder, true)`: both paths normalize the workspace and drop Codex lanes.
  Chats stored under another folder, such as a worktree, are not counted.
- No prompt text from other chats is read: only a count and a time. The activity lines hold no
  free text, and frame escaping is unchanged.
- No UI or backend code matches on the old instruction text; only specs use the exported
  constant. "Reply with the summary only" is kept. The model's actual first answer was not run.

## Data flow

1. `runCarryOver` reads history and facts in parallel: OK.
2. `get(old).lastActiveAt`: stale for most runtimes (S1, S2).
3. `getForWorkspace(folder, true)` filtered by that time: inherits the stale base.
4. Projectors merge same-role neighbours: record boundaries are lost (M1, M3).
5. Redaction, then labelling: envelope shape can be broken (M2).
6. Render and start the new session: OK.

## Requirements fulfilment

| Requirement                                  | Status  | Gap                                   |
| -------------------------------------------- | ------- | ------------------------------------- |
| Time now, last activity, age, newer count    | PARTIAL | Time is stale (S1, S2)                |
| Instruction says the record can be out of date | COMPLETE | Model behaviour not run              |
| Agent envelopes labelled                     | PARTIAL | M1, M2, M3                            |
| Completed Codex turn sets `lastActiveAt`     | COMPLETE | Failed and interrupted turns excluded |

## Verdict

- Recommendation: REVISE
- Confidence: HIGH for M1 to M3 (run); HIGH-MEDIUM for S1 and S2 (call sites read, not run in a
  live app).
- Top risk: after a long Claude chat, the prompt says it was idle for hours and that other
  chats may have taken over.
- A robust version would record turn activity for every runtime, and decide the author of each
  record before merging, redacting or cutting.

Verdict: **REVISE**
