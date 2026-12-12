# TASK_2026_2446_de7e batch 1 review fixes

## Findings addressed

- Serious 1. Manual close-out now refuses unlinked in_progress tasks before PR lookup.
  The caller supplies the branch on this path. Linked in_progress tasks still qualify with
  a confirmed merged PR. Updated CLAUDE.md and tested both paths, including zero PR queries
  and zero starts for the refused case.
- Minor 2. The creation hook accepts void or Promise<void>. The caller handles rejections
  with debug logging and retains the synchronous exception guard. The test checks that the
  create succeeds and the rejected promise is handled by the next event loop turn.
  Task creation still returns without waiting for linking.
- Minor 3. The builder trims the metadata workspace ID and logs metadata lookup failures
  before falling back to the session root. Tests cover whitespace and successful fallback.
  The recorder's void linkTask call remains synchronous.

## Focused verification

```text
npx jest --config libs/backend/vscode-lm-tools/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/task-close-out.namespace.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/ptah-api-builder.service.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/tasks-namespace.builder.spec.ts
PASS (exit 0)
Test Suites: 3 passed, 3 total
Tests:       2 skipped, 232 passed, 234 total

npx tsc --noEmit --project libs/backend/vscode-lm-tools/tsconfig.lib.json
PASS (exit 0, no diagnostics)

npx tsc --noEmit --project libs/backend/vscode-lm-tools/tsconfig.spec.json
PASS (exit 0, no diagnostics)

npx eslint libs/backend/vscode-lm-tools/src/lib/code-execution/ptah-api-builder.service.ts libs/backend/vscode-lm-tools/src/lib/code-execution/ptah-api-builder.service.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/task-close-out.namespace.ts libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/task-close-out.namespace.spec.ts libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/tasks-namespace.builder.ts libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/tasks-namespace.builder.spec.ts
PASS with warnings (exit 0)
✖ 2 problems (0 errors, 2 warnings)

npx ts-node --transpile-only tools/degradation-audit/check-degradation.ts
PASS (exit 0)
degradation-audit: TOTAL 0 unsuppressed site(s)
```

The two Windows-only tests skipped on Linux. Both ESLint warnings concern existing files
over the 700-line limit, tasks-namespace.builder.ts and ptah-api-builder.service.ts.
