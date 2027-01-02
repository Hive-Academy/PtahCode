# A provider switch gives the new chat current facts

## Problem

On 2027-01-01 a front desk chat was carried from Codex to Claude. The new chat got a
summary of the old one and presented it as current. The prompt had no date, and it did
not say that another chat had taken over the same work in the meantime. The result was
almost two coordinators for the same pull requests.

## Causes

1. The carry-over prompt names the folder, the branch and the changed files, but no
   time and no sign of later work in the folder.
2. Reports of lanes and child chats are stored as user messages. The prompt and the
   saved copy showed them as `User:`, so they read as words of the user.
3. A completed Codex turn did not update `lastActiveAt`. The old chat was stored as
   active at 19:59, but it still streamed after 21:30.
4. Codex only: a message from a second tab of a live session is refused ("This
   conversation is not open in this tab", 41 times that day). That is why the user
   switched provider at all. Not fixed here, see Follow-ups.

## Change

- When the store knows the time of the old chat, the prompt says the time now, the last
  recorded activity of the old chat and its age, and how many other chats of the folder were
  active after it, with the time of the last one. Bot chats do not count. When the chat list
  cannot be read, the prompt says that newer activity is unknown.
- The instruction says that the record can be out of date, and to check the current state
  before a change or an order to other agents.
- A message that is exactly one agent envelope (or one joined batch) gets the label
  `Agent message (not from the user):`. Any other message with an agent tag (joined, cut or
  quoted) gets a label for mixed text. Ptah cannot tell the words of the user from the agent
  text, because a report body can hold a closing tag. So the prompt says that the whole
  message carries no approval of the user. The label is decided before redaction. A line in
  message text that looks like a label is quoted, also with another case, hidden characters
  or a Unicode line end.
- The end of a Codex turn and of a provider-session turn sets `lastActiveAt`, also when the
  turn failed or was interrupted. A request that was refused before admission and a manual
  compaction of a provider session do not count.

## Decisions

| Id  | Decision                                                | Reason                                                                             |
| --- | ------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| D1  | Give a count and a time of newer chats, not their names | The names of other chats must not reach the new provider                           |
| D2  | Count child chats too                                   | A handoff successor is stored as a child; the real front desk was one              |
| D3  | Do not block the switch when newer chats exist          | They can be unrelated; the new chat asks or checks                                 |
| D5  | Do not split a message that joins reports and user text | A report body can hold a closing tag, so a split could give agent text to the user |
| D4  | Do not move the child chats of the old chat             | The handoff service owns that, and another branch changes it now                   |

## Limits

- The count can include unrelated chats and delegated chats of the old chat.
- Codex and provider-session chats whose last turn ended before this change keep their old
  stored time.
- Claude chats store the time when the CLI answers a turn, not the end of it. On the real
  database the stored time of two long chats was equal to their last user turn, so the review
  claim that Claude turns never move it does not hold.
- Messages from a parent chat and plain host notices have no envelope and keep `User:`.
- When the first message is an agent message, the prompt does not keep a first request.
- The facts are text for the model. They do not force it to check.

## Follow-ups (after the Codex limits and the sidebar pull requests merge)

- Codex: let a reopened tab take a live session, with its stream and its approval cards.
  This needs `codex-chat-adapter.ts`, which both branches change. The sidebar branch
  already covers a tab that was closed: its session ends, so a new tab can resume it.
- Move the unfinished child chats of the old chat to the new one on a provider switch.
- `SDK_ENVELOPE_PATTERN` in `lane-envelope.ts` is slow on hostile text: about 6 s for 180 KB,
  measured on a copy of the pattern. A provider switch now runs it on old messages.
- The list of envelope tags exists in `lane-envelope.ts` and in `chat-carry-over-transcript.ts`.
  A new kind of envelope must be added in both, or its text gets the label `User:`.
