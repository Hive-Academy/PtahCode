---
id: TASK_2026_2477_1634
title: Namespace the user-intent lookup keys by session and tab
status: in_review
issue: "1634"
relatesTo: "1580"
---

# TASK_2026_2477_1634 - GitHub issue #1634

## Goal

`ChatSessionService` keys open user `chat:continue` / `chat:resume` intents (and the
recovery watches they mark) by raw session and tab id strings in one shared
namespace. A session UUID that equals an unrelated tab id can therefore make an
open request for that session look like a contest for the other tab and end a
just-resumed parent-delivery stream.

## Scope

- `libs/backend/rpc-handlers/src/lib/chat/session/chat-session.service.ts`
- The specs that drive the private intent API:
  `chat-session-parent-delivery-activation.spec.ts`,
  `chat-session-watchdog-recovery.spec.ts`

## Acceptance criteria

- Intent, recovery-watch and activation-gate keys are namespaced (`session:` /
  `tab:`); a session id equal to another tab's id never shares an entry.
- A regression spec proves the recovering tab is not interrupted by an
  unrelated session's open request.
- Existing specs keep passing.
