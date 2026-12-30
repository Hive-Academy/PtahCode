# Context: Load the live Gemini model list with a saved API key (TASK_2026_2674_35d6)

GitHub issue: #1781. Created by the issue and task sync (goal G7) on 2026-12-29.

## Problem

`fetchGeminiCatalog` uses only the shared CLI catalogue or a saved list; with a saved key and no CLI it returns no live source.

## Where in the code

- `libs/backend/auth-providers/src/lib/provider-models.service.ts:591-634`

## Acceptance

1. With a saved Gemini key, the model picker shows the live model list.
2. The key is not logged.
3. A failed list call shows a clear message.
4. Specs cover key-only, CLI-only and failure.

## Priority

P3, medium value.
