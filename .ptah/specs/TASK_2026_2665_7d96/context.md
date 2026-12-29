# Context: Stop avoidable review failures from dropping whole lenses or runs (TASK_2026_2665_7d96)

GitHub issue: #1711. Created by the issue and task sync (goal G7) on 2026-12-29.

## Problem

Partly fixed: #1971 separates an output-limit failure from a timeout. Still open: `LensOutputSchema` rejects the whole lens output when one field is invalid; "Review source is dirty" fails all lenses and names no paths; transient git and GitHub failures in the context stage have no backoff or logging.

## Where in the code

- `libs/backend/review-core/src/lib/lanes/review-output.parser.ts:21-28`
- libs/backend/review-core/src/lib/context/review-worktree.service.ts:225 (dirty source)

## Acceptance

1. A lens with one invalid finding field keeps its valid findings and reports the dropped field.
2. The dirty-source error lists the changed paths, and a clean retry is possible.
3. Transient git and GitHub failures in the context stage are retried with backoff and logged.
4. A contract test parses a prompt-conformant verifier sample.

## Priority

P2, high value.
