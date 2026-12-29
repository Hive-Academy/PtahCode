# Context: Match a voice reply to its own turn in the command center (TASK_2026_2673_a05f)

GitHub issue: #2070. Created by the issue and task sync (goal G7) on 2026-12-29.

## Problem

`TerminalTurnPulse` carries no turn or origin id, and the voice service matches by sequence number only, so a peer or lane completion on the same tab can take the reply's place.

## Where in the code

- `libs/frontend/chat-state/src/lib/tab-manager.service.ts:154-167`
- `libs/frontend/command-center/src/lib/voice/command-center-voice.service.ts:358`

## Acceptance

1. The pulse carries a turn id, and voice matches on it.
2. A completion from another origin on the same tab does not consume the reply.
3. Specs cover the race.

## Priority

P3, medium value.
