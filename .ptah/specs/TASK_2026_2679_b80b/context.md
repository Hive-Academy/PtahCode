# Context: Use the right account for plan limits with a custom Ollama Cloud URL (TASK_2026_2679_b80b)

GitHub issue: #2071. Created by the issue and task sync (goal G7) on 2026-12-29.

## Problem

The owner resolver and the plan credential source fall back to the main Ollama Cloud key without checking the base URL.

## Where in the code

- `libs/backend/auth-providers/src/lib/quota/provider-owner.resolver.ts:426-445`
- `libs/backend/auth-providers/src/lib/quota/plan-credential.source.ts:130-135`

## Acceptance

1. A custom base URL gets its own owner or shows limits as unknown.
2. Lane routing uses the same owner.
3. Specs cover default and custom URLs.

## Priority

P3, medium value.
