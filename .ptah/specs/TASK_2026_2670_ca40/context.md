# Context: Deliver messages to a running sub-agent and make stopping it reliable (TASK_2026_2670_ca40)

GitHub issue: #1744. Created by the issue and task sync (goal G7) on 2026-12-29.

## Problem

See the text description in the issue comments. The send fails with "Message not accepted within 10s — the session did not read its input channel" and the composer shows "Could not send your message. Try again."

## Where in the code

- `libs/backend/agent-sdk/src/lib/helpers/subagent-message-dispatcher.ts:327`
- `libs/frontend/chat/src/lib/components/organisms/subagent-lane/subagent-lane-composer.component.ts:27`
- `libs/frontend/chat/src/lib/components/molecules/lane-composer/lane-delivery.controller.ts:523,606`

## Acceptance

1. Reproduce the timeout with a long-running sub-agent, or record that it no longer happens.
2. A message to a running sub-agent is delivered or queued, and the user sees which.
3. Stopping a sub-agent ends it and the UI shows the result.
4. Specs cover the delivery and the stop path.

## Priority

P3, medium value.
