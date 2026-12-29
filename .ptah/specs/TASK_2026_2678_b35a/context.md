# Context: Make offline-parent lane delivery survive restarts and stop endless retries (TASK_2026_2678_b35a)

GitHub issue: #1576. Created by the issue and task sync (goal G7) on 2026-12-29.

## Problem

Stream ends are kept only in memory. The drainer retries some failures without an attempt cap, and the failed-attempt count carries over when the signature changes.

## Where in the code

- `libs/backend/rpc-handlers/src/lib/chat/streaming/chat-stream-broadcaster.service.ts:162`
- `libs/backend/cli-agent-runtime/src/lib/cli-agents/parent-delivery/parent-delivery-drainer.service.ts:458-465`

## Acceptance

1. A pending delivery survives an app restart.
2. Retries stop after a cap and the user sees why.
3. The attempt count resets when the failure changes.
4. Specs cover restart, cap and reset.

## Priority

P3, medium value.
