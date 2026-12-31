# Context: Record why a review run is partial and post a neutral status when superseded (TASK_2026_2680_1b1c)

GitHub issue: #1710. Created by the issue and task sync (goal G7) on 2026-12-29.

## Problem

The orchestrator sets status partial for many reasons without recording them, and the status coordinator posts state error for "Review superseded by a newer head".

## Where in the code

- `libs/backend/review-core/src/lib/review-orchestrator.service.ts:426-469`
- `libs/backend/review-core/src/lib/status/review-status-coordinator.service.ts:218-219`

## Acceptance

1. Each partial run stores its reasons and the Reviews page shows them.
2. A superseded run does not post an error status.
3. Specs cover both.

## Priority

P3, medium value.
