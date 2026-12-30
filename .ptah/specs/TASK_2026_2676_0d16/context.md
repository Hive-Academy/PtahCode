# Context: Fix Codex follow-up ordering edge cases (TASK_2026_2676_0d16)

GitHub issue: #1673. Created by the issue and task sync (goal G7) on 2026-12-29.

## Problem

A steered prompt sets a new segment id without clearing the item message-id pins that `messageIdFor` uses.

## Where in the code

- `libs/backend/agent-sdk/src/lib/codex-app-server/codex-chat-events.ts:268-271,305`

## Acceptance

1. A steered prompt starts a new message in the right order.
2. The fallback message completes.
3. Specs cover the steer case.

## Priority

P3, medium value.
