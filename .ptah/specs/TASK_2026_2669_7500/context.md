# Context: Let session handoff accept every child that agent report accepts (TASK_2026_2669_7500)

GitHub issue: #1690. Created by the issue and task sync (goal G7) on 2026-12-29.

## Problem

Partly fixed: #2000 explains the refusal for a child restored after an app restart. Any other unregistered caller still gets the generic "caller is not a live child". Handoff and agent report resolve the parent in different ways.

## Where in the code

- `libs/backend/cli-agent-runtime/src/lib/session-children/session-spawner.service.ts:5424-5434`
- `libs/backend/cli-agent-runtime/src/lib/session-children/session-handoff.service.ts:651`

## Acceptance

1. Handoff resolves the parent the same way as agent report.
2. A refusal names its cause.
3. Specs cover a restored child and an unregistered caller.

## Priority

P3, medium value.
