# Context - TASK_2026_2696_7d8b (G25-2: attachments and channel for bot runs)

Program: bots in the main chat (`TASK_2026_2661_764f`, plan "PR split (G25)", row G25-2, and
"Composer features in a bot tab"). Base: the G25-1 router branch (`TASK_2026_2692_7756`), so this
PR merges after it. Backend only, no UI.

## Scope

- A1 `bots:message` accepts `files?: string[]` and `images?: InlineImageAttachment[]` with the same
  bounds as the chat RPCs (reuse the chat shapes and limits). The router passes the files and
  images of `chat:start` / `chat:continue` in a bot tab to the bot service instead of dropping them.
- A2 Migration: `bot_runs` gets `channel TEXT NULL CHECK (channel IN
  ('tab','voice','remote','cli','lane'))` through `ADD COLUMN`. A new table
  `bot_run_attachments(run_id, kind, ordinal, path NULL, mime NULL, bytes NULL)` keeps the
  attachments of a queued run, with the chat byte cap.
- A3 The run and its attachments are written in one transaction. Queued attachments survive a
  restart. Rows are deleted after the host accepted the turn, when the run ends without being
  accepted (withdrawn, cancelled, failed), and with the run on purge (attachments first).
- A4 The pump passes the attachments to `host.start` and `host.send`. `promoteToSteer` keeps the
  same run id and its attachments.
- A5 `channel` is set by the caller: `tab` for commands from a bot tab, `cli` for the CLI,
  `voice` when the caller marks a voice send. `remote` and `lane` are reserved for G25-5 and G26.
  Run history (`bots:runs`) returns the channel. Old rows stay null.
- A6 Attachments are never written to bot memory.
- A7 Remote callers stay refused for every routed method (unchanged from G25-1).

## Tests

Migration spec (column with check, attachments table, purge order); schema bounds; attachments
survive a restart while queued and are gone after acceptance; the pump passes them on start, send
and promoted steer; withdraw and stop remove them; the router passes chat attachments to the bot
service; memory admission never sees attachments.

## Decisions

- Attachments of a run that ends without acceptance are deleted at once (no reason to keep them).
- Migration number 0108 (0106 and 0107 are used by other open branches). If the landing order
  changes, the branch that lands later renumbers before its push.
- Caps reuse the queued chat turn bounds, moved to one shared constant
  (`CHAT_TURN_ATTACHMENT_LIMITS`). `bytes` keeps the base64 text as sent.
- `channel` is never a caller parameter. The host sets it: the CLI composition records `cli`;
  the desktop records `tab`, or `voice` when the send carries `voice: true` (`bots:message` and
  `chat:continue` in a bot tab).
- A1 scope: only `chat:continue` is routed with attachments. `chat:start` in a bot tab stays
  refused, as designed in G25-1; the UI phase decides whether a bot tab can start with
  attachments.
- A6 meaning: attachment rows and the bodies of embedded files never reach bot memory. For a
  bot-owned session the curation transcript replaces embedded file bodies with a marker; image
  blocks are already dropped. Content that the bot reads with its own tools (for example a Read
  of an attached path) is ordinary bot work and is curated as before.
- Image media types on `bots:message` use the shared allow list of the chat path
  (`toAllowedMediaType`). A mislabelled image is refused here, while the chat path would detect
  the type from its bytes; the renderer sends resolved types.

## Follow-ups

- Bound the number of queued runs (or stored image bytes) per conversation, refused with a coded
  error. Today one queued run can hold up to 16 images of 20 MiB base64.
- Tell the user when a queued file is gone or an image type is not sent at dispatch (today the
  processor logs and continues, as in ordinary chat).
- An attachment-only send is refused because a bot prompt must not be blank. The UI phase must
  require text, or the schema allows an empty prompt with attachments.
- The first prompt of a new bot session may be queued before the host knows its owner. No path
  from that row into memory was found; check it when the owner resolution changes.
- Known limit of the strip: a body can stay when the file path holds a newline, or when the size
  does not match the decoded content and the content itself holds a closing tag line.
- An unterminated attachment tag followed later by a replacement character (for example in
  binary tool output) removes the later messages of that curation pass. Nothing leaks. Bound the
  replacement-character rule to the expected body length.
- The strip scan is quadratic for many unterminated tags in a row (seconds only far above the
  32 KB excerpt bound). Not a realistic input; revisit if the bound grows.
- If a manual memory run ever reads a transcript, it must resolve the owner and pass the bot
  access, so the same strip applies. Today it reads none.
- A refused image type shows only the generic "Bot request was refused." Give it its own text.
- Add a spec in the agent-sdk history projection that proves image blocks never enter the
  curation text (today proven only through the text the reader renders).
- Mixed builds on one database: an older build could dispatch a queued run without its
  attachments, and its purge would fail on the foreign key. Not supported today.

## Status

| Step | State |
|---|---|
| Worktree and task | done |
| Implementation | done |
| Review | rounds 1 and 2: changes needed (fixed); rounds 3 to 5: approve with follow-ups |
| Commit | done |
