# Context: Add trace points for an early end of a Claude SDK stream (TASK_2026_2671_1fc4)

GitHub issue: #1578. Created by the issue and task sync (goal G7) on 2026-12-29.

## Problem

There is no structured trace of the input-iterator return reason, the output-iterator end or the child exit code and signal, so unexplained early stream ends cannot be diagnosed.

## Where in the code

- `libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/session-stream-pump.service.ts`
- `libs/backend/agent-sdk/src/lib/helpers/stream-transformer.ts`

## Acceptance

1. One structured log entry per stream end with the reason, exit code and signal.
2. No secrets or prompt text in the entry.
3. A spec checks the entry for a normal end and an abort.

## Priority

P3, medium value.
